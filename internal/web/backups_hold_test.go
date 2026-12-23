package web

import (
	"context"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
)

// No turn starts while a backup copies the data: the owner's message, whatever
// way it is sent, waits in the queue and goes once the backup ends.
func TestAPromptWaitsForTheBackup(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	sum, conv := createSession(t, e.m, e.prov)
	_, err := e.m.startBackupJob("b", backup.KindExport)
	noErr(t, err)
	for i, mode := range []string{ModeSend, ModeQueue, ModeSteer} {
		sub, err := e.m.Submit(sum.ID, PromptRequest{Text: mode, RequestID: mustUUID(t), Mode: mode})
		if err != nil || sub.Status != SubmissionQueued {
			t.Fatalf("%s during a backup = %+v, %v; want queued", mode, sub, err)
		}
		if got, err := e.m.Summary(sum.ID); err != nil || got.Queued != i+1 || got.QueuePaused || turnRunning(got.State) {
			t.Fatalf("after %s: %+v, %v", mode, got, err)
		}
	}
	if err := e.m.ResumeQueue(sum.ID); err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond)
	if got := conv.Prompts(); len(got) != 0 {
		t.Fatalf("a turn started during the backup: %+v", got)
	}
	e.m.endBackupJob("b", nil)
	waitUntil(t, "the first waiting prompt to go", func() bool { return len(conv.Prompts()) == 1 })
	if got := conv.Prompts()[0].Text; got != ModeSend {
		t.Fatalf("sent %q first", got)
	}
}

// A backup that fails or is cancelled lets the waiting prompts go too, and one
// that ends in a panic does not hold them for good.
func TestAFailedBackupLetsPromptsGo(t *testing.T) {
	t.Parallel()
	for name, job := range map[string]func() error{
		"failed":    func() error { return errors.New("disk full") },
		"cancelled": func() error { return context.Canceled },
		"panicked":  func() error { panic("boom") },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			e := newBackupEnv(t, true, nil)
			sum, conv := createSession(t, e.m, e.prov)
			_, err := e.m.startBackupJob("b", backup.KindExport)
			noErr(t, err)
			_, err = e.m.Submit(sum.ID, PromptRequest{Text: "go on", RequestID: mustUUID(t), Mode: ModeSend})
			noErr(t, err)
			go e.m.runBackupJob("backup", "b", job)
			waitUntil(t, "the waiting prompt to go", func() bool { return len(conv.Prompts()) == 1 })
		})
	}
}

// A restore replaces the Threads, so a message is refused with the reason and
// stays in the composer; a restart cancelled before it began ends that.
func TestARestoreRefusesPrompts(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	sum, conv := createSession(t, e.m, e.prov)
	_, err := e.m.startBackupJob("r", kindRestore)
	noErr(t, err)
	submit := func() error {
		_, err := e.m.Submit(sum.ID, PromptRequest{Text: "hello", RequestID: mustUUID(t), Mode: ModeSend})
		return err
	}
	if err := submit(); statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), "restoring a backup") {
		t.Fatalf("a message during a restore = %v", err)
	}
	e.m.setBackupPhase("r", backupRestart, 0)
	e.m.endBackupJob("r", nil)
	if err := submit(); statusOf(err) != http.StatusConflict {
		t.Fatalf("a message before the restart onto the restored data = %v", err)
	}
	e.m.disarmRestore()
	if err := submit(); err != nil {
		t.Fatalf("a message after the restart was cancelled = %v", err)
	}
	if got := conv.Prompts(); len(got) != 1 {
		t.Fatalf("prompts = %+v", got)
	}
}

