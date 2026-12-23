package web

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// jobSays is what each job tells a person whose action it refuses.
var jobSays = map[string]string{backup.KindExport: "making a backup", kindRestore: "restoring a backup"}

// startJob starts a job of kind once the work before it is over.
func startJob(t *testing.T, m *Manager, kind string) {
	t.Helper()
	waitUntil(t, "the job to start", func() bool {
		_, err := m.startBackupJob("b", kind)
		return err == nil
	})
}

// noJobStarts requires that neither job starts now.
func noJobStarts(t *testing.T, m *Manager) {
	t.Helper()
	for kind := range jobSays {
		if _, err := m.startBackupJob("b", kind); err == nil {
			t.Errorf("a job (%s) started inside the work", kind)
			m.endBackupJob("b", context.Canceled)
		}
	}
}

// reach waits until the work entered the provider. Work that ends first, with
// what it gives to done, never will; one that hangs ends with the test binary.
func reach[T any](t *testing.T, entered <-chan struct{}, done <-chan T) {
	t.Helper()
	select {
	case <-entered:
	case got := <-done:
		t.Fatalf("the work ended before it reached the provider: %v", got)
	}
}

func savedState(t *testing.T, m *Manager) string {
	t.Helper()
	noErr(t, m.flush())
	data, err := os.ReadFile(m.store.Path())
	noErr(t, err)
	return string(data)
}

func refusedByJob(t *testing.T, what, kind string, err error) {
	t.Helper()
	if statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), jobSays[kind]) {
		t.Errorf("%s while a job (%s) runs = %v", what, kind, err)
	}
}

// Work that changes what a backup copies or a restore replaces and such a job
// exclude each other: no job starts inside the work, and a person who asks for
// the work during a job is refused with the reason before anything changes.
// Each case blocks in the provider, in the middle of the work.
func TestAJobAndWorkThatChangesDataExcludeEachOther(t *testing.T) {
	t.Parallel()
	for name, setup := range map[string]func(t *testing.T, block func()) (*Manager, func() error){
		"create": func(t *testing.T, block func()) (*Manager, func() error) {
			m, prov, _ := newTestManager(t)
			project := addProject(t, m, t.TempDir())
			prov.SetOpenHook(func(*agenttest.Conversation) { block() })
			return m, func() error {
				_, err := m.Create(CreateRequest{ProjectID: project, Provider: "fake"})
				return err
			}
		},
		"fork": func(t *testing.T, block func()) (*Manager, func() error) {
			m, p, _, source := taskForkManager(t)
			p.forkHook = func(agentapi.ForkRequest) (string, error) {
				block()
				return "native-" + mustUUID(t), nil
			}
			return m, func() error {
				_, err := m.Fork(source.ID, ForkRequest{UserItemID: "u-original", Model: "a", RequestID: mustUUID(t)})
				return err
			}
		},
		"rewind": func(t *testing.T, block func()) (*Manager, func() error) {
			m, _, _, sum, rc := rewindManager(t)
			rc.rewind = func(string, string) (agentapi.RewindResult, error) {
				block()
				return rewindResult("success"), nil
			}
			token := previewToken(t, m, sum.ID)
			return m, func() error {
				_, err := m.Rewind(sum.ID, RewindRequest{UserItemID: "u-second", Mode: agentapi.RewindConversation, Token: token, RequestID: mustUUID(t)})
				return err
			}
		},
		"command": func(t *testing.T, block func()) (*Manager, func() error) {
			m, _, _, sum, _, conv := commandManager(t)
			conv.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
				block()
				return &agentapi.CommandResult{Kind: "text", Text: "done"}, nil
			}
			return m, func() error {
				_, err := m.Command(sum.ID, CommandRequest{RequestID: mustUUID(t), Name: "review"})
				return err
			}
		},
		"import": func(t *testing.T, block func()) (*Manager, func() error) {
			caps := allCaps
			caps.Import = true
			prov := agenttest.NewProvider("fake", caps)
			m := startManager(t, openTestStore(t), prov)
			dir := t.TempDir()
			project := addProject(t, m, dir)
			prov.SetPrevious([]agentapi.PreviousConversation{{ID: "before", Title: "Before", Workdir: dir}}, nil)
			prov.SetReadHook(func(context.Context, agentapi.ReadRequest) (agentapi.History, error) {
				block()
				return agentapi.History{}, nil
			})
			return m, func() error {
				_, err := m.Import(t.Context(), project, "before")
				return err
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			entered, release := make(chan struct{}), make(chan struct{})
			var calls atomic.Int32
			m, work := setup(t, func() {
				if calls.Add(1) == 1 {
					close(entered)
					<-release
				}
			})
			done := make(chan error, 1)
			go func() { done <- work() }()
			reach(t, entered, done)
			noJobStarts(t, m)
			close(release)
			noErr(t, <-done)
			// A rewind records that it is done after its answer.
			waitUntil(t, "the work to be recorded", func() bool { return !strings.Contains(savedState(t, m), `"state": "applied"`) })
			for kind := range jobSays {
				startJob(t, m, kind)
				before := savedState(t, m)
				refusedByJob(t, name, kind, work())
				if calls.Load() != 1 || savedState(t, m) != before {
					t.Errorf("%s changed data while a job (%s) ran", name, kind)
				}
				m.endBackupJob("b", context.Canceled)
			}
		})
	}
}

