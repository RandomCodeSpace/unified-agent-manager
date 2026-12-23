package web

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
)

// A failed start gives the steps that fit what it left: with staged
// copies possibly in, remove those the swapped mark lists before the
// originals go back; with originals held, move them back; with nothing
// held, removing the staging keeps the data UAM has now. A crashed swap
// followed by an unreadable plan puts the earlier data back by itself.
func TestFailedStartSaysWhereTheEarlierDataIs(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name                      string
		held, swapped, unreadable bool
		crashed                   bool
		want, never               []string
	}{
		{name: "swapped mark unreadable", swapped: true, want: []string{"Do not remove", "swapped lists", "puts the earlier data back"}, never: []string{"remove that folder to keep"}},
		{name: "swapped mark unreadable, originals aside", held: true, swapped: true, want: []string{"Do not remove", "swapped lists", "/old into"}, never: []string{"remove that folder to keep"}},
		{name: "aside folder unreadable", held: true, unreadable: true, want: []string{"Do not remove", "/old into"}, never: []string{"remove that folder to keep", "swapped lists"}},
		{name: "nothing held", want: []string{"remove that folder to keep"}, never: []string{"Do not remove"}},
		{name: "crashed swap, truncated plan", crashed: true, want: []string{"remove that folder to keep"}, never: []string{"Do not remove"}},
	} {
		config := filepath.Join(t.TempDir(), "config")
		staging := filepath.Join(config, backup.DirName, backup.StagingName)
		old := filepath.Join(staging, "old")
		noErr(t, os.MkdirAll(old, 0o700))
		// A plan no start accepts, so the apply never runs.
		noErr(t, backup.WritePlan(staging, backup.Plan{Replace: []string{"web-token"}}))
		if tc.held {
			writeBackupFile(t, filepath.Join(old, "sessions.json"), "old")
		}
		if tc.swapped {
			writeBackupFile(t, filepath.Join(staging, "swapped"), "")
		}
		if tc.unreadable {
			noErr(t, os.Chmod(old, 0o300))
			t.Cleanup(func() { _ = os.Chmod(old, 0o700) })
		}
		if tc.crashed {
			noErr(t, os.MkdirAll(filepath.Join(staging, "uam"), 0o700))
			writeBackupFile(t, filepath.Join(old, "sessions.json"), "old")
			writeBackupFile(t, filepath.Join(config, "sessions.json"), "new")
			writeBackupFile(t, filepath.Join(staging, "swapped"), `["sessions.json"]`)
			writeBackupFile(t, filepath.Join(staging, "plan.json"), "{")
		}
		err := applyStagedRestore(filepath.Join(config, "sessions.json"), "")
		if err == nil {
			t.Fatalf("%s: a bad plan was applied", tc.name)
		}
		for _, w := range tc.want {
			if !strings.Contains(err.Error(), w) {
				t.Errorf("%s: no %q in: %s", tc.name, w, err)
			}
		}
		for _, n := range tc.never {
			if strings.Contains(err.Error(), n) {
				t.Errorf("%s: %q in: %s", tc.name, n, err)
			}
		}
		if tc.crashed {
			if got, _ := os.ReadFile(filepath.Join(config, "sessions.json")); string(got) != "old" {
				t.Errorf("sessions.json after the failed start = %q", got)
			}
			if got, _ := os.ReadFile(filepath.Join(staging, "uam", "sessions.json")); string(got) != "new" {
				t.Errorf("staged sessions.json after the failed start = %q", got)
			}
		}
	}
}

