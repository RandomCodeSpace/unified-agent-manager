package store

import (
	"bytes"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
)

func newDatabase(t *testing.T, dir string) *Store {
	t.Helper()
	st, err := Open(filepath.Join(dir, DatabaseName))
	ok(t, err)
	t.Cleanup(func() { ok(t, st.Close()) })
	return st
}

func TestSQLiteMigratesOnceAndKeepsPortableState(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "with # and ?")
	legacy, err := Open(filepath.Join(dir, LegacyName))
	ok(t, err)
	ok(t, legacy.Update(func(c *Config) error {
		c.WebSettings.CustomModels = []WebCustomModel{testCustomModel()}
		c.unknown = map[string]json.RawMessage{"newer": []byte(`{"x":7}`)}
		c.Sessions["a:one"] = SessionRecord{Agent: "a", ID: "one", Name: "hello", SessionName: "uam-a-one", Mode: ModeSafe}
		return nil
	}))
	before, err := os.ReadFile(legacy.Path())
	ok(t, err)
	const upload = "web-attachments/one/12345678-1234-4234-9234-123456789abc"
	legacyFiles := map[string]string{
		"web-attachments/one/turn-todos.jsonl":             "{\"a\":1}\n{\"b\":",
		"web-attachments/one/charts/line.json":             "{}",
		"web-attachments/one/artifacts/item/artifact.json": "{}",
		upload + ".json":    "{}",
		"utility-log.jsonl": "{}\n{}\n",
		pushName:            `{"privateKey":"secret123"}`,
		usageName:           `{"version":1,"days":{"d\u0000p\u0000m":{"day":"d"}},"copilot_sessions":{"id":[{}]}}`,
	}
	content := []string{upload, upload + ".d/chart.json", "web-attachments/one/artifacts/item/v1/artifact.json", "scratch/project/file.json", "web-token-usage.db", "web.json", "web-kept-sign-in.json"}
	write := func(name, data string) {
		path := filepath.Join(dir, name)
		ok(t, os.MkdirAll(filepath.Dir(path), 0700))
		ok(t, os.WriteFile(path, []byte(data), 0600))
	}
	for name, data := range legacyFiles {
		write(name, data)
	}
	for _, name := range content {
		write(name, "unchanged")
	}
	st := newDatabase(t, dir)
	info, err := os.Stat(st.Path())
	ok(t, err)
	if info.Mode().Perm() != 0600 {
		t.Fatal(info.Mode())
	}
	for k, want := range map[string]string{"journal_mode": "wal", "synchronous": "2", "integrity_check": "ok"} {
		var got string
		ok(t, st.records.db.QueryRow("PRAGMA "+k).Scan(&got))
		if got != want {
			t.Fatalf("%s = %q", k, got)
		}
	}
	for _, name := range content {
		data, err := os.ReadFile(filepath.Join(dir, name))
		ok(t, err)
		if string(data) != "unchanged" {
			t.Fatal(name)
		}
	}
	copies, err := filepath.Glob(filepath.Join(dir, "before-sqlite-*"))
	// The path contains a literal '?' which is also a glob wildcard.
	ok(t, err)
	if len(copies) != 1 {
		t.Fatal(copies)
	}
	kept, err := os.ReadFile(filepath.Join(copies[0], LegacyName))
	ok(t, err)
	if !bytes.Equal(kept, before) {
		t.Fatal("original sessions changed")
	}
	for name, data := range legacyFiles {
		path := filepath.Join(dir, name)
		got, err := st.records.Read(path)
		ok(t, err)
		if name == usageName {
			var ledger struct{ Days map[string]json.RawMessage }
			ok(t, json.Unmarshal(got, &ledger))
			if _, found := ledger.Days["d\x00p\x00m"]; !found {
				t.Fatalf("day missing %s", got)
			}
		} else if string(got) != data {
			t.Fatalf("record %s changed", name)
		}
		if _, err = os.Stat(path); !errors.Is(err, fs.ErrNotExist) {
			t.Fatalf("legacy file remains %s", path)
		}
		original, err := os.ReadFile(filepath.Join(copies[0], name))
		ok(t, err)
		if string(original) != data {
			t.Fatalf("original %s changed", name)
		}
	}
	sealed, err := readRecord(st.records.db, pushName)
	ok(t, err)
	if bytes.Contains(sealed, []byte("secret123")) {
		t.Fatal("push secrets stored in clear")
	}
	for _, read := range []func() ([]byte, error){st.Snapshot, func() ([]byte, error) { return BootSettings(st.Path()) }} {
		data, err := read()
		ok(t, err)
		if !json.Valid(data) || bytes.Contains(data, []byte(testPlainKey)) || !bytes.Contains(data, []byte(sealedKeyPrefix)) {
			t.Fatal("invalid sealed snapshot")
		}
	}
	todos := filepath.Join(dir, "web-attachments/one/turn-todos.jsonl")
	_, err = st.records.Append(todos, []byte("{}\n"))
	ok(t, err)
	ok(t, st.records.CopyTree(filepath.Dir(todos), filepath.Join(dir, "web-attachments/two")))
	ok(t, st.records.Delete(filepath.Dir(todos)))
	if _, err = st.records.Read(todos); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal(err)
	}
	ok(t, st.Close())
	ok(t, os.RemoveAll(filepath.Join(dir, LegacyName)))
	write(LegacyName, "{}")
	st = newDatabase(t, dir)
	cfg, err := st.Load()
	ok(t, err)
	if cfg.Sessions["a:one"].Name != "hello" || len(cfg.WebSettings.CustomModels) != 1 || cfg.WebSettings.CustomModels[0].APIKey != testPlainKey || cfg.unknown["newer"] == nil {
		t.Fatal("missing settings or sessions")
	}
	data, err := st.records.Read(filepath.Join(dir, "web-attachments/two/turn-todos.jsonl"))
	ok(t, err)
	if string(data) != legacyFiles["web-attachments/one/turn-todos.jsonl"]+"\n{}\n" {
		t.Fatalf("bad append %q", data)
	}
}

