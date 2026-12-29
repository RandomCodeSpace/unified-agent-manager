package web

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	uamlog "github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// The histories of the turns are saved the same way in the database and in
// files: a save that fails keeps them queued, the next one writes them once, a
// long history keeps its newest lines, and a deleted Thread keeps none.
func TestTurnHistoriesInEachStore(t *testing.T) {
	for name, open := range map[string]func(*testing.T) *store.Store{"database": openTestStore, "files": openFileStore} {
		t.Run(name, func(t *testing.T) {
			prov := agenttest.NewProvider("fake", allCaps)
			st := open(t)
			m := startManager(t, st, prov)
			sum, _ := createSession(t, m, prov)
			s, err := m.lookup(sum.ID)
			noErr(t, err)
			dir, files := m.taskUploadDir(sum.ID), []string{turnTodosFile, turnChangesFile, planReviewsFile}
			kept := func(n int) keptRecords {
				id := fmt.Sprintf("turn-%d", n)
				return keptRecords{
					todos:   []keptTodos{{s: s, records: []TurnTodos{{TimingID: id}}, timings: []TurnTiming{{ID: id}}}},
					changes: []keptTurnChanges{{s: s, records: []TurnChanges{{TimingID: id}}, timings: []TurnTiming{{ID: id}}}},
					plans:   []keptPlanReviews{{s: s, records: []planReviewRecord{{ID: id, Plan: &agentapi.PlanReview{RequestID: id, Summary: "plan"}}}}},
				}
			}
			save := func(k keptRecords) {
				m.mu.Lock()
				s.turn.timings = append(s.turn.timings, k.todos[0].timings...)
				s.todos.unsaved = append(s.todos.unsaved, k.todos[0].records...)
				s.turn.unsavedChanges = append(s.turn.unsavedChanges, k.changes[0].records...)
				s.plan.unsaved = append(s.plan.unsaved, k.plans[0].records...)
				m.dirty[s.id] = struct{}{}
				m.mu.Unlock()
				_ = m.flush()
			}
			queued := func() string {
				m.mu.Lock()
				defer m.mu.Unlock()
				return fmt.Sprint(len(s.todos.unsaved), len(s.turn.unsavedChanges), len(s.plan.unsaved))
			}
			noErr(t, m.flush())

			var repair func()
			if st.Records() != nil {
				repair = breakStore(t, st)
			} else {
				for _, file := range files {
					noErr(t, os.MkdirAll(filepath.Join(dir, file), 0o700))
				}
				repair = func() {
					for _, file := range files {
						noErr(t, os.Remove(filepath.Join(dir, file)))
					}
				}
			}
			save(kept(1))
			if got := queued(); got != "1 1 1" {
				t.Fatalf("queued after a failed save = %s", got)
			}
			if _, found := m.keptPlanReview(s, "turn-1"); !found {
				t.Fatal("the plan of a failed save cannot be read")
			}
			repair()
			m.mu.Lock()
			m.dirty[s.id] = struct{}{}
			m.mu.Unlock()
			noErr(t, m.flush())
			if got := queued(); got != "0 0 0" {
				t.Fatalf("queued after the repair = %s", got)
			}
			for _, file := range files {
				if data := savedRecord(t, m, filepath.Join(dir, file)); strings.Count(data, "\n") != 1 || !strings.Contains(data, "turn-1") {
					t.Fatalf("%s = %q", file, data)
				}
			}

			line := `{"id":"old","timing_id":"old","pad":"` + strings.Repeat("x", 1<<20) + "\"}\n"
			for _, file := range files {
				noErr(t, st.Records().Write(filepath.Join(dir, file), "", []byte(strings.Repeat(line, 9))))
			}
			save(kept(2))
			for _, file := range files {
				if data := savedRecord(t, m, filepath.Join(dir, file)); len(data) > 4<<20 || !strings.HasSuffix(data, "}\n") || !strings.Contains(data[strings.LastIndexByte(data[:len(data)-1], '\n')+1:], "turn-2") {
					t.Fatalf("%s has %d bytes", file, len(data))
				}
			}
			if plan, found := m.keptPlanReview(s, "turn-2"); !found || plan.Summary != "plan" {
				t.Fatalf("plan = %+v, %v", plan, found)
			}

			// The Thread goes while a save is under way.
			for _, finish := range []func(keptRecords){
				func(k keptRecords) { m.finishTurnTodos(k.todos[0], false) },
				func(k keptRecords) { m.finishTurnChanges(k.changes[0], false) },
				func(k keptRecords) { m.finishPlanReviews(k.plans[0], false) },
			} {
				k := kept(3)
				m.mu.Lock()
				s.removed = true
				s.todos.unsaved, s.turn.unsavedChanges, s.plan.unsaved = k.todos[0].records, k.changes[0].records, k.plans[0].records
				m.mu.Unlock()
				noErr(t, os.MkdirAll(dir, 0o700))
				noErr(t, st.Records().Write(filepath.Join(dir, planReviewsFile), "", []byte("{}\n")))
				finish(k)
				if _, err := st.Records().Read(filepath.Join(dir, planReviewsFile)); !errors.Is(err, os.ErrNotExist) {
					t.Fatalf("a deleted thread keeps its history: %v", err)
				}
			}
		})
	}
}

