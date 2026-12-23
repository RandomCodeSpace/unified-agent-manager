package web

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// fillDisk leaves the disk of st's folder without space until the returned
// func is called.
func fillDisk(t *testing.T, st *store.Store) (free func()) {
	t.Helper()
	free = atomicfile.FailWrites(filepath.Dir(st.Path()), syscall.ENOSPC)
	t.Cleanup(free)
	return free
}

// wantNoSpace checks that err is an answer which says that the disk is full.
func wantNoSpace(t *testing.T, what string, err error) {
	t.Helper()
	if err == nil || !strings.Contains(err.Error(), "no space left on device") {
		t.Fatalf("%s on a full disk = %v; want the reason", what, err)
	}
}

// An edit or a delete of a routine that cannot be saved is refused, and the
// routine stays as it is, here and after a restart.
func TestARoutineThatCannotBeSavedStaysAsItWas(t *testing.T) {
	t.Parallel()
	m, _, st, project := newRoutineManager(t)
	r := mustRoutine(t, m, project, hourly("Night check"))
	free := fillDisk(t, st)
	_, err := m.UpdateRoutine(r.ID, RoutineInput{Name: new("Day check"), Enabled: new(false)})
	wantNoSpace(t, "an edit", err)
	wantNoSpace(t, "a delete", m.DeleteRoutine(r.ID))
	if got := routine(t, m, project, r.ID); !reflect.DeepEqual(got, r) {
		t.Fatalf("routine = %+v, want %+v", got, r)
	}
	free()
	if got, err := m.UpdateRoutine(r.ID, RoutineInput{Name: new("Day check")}); err != nil || got.Name != "Day check" {
		t.Fatalf("an edit with space again = %+v, %v", got, err)
	}
	noErr(t, m.DeleteRoutine(r.ID))
	if cfg, err := st.Load(); err != nil || len(cfg.WebRoutines) != 0 {
		t.Fatalf("saved routines = %+v, %v", cfg.WebRoutines, err)
	}
}

// A routine that is due while the disk is full does not start: a run that is
// not saved would run again after a restart. It starts once there is space.
func TestARoutineDueOnAFullDiskRunsOnceThereIsSpace(t *testing.T) {
	t.Parallel()
	due := time.Date(2026, 12, 24, 2, 0, 0, 0, time.Local)
	c := newOnceClock(t, due.Add(-time.Hour))
	m := c.start(t)
	project := addProject(t, m, t.TempDir())
	r := mustRoutine(t, m, project, once(due))
	hour := mustRoutine(t, m, project, hourly("Each hour"))
	free := fillDisk(t, c.st)
	c.set(due.Add(time.Second))
	m.checkRoutines()
	_, err := m.RunRoutine(hour.ID)
	wantNoSpace(t, "Run now", err)
	pause()
	for _, want := range []Routine{r, hour} {
		if got := routine(t, m, project, want.ID); !reflect.DeepEqual(got, want) || len(m.List()) != 0 {
			t.Fatalf("on a full disk: %+v, %d Threads; want %+v", got, len(m.List()), want)
		}
	}
	free()
	c.set(due.Add(time.Minute))
	m.checkRoutines()
	waitUntil(t, "the run's Thread", func() bool {
		got := routine(t, m, project, r.ID)
		return got.DoneRun != "" && len(got.Runs) == 1 && got.Runs[0].TaskID != ""
	})
}

