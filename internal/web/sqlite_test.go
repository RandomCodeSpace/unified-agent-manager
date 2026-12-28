package web

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestSQLiteBackupRestore(t *testing.T) {
	src := backupEnvironment(t, true, withSecrets, store.DatabaseName)
	src.addThreads(t)
	m := src.m
	u, err := m.Upload(src.threadA, "report.txt", []byte("report contents"))
	noErr(t, err)
	dir := m.taskUploadDir(src.threadA)
	if m.readUploads(dir)[u.ID] == nil {
		t.Fatal("upload missing")
	}
	if _, err := os.Stat(filepath.Join(dir, u.ID+".json")); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("wrote upload metadata outside SQLite")
	}
	_, err = m.appendPrivate(m.uploadRoot(), dir, filepath.Join(dir, asidesFile), []byte("{}\n"))
	noErr(t, err)
	// An old file under the name of a record does not stop a backup.
	noErr(t, os.WriteFile(filepath.Join(dir, asidesFile), []byte("old\n"), 0o600))
	noErr(t, m.writePrivateJSON(m.uploadRoot(), filepath.Join(dir, "charts", "one.json"), map[string]int{"a": 1}))
	_, err = m.push.publicKey()
	noErr(t, err)
	noErr(t, m.flush())
	m.copyStateDaily()
	paths, err := filepath.Glob(filepath.Join(src.config, backup.DirName, backup.DailyDirName, "*.json"))
	noErr(t, err)
	if len(paths) != 1 {
		t.Fatalf("daily copies: %v", paths)
	}
	data, err := os.ReadFile(paths[0])
	noErr(t, err)
	if !json.Valid(data) || bytes.Contains(data, []byte(testModelKey)) {
		t.Fatal("daily copy includes plaintext or invalid state")
	}
	_, data = src.export(t, `{"passphrase":"`+testPassphrase+`"}`)
	archive, err := backup.Read(context.Background(), bytes.NewReader(data), nil, nil)
	noErr(t, err)
	names := entryNames(archive)
	prefix := "uam/web-attachments/" + src.threadA + "/"
	for _, name := range []string{"uam/sessions.json", "uam/" + usageJSONName, prefix + u.ID, prefix + u.ID + ".json", prefix + asidesFile, prefix + "charts/one.json"} {
		if !slices.Contains(names, name) {
			t.Errorf("missing %s from %v", name, names)
		}
	}
	for _, name := range names {
		if strings.Contains(name, "uam.db") || strings.Contains(name, pushFileName) || strings.Contains(name, "before-sqlite-") {
			t.Fatal(name)
		}
	}
	dst := backupEnvironment(t, true, nil, store.DatabaseName)
	key, err := dst.m.push.publicKey()
	noErr(t, err)
	id := dst.upload(t, data)
	remap := map[string]string{}
	for _, p := range archive.Manifest.Projects {
		remap[p.ID] = p.Dir
	}
	request, err := json.Marshal(map[string]any{"remap": remap, "passphrase": testPassphrase})
	noErr(t, err)
	dst.ts.want(t, http.StatusAccepted, http.MethodPost, "/api/backups/"+id+"/restore", string(request), dst.auth)
	dst.waitPhase(t, backupRestart)
	// Writes before the actual restart must be kept too.
	local := filepath.Join(dst.config, utilityLogFile)
	noErr(t, dst.m.Shutdown(context.Background()))
	noErr(t, dst.m.store.Records().Write(local, "", []byte("local\n")))
	noErr(t, dst.m.store.Close())
	applied, err := backup.ApplyStaged(dst.config, dst.copilot)
	noErr(t, err)
	if !applied {
		t.Fatal("no restore")
	}
	st, err := store.Open(filepath.Join(dst.config, store.DatabaseName))
	noErr(t, err)
	defer func() { _ = st.Close() }()
	cfg, err := st.Load()
	noErr(t, err)
	if len(cfg.Sessions) != 2 || len(cfg.WebSettings.CustomModels) != 2 || cfg.WebSettings.CustomModels[0].APIKey != testModelKey {
		t.Fatal("lost sessions or model credentials")
	}
	localData, err := st.Records().Read(local)
	noErr(t, err)
	if string(localData) != "local\n" {
		t.Fatal("local history was replaced")
	}
	p := pushStore{path: filepath.Join(dst.config, pushFileName), records: st.Records()}
	got, err := p.publicKey()
	noErr(t, err)
	if got != key {
		t.Fatal("local push key lost")
	}
	next := &Manager{store: st}
	dir = next.taskUploadDir(src.threadA)
	if next.readUploads(dir)[u.ID] == nil {
		t.Fatal("restored upload missing")
	}
	body, err := os.ReadFile(filepath.Join(dir, u.ID))
	noErr(t, err)
	if string(body) != "report contents" {
		t.Fatal("changed upload contents")
	}
	for _, name := range []string{asidesFile, "charts/one.json", u.ID + ".json"} {
		path := filepath.Join(dir, name)
		if _, err = os.Stat(path); !errors.Is(err, fs.ErrNotExist) {
			t.Fatal("loose metadata", name)
		}
		if _, err = st.Records().Read(path); err != nil {
			t.Fatal(err)
		}
	}
	next.removeUploads(dir)
	if _, err = st.Records().Read(filepath.Join(dir, asidesFile)); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("orphaned history", err)
	}
}