// Also a state that UAM cannot import keeps the log of the helper model, one
// line for each call, and drops the oldest calls.
func TestUtilityLogInAFile(t *testing.T) {
	m := startManager(t, openFileStore(t))
	l, path := &m.utility, filepath.Join(m.configDir(), utilityLogFile)
	l.mu.Lock()
	l.rollLocked(time.Now())
	l.mu.Unlock()
	for range 2 { // one line for a purpose that is paused
		l.add(UtilityCall{At: time.Now(), Purpose: purposeTitle, Outcome: utilityOK})
		l.add(UtilityCall{At: time.Now(), Purpose: purposeBranchName, Outcome: utilitySkipped, Reason: skippedInvalid})
	}
	data, err := os.ReadFile(path)
	noErr(t, err)
	if strings.Count(string(data), "\n") != 3 {
		t.Fatalf("log = %s", data)
	}
	l.mu.Lock()
	l.calls[0].At = time.Now().AddDate(0, 0, -utilityRetentionDays-2)
	l.mu.Unlock()
	l.add(UtilityCall{At: time.Now(), Purpose: purposeTitle, Outcome: utilityOK})
	data, err = os.ReadFile(path)
	noErr(t, err)
	if strings.Count(string(data), "\n") != 3 || strings.Contains(string(data), `"id":1,`) {
		t.Fatalf("log after the oldest call went = %s", data)
	}
	none := &utilityLog{}
	none.append([]byte("{}\n"))
	none.rewrite([]byte("{}\n")) // no file to write
}

// Uploads that cannot move stay where they are, in both directions, and the
// service starts.
func TestSQLiteUploadsThatCannotMoveStay(t *testing.T) {
	m, prov, st := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	noErr(t, m.Shutdown(context.Background()))
	gone := mustUUID(t)
	stray := filepath.Join(m.uploadRoot(), gone, "file")
	writeBackupFile(t, stray, "stray")
	writeBackupFile(t, filepath.Join(m.uploadRoot(), "note"), "")
	noErr(t, st.Records().Write(filepath.Join(m.uploadRoot(), gone, asidesFile), "", []byte("{}\n")))
	blocker := filepath.Join(m.configDir(), "orphan-uploads")
	writeBackupFile(t, blocker, "")
	repair := breakStore(t, st) // the records cannot move either
	again := NewManager(st, []agentapi.Provider{prov})
	noErr(t, again.Start(context.Background()))
	repair()
	if data, err := os.ReadFile(stray); err != nil || string(data) != "stray" {
		t.Fatalf("%q, %v", data, err)
	}
	if savedRecord(t, again, filepath.Join(m.uploadRoot(), gone, asidesFile)) != "{}\n" {
		t.Fatal("lost a record")
	}
	noErr(t, again.Shutdown(context.Background()))

	noErr(t, os.Remove(blocker))
	root, err := m.orphanUploadRoot(true)
	noErr(t, err)
	other := filepath.Join(root, mustUUID(t), "file")
	mine := filepath.Join(root, sum.ID, "file")
	live := filepath.Join(m.taskUploadDir(sum.ID), "newer")
	for _, path := range []string{other, mine, live} {
		writeBackupFile(t, path, "kept")
	}
	noErr(t, startManager(t, st, prov).Shutdown(context.Background()))
	for _, path := range []string{other, mine, live, filepath.Join(root, gone, "file")} {
		if _, err := os.Stat(path); err != nil {
			t.Error(err)
		}
	}
}