// Deleting removes files a backup copies, so it waits for the person too, and
// the hourly sweep of old uploads leaves them until the job is over.
func TestDeletesWaitForAJob(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	upload, err := m.Upload(sum.ID, "note.txt", []byte("note"))
	noErr(t, err)
	file := filepath.Join(m.taskUploadDir(sum.ID), upload.ID)
	startJob(t, m, backup.KindExport)
	setNow(m, time.Now().Add(2*uploadExpiry))
	m.sweepUploads()
	if _, err := os.Stat(file); err != nil {
		t.Fatalf("the sweep removed a file during the backup: %v", err)
	}
	m.endBackupJob("b", nil)
	m.sweepUploads()
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatalf("the sweep after the backup left the file: %v", err)
	}
	_, err = m.Archive(sum.ID)
	noErr(t, err)
	startJob(t, m, kindRestore)
	refusedByJob(t, "delete", kindRestore, m.Delete(sum.ID))
	refusedByJob(t, "remove project", kindRestore, m.RemoveProject(sum.ProjectID))
	m.endBackupJob("b", context.Canceled)
	noErr(t, m.RemoveProject(sum.ProjectID))
}

// An edited message is one piece of work: no job starts between its rewind
// and its send, where a restore would refuse the message after the rewind.
func TestNoJobStartsBetweenARewindAndItsMessage(t *testing.T) {
	t.Parallel()
	m, p, _, sum, rc := rewindManager(t)
	rc.rewind = func(string, string) (agentapi.RewindResult, error) { return rewindResult("success"), nil }
	req := resendRequest(t, m, sum.ID, agentapi.RewindConversation)
	entered, release := make(chan struct{}), make(chan struct{})
	p.SetReadHook(func(context.Context, agentapi.ReadRequest) (agentapi.History, error) {
		close(entered)
		<-release
		return agentapi.History{Items: []agentapi.Item{{ID: "u-first", Kind: agentapi.ItemUser, Text: "first"}}}, nil
	})
	done := make(chan ResendResult, 1)
	go func() {
		out, err := m.Resend(sum.ID, req)
		if err != nil {
			t.Errorf("resend = %v", err)
		}
		done <- out
	}()
	reach(t, entered, done)
	noJobStarts(t, m)
	close(release)
	if out := <-done; out.Submission == nil || out.Submission.Status != SubmissionAccepted {
		t.Fatalf("resend = %+v", out)
	}
}