func TestSQLiteTurnHistoryAndArtifacts(t *testing.T) {
	e := backupEnvironment(t, false, nil, store.DatabaseName)
	m := e.m
	sum, conv := createSession(t, m, e.prov)
	dir := m.taskUploadDir(sum.ID)
	// History is independent of both the state of an upload folder and the
	// presence of attachments. Even a blocked folder must not block flush.
	noErr(t, os.MkdirAll(m.uploadRoot(), 0700))
	noErr(t, os.WriteFile(dir, []byte("blocked"), 0600))
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.Emit(todosEvent(true, agentapi.Todo{ID: "a", Title: "Page", Status: agentapi.TodoDone, ChangedAt: time.Unix(10, 0)}))
	conv.EmitTurn(agentapi.TurnCompleted, "")
	noErr(t, m.flush())
	timing := lastTiming(t, m, sum.ID)
	rec, err := m.TurnTodos(sum.ID, timing.ID)
	noErr(t, err)
	if snapshotIDs(rec) != "a" {
		t.Fatalf("missing turn: %+v", rec)
	}
	noErr(t, os.Remove(dir))
	branch, _ := createSession(t, m, e.prov)
	from, _ := m.lookup(sum.ID)
	to, _ := m.lookup(branch.ID)
	m.copyUploads(from, to)
	data, err := m.store.Records().Read(filepath.Join(m.taskUploadDir(branch.ID), turnTodosFile))
	noErr(t, err)
	if !bytes.Contains(data, []byte(timing.ID)) {
		t.Fatal("history missing on branch")
	}
	artifact := filepath.Join(m.artifactRoot(sum.ID), "0123456789abcdef", "v1", "report.html")
	writeBackupFile(t, artifact, "unindexed")
	m.reconcileArtifacts(m.artifactRoot(sum.ID))
	if _, err := os.Stat(artifact); err != nil {
		t.Fatal("removed unindexed artifact")
	}
	task, p, work := chartTask(t, m, e.prov, "")
	writeTree(t, work, map[string]string{"page.html": "hello"})
	if got := publishCall(t, p, "publish", `{"path":"page.html","title":"Test"}`); got.Failed {
		t.Fatal(got.Text)
	}
	list, err := m.Artifacts(task.ID)
	noErr(t, err)
	if len(list) != 1 {
		t.Fatal("missing published artifact")
	}
	noErr(t, m.DeleteArtifact(task.ID, list[0].ID, 0))
	if _, err = m.store.Records().Read(filepath.Join(m.artifactRoot(task.ID), list[0].ID, artifactMetaFile)); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("metadata remains", err)
	}
}

// The utility log is written while the store waits for the lock of the Manager
// and the Manager asks for the state of the log.
func TestSQLiteUtilityLogNeverBlocksTheManager(t *testing.T) {
	m, _, st := newTestManager(t)
	inUpdate, done := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(done)
		m.mu.Lock()
		var wg sync.WaitGroup
		wg.Go(func() {
			_ = st.Update(func(*store.Config) error { close(inUpdate); m.isClosed(); return nil })
		})
		<-inUpdate
		wg.Go(func() { m.utility.add(UtilityCall{At: time.Now(), Purpose: purposeTitle, Outcome: utilityOK}) })
		time.Sleep(50 * time.Millisecond) // the write now waits for the store
		m.utility.blocked(time.Now(), purposeTitle, 10, false)
		m.mu.Unlock()
		wg.Wait()
	}()
	select {
	case <-done:
	case <-time.After(10 * time.Second):
		t.Fatal("the store, the manager and the utility log wait for each other")
	}
}