func TestSQLiteIncrementalAndConcurrentWrites(t *testing.T) {
	dir := t.TempDir()
	first := newDatabase(t, dir)
	second := newDatabase(t, dir)
	ok(t, first.Update(func(c *Config) error {
		for _, id := range []string{"one", "two"} {
			c.Sessions[id] = SessionRecord{ID: id, Agent: "a", SessionName: "uam-a-" + id, Mode: ModeSafe}
		}
		return nil
	}))
	_, err := first.records.db.Exec("CREATE TRIGGER check_write BEFORE INSERT ON threads WHEN new.name='two' BEGIN SELECT RAISE(ABORT,'unrelated write'); END")
	ok(t, err)
	var wg sync.WaitGroup
	for _, st := range []*Store{first, second} {
		wg.Go(func() {
			for range 10 {
				err := st.UpdateSessions([]string{"one"}, func(c *Config, _ *Records) error {
					if len(c.Sessions) != 1 {
						return errors.New("loaded unrelated threads")
					}
					r := c.Sessions["one"]
					r.SortIndex++
					c.Sessions["one"] = r
					return nil
				})
				if err != nil {
					t.Error(err)
					return
				}
			}
		})
	}
	wg.Wait()
	ok(t, first.Update(func(c *Config) error { c.DefaultAgent = "other"; return nil }))
	err = second.Update(func(c *Config) error {
		delete(c.Sessions, "one")
		c.Sessions["two"] = SessionRecord{Name: "fail"}
		return nil
	})
	if err == nil {
		t.Fatal("expected trigger failure")
	}
	cfg, err := first.Load()
	ok(t, err)
	if cfg.Sessions["one"].SortIndex != 20 || cfg.DefaultAgent != "other" {
		t.Fatal("lost update or incomplete rollback")
	}
}