// Passphrase tries outlive a restart: they are kept, owner-only, in the
// backups folder.
func TestPassphraseTriesSurviveARestart(t *testing.T) {
	t.Parallel()
	src := newBackupEnv(t, true, withSecrets)
	_, data := src.export(t, `{"passphrase":"`+testPassphrase+`"}`)
	e := newBackupEnv(t, true, nil)
	id := e.upload(t, data)
	for range 2 {
		e.ts.want(t, http.StatusUnprocessableEntity, http.MethodPost, "/api/backups/"+id+"/restore", `{"passphrase":"wrong"}`, e.auth)
	}
	// A restart starts with nothing in memory.
	e.m.backups.triesMu.Lock()
	e.m.backups.tries = nil
	e.m.backups.triesMu.Unlock()
	var p BackupPreview
	noErr(t, json.Unmarshal(e.ts.want(t, http.StatusOK, http.MethodPost, "/api/backups/"+id+"/preview", `{"passphrase":"wrong"}`, e.auth).Body.Bytes(), &p))
	if p.TriesLeft != backupTries-3 {
		t.Fatalf("tries left after a restart = %d", p.TriesLeft)
	}
	path := filepath.Join(e.config, backup.DirName, triesFileName)
	fi, err := os.Stat(path)
	noErr(t, err)
	if fi.Mode().Perm() != 0o600 {
		t.Fatalf("tries file mode = %v", fi.Mode().Perm())
	}
	// A file that cannot be read refuses the unlock and is left as it is.
	before, err := os.ReadFile(path)
	noErr(t, err)
	noErr(t, os.Chmod(path, 0o000))
	e.m.backups.triesMu.Lock()
	e.m.backups.tries = nil
	e.m.backups.triesMu.Unlock()
	for _, call := range []struct{ route, body string }{{"preview", `{"passphrase":"` + testPassphrase + `"}`}, {"preview", `{}`}, {"restore", `{}`}} {
		e.ts.want(t, http.StatusInternalServerError, http.MethodPost, "/api/backups/"+id+"/"+call.route, call.body, e.auth)
	}
	noErr(t, os.Chmod(path, 0o600))
	if after, _ := os.ReadFile(path); string(after) != string(before) {
		t.Fatalf("tries file after a refused read = %s, was %s", after, before)
	}
	// A file holding null reads as no wrong tries yet.
	noErr(t, os.WriteFile(path, []byte("null"), 0o600))
	e.m.backups.triesMu.Lock()
	e.m.backups.tries = nil
	e.m.backups.triesMu.Unlock()
	noErr(t, json.Unmarshal(e.ts.want(t, http.StatusOK, http.MethodPost, "/api/backups/"+id+"/preview", `{"passphrase":"wrong"}`, e.auth).Body.Bytes(), &p))
	if p.TriesLeft != backupTries-1 {
		t.Fatalf("tries left after a null file = %d", p.TriesLeft)
	}
}

// A try that cannot be saved is not taken.
func TestTryNotTakenWhenItCannotBeSaved(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	dir, err := e.m.backupsDir()
	noErr(t, err)
	// A folder in the file's place makes every save fail.
	writeBackupFile(t, filepath.Join(dir, triesFileName, "x"), "")
	e.m.backups.triesMu.Lock()
	e.m.backups.tries = map[string]int{}
	e.m.backups.triesMu.Unlock()
	if err := e.m.takeTry("key"); err == nil {
		t.Fatal("a try that could not be saved was taken")
	}
	e.m.backups.triesMu.Lock()
	_, taken := e.m.backups.tries["key"]
	e.m.backups.triesMu.Unlock()
	if taken {
		t.Fatal("the unsaved try stayed taken in memory")
	}
}

// A disk that answers slowly holds up the unlock alone, not the rest of the
// service.
func TestASlowTriesFileDoesNotStopTheService(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	dir, err := e.m.backupsDir()
	noErr(t, err)
	// The read of a pipe waits for what the test writes to it.
	path := filepath.Join(dir, triesFileName)
	noErr(t, syscall.Mkfifo(path, 0o600))
	took := make(chan error, 1)
	go func() { took <- e.m.takeTry("key") }()
	pipe, err := os.OpenFile(path, os.O_WRONLY, 0)
	noErr(t, err)
	defer func() { _ = pipe.Close() }()
	listed := make(chan struct{})
	go func() { e.m.List(); close(listed) }()
	within(t, "the list of Threads during the read", listed)
	_, err = pipe.WriteString("{}")
	noErr(t, err)
	noErr(t, pipe.Close())
	noErr(t, <-took)
	if data, err := os.ReadFile(path); err != nil || string(data) != fmt.Sprintf(`{"key":%d}`, backupTries-1) {
		t.Fatalf("saved tries = %s, %v", data, err)
	}
}

// A restore asked for while the Copilot CLI updates is refused before its
// job starts.
func TestRestoreRefusedWhileTheCLIUpdates(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	id := e.putBackup(t, backup.KindAutomatic, backup.Manifest{}, map[string]string{"uam/sessions.json": "{}"})
	e.m.cli.mu.Lock()
	e.m.cliStatusLocked("copilot").State = cliUpdating
	e.m.cli.mu.Unlock()
	e.ts.want(t, http.StatusConflict, http.MethodPost, "/api/backups/"+id+"/restore", `{}`, e.auth)
	if v := e.view(t); v.Running != nil {
		t.Fatalf("a refused restore started a job: %+v", v.Running)
	}
}

