package store

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"modernc.org/sqlite"
)

const emptyState = `{"schema_version":4,"sessions":{}}`

// A config folder with something that is not UAM's data stops the start, and
// everything in it stays as it is.
func TestSQLiteStartRefusesWhatItCannotRead(t *testing.T) {
	const folder = "web-attachments/one"
	link := func(name, to string) func(string) error {
		return func(dir string) error { return os.Symlink(to, filepath.Join(dir, name)) }
	}
	for name, test := range map[string]struct {
		files map[string]string
		make  func(dir string) error
		root  bool // root can read it
	}{
		"the state is a link":             {make: link(LegacyName, "elsewhere")},
		"the database is empty":           {files: map[string]string{DatabaseName: ""}},
		"the database is a link":          {files: map[string]string{"other": emptyState}, make: link(DatabaseName, "other")},
		"a link in the uploads":           {files: map[string]string{LegacyName: emptyState, folder + "/todos.json": "{}"}, make: link(folder+"/more", "/")},
		"a record is a folder":            {files: map[string]string{LegacyName: emptyState, folder + "/todos.json/x": "{}"}},
		"a left copy that cannot go":      {files: map[string]string{LegacyName: emptyState, importPrefix + "1.db/x": ""}},
		"a state that cannot be read":     {files: map[string]string{LegacyName: emptyState}, make: func(dir string) error { return os.Chmod(filepath.Join(dir, LegacyName), 0) }, root: true},
		"a record that cannot be read":    {files: map[string]string{LegacyName: emptyState, "utility-log.jsonl": "{}"}, make: func(dir string) error { return os.Chmod(filepath.Join(dir, "utility-log.jsonl"), 0) }, root: true},
		"a disk that refuses the records": {files: map[string]string{LegacyName: emptyState, pushName: "{}"}, make: func(dir string) error { t.Cleanup(atomicfile.FailWrites(dir, syscall.EIO)); return nil }},
	} {
		t.Run(name, func(t *testing.T) {
			if test.root && os.Geteuid() == 0 {
				t.Skip("root reads every file")
			}
			dir := t.TempDir()
			writeFiles(t, dir, test.files)
			if test.make != nil {
				ok(t, test.make(dir))
			}
			if st, err := Open(filepath.Join(dir, DatabaseName)); err == nil {
				_ = st.Close()
				t.Fatal("started")
			}
			for name, want := range test.files {
				_ = os.Chmod(filepath.Join(dir, name), 0o600)
				if data, err := os.ReadFile(filepath.Join(dir, name)); err != nil || string(data) != want {
					t.Errorf("%s = %q, %v", name, data, err)
				}
			}
			if _, err := os.Stat(filepath.Join(dir, DatabaseName)); err == nil && test.files[DatabaseName] == "" && !strings.Contains(name, "database") {
				t.Error("left a database")
			}
		})
	}
}