// What a routine's run came to is saved later when the disk is full as it
// starts, so a restart does not call it one that never started.
func TestARunsThreadIsSavedOnceThereIsSpace(t *testing.T) {
	t.Parallel()
	m, prov, st, project := newRoutineManager(t)
	r := mustRoutine(t, m, project, hourly("Night check"))
	// The Thread's record is saved, and the link to it is not.
	var free func()
	prov.SetOpenHook(func(c *agenttest.Conversation) {
		c.SetSendHook(func(context.Context, string) error { free = fillDisk(t, st); return nil })
	})
	_, err := m.RunRoutine(r.ID)
	noErr(t, err)
	waitUntil(t, "the run's Thread", func() bool { return routine(t, m, project, r.ID).Runs[0].TaskID != "" })
	saved := func() string {
		cfg, err := st.Load()
		noErr(t, err)
		return cfg.WebRoutines[r.ID].Runs[0].TaskID
	}
	if saved() != "" {
		t.Fatal("the full disk took the link")
	}
	free()
	m.checkRoutines()
	if saved() == "" {
		t.Fatal("the link was not saved once there was space")
	}
}

// On a full disk nothing that was saved is lost, each change that cannot be
// saved says so, and the page shows the reason. With space again the service
// goes on, without a restart.
func TestAFullDiskLosesNothing(t *testing.T) {
	t.Parallel()
	m, prov, st, project := newRoutineManager(t)
	sum, conv := busySession(t, m, prov)
	mustSubmit(t, m, sum.ID, "A", mustUUID(t), ModeQueue, SubmissionQueued)
	mustRoutine(t, m, project, hourly("Night check"))
	_, err := m.UpdateSettings(SettingsPatch{ThreadLimit: new(3)})
	noErr(t, err)
	noErr(t, m.flush())
	good, err := os.ReadFile(st.Path())
	noErr(t, err)

	free := fillDisk(t, st)
	_, err = m.UpdateSettings(SettingsPatch{ThreadLimit: new(5)})
	wantNoSpace(t, "a setting", err)
	if n := m.Settings().ThreadLimit; n != 3 {
		t.Fatalf("limit = %d after a failed save", n)
	}
	_, err = m.Submit(sum.ID, PromptRequest{Text: "B", RequestID: mustUUID(t), Mode: ModeQueue})
	wantNoSpace(t, "a queued message", err)
	_, err = m.CreateRoutine(project, hourly("Second"))
	wantNoSpace(t, "a routine", err)
	_, err = m.Create(CreateRequest{Provider: "fake", ProjectID: project, Prompt: "new", RequestID: mustUUID(t)})
	wantNoSpace(t, "a new Thread", err)
	// The turn ends, and its queue's message cannot be reserved: it is not
	// sent, and waits.
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the message back in the queue", func() bool {
		d := detail(t, m, sum.ID)
		return queueTexts(d) == "A" && d.QueuePaused
	})
	if sent := conv.Sends(); len(sent) != 1 {
		t.Fatalf("sent %q without a record", sent)
	}
	if got := saveError(m); !strings.Contains(got, "no space left on device") {
		t.Fatalf("the page is told %q", got)
	}
	if got, err := os.ReadFile(st.Path()); err != nil || string(got) != string(good) {
		t.Fatalf("the state file changed on a full disk (%v)", err)
	}
	if left, _ := filepath.Glob(filepath.Join(filepath.Dir(st.Path()), "*.tmp*")); len(left) != 0 {
		t.Fatalf("temporary files left: %q", left)
	}
	// A crash now loses only what came after the last good save.
	copied := crashCopy(t, st)

	free()
	noErr(t, m.ResumeQueue(sum.ID))
	waitUntil(t, "the message", func() bool { return strings.Join(conv.Sends(), ",") == "first,A" })
	waitUntil(t, "a good save", func() bool { return saveError(m) == "" })
	_, err = m.UpdateSettings(SettingsPatch{ThreadLimit: new(5)})
	noErr(t, err)

	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(sum.ConversationID, nil)
	next := startManager(t, copied, p)
	if d := detail(t, next, sum.ID); queueTexts(d) != "A" || d.State != StateInterrupted || next.Settings().ThreadLimit != 3 || len(next.AllRoutines()) != 1 {
		t.Fatalf("after a crash: queue %q, state %s, limit %d, %d routines", queueTexts(d), d.State, next.Settings().ThreadLimit, len(next.AllRoutines()))
	}
}

func saveError(m *Manager) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.saveError
}