func TestSQLiteFailedImportAndResume(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, DatabaseName)
	source := filepath.Join(dir, LegacyName)
	original := []byte(fmt.Sprintf(`{"schema_version":%d,"sessions":{}}`, CurrentSchemaVersion))
	ok(t, os.WriteFile(source, original, 0600))
	ok(t, os.Mkdir(filepath.Join(dir, usageName), 0700))
	if _, err := Open(path); err == nil {
		t.Fatal("imported directory as a ledger")
	}
	if _, err := os.Stat(path); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("failed import exposed a database")
	}
	data, err := os.ReadFile(source)
	ok(t, err)
	if !bytes.Equal(data, original) {
		t.Fatal("changed original on failure")
	}
	ok(t, os.Remove(filepath.Join(dir, usageName)))
	st := &Store{path: path}
	ok(t, st.initialize(&Store{path: source}))
	// Simulate process death between the rename and clearing the move journal.
	var dst string
	db, err := connect(path, false)
	ok(t, err)
	ok(t, db.QueryRow("SELECT destination FROM migration WHERE path=?", LegacyName).Scan(&dst))
	ok(t, db.Close())
	ok(t, os.MkdirAll(filepath.Dir(filepath.Join(dir, dst)), 0700))
	ok(t, os.Rename(source, filepath.Join(dir, dst)))
	st = newDatabase(t, dir)
	err = st.records.db.QueryRow("SELECT path FROM migration").Scan(&dst)
	if !errors.Is(err, sql.ErrNoRows) {
		t.Fatal("pending moves", err)
	}
	_, err = st.records.db.Exec("PRAGMA user_version=99")
	ok(t, err)
	ok(t, st.Close())
	if _, err = Open(path); err == nil {
		t.Fatal("opened unknown schema")
	}
}

func TestSQLiteAtomicTurnHistory(t *testing.T) {
	dir := t.TempDir()
	s := newDatabase(t, dir)
	path := filepath.Join(dir, "web-attachments", "one", "turn-todos.jsonl")
	ok(t, s.Update(func(c *Config) error {
		c.Sessions["one"] = SessionRecord{ID: "one", Agent: "a", SessionName: "a-one", Mode: ModeSafe}
		return nil
	}))
	write := func() error {
		return s.UpdateSessions([]string{"one"}, func(c *Config, r *Records) error {
			if _, err := r.Append(path, []byte("{}\n")); err != nil {
				return err
			}
			if _, err := r.Read(path); err != nil {
				return err
			}
			rec := c.Sessions["one"]
			rec.Name = "updated"
			c.Sessions["one"] = rec
			return nil
		})
	}
	_, err := s.records.db.Exec("CREATE TRIGGER fail_write BEFORE INSERT ON threads BEGIN SELECT RAISE(ABORT,'test failure'); END")
	ok(t, err)
	if err = write(); err == nil {
		t.Fatal("expected a failed save")
	}
	if _, err = s.records.Read(path); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("history escaped transaction: %v", err)
	}
	_, err = s.records.db.Exec("DROP TRIGGER fail_write")
	ok(t, err)
	ok(t, write())
	data, err := s.records.Read(path)
	ok(t, err)
	cfg, err := s.Load()
	ok(t, err)
	if string(data) != "{}\n" || cfg.Sessions["one"].Name != "updated" {
		t.Fatal("incomplete or duplicate turn")
	}
}
func TestSQLiteOlderSchemaPreservesOriginal(t *testing.T) {
	dir := t.TempDir()
	raw := []byte(`{"schema_version":1,"sessions":{},"future":42}`)
	ok(t, os.WriteFile(filepath.Join(dir, LegacyName), raw, 0600))
	ok(t, os.WriteFile(filepath.Join(dir, usageName), []byte("{"), 0600))
	s := newDatabase(t, dir)
	files, err := filepath.Glob(filepath.Join(dir, "before-sqlite-*", LegacyName))
	ok(t, err)
	if len(files) != 1 {
		t.Fatal(files)
	}
	data, err := os.ReadFile(files[0])
	ok(t, err)
	if !bytes.Equal(data, raw) {
		t.Fatal("import changed original")
	}
	cfg, err := s.Load()
	ok(t, err)
	if cfg.SchemaVersion != CurrentSchemaVersion || string(cfg.unknown["future"]) != "42" {
		t.Fatal("configuration missing")
	}
	if _, err = s.records.Read(filepath.Join(dir, usageName)); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("damaged ledger was not set aside")
	}
}