// A state in files has no place for the uploads of a Thread that is gone.
func TestFileStoreRemovesUploadsOfMissingThreads(t *testing.T) {
	st := openFileStore(t)
	dir := filepath.Join(filepath.Dir(st.Path()), agentapi.UploadsDir, mustUUID(t))
	writeBackupFile(t, filepath.Join(dir, "file"), "")
	startManager(t, st)
	if _, err := os.Stat(dir); !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
}

// Token totals that cannot be read stop the start until a copy of them is safe.
func TestSQLiteTokenTotalsAreNeverLost(t *testing.T) {
	m, _, st := newTestManager(t)
	noErr(t, m.Shutdown(context.Background()))
	const newer = `{"days":{"d":{}},"since":"2026-01-01T00:00:00Z","version":9}`
	path := m.tokenLedgerPath()
	noErr(t, st.Records().Write(path, "", []byte(newer)))
	repair := breakStore(t, st)
	if err := NewManager(st, nil).Start(context.Background()); !errors.Is(err, os.ErrPermission) {
		t.Fatalf("started without a copy: %v", err)
	}
	repair()
	startManager(t, st)
	copies, err := filepath.Glob(path + ".bak.*")
	noErr(t, err)
	if len(copies) != 1 {
		t.Fatalf("copies = %v", copies)
	}
	if data, err := os.ReadFile(copies[0]); err != nil || string(data) != newer {
		t.Fatalf("%s, %v", data, err)
	}
}

// Damaged pages that only hide records do not stop the start. The log tells of
// them, and so does Health.
func TestSQLiteStartTellsOfDamagedPages(t *testing.T) {
	t.Setenv("UAM_CACHE_DIR", t.TempDir())
	previous := uamlog.SetLogger(nil)
	file, err := uamlog.Init()
	noErr(t, err)
	t.Cleanup(func() { uamlog.SetLogger(previous); _ = file.Close() })
	path := filepath.Join(t.TempDir(), store.DatabaseName)
	open := func() *store.Store {
		st, err := store.Open(path)
		noErr(t, err)
		t.Cleanup(func() { _ = st.Close() })
		return st
	}
	st := open()
	for _, name := range []string{"a", "b", "c", "d"} {
		noErr(t, st.Records().Write(filepath.Join(filepath.Dir(path), "history", name), "", bytes.Repeat([]byte(name), 200<<10)))
	}
	noErr(t, st.Close())
	f, err := os.OpenFile(path, os.O_RDWR, 0)
	noErr(t, err)
	_, err = f.WriteAt(bytes.Repeat([]byte("damaged!"), 200<<10/8), 400<<10)
	noErr(t, err)
	noErr(t, f.Close())

	startManager(t, open())
	waitUntil(t, "Health tells of the damage", func() bool {
		c := checkLastError(uamlog.Files(), time.Now())
		return c.State == healthLook && strings.Contains(c.Text, "the database with the saved data is damaged")
	})

	logs := catchLog(t)
	m, _, st := newTestManager(t)
	noErr(t, os.Rename(st.Path(), st.Path()+".moved"))
	m.checkDatabase()
	if !strings.Contains(logs.String(), "could not check the database") || strings.Contains(logs.String(), "is damaged") {
		t.Errorf("without the database: %s", logs)
	}
}