// A message holds a job back while its conversation opens, before its turn
// runs: a restore starting then would replace the Thread it goes to.
func TestNoJobStartsWhileAMessageOpensItsThread(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	conv.Exit("")
	waitUntil(t, "the conversation to close", func() bool { return !summaryOf(t, m, sum.ID).Open })
	entered, release := make(chan struct{}), make(chan struct{})
	prov.SetOpenHook(func(*agenttest.Conversation) { close(entered); <-release })
	done := make(chan error, 1)
	go func() {
		_, err := m.Submit(sum.ID, PromptRequest{Text: "go on", RequestID: mustUUID(t), Mode: ModeSend})
		done <- err
	}()
	reach(t, entered, done)
	noJobStarts(t, m)
	close(release)
	noErr(t, <-done)
}

// A Thread another one started opens in the background, when the one that
// asked can be done already: no job starts meanwhile. Asked for during a job,
// it starts after it.
func TestAChildThreadAndAJobExcludeEachOther(t *testing.T) {
	t.Parallel()
	prov := newScripted("fake")
	m := startManager(t, openTestStore(t), prov)
	caller, conv := createSession(t, m, prov.Provider)
	m.mu.Lock()
	m.spawnWait = 10 * time.Millisecond
	m.mu.Unlock()
	spawn := func(callID string) {
		t.Helper()
		res := spawnCall(t, m, conv, agentapi.HostToolCall{CallID: callID, Arguments: json.RawMessage(fmt.Sprintf(`{"project":%q,"prompt":"later"}`, caller.ProjectID))})
		if res.Failed || !strings.Contains(res.Text, "It is still opening") {
			t.Fatalf("start a thread = %+v", res)
		}
	}
	release := blockSpawnOpens(prov)
	spawn("call-1")
	noJobStarts(t, m)
	release <- nil
	waitSpawns(t, m)
	prov.Last().EmitTurn(agentapi.TurnCompleted, "")

	startJob(t, m, backup.KindExport)
	opens := len(prov.Opens())
	spawn("call-2")
	time.Sleep(50 * time.Millisecond)
	if n := len(prov.Opens()); n != opens || len(m.List()) != 2 {
		t.Fatalf("a thread started during the backup: %d opens, %d threads", n-opens, len(m.List()))
	}
	m.endBackupJob("b", nil)
	release <- nil
	waitSpawns(t, m)
	if len(m.List()) != 3 {
		t.Fatalf("%d threads after the backup, want 3", len(m.List()))
	}
}

// dueRoutine is a manager with an hourly routine, r, that is due when due is.
func dueRoutine(t *testing.T, due bool) (*Manager, *agenttest.Provider) {
	t.Helper()
	at := time.Now().Add(time.Hour)
	if due {
		at = time.Now().Add(-time.Minute)
	}
	st := openTestStore(t)
	noErr(t, st.Update(func(c *store.Config) error {
		c.WebProjects = map[string]store.WebProject{"p": {ID: "p", Name: "p", Dir: t.TempDir()}}
		c.WebRoutines = map[string]store.WebRoutine{"r": {ID: "r", ProjectID: "p", Name: "hourly", Prompt: "check", Provider: "fake",
			Schedule: store.RoutineSchedule{Kind: store.ScheduleHours, Hours: 1}, Enabled: true, Mode: store.ModeSafe, MaxRunsPerDay: 5, MaxMinutes: 5, NextRun: time.Now().Add(time.Hour)}}
		return nil
	}))
	prov := agenttest.NewProvider("fake", allCaps)
	m := startManager(t, st, prov)
	m.routines.mu.Lock()
	m.routines.list["r"].NextRun = at
	m.routines.mu.Unlock()
	return m, prov
}

func routineRuns(m *Manager) int {
	m.routines.mu.Lock()
	defer m.routines.mu.Unlock()
	return len(m.routines.list["r"].Runs)
}