func TestSQLiteDailyCopyRestoresOnlyThreadState(t *testing.T) {
	dir := t.TempDir()
	st := newDatabase(t, dir)
	path := filepath.Join(dir, "restore-sessions.json")
	extra := filepath.Join(dir, "utility-log.jsonl")
	ok(t, st.records.Write(extra, "", []byte("{}\n")))
	ok(t, os.WriteFile(path, []byte("{}"), 0600))
	if err := st.RestoreDaily(); err == nil {
		t.Fatal("accepted an empty request")
	}
	ok(t, os.WriteFile(path, []byte(`{"schema_version":4,"sessions":{"one":{"id":"one","agent":"a","session_name":"a-one"}}}`), 0600))
	ok(t, st.RestoreDaily())
	cfg, err := st.Load()
	ok(t, err)
	if cfg.Sessions["one"].ID != "one" {
		t.Fatal("daily restore lost thread")
	}
	if _, err = os.Stat(path); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("request still pending")
	}
	data, err := st.records.Read(extra)
	ok(t, err)
	if string(data) != "{}\n" {
		t.Fatal("lost history")
	}
}

func TestSQLiteRejectsUnsafeWritesAndKeepsBadRows(t *testing.T) {
	st := newDatabase(t, t.TempDir())
	ok(t, st.Update(func(c *Config) error {
		c.Sessions["a"] = SessionRecord{ID: "a", Agent: "test", Mode: ModeSafe}
		return nil
	}))
	err := st.UpdateSessions([]string{"a"}, func(c *Config, _ *Records) error {
		r := c.Sessions["a"]
		r.Workdir = "relative"
		c.Sessions["a"] = r
		return nil
	})
	if err == nil {
		t.Fatal("accepted unsafe thread")
	}
	other, err := connect(st.Path(), false)
	ok(t, err)
	_, err = other.Exec("INSERT INTO threads VALUES('b',?),('c',?)", []byte(`{"id":"b","workdir":"relative"}`), []byte("{"))
	ok(t, errors.Join(err, other.Close()))
	cfg, err := st.Load()
	ok(t, err)
	if len(cfg.Sessions) != 1 || cfg.Sessions["a"].ID != "a" {
		t.Fatal("lost good row")
	}
	var n int
	ok(t, st.records.db.QueryRow("SELECT count(*) FROM invalid_threads").Scan(&n))
	if n != 2 {
		t.Fatal("invalid rows were not kept", n)
	}
	ok(t, st.Update(func(c *Config) error { c.DefaultAgent = "test"; return nil }))
}

func TestSQLiteCheckpointRefusesBusyReader(t *testing.T) {
	dir := t.TempDir()
	st := newDatabase(t, dir)
	_, err := st.records.db.Exec("PRAGMA busy_timeout=10")
	ok(t, err)
	reader, err := connect(st.Path(), true)
	ok(t, err)
	defer func() { _ = reader.Close() }()
	tx, err := reader.Begin()
	ok(t, err)
	defer func() { _ = tx.Rollback() }()
	var n int
	ok(t, tx.QueryRow("SELECT count(*) FROM state").Scan(&n))
	ok(t, st.Update(func(c *Config) error { c.DefaultAgent = "after"; return nil }))
	if err = st.CloseForMove(); err == nil {
		t.Fatal("published database with outstanding WAL")
	}
	ok(t, tx.Rollback())
	ok(t, reader.Close())
	cfg, err := newDatabase(t, dir).Load()
	ok(t, err)
	if cfg.DefaultAgent != "after" {
		t.Fatal("lost uncheckpointed data")
	}
}

func TestSQLiteSnapshotKeepsUnknownRoutine(t *testing.T) {
	dir := t.TempDir()
	data := []byte(`{"schema_version":4,"sessions":{},"web_routines":{"r9":{"id":"r9","schedule":{"kind":"tag_pushed","pattern":"v*"}}}}`)
	ok(t, os.WriteFile(filepath.Join(dir, LegacyName), data, 0600))
	st := newDatabase(t, dir)
	ok(t, st.Update(func(c *Config) error { c.DefaultAgent = "other"; return nil }))
	snapshot, err := st.Snapshot()
	ok(t, err)
	if !bytes.Contains(snapshot, []byte(`"pattern":"v*"`)) {
		t.Fatalf("unknown schedule field lost: %s", snapshot)
	}
}