// Once the automatic backup is made, a restore whose extraction fails
// still prunes the automatic backups, keeping the one being restored.
func TestFailedRestoreStillPrunes(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	base := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	for i := range backup.Keep {
		e.putBackupAt(t, backup.KindAutomatic, base.Add(time.Duration(i)*time.Hour), backup.Manifest{}, map[string]string{"uam/sessions.json": "{}"})
	}
	src := e.putBackup(t, backup.KindExport, backup.Manifest{}, map[string]string{"uam/sessions.json": "{}"})
	path, kind, err := e.m.backupPath(src)
	noErr(t, err)
	a, err := readBackup(context.Background(), path)
	noErr(t, err)
	garbage := filepath.Join(t.TempDir(), "garbage"+backup.Ext)
	noErr(t, os.WriteFile(garbage, []byte("not a backup"), 0o600))
	ctx, err := e.m.startBackupJob(src, kindRestore)
	noErr(t, err)
	if err := e.m.restore(ctx, src, garbage, kind, a, nil, nil, "v1.0.0"); err == nil {
		t.Fatal("a restore from a broken file succeeded")
	}
	e.m.endBackupJob(src, context.Canceled)
	if got := e.items(t, backup.KindAutomatic); len(got) != backup.Keep {
		t.Fatalf("automatic backups after the failed restore = %v", got)
	}
	if got := e.items(t, backup.KindExport); len(got) != 1 {
		t.Fatalf("exports after the failed restore = %v", got)
	}
}

// Cancelling the restart while the restore is being armed waits for the
// arming, then disarms it: no restart stays pending for a restore that is
// gone.
func TestCancelWaitsForTheRestoreBeingArmed(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	gate := filepath.Join(t.TempDir(), "open")
	// The next version read waits for the gate, holding the arming inside
	// its restart request.
	installBinary(t, e.m.binary.path, `while [ ! -e "`+gate+`" ]; do sleep 0.01; done; echo v1.0.0`)
	ctx, err := e.m.startBackupJob("job", kindRestore)
	noErr(t, err)
	noErr(t, os.MkdirAll(e.m.stagingDir(), 0o700))
	armed := make(chan error, 1)
	go func() { armed <- e.m.armRestore(ctx, "job", backup.Plan{}) }()
	waitUntil(t, "the restore armed", func() bool {
		_, err := os.Stat(filepath.Join(e.m.stagingDir(), "ready"))
		return err == nil
	})
	// The restart, once asked for, stays pending.
	e.m.cli.mu.Lock()
	e.m.cliStatusLocked("copilot").State = cliUpdating
	e.m.cli.mu.Unlock()
	cancelled := make(chan struct{})
	go func() {
		_, _ = e.m.CancelRestart()
		close(cancelled)
	}()
	time.Sleep(100 * time.Millisecond)
	noErr(t, os.WriteFile(gate, nil, 0o600))
	noErr(t, <-armed)
	<-cancelled
	if st := e.m.binary.status(); st.Restart != restartNone {
		t.Fatalf("restart after the cancel = %s", st.Restart)
	}
	if _, err := os.Stat(e.m.stagingDir()); !os.IsNotExist(err) {
		t.Fatal("the cancelled restore stayed staged")
	}
	if v := e.view(t); v.Running == nil || v.Running.Phase != backupFailed {
		t.Fatalf("running after the cancel = %+v", v.Running)
	}
	e.m.cli.mu.Lock()
	e.m.cliStatusLocked("copilot").State = cliIdle
	e.m.cli.mu.Unlock()
}

// The backups view never shows a job at a phase it reached after the list
// was read: a backup the job made by then is listed.
func TestBackupsViewListsWhatTheRunningJobMade(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	e.m.mu.Lock()
	got := make(chan BackupsView, 1)
	go func() {
		v, err := e.m.BackupsView()
		noErr(t, err)
		got <- v
	}()
	// The view waits on the lock; meanwhile a restore makes its automatic
	// backup and reaches its restart phase.
	time.Sleep(100 * time.Millisecond)
	id := e.putBackup(t, backup.KindAutomatic, backup.Manifest{}, map[string]string{"uam/sessions.json": "{}"})
	e.m.backups.running = &BackupRunning{ID: "job", Kind: kindRestore, Phase: backupRestart}
	e.m.mu.Unlock()
	v := <-got
	if v.Running != nil && v.Running.Phase == backupRestart && (len(v.Items) != 1 || v.Items[0].ID != id) {
		t.Fatalf("view at the restart phase lists %+v", v.Items)
	}
}