// A turn already past the queue when the backup starts, such as one continued
// after a restart, waits at its last check.
func TestATurnOnItsWayWaitsForTheBackup(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	sum, conv := createSession(t, e.m, e.prov)
	e.m.mu.Lock()
	s := e.m.sessions[sum.ID]
	e.m.mu.Unlock()
	_, err := e.m.startBackupJob("b", backup.KindExport)
	noErr(t, err)
	sent := make(chan Submission, 1)
	go func() {
		s.op.Lock()
		defer s.op.Unlock()
		sub, _ := e.m.send(s, turnInput{text: "continue"}, "00000000-0000-4000-8000-000000000001")
		sent <- sub
	}()
	time.Sleep(50 * time.Millisecond)
	if got := conv.Prompts(); len(got) != 0 {
		t.Fatalf("a turn started during the backup: %+v", got)
	}
	e.m.endBackupJob("b", nil)
	select {
	case sub := <-sent:
		if sub.Status != SubmissionAccepted || len(conv.Prompts()) != 1 {
			t.Fatalf("after the backup = %+v, %+v", sub, conv.Prompts())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the turn did not go on")
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
}

// A backup counts as made once its name in the folder is on disk too: a
// folder that cannot be synced fails it.
func TestABackupSyncsItsFolder(t *testing.T) {
	err := saveBackup(unsyncedDir(t), "id", func(f *os.File) error {
		_, err := f.WriteString("archive")
		return err
	})
	if !errors.Is(err, fs.ErrPermission) {
		t.Fatalf("saveBackup = %v, want the folder's sync to fail", err)
	}
}

// A restart that waits until UAM is idle waits for a running backup too, also
// one asked for before the backup began, and says so. It begins when the
// backup ends, in whatever way. "Restart now" does not wait.
func TestAPlannedRestartWaitsForTheBackup(t *testing.T) {
	t.Parallel()
	for name, end := range map[string]error{"done": nil, "failed": errors.New("disk full")} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			e := newBackupEnv(t, true, nil)
			ctx, err := e.m.startBackupJob("b", backup.KindExport)
			noErr(t, err)
			release := make(chan struct{})
			e.m.goBackupJob("backup", "b", func() error {
				select {
				case <-release:
					return end
				case <-ctx.Done():
					t.Error("the restart ended the backup")
					return ctx.Err()
				}
			})
			if st, err := e.m.RequestRestart(t.Context(), false); err != nil || st.Restart != restartPending || !st.Backup {
				t.Errorf("restart during a backup = %+v, %v; want it to wait for the backup", st, err)
			}
			// The daemon looks again before it stops the service.
			if stopped, _ := e.m.shutdownForRestart(t.Context(), false); stopped {
				t.Fatal("the service stopped during the backup")
			}
			close(release)
			waitUntilFor(t, 2*time.Second, "the restart", func() bool { return restartBegun(e.m.binary) })
			if st := e.m.serviceStatus(); st.Backup {
				t.Fatalf("status after the backup = %+v", st)
			}
		})
	}
	t.Run("now", func(t *testing.T) {
		t.Parallel()
		e := newBackupEnv(t, true, nil)
		_, err := e.m.startBackupJob("b", backup.KindExport)
		noErr(t, err)
		if st, err := e.m.RequestRestart(t.Context(), true); err != nil || st.Restart != restartRestarting {
			t.Fatalf("restart now = %+v, %v", st, err)
		}
	})
}

// A stop of the service ends a running backup and waits until its files are
// put away, so no half-made one stays behind.
func TestAStopWaitsForARunningBackup(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	ctx, err := e.m.startBackupJob("b", backup.KindExport)
	noErr(t, err)
	var away atomic.Bool
	e.m.goBackupJob("backup", "b", func() error {
		<-ctx.Done()
		time.Sleep(50 * time.Millisecond) // puts its files away
		away.Store(true)
		return ctx.Err()
	})
	noErr(t, e.m.Shutdown(t.Context()))
	if !away.Load() {
		t.Fatal("the service stopped while the backup still wrote")
	}
	if _, err := e.m.startBackupJob("c", backup.KindExport); !errors.Is(err, errShuttingDown) {
		t.Fatalf("a backup after the stop: %v", err)
	}
}