func TestSQLiteDeleteOwnsHistoryAndExportReleasesConnection(t *testing.T) {
	dir := t.TempDir()
	st := newDatabase(t, dir)
	ok(t, st.Update(func(c *Config) error {
		c.Sessions["a"] = SessionRecord{Agent: "test", ID: "a", Surface: SurfaceWeb, Mode: ModeSafe}
		return nil
	}))
	path := filepath.Join(dir, "web-attachments/a/turn-todos.jsonl")
	_, err := st.records.Append(path, []byte("{}\n"))
	ok(t, err)
	ok(t, st.records.Walk("web-attachments", func(_ string, _ []byte) error { _, err := st.Load(); return err }))
	_, err = st.records.db.Exec("CREATE TRIGGER fail_delete BEFORE DELETE ON records BEGIN SELECT RAISE(ABORT,'test failure'); END")
	ok(t, err)
	remove := func(c *Config) error { delete(c.Sessions, "a"); return nil }
	if err = st.Update(remove); err == nil {
		t.Fatal("accepted incomplete delete")
	}
	cfg, err := st.Load()
	ok(t, err)
	if len(cfg.Sessions) != 1 {
		t.Fatal("thread deleted independently of history")
	}
	_, err = st.records.db.Exec("DROP TRIGGER fail_delete")
	ok(t, err)
	ok(t, st.Update(remove))
	if _, err = st.records.Read(path); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("history retained after deletion", err)
	}
	_, err = st.records.Append(path, []byte("{}\n"))
	ok(t, err)
	ok(t, st.records.IsolateOrphans(nil))
	ok(t, st.records.Walk("web-attachments", func(_ string, _ []byte) error { return errors.New("exported orphan") }))
}

func TestSQLiteNewerLegacyStateAndDamagedDatabase(t *testing.T) {
	dir := t.TempDir()
	legacy := filepath.Join(dir, LegacyName)
	ok(t, os.WriteFile(legacy, []byte(`{"schema_version":999,"sessions":{}}`), 0600))
	st, err := Open(filepath.Join(dir, DatabaseName))
	ok(t, err)
	defer func() { _ = st.Close() }()
	cfg, err := st.Load()
	ok(t, err)
	if !cfg.ReadOnly || !errors.Is(st.Update(func(*Config) error { return nil }), ErrReadOnly) {
		t.Fatal("did not preserve read-only mode")
	}
	path := filepath.Join(dir, DatabaseName)
	ok(t, os.WriteFile(path, []byte("damaged"), 0600))
	if _, err = Open(path); err == nil {
		t.Fatal("opened damaged db")
	}
	data, err := os.ReadFile(path)
	ok(t, err)
	if string(data) != "damaged" {
		t.Fatal("replaced bad db")
	}
}

// Deleted text is gone from the files on disk, not only from the tables.
func TestSQLiteDeletedTextLeavesTheDisk(t *testing.T) {
	dir := t.TempDir()
	st := newDatabase(t, dir)
	const secret = "PRIVATE-MARKER"
	ok(t, st.Update(func(c *Config) error {
		c.Sessions["a"] = SessionRecord{Agent: "test", ID: "a", Surface: SurfaceWeb, Mode: ModeSafe, Prompt: strings.Repeat(secret, 1000)}
		return nil
	}))
	folder := filepath.Join(dir, "web-attachments/a")
	_, err := st.records.Append(filepath.Join(folder, "asides.jsonl"), []byte(strings.Repeat(secret, 1000)+"\n"))
	ok(t, err)
	ok(t, st.Update(func(c *Config) error { delete(c.Sessions, "a"); return nil }))
	ok(t, st.records.Delete(folder))
	for _, suffix := range []string{"", "-wal"} {
		data, err := os.ReadFile(st.Path() + suffix)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			t.Fatal(err)
		}
		if n := bytes.Count(data, []byte(secret)); n > 0 {
			t.Errorf("%s still holds the deleted text %d times", DatabaseName+suffix, n)
		}
	}
}

