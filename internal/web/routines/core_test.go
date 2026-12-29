package routines

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// fakeCore is a service without Threads: a run is only recorded. What the
// routines start in the background waits in work until settle runs it, so a
// test needs no wait.
type fakeCore struct {
	t *testing.T
	f *Feature
	// now is the service's time.
	now time.Time
	// projects are their folders.
	projects map[string]string
	events   bool
	// closed is a service that stops, and backup one that makes a backup, whose
	// end ended waits for.
	closed bool
	backup error
	ended  func()
	// changes counts the changes that go on.
	changes int
	work    []func()

	// saved is the file: a copy, as JSON keeps it.
	saved   map[string]store.WebRoutine
	saveErr error
	told    []NextRun

	threads   map[string]*fakeThread
	runs      []fakeRun
	startErr  error
	unmade    bool // startErr comes before the Thread is made
	stops     []string
	changed   []string
	stopErr   error
	worktrees int

	repo    []Event
	repoErr error
	reads   int
}

type fakeThread struct {
	Thread
	Progress
	last Run
}

// fakeRun is what a run started with.
type fakeRun struct {
	routine      store.WebRoutine
	name, prompt string
}

var errDiskFull = errors.New("no space left on device")

// friday is 2026-10-02, a Friday, in the middle of the day.
var friday = time.Date(2026, 10, 2, 10, 30, 0, 0, time.Local)

func newFake(t *testing.T) (*Feature, *fakeCore) {
	t.Helper()
	c := &fakeCore{t: t, now: friday, projects: map[string]string{"p": "/p", "q": "/q"}, saved: map[string]store.WebRoutine{}, threads: map[string]*fakeThread{}}
	c.restart()
	return c.f, c
}

// restart is a new service on the same file. What went on in the background is
// lost, and what the service knew of its Threads stays.
func (c *fakeCore) restart() *Feature {
	c.t.Helper()
	c.closed, c.work, c.changes = false, nil, 0
	c.f = New(c.t.Context(), make(chan struct{}, 1), c)
	c.f.Load(copied(c.t, c.saved))
	return c.f
}

func copied[T any](t *testing.T, v T) (out T) {
	t.Helper()
	data, err := json.Marshal(v)
	noErr(t, err)
	noErr(t, json.Unmarshal(data, &out))
	return out
}

// settle runs what waits in the background, also what that starts.
func (c *fakeCore) settle() {
	for len(c.work) > 0 {
		run := c.work[0]
		c.work = c.work[1:]
		run()
	}
}

// check is one check of the loop, with all that it starts.
func (c *fakeCore) check() {
	c.f.checkAll()
	c.settle()
}

// end ends the turn of a Thread in state.
func (c *fakeCore) end(thread string, state ThreadState) {
	c.threads[thread].State, c.threads[thread].Busy = state, false
}

// free fails the test when the lock of the routines is held.
func (c *fakeCore) free(what string) {
	c.t.Helper()
	if !c.f.mu.TryLock() {
		c.t.Errorf("%s was called with the lock of the routines held", what)
		return
	}
	c.f.mu.Unlock()
}

func (c *fakeCore) Now() time.Time { return c.now }

func (c *fakeCore) Go(_ string, run func()) bool {
	if c.closed {
		return false
	}
	c.work = append(c.work, run)
	return true
}

func (c *fakeCore) BeginChange() (func(), error) {
	if c.closed {
		return nil, feature.ErrShuttingDown
	}
	if c.backup != nil {
		return nil, c.backup
	}
	c.changes++
	return func() { c.changes-- }, nil
}

func (c *fakeCore) AwaitChange() (func(), error) {
	c.free("AwaitChange")
	if c.backup != nil && c.ended != nil {
		c.ended()
	}
	return c.BeginChange()
}

func (c *fakeCore) ProjectDir(id string) (string, error) {
	if dir := c.projects[id]; dir != "" {
		return dir, nil
	}
	return "", feature.Errorf(http.StatusNotFound, "project not found")
}