// olderVersionsAreSafe checks what a version from before uam.db finds, however
// a start ended: the state file as it was, or a folder that stops it. With
// neither it starts with no Threads and removes the files of all of them.
func olderVersionsAreSafe(t *testing.T, dir, state string) {
	t.Helper()
	path := filepath.Join(dir, LegacyName)
	info, err := os.Lstat(path)
	ok(t, err)
	if info.IsDir() {
		return
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != state {
		t.Errorf("an older version reads %q, %v", data, err)
	}
}

// moveStateFile makes the first move of the import in dir, as a start that ended then did.
func moveStateFile(t *testing.T, dir, to string) {
	t.Helper()
	ok(t, os.MkdirAll(filepath.Join(dir, to), 0o700))
	ok(t, os.Rename(filepath.Join(dir, LegacyName), filepath.Join(dir, to, LegacyName)))
	ok(t, os.Mkdir(filepath.Join(dir, LegacyName), 0o700))
}

// importOnly leaves dir as a start that ended before its first move does, and
// returns the folder for the old files.
func importOnly(t *testing.T, dir string) string {
	t.Helper()
	st := &Store{path: filepath.Join(dir, DatabaseName)}
	ok(t, st.initialize(&Store{path: filepath.Join(dir, LegacyName)}))
	db, err := connect(st.path, false)
	ok(t, err)
	var to string
	ok(t, db.QueryRow("SELECT destination FROM migration WHERE path=?", LegacyName).Scan(&to))
	ok(t, db.Close())
	return filepath.Dir(to)
}

// The move of the old files stops at anything it does not expect, takes no
// file, and goes on when that is gone.
func TestSQLiteMoveStopsAndGoesOn(t *testing.T) {
	const todos = "web-attachments/one/todos.json"
	old := map[string]string{LegacyName: emptyState, todos: "{}"}
	for name, test := range map[string]func(t *testing.T, dir, to string) (repair func()){
		"a file changed after the first move": func(t *testing.T, dir, to string) func() {
			moveStateFile(t, dir, to)
			writeFiles(t, dir, map[string]string{todos: "new"})
			return func() { writeFiles(t, dir, map[string]string{todos: old[todos]}) }
		},
		"a file is gone after the first move": func(t *testing.T, dir, to string) func() {
			moveStateFile(t, dir, to)
			ok(t, os.Remove(filepath.Join(dir, todos)))
			return func() { writeFiles(t, dir, map[string]string{todos: old[todos]}) }
		},
		// What an older version leaves after a start of an early beta that stopped.
		"the state file is there again": func(t *testing.T, dir, to string) func() {
			moveStateFile(t, dir, to)
			ok(t, os.Remove(filepath.Join(dir, LegacyName)))
			writeFiles(t, dir, map[string]string{LegacyName: emptyState})
			return func() { ok(t, os.Remove(filepath.Join(dir, LegacyName))) }
		},
		"the new place has a file": func(t *testing.T, dir, to string) func() {
			writeFiles(t, dir, map[string]string{to + "/" + todos: "mine"})
			return func() { ok(t, os.Remove(filepath.Join(dir, to, todos))) }
		},
		"the new folder is a file": func(t *testing.T, dir, to string) func() {
			writeFiles(t, dir, map[string]string{to: "mine"})
			return func() { ok(t, os.Remove(filepath.Join(dir, to))) }
		},
		"the old folder is locked": func(t *testing.T, dir, _ string) func() {
			if os.Geteuid() == 0 {
				t.Skip("root moves every file")
			}
			ok(t, os.Chmod(filepath.Join(dir, "web-attachments/one"), 0o500))
			return func() { ok(t, os.Chmod(filepath.Join(dir, "web-attachments/one"), 0o700)) }
		},
		"no sync of the parents": func(_ *testing.T, dir, to string) func() {
			return atomicfile.FailWrites(filepath.Join(dir, to), syscall.EIO)
		},
		"no sync of the new folder": func(_ *testing.T, dir, to string) func() {
			return atomicfile.FailWrites(filepath.Join(dir, to, "web-attachments/one"), syscall.EIO)
		},
		"no sync of the old folder": func(_ *testing.T, dir, _ string) func() {
			return atomicfile.FailWrites(filepath.Join(dir, "web-attachments/one"), syscall.EIO)
		},
		"another name in the list": func(t *testing.T, dir, to string) func() {
			set := func(from, name string) {
				db, err := connect(filepath.Join(dir, DatabaseName), false)
				ok(t, err)
				_, err = db.Exec("UPDATE migration SET path=?,destination=? WHERE path=?", name, to+"/"+name, from)
				ok(t, errors.Join(err, db.Close()))
			}
			set(todos, "../"+todos)
			return func() { set("../"+todos, todos) }
		},
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			writeFiles(t, dir, old)
			to := importOnly(t, dir)
			repair := test(t, dir, to)
			if st, err := Open(filepath.Join(dir, DatabaseName)); err == nil {
				_ = st.Close()
				t.Error("moved")
			}
			olderVersionsAreSafe(t, dir, emptyState)
			repair()
			ok(t, newDatabase(t, dir).records.db.QueryRow("SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM migration)").Scan(new(int)))
			for name, want := range old {
				if data, err := os.ReadFile(filepath.Join(dir, to, name)); err != nil || string(data) != want {
					t.Errorf("%s = %q, %v", name, data, err)
				}
			}
		})
	}
}