// A branch gets its source's files also where the file system makes no links,
// and shows none that is not whole.
func TestSQLiteBranchFilesWithoutLinks(t *testing.T) {
	m, prov, _ := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	s, err := m.lookup(sum.ID)
	noErr(t, err)
	u := &upload{ID: mustUUID(t), Name: "a.txt", MIME: mimeText, Size: 1, CreatedAt: time.Now()}
	noErr(t, m.storeUpload(s, u, []byte("a")))
	from := m.taskUploadDir(sum.ID)
	to := filepath.Join(m.uploadRoot(), mustUUID(t)) // no folder yet, so no link
	noErr(t, m.copyUpload(from, to, u))
	if data, err := os.ReadFile(filepath.Join(to, u.ID)); err != nil || string(data) != "a" {
		t.Fatalf("%q, %v", data, err)
	}
	if m.readUploads(to)[u.ID] == nil {
		t.Fatal("no record of the copy")
	}

	other := filepath.Join(m.uploadRoot(), mustUUID(t))
	noErr(t, os.MkdirAll(other, 0o700))
	t.Cleanup(atomicfile.FailWrites(other, syscall.EIO))
	if err := m.copyUpload(from, other, u); !errors.Is(err, syscall.EIO) {
		t.Fatalf("copied without the disk: %v", err)
	}
	const id = "0123456789abcdef"
	artifacts := filepath.Join(from, artifactsDir)
	writeBackupFile(t, filepath.Join(artifactVersionDir(artifacts, id, 1), "index.html"), "page")
	noErr(t, m.writePrivateJSON(m.uploadRoot(), filepath.Join(artifacts, id, artifactMetaFile), Artifact{ID: id, Title: "Page", Last: 1, Versions: []ArtifactVersion{{Version: 1, Entry: "index.html"}}}))
	if n := m.copyArtifacts(artifacts, filepath.Join(other, artifactsDir)); n != 0 {
		t.Fatalf("counted %d pages without a record", n)
	}
	if n := m.copyArtifacts(artifacts, filepath.Join(to, artifactsDir)); n != 1 {
		t.Fatalf("copied %d pages", n)
	}
}

// Data that cannot be read stops a backup. It is never left out without a word.
func TestSQLiteBackupStopsAtDamagedData(t *testing.T) {
	e := backupEnvironment(t, true, nil, store.DatabaseName)
	db, err := sql.Open("sqlite", e.m.store.Path())
	noErr(t, err)
	_, err = db.Exec(`INSERT OR REPLACE INTO state VALUES('usage','','{')`)
	noErr(t, errors.Join(err, db.Close()))
	b, err := backup.NewBuilder(t.TempDir())
	noErr(t, err)
	defer b.Close()
	if _, _, err := e.m.collectBackup(context.Background(), b, backupOptions{kind: backup.KindExport}); err == nil {
		t.Fatal("made a backup")
	}
}

// A backup that cannot become a database fails before the restart.
func TestSQLiteRestoreRefusesABadBackup(t *testing.T) {
	e := backupEnvironment(t, true, nil, store.DatabaseName)
	const state = `{"schema_version":4,"sessions":{}}`
	for name, files := range map[string]map[string]string{
		"a damaged state":  {"uam/sessions.json": "{"},
		"a history folder": {"uam/sessions.json": state, "uam/web-attachments/one/todos.json/x": "{}"},
	} {
		id := e.putBackup(t, backup.KindExport, backup.Manifest{}, files)
		e.ts.want(t, http.StatusAccepted, http.MethodPost, "/api/backups/"+id+"/restore", `{}`, e.auth)
		waitUntilFor(t, 30*time.Second, name, func() bool {
			v := e.view(t)
			return v.Running != nil && v.Running.Phase == backupFailed
		})
		if _, err := os.Stat(e.m.stagingDir()); !errors.Is(err, os.ErrNotExist) {
			t.Errorf("%s: left its staging", name)
		}
		e.ts.want(t, http.StatusOK, http.MethodDelete, "/api/backups/running", "", e.auth)
	}
}

// Push settings that the key file does not open cost only the browsers' sign-ups.
func TestSQLitePushStartsAgainWithAnotherKey(t *testing.T) {
	st := openTestStore(t)
	dir := filepath.Dir(st.Path())
	push := func() *pushStore { return &pushStore{path: filepath.Join(dir, pushFileName), records: st.Records()} }
	first, err := push().publicKey()
	noErr(t, err)
	noErr(t, os.WriteFile(filepath.Join(dir, "byom.key"), []byte(strings.Repeat("0", 64)), 0o600))
	second, err := push().publicKey()
	noErr(t, err)
	again, err := push().publicKey()
	noErr(t, err)
	if second == first || again != second {
		t.Fatal("the new push settings were not saved")
	}
}

// A daily copy that UAM cannot use stops the start with the reason.
func TestSQLiteStartReportsABadDailyCopy(t *testing.T) {
	config := t.TempDir()
	t.Setenv("UAM_CONFIG_DIR", config)
	request := filepath.Join(config, "restore-sessions.json")
	writeBackupFile(t, request, "{")
	if _, err := openRestoredStore(nil); err == nil || !strings.Contains(err.Error(), "restore daily copy") {
		t.Fatalf("start = %v", err)
	}
	noErr(t, os.Remove(request))
	st, err := openRestoredStore(nil)
	noErr(t, err)
	noErr(t, st.Close())
}