func (c *fakeCore) RoutineEventsOn() bool            { return c.events }
func (c *fakeCore) NewThreadModel() (string, string) { return "fake", "m1" }

func (c *fakeCore) CheckModel(_, model string) error {
	if model != "m1" {
		return feature.Errorf(http.StatusBadRequest, "model %q is not offered", model)
	}
	return nil
}

func (c *fakeCore) RunPlace(_ string, asked Place) (*store.WebPlace, error) {
	switch asked.Mode {
	case "worktree":
		return &store.WebPlace{Mode: asked.Mode, Base: asked.Base, Remote: asked.Remote}, nil
	case "", "current":
		return nil, nil
	}
	return nil, feature.Errorf(http.StatusBadRequest, "no such place")
}

func (c *fakeCore) SaveRoutines(changed map[string]*store.WebRoutine, project string) error {
	if c.saveErr != nil {
		return c.saveErr
	}
	if project != "" && c.projects[project] == "" {
		return feature.Errorf(http.StatusNotFound, "project not found")
	}
	for id, r := range changed {
		if r == nil {
			delete(c.saved, id)
			continue
		}
		c.saved[id] = copied(c.t, *r)
	}
	return nil
}

func (c *fakeCore) TellNextRuns(runs []NextRun) { c.told = runs }

func (c *fakeCore) RunThread(id string, _ bool) Thread {
	if s := c.threads[id]; s != nil {
		return s.Thread
	}
	return Thread{}
}

func (c *fakeCore) RunProgress(run Run) Progress {
	s := c.threads[run.Thread]
	if s == nil {
		return Progress{State: ThreadGone}
	}
	s.last = run
	return s.Progress
}

func (c *fakeCore) StartRun(r store.WebRoutine, name, prompt string) (string, error) {
	c.free("StartRun")
	if c.changes == 0 {
		c.t.Error("a run started outside a change")
	}
	if c.startErr != nil && c.unmade {
		return "", c.startErr
	}
	c.runs = append(c.runs, fakeRun{r, name, prompt})
	id := fmt.Sprintf("thread-%d", len(c.runs))
	c.threads[id] = &fakeThread{Thread: Thread{Busy: true}, Progress: Progress{State: ThreadWorks, Began: c.now}}
	return id, c.startErr
}

func (c *fakeCore) StopRun(thread, detail string) error {
	c.free("StopRun")
	c.stops = append(c.stops, thread+": "+detail)
	return c.stopErr
}

func (c *fakeCore) RoutineChanged(id string) {
	c.free("RoutineChanged")
	c.changed = append(c.changed, id)
}

func (c *fakeCore) RunWorktrees(string) int { return c.worktrees }

func (c *fakeCore) RepoEvents(string, store.RoutineSchedule) ([]Event, error) {
	c.free("RepoEvents")
	c.reads++
	return c.repo, c.repoErr
}

func noErr(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func statusOf(err error) int {
	var e *feature.Error
	if errors.As(err, &e) {
		return e.Status
	}
	return 0
}

func hourly(name string) Input {
	return Input{Name: &name, Prompt: new("check the dependencies"), Model: new("m1"), Schedule: &store.RoutineSchedule{Kind: store.ScheduleHours, Hours: 1}}
}

func (c *fakeCore) create(in Input) Routine {
	c.t.Helper()
	r, err := c.f.Create("p", in, nil)
	noErr(c.t, err)
	return r
}

// routine is the routine id as listed.
func (c *fakeCore) routine(id string) Routine {
	c.t.Helper()
	for _, r := range c.f.List("") {
		if r.ID == id {
			return r
		}
	}
	c.t.Fatalf("routine %s is not listed", id)
	return Routine{}
}

// fire runs id now and gives the run once its Thread is made, or it is skipped.
func (c *fakeCore) fire(id string) store.WebRoutineRun {
	c.t.Helper()
	_, err := c.f.Fire(id, nil)
	noErr(c.t, err)
	c.settle()
	return c.routine(id).Runs[0]
}

var _ Core = (*fakeCore)(nil)