// Without space for the index file, the database opens with its index in
// memory. No fault at that point costs data.
func TestSQLiteStartWithoutAnIndexFile(t *testing.T) {
	useFaults(t)
	dir := t.TempDir()
	st := newDatabase(t, dir)
	_, err := st.records.db.Exec("PRAGMA max_page_count=1")
	ok(t, err)
	full := st.Update(func(c *Config) error { c.DefaultAgent = strings.Repeat("x", 1<<20); return nil })
	var e *sqlite.Error
	if !errors.As(full, &e) || !errors.Is(full, syscall.ENOSPC) {
		t.Fatalf("a full disk gives %v", full)
	}
	_, err = st.records.db.Exec("PRAGMA max_page_count=1000000")
	ok(t, err)
	ok(t, st.Update(func(c *Config) error { c.DefaultAgent = "kept"; return nil }))
	ok(t, st.Close())
	started := 0
	faults.err = e
	t.Cleanup(func() { faults.err = nil })
	eachFault(t, func(t *testing.T, at int, garble bool) bool {
		arm(at, garble)
		st, err := Open(filepath.Join(dir, DatabaseName))
		failed := disarm()
		if err == nil && failed {
			started++
		}
		if err == nil {
			ok(t, st.Close())
		}
		st = newDatabase(t, dir)
		cfg, err := st.Load()
		ok(t, errors.Join(err, st.Close()))
		if cfg.DefaultAgent != "kept" {
			t.Errorf("call %d: lost the state", at)
		}
		return failed
	})
	if started == 0 {
		t.Error("never started without the index file")
	}
}

func TestSQLiteRefusesPathsAndValuesThatAreNotItsOwn(t *testing.T) {
	dir := t.TempDir()
	st := newDatabase(t, dir)
	r, inside, outside := st.records, filepath.Join(dir, "web-attachments/one"), filepath.Join(dir, "../one")
	_, read := r.Read(outside)
	_, opened := r.Open(outside)
	_, appended := r.Append(outside, []byte("{}\n"))
	for i, err := range []error{read, opened, appended, r.Write(outside, "", nil), r.Write(dir, "", nil), r.Delete(outside), r.CopyTree(outside, inside), r.CopyTree(inside, outside)} {
		if err == nil || !strings.Contains(err.Error(), "invalid record path") {
			t.Errorf("path %d: %v", i, err)
		}
	}
	usage := filepath.Join(dir, usageName)
	ok(t, r.Write(usage, "", []byte(`{"days":{"d":{}}}`)))
	for _, data := range []string{"", "{", "null", "[]", `{"days":[]}`} {
		if r.Write(usage, "", []byte(data)) == nil {
			t.Errorf("saved the totals %q", data)
		}
	}
	if data, err := r.Read(usage); err != nil || string(data) != `{"days":{"d":{}}}` {
		t.Errorf("totals = %s, %v", data, err)
	}
	// An empty record is there. One that was never written is not.
	ok(t, r.Write(filepath.Join(inside, "todos.json"), "", nil))
	if data, err := r.Read(filepath.Join(inside, "todos.json")); err != nil || len(data) != 0 {
		t.Errorf("%q, %v", data, err)
	}
	if _, err := r.Read(filepath.Join(inside, "surfaces.json")); !errors.Is(err, fs.ErrNotExist) {
		t.Error(err)
	}
	stop := errors.New("stop")
	if err := r.Walk("web-attachments", func(string, []byte) error { return stop }); !errors.Is(err, stop) {
		t.Error(err)
	}
	for _, name := range []string{"notes.txt", "web-attachments/one/notes.txt", "web-attachments/one/a/b/c/d/artifact.json"} {
		if metadata(name) {
			t.Errorf("%s is content", name)
		}
	}
	// A store of files has no records.
	var none *Records
	ok(t, errors.Join(none.Delete(inside), none.Walk("web-attachments", nil), none.IsolateOrphans(nil), (&Store{}).Close(), (&Store{}).RestoreDaily()))
	if (&Store{}).CloseForMove() == nil {
		t.Error("published a store without a database")
	}
}