// A key file that does not open the push settings costs the subscriptions of
// the browsers, never the start of UAM or the settings themselves.
func TestSQLitePushSettingsOutliveABadKeyFile(t *testing.T) {
	dir := t.TempDir()
	push, key := filepath.Join(dir, pushName), filepath.Join(dir, customKeyFileName)
	ok(t, os.WriteFile(key, []byte("not a key"), 0o600))
	ok(t, os.WriteFile(push, []byte(`{"n":1}`), 0o600))
	st := newDatabase(t, dir)
	kept, err := filepath.Glob(filepath.Join(dir, "before-sqlite-*", pushName))
	ok(t, err)
	if len(kept) != 1 {
		t.Fatal("the original push settings are gone")
	}
	if _, err := st.records.Read(push); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal(err)
	}
	if err := st.records.Write(push, "", []byte(`{"n":2}`)); !errors.Is(err, ErrSealed) {
		t.Fatal("wrote without a key", err)
	}
	ok(t, os.Remove(key))
	ok(t, st.records.Write(push, "", []byte(`{"n":2}`)))
	first, err := os.ReadFile(key)
	ok(t, err)
	ok(t, os.Remove(key))
	if _, err := st.records.Read(push); !errors.Is(err, ErrSealed) {
		t.Fatal(err)
	}
	ok(t, st.records.Write(push, "", []byte(`{"n":3}`)))
	if data, err := st.records.Read(push); err != nil || string(data) != `{"n":3}` {
		t.Fatalf("%s, %v", data, err)
	}
	// The old value is apart, and opens with its own key.
	var sealed string
	ok(t, st.records.db.QueryRow("SELECT data FROM records WHERE path LIKE 'orphan/%/web-push.json'").Scan(&sealed))
	raw, err := hex.DecodeString(strings.TrimSpace(string(first)))
	ok(t, err)
	if plain, err := openKey(raw, sealed); err != nil || plain != `{"n":2}` {
		t.Fatalf("%s, %v", plain, err)
	}
}

func TestSQLiteOrphansReturnWithTheirThread(t *testing.T) {
	dir := t.TempDir()
	st := newDatabase(t, dir)
	path := filepath.Join(dir, "web-attachments/a/asides.jsonl")
	_, err := st.records.Append(path, []byte("one\ntwo\n"))
	ok(t, err)
	with := map[string]SessionRecord{"test:a": {ID: "a"}}
	for range 2 {
		ok(t, st.records.IsolateOrphans(nil))
		if _, err := st.records.Read(path); !errors.Is(err, fs.ErrNotExist) {
			t.Fatal("still live", err)
		}
		ok(t, st.records.IsolateOrphans(with))
		if data, err := st.records.Read(path); err != nil || string(data) != "one\ntwo\n" {
			t.Fatalf("%q, %v", data, err)
		}
	}
	// What the Thread wrote since stays.
	ok(t, st.records.IsolateOrphans(nil))
	ok(t, st.records.Write(path, "", []byte("new\n")))
	ok(t, st.records.IsolateOrphans(with))
	if data, err := st.records.Read(path); err != nil || string(data) != "new\n" {
		t.Fatalf("%q, %v", data, err)
	}
}

// On a full disk UAM opens its data, after a clean stop and after a kill, and
// saves again once there is space. The limit is for a process, so the test runs
// in one of its own.
func TestSQLiteOpensOnAFullDisk(t *testing.T) {
	path := os.Getenv("UAM_TEST_FULL_DISK")
	if path == "" {
		dir := t.TempDir()
		st := newDatabase(t, dir)
		ok(t, st.Update(func(c *Config) error { c.DefaultAgent = "kept"; return nil }))
		killed := filepath.Join(t.TempDir(), DatabaseName)
		for _, suffix := range []string{"", "-wal"} {
			data, err := os.ReadFile(st.Path() + suffix)
			ok(t, err)
			ok(t, os.WriteFile(killed+suffix, data, 0o600))
		}
		ok(t, st.Close())
		for _, path := range []string{st.Path(), killed} {
			cmd := exec.Command(os.Args[0], "-test.run=^TestSQLiteOpensOnAFullDisk$") // #nosec G204 -- this test binary.
			cmd.Env = append(os.Environ(), "UAM_TEST_FULL_DISK="+path)
			if out, err := cmd.CombinedOutput(); err != nil {
				t.Errorf("%v\n%s", err, out)
			}
		}
		return
	}
	signal.Ignore(syscall.SIGXFSZ)
	var limit syscall.Rlimit
	ok(t, syscall.Getrlimit(syscall.RLIMIT_FSIZE, &limit))
	ok(t, syscall.Setrlimit(syscall.RLIMIT_FSIZE, &syscall.Rlimit{Max: limit.Max}))
	st, err := Open(path)
	ok(t, err)
	defer func() { _ = st.Close() }()
	cfg, err := st.Load()
	ok(t, err)
	if cfg.DefaultAgent != "kept" {
		t.Fatalf("state = %q", cfg.DefaultAgent)
	}
	save := func() error { return st.Update(func(c *Config) error { c.DefaultAgent = "new"; return nil }) }
	if save() == nil {
		t.Fatal("saved without space")
	}
	ok(t, syscall.Setrlimit(syscall.RLIMIT_FSIZE, &limit))
	ok(t, save())
}

