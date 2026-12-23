package web

import (
	"context"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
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

// Commands, rewinds and routines start no work during a backup either; a due
// routine fires after it.
func TestOtherWorkWaitsForTheBackup(t *testing.T) {
	t.Parallel()
	r := store.WebRoutine{ID: "r", ProjectID: "p", Name: "hourly", Prompt: "check", Provider: "fake", Schedule: store.RoutineSchedule{Kind: store.ScheduleHours, Hours: 1},
		Enabled: true, Mode: store.ModeSafe, MaxRunsPerDay: 5, MaxMinutes: 5, NextRun: time.Now().Add(time.Hour)}
	e := newBackupEnv(t, true, func(c *store.Config) {
		c.WebProjects = map[string]store.WebProject{"p": {ID: "p", Name: "p", Dir: t.TempDir()}}
		c.WebRoutines = map[string]store.WebRoutine{"r": r}
	})
	sum, _ := createSession(t, e.m, e.prov)
	due := e.m.now().Add(-time.Minute)
	e.m.routines.mu.Lock()
	e.m.routines.list[r.ID].NextRun = due
	e.m.routines.mu.Unlock()
	_, err := e.m.startBackupJob("b", backup.KindExport)
	noErr(t, err)

	if _, err := e.m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "compact"}); statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), "backup") {
		t.Fatalf("a command during a backup = %v", err)
	}
	e.m.mu.Lock()
	_, _, err = e.m.rewindTargetLocked(e.m.sessions[sum.ID])
	e.m.mu.Unlock()
	if statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), "backup") {
		t.Fatalf("a rewind during a backup = %v", err)
	}
	if _, err := e.m.RunRoutine(r.ID); statusOf(err) != http.StatusConflict {
		t.Fatalf("Run now during a backup = %v", err)
	}
	e.m.checkRoutines()
	e.m.routines.mu.Lock()
	held := *e.m.routines.list[r.ID]
	e.m.routines.mu.Unlock()
	if len(held.Runs) != 0 || !held.NextRun.Equal(due) {
		t.Fatalf("a routine fired during the backup: %+v", held)
	}
	e.m.endBackupJob("b", nil)
	waitUntil(t, "the due routine to fire", func() bool {
		e.m.checkRoutines()
		e.m.routines.mu.Lock()
		defer e.m.routines.mu.Unlock()
		return len(e.m.routines.list[r.ID].Runs) == 1
	})
}

// A turn already past the queue when the backup starts, such as one continued
// after a restart, waits at its last check, and a command that runs holds the
// backup back.
func TestATurnOnItsWayWaitsForTheBackup(t *testing.T) {
	t.Parallel()
	e := newBackupEnv(t, true, nil)
	sum, conv := createSession(t, e.m, e.prov)
	e.m.mu.Lock()
	s := e.m.sessions[sum.ID]
	e.m.backups.commands++
	e.m.mu.Unlock()
	if _, err := e.m.startBackupJob("b", backup.KindExport); !errors.As(err, new(*busyError)) {
		t.Fatalf("a backup while a command runs = %v", err)
	}
	e.m.mu.Lock()
	e.m.backups.commands--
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
	if os.Geteuid() == 0 {
		t.Skip("root reads every folder")
	}
	dir := t.TempDir()
	if err := os.Chmod(dir, 0o300); err != nil { // files can be made, the folder not opened
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
	err := saveBackup(dir, "id", func(f *os.File) error {
		_, err := f.WriteString("archive")
		return err
	})
	if !errors.Is(err, fs.ErrPermission) {
		t.Fatalf("saveBackup = %v, want the folder's sync to fail", err)
	}
}