// A saved secret stays as it is when its key file cannot be used, and nothing
// is written in clear in its place.
func TestSQLiteSavesNoSecretWithoutItsKey(t *testing.T) {
	dir := t.TempDir()
	st := newDatabase(t, dir)
	push := filepath.Join(dir, pushName)
	ok(t, st.records.Write(push, "", []byte("{}")))
	before := rowsOf(t, st.records)
	key := filepath.Join(dir, customKeyFileName)
	saved, err := os.ReadFile(key)
	ok(t, err)
	ok(t, os.WriteFile(key, []byte("no key"), 0o600))
	for name, change := range map[string]func(*WebSettings){
		"model":    func(w *WebSettings) { w.CustomModels = []WebCustomModel{testCustomModel()} },
		"gitlab":   func(w *WebSettings) { w.GitLabHosts = []WebGitLabHost{testGitLabHost()} },
		"alerts":   func(w *WebSettings) { w.Alerts = WebAlerts{URL: "https://alerts.example/secret"} },
		"computer": func(w *WebSettings) { w.Computer = WebComputer{Key: "secret"} },
	} {
		if st.Update(func(c *Config) error { change(&c.WebSettings); return nil }) == nil {
			t.Errorf("%s: saved without the key", name)
		}
	}
	if err := st.records.Write(push, "", []byte("{}")); !errors.Is(err, ErrSealed) {
		t.Error(err)
	}
	if _, err := st.records.Read(push); !errors.Is(err, ErrSealed) {
		t.Error(err)
	}
	if after := rowsOf(t, st.records); !reflect.DeepEqual(after, before) {
		t.Errorf("rows %v, want %v", after, before)
	}
	// A restore brought a key file that is damaged: the restart stops there.
	staged := t.TempDir()
	other := newDatabase(t, staged)
	ok(t, other.CloseForMove())
	ok(t, os.WriteFile(filepath.Join(staged, customKeyFileName), []byte("no key"), 0o600))
	if PreserveLocal(dir, staged) == nil {
		t.Error("took over the push settings without a key")
	}
	ok(t, os.WriteFile(key, saved, 0o600))
	if data, err := st.records.Read(push); err != nil || string(data) != "{}" {
		t.Errorf("%q, %v", data, err)
	}
}