// A daily copy without a Thread, and then one with it, gives its uploads back.
func TestSQLiteThreadReturnsWithItsUploads(t *testing.T) {
	m, prov, st := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	s, err := m.lookup(sum.ID)
	noErr(t, err)
	u := &upload{ID: mustUUID(t), Name: "a.txt", MIME: mimeText, Size: 1, CreatedAt: time.Now()}
	noErr(t, m.storeUpload(s, u, []byte("a")))
	with, err := st.Snapshot()
	noErr(t, err)
	noErr(t, m.Shutdown(context.Background()))
	restart := func(copied []byte) *Manager {
		t.Helper()
		writeFile(t, filepath.Join(filepath.Dir(st.Path()), "restore-sessions.json"), string(copied))
		noErr(t, st.RestoreDaily())
		return startManager(t, st, prov)
	}
	// Files from before a restored backup belong to another database.
	earlier := filepath.Join(m.configDir(), "orphan-uploads", "earlier", sum.ID)
	noErr(t, os.MkdirAll(earlier, 0o700))
	writeFile(t, filepath.Join(earlier, "stale"), "")
	without := restart([]byte(`{"schema_version":4,"sessions":{}}`))
	file := filepath.Join(without.taskUploadDir(sum.ID), u.ID)
	if _, err := os.Stat(file); !errors.Is(err, fs.ErrNotExist) {
		t.Fatal("the uploads of a missing thread are still live", err)
	}
	noErr(t, without.Shutdown(context.Background()))
	back := restart(with)
	s, err = back.lookup(sum.ID)
	noErr(t, err)
	if s.uploads[u.ID] == nil {
		t.Fatal("the record of the upload did not return")
	}
	if data, err := os.ReadFile(file); err != nil || string(data) != "a" {
		t.Fatalf("%q, %v", data, err)
	}
	if _, err := os.Stat(filepath.Join(earlier, "stale")); err != nil {
		t.Fatal("files of another database moved", err)
	}
}

// An older UAM on the state of a newer one: a start, an expired upload and a
// stop change nothing in the database and remove no file.
func TestSQLiteNewerStateStaysAsItIs(t *testing.T) {
	m, prov, st := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	other, _ := createSession(t, m, prov)
	mustUpload(t, m, sum.ID, "unused.txt", []byte("a"))
	dir := m.taskUploadDir(sum.ID)
	orphans, err := m.orphanUploadRoot(true)
	noErr(t, err)
	for _, d := range []string{filepath.Join(dir, artifactsDir, "0123456789abcdef", "future"), filepath.Join(orphans, other.ID)} {
		noErr(t, os.MkdirAll(d, 0o700))
		writeFile(t, filepath.Join(d, "file"), "x")
	}
	noErr(t, m.Shutdown(context.Background()))
	for path, text := range map[string]string{
		filepath.Join(dir, artifactsDir, "0123456789abcdef", artifactMetaFile): `{"id":"0123456789abcdef","versions":[{"version":1}]}`,
		m.tokenLedgerPath():                          `{"version":3,"since":"2026-12-01T00:00:00Z","days":{}}`,
		filepath.Join(m.configDir(), utilityLogFile): `{"id":1,"at":"2020-01-01T00:00:00Z","purpose":"title","outcome":"ok"}` + "\n",
	} {
		noErr(t, st.Records().Write(path, "", []byte(text)))
	}
	db, err := sql.Open("sqlite", st.Path())
	noErr(t, err)
	t.Cleanup(func() { _ = db.Close() })
	_, err = db.Exec("UPDATE state SET value=CAST(json_set(CAST(value AS TEXT),'$.schema_version',99) AS BLOB) WHERE kind='config'")
	noErr(t, err)
	rows := func() (out []string) {
		t.Helper()
		for _, q := range []string{"SELECT kind||name||hex(value) FROM state ORDER BY 1", "SELECT name||hex(value) FROM threads ORDER BY 1", "SELECT path||seq||hex(data) FROM records ORDER BY 1"} {
			got, err := db.Query(q)
			noErr(t, err)
			for got.Next() {
				var s string
				noErr(t, got.Scan(&s))
				out = append(out, s)
			}
			noErr(t, errors.Join(got.Err(), got.Close()))
		}
		return out
	}
	files := func() (out []string) {
		t.Helper()
		for _, root := range []string{m.uploadRoot(), filepath.Dir(orphans)} {
			noErr(t, filepath.WalkDir(root, func(path string, _ fs.DirEntry, err error) error {
				out = append(out, path)
				return err
			}))
		}
		return out
	}
	hadRows, hadFiles := rows(), files()

	older := NewManager(st, []agentapi.Provider{prov})
	older.now = func() time.Time { return time.Now().Add(uploadExpiry + time.Hour) }
	noErr(t, older.Start(context.Background()))
	_ = older.Shutdown(context.Background()) // it says that it could not save
	if got := rows(); !slices.Equal(got, hadRows) {
		t.Errorf("the database changed:\n%.300q\n%.300q", got, hadRows)
	}
	if got := files(); !slices.Equal(got, hadFiles) {
		t.Errorf("the files changed:\n%q\n%q", got, hadFiles)
	}
}