// A routine's run holds a job back from its firing until its Thread is made.
// Run now is refused during a job; a due routine fires right after it.
func TestARoutineRunAndAJobExcludeEachOther(t *testing.T) {
	t.Parallel()
	m, prov := dueRoutine(t, false)
	entered, release := make(chan struct{}), make(chan struct{})
	prov.SetOpenHook(func(*agenttest.Conversation) { close(entered); <-release })
	_, err := m.RunRoutine("r")
	noErr(t, err)
	reach[any](t, entered, nil)
	noJobStarts(t, m)
	prov.SetOpenHook(nil)
	close(release)
	waitUntil(t, "the run's message", func() bool { return len(prov.Last().Prompts()) == 1 })
	prov.Last().EmitTurn(agentapi.TurnCompleted, "")
	m.checkRoutines()

	startJob(t, m, backup.KindExport)
	_, err = m.RunRoutine("r")
	refusedByJob(t, "Run now", backup.KindExport, err)
	m.routines.mu.Lock()
	m.routines.list["r"].NextRun = time.Now().Add(-time.Minute)
	m.routines.mu.Unlock()
	m.checkRoutines()
	if n := routineRuns(m); n != 1 {
		t.Fatalf("%d runs during the backup, want the one before it", n)
	}
	m.endBackupJob("b", nil)
	waitUntil(t, "the due routine to fire after the backup", func() bool { return routineRuns(m) == 2 })
}

// A job that starts while a routine is about to fire either does not start or
// the routine does not fire. The list's lock holds the firing between its
// check and its first change.
func TestNoRoutineFiresIntoAJob(t *testing.T) {
	t.Parallel()
	for name, fire := range map[string]func(m *Manager){
		"due":     func(m *Manager) { m.checkRoutines() },
		"run now": func(m *Manager) { _, _ = m.RunRoutine("r") },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, _ := dueRoutine(t, false)
			m.routines.mu.Lock()
			m.routines.list["r"].NextRun = time.Now().Add(-time.Minute)
			done := make(chan struct{})
			go func() { fire(m); close(done) }()
			time.Sleep(50 * time.Millisecond)
			_, err := m.startBackupJob("b", backup.KindExport)
			m.routines.mu.Unlock()
			<-done
			if n := routineRuns(m); err == nil && n != 0 {
				t.Fatalf("the routine fired %d times into the backup", n)
			}
		})
	}
}

// An event routine reads its events during a backup and fires after it.
func TestAnEventRoutineFiresAfterTheBackup(t *testing.T) {
	t.Parallel()
	repo := branchRepo(t)
	gitIn(t, repo, "remote", "add", "origin", "https://github.com/o/r.git")
	m, prov, gh, project := githubRoutineManager(t, openTestStore(t), repo)
	_, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"routine_events": true}})
	noErr(t, err)
	r := mustRoutine(t, m, project, labelRoutine("Triage"))
	pollNow(m, r.ID)
	gh.set(4, 3)
	startJob(t, m, backup.KindExport)
	before := savedState(t, m)
	done := make(chan struct{})
	go func() { pollNow(m, r.ID); close(done) }()
	time.Sleep(100 * time.Millisecond)
	if n := len(routine(t, m, project, r.ID).Runs); n != 0 || len(prov.Opens()) != 0 || savedState(t, m) != before {
		t.Errorf("the routine fired during the backup: %d runs", n)
	}
	m.endBackupJob("b", nil)
	<-done
	waitUntil(t, "the routine to fire after the backup", func() bool { return len(prov.Opens()) == 1 })
}

// GitLab's automatic investigation starts at a later check when a backup runs,
// and the owner's own is refused with the reason.
func TestAGitLabInvestigationWaitsForTheBackup(t *testing.T) {
	f := newGitLabWorkflowFixture(t)
	f.record(t)
	_, err := f.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"gitlab_auto_investigate": true}})
	noErr(t, err)
	startJob(t, f.m, backup.KindExport)
	state, err := f.m.gitLabState(t.Context(), f.source.ID, true)
	if err != nil || state.InvestigationTaskID != "" || state.Error != "" || len(f.m.List()) != 1 {
		t.Errorf("a check during the backup = %+v, %v", state, err)
	}
	_, err = f.m.investigateGitLab(t.Context(), f.source.ID, f.sha, 91)
	refusedByJob(t, "investigate", backup.KindExport, err)
	f.m.endBackupJob("b", nil)
	if state, err = f.m.gitLabState(t.Context(), f.source.ID, true); err != nil || state.InvestigationTaskID == "" {
		t.Fatalf("the check after the backup = %+v, %v", state, err)
	}
}