// Damaged rows never pass for data that is not there.
func TestSQLiteReportsDamagedRows(t *testing.T) {
	for name, test := range map[string]struct{ damage, repair string }{
		"settings that are no JSON":   {"UPDATE state SET value='{' WHERE kind='config'", ""},
		"no settings":                 {"DELETE FROM state WHERE kind='config'", ""},
		"settings of an older schema": {`UPDATE state SET value='{"schema_version":1}' WHERE kind='config'`, ""},
		"a project that is no JSON":   {"INSERT INTO state VALUES('web_projects','p','{')", "DELETE FROM state WHERE name='p'"},
	} {
		t.Run(name, func(t *testing.T) {
			st := newDatabase(t, t.TempDir())
			ok(t, st.Update(func(c *Config) error {
				c.WebProjects = map[string]WebProject{"q": {ID: "q", Name: "Q", Dir: "/q"}}
				c.Sessions["a:one"] = SessionRecord{ID: "one", Agent: "a", SessionName: "a-one", Mode: ModeSafe}
				return nil
			}))
			var settings []byte
			ok(t, st.records.db.QueryRow("SELECT value FROM state WHERE kind='config'").Scan(&settings))
			_, err := st.records.db.Exec(test.damage)
			ok(t, err)
			before := rowsOf(t, st.records)
			nothing := func(*Config) error { return nil }
			_, load := st.Load()
			for i, err := range []error{load, st.Update(nothing), st.UpdateSessions(nil, func(c *Config, _ *Records) error { return nothing(c) })} {
				if err == nil {
					t.Errorf("read %d hides the damage", i)
				}
			}
			if after := rowsOf(t, st.records); !reflect.DeepEqual(after, before) {
				t.Errorf("rows %v, want %v", after, before)
			}
			if test.repair != "" {
				_, err = st.records.db.Exec(test.repair)
			} else {
				_, err = st.records.db.Exec("INSERT OR REPLACE INTO state VALUES('config','',?)", settings)
			}
			ok(t, err)
			if cfg, err := st.Load(); err != nil || cfg.Sessions["a:one"].ID != "one" || cfg.WebProjects["q"].Name != "Q" {
				t.Errorf("%+v, %v", cfg, err)
			}
		})
	}
	st := newDatabase(t, t.TempDir())
	_, err := st.records.db.Exec(`INSERT INTO threads VALUES('a','{'),('b','{"id":"b","workdir":"relative"}')`)
	ok(t, err)
	for _, key := range []string{"a", "b"} {
		called := false
		if err := st.UpdateSessions([]string{key}, func(*Config, *Records) error { called = true; return nil }); err == nil || called {
			t.Errorf("changed the damaged thread %s: %v", key, err)
		}
	}
}

func TestSQLiteDailyCopyIsCheckedFirst(t *testing.T) {
	dir := t.TempDir()
	st := newDatabase(t, dir)
	ok(t, st.Update(func(c *Config) error { c.DefaultAgent = "now"; return nil }))
	before, request := rowsOf(t, st.records), filepath.Join(dir, "restore-sessions.json")
	refused := func(name string) {
		t.Helper()
		if st.RestoreDaily() == nil {
			t.Error("restored", name)
		}
		if after := rowsOf(t, st.records); !reflect.DeepEqual(after, before) {
			t.Errorf("%s: rows %v, want %v", name, after, before)
		}
	}
	ok(t, os.Symlink("elsewhere", request))
	refused("a link")
	ok(t, os.Remove(request))
	ok(t, os.WriteFile(request, []byte(`{"schema_version":4,"sessions":{"b":{"id":"b","workdir":"relative"}}}`), 0o600))
	refused("an invalid thread")
	ok(t, os.WriteFile(request, []byte(emptyState), 0o600))
	repair := atomicfile.FailWrites(dir, syscall.ENOSPC)
	refused("without space for the state of now")
	repair()
	if os.Geteuid() != 0 {
		ok(t, os.Chmod(request, 0))
		refused("a file that cannot be read")
		ok(t, os.Chmod(request, 0o600))
	}
	ok(t, st.RestoreDaily())
}

// Another program that only has the database open does not stop its move.
func TestSQLiteMovesWithAnIdleReader(t *testing.T) {
	st := newDatabase(t, t.TempDir())
	ok(t, st.Update(func(c *Config) error { c.DefaultAgent = "kept"; return nil }))
	reader, err := connect(st.Path(), true)
	ok(t, err)
	defer func() { _ = reader.Close() }()
	ok(t, reader.QueryRow("SELECT count(*) FROM state").Scan(new(int)))
	ok(t, st.CloseForMove())
	if info, err := os.Stat(st.Path() + "-wal"); err != nil || info.Size() != 0 {
		t.Errorf("write-ahead log = %v, %v", info, err)
	}
}
