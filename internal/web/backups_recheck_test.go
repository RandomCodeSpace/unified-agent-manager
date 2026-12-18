package web

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
)

// A failed start names the folder that still holds the earlier data and
// never tells the user to remove it; with nothing held, removing the
// staging keeps the data UAM has now.
func TestFailedStartSaysWhereTheEarlierDataIs(t *testing.T) {
	t.Parallel()
	for _, held := range []bool{true, false} {
		config := filepath.Join(t.TempDir(), "config")
		staging := filepath.Join(config, backup.DirName, backup.StagingName)
		noErr(t, os.MkdirAll(staging, 0o700))
		noErr(t, backup.WritePlan(staging, backup.Plan{Replace: []string{"web-token"}}))
		if held {
			writeBackupFile(t, filepath.Join(staging, "old", "sessions.json"), "old")
		}
		err := applyStagedRestore(filepath.Join(config, "sessions.json"), "")
		if err == nil {
			t.Fatal("a bad plan was applied")
		}
		msg := err.Error()
		aside := filepath.Join(staging, "old")
		switch {
		case held && (strings.Contains(msg, "remove that folder to keep") || !strings.Contains(msg, aside) || !strings.Contains(msg, "Do not remove")):
			t.Errorf("with earlier data held: %s", msg)
		case !held && !strings.Contains(msg, "remove that folder to keep"):
			t.Errorf("with nothing held: %s", msg)
		}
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