// A version from before uam.db must not start here: it finds no Threads and
// removes the files of all of them.
func TestSQLiteStopsOlderVersions(t *testing.T) {
	// The name of the folder is no pattern.
	parent := t.TempDir()
	dir, other := filepath.Join(parent, "u[m*"), filepath.Join(parent, "u[m2")
	ok(t, os.Mkdir(dir, 0o700))
	ok(t, os.Mkdir(other, 0o700))
	ok(t, os.WriteFile(filepath.Join(dir, LegacyName), []byte(`{"schema_version":4,"sessions":{}}`), 0o600))
	for _, d := range []string{dir, other} {
		ok(t, os.WriteFile(filepath.Join(d, importPrefix+"1.db"), []byte("from a killed import"), 0o600))
	}
	st := newDatabase(t, dir)
	if _, err := os.Stat(filepath.Join(dir, importPrefix+"1.db")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("left of a killed import:", err)
	}
	if _, err := os.Stat(filepath.Join(other, importPrefix+"1.db")); err != nil {
		t.Fatal("removed a file of another folder:", err)
	}
	old := &Store{path: filepath.Join(dir, LegacyName)}
	if _, err := old.Load(); err == nil {
		t.Fatal("an older version starts on a folder that uam.db took over")
	}
	ok(t, st.Close())
	ok(t, os.Remove(st.Path()))
	if _, err := Open(st.Path()); err == nil || !strings.Contains(err.Error(), "is missing") {
		t.Fatal("started empty after the database was lost:", err)
	}
}

func TestSQLiteStateOfANewerVersionIsReadOnly(t *testing.T) {
	dir := t.TempDir()
	st := newDatabase(t, dir)
	record := filepath.Join(dir, "web-attachments", "a", "turn-todos.jsonl")
	ok(t, st.records.Write(record, "", []byte("{}\n")))
	ok(t, st.Update(func(c *Config) error {
		c.SchemaVersion = CurrentSchemaVersion + 1
		c.Sessions["a"] = SessionRecord{ID: "a", Agent: "test", Mode: ModeSafe}
		return nil
	}))
	other, err := connect(st.Path(), false)
	ok(t, err)
	_, err = other.Exec("INSERT INTO threads VALUES('b','{\"id\":\"b\",\"workdir\":\"relative\"}')")
	ok(t, errors.Join(err, other.Close()))
	cfg, err := st.Load()
	ok(t, err)
	if !cfg.ReadOnly || cfg.Sessions["a"].ID != "a" {
		t.Fatalf("%+v", cfg)
	}
	change := func(*Config) error { return nil }
	if err := st.Update(change); !errors.Is(err, ErrReadOnly) {
		t.Fatal(err)
	}
	if err := st.UpdateSessions([]string{"a"}, func(c *Config, _ *Records) error { return change(c) }); !errors.Is(err, ErrReadOnly) {
		t.Fatal(err)
	}
	_, appended := st.records.Append(record, []byte("{}\n"))
	_, named := st.records.OrphanID(true)
	for i, err := range []error{appended, named, st.records.Write(record, "", nil), st.records.Delete(record),
		st.records.CopyTree(filepath.Dir(record), filepath.Join(dir, "web-attachments", "b"))} {
		if !errors.Is(err, ErrReadOnly) {
			t.Fatalf("change %d of the records = %v", i, err)
		}
	}
	var n int
	ok(t, st.records.db.QueryRow("SELECT (SELECT count(*) FROM threads)*10+(SELECT count(*) FROM records)").Scan(&n))
	if n != 21 {
		t.Fatal("a thread that this version cannot read was moved, or a record changed")
	}
}

// A restore can bring another key file. The push settings of this machine must
// then open with that one.
func TestSQLiteRestoreKeepsPushWithANewKeyFile(t *testing.T) {
	dir, staged := t.TempDir(), t.TempDir()
	here, there := newDatabase(t, dir), newDatabase(t, staged)
	ok(t, here.records.Write(filepath.Join(dir, pushName), "", []byte(`{"n":1}`)))
	_, err := there.loadKey(true)
	ok(t, err)
	ok(t, here.Close())
	ok(t, there.Close())
	ok(t, PreserveLocal(dir, staged))
	st := newDatabase(t, staged)
	if data, err := st.records.Read(filepath.Join(staged, pushName)); err != nil || string(data) != `{"n":1}` {
		t.Fatalf("%s, %v", data, err)
	}
}

// The threads kept in memory are always those of the database: after each kind
// of write, after one that failed, and after another program wrote.
func TestSQLiteKeptThreadsAreThoseOfTheDatabase(t *testing.T) {
	dir := t.TempDir()
	st := newDatabase(t, dir)
	same := func(step string) Config {
		t.Helper()
		kept, err := st.Load()
		ok(t, err)
		db, err := connect(st.Path(), true)
		ok(t, err)
		defer func() { _ = db.Close() }()
		read, err := (&Store{path: st.path, records: &Records{db: db, dir: dir}}).loadSQLite()
		ok(t, err)
		if !reflect.DeepEqual(kept.Sessions, read.Sessions) {
			t.Fatalf("%s: kept %+v, the database has %+v", step, kept.Sessions, read.Sessions)
		}
		return kept
	}
	add := func(id string) func(*Config) error {
		return func(c *Config) error {
			c.Sessions[id] = SessionRecord{ID: id, Agent: "test", Surface: SurfaceWeb, CreatedAt: time.Now(), Web: &WebState{Directories: []string{"/a"}}}
			return nil
		}
	}
	name := func(to string, end error) func(*Config, *Records) error {
		return func(c *Config, _ *Records) error {
			rec := c.Sessions["a"]
			rec.Name, rec.Web.Title = to, to
			c.Sessions["a"] = rec
			return end
		}
	}
	ok(t, st.Update(add("a")))
	ok(t, st.Update(add("b")))
	same("two saves")
	ok(t, st.UpdateSessions([]string{"a"}, name("one", nil)))
	if got := same("a save of one"); got.Sessions["a"].Name != "one" || len(got.Sessions) != 2 {
		t.Fatalf("%+v", got.Sessions)
	}
	ok(t, st.Update(func(c *Config) error { delete(c.Sessions, "b"); return nil }))
	same("a deletion")

	failed := errors.New("refused")
	if err := st.UpdateSessions([]string{"a"}, name("two", failed)); !errors.Is(err, failed) {
		t.Fatal(err)
	}
	same("a refused save")
	repair := atomicfile.FailWrites(st.Path(), syscall.EIO)
	for _, err := range []error{st.UpdateSessions([]string{"a"}, name("three", nil)), st.Update(add("c"))} {
		if !errors.Is(err, syscall.EIO) {
			t.Fatal(err)
		}
	}
	repair()
	same("a failed commit")
	got := same("a load from memory")
	got.Sessions["a"].Web.Directories[0] = "/changed by a reader"
	if got = same("a change of what a load gave"); got.Sessions["a"].Name != "one" {
		t.Fatalf("%+v", got.Sessions)
	}
	other, err := connect(st.Path(), false)
	ok(t, err)
	_, err = other.Exec(`UPDATE threads SET value=CAST(json_set(CAST(value AS TEXT),'$.name','other') AS BLOB)`)
	ok(t, errors.Join(err, other.Close()))
	if got = same("a write of another program"); got.Sessions["a"].Name != "other" {
		t.Fatalf("%+v", got.Sessions)
	}
}
