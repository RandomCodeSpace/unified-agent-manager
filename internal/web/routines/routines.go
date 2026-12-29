// Package routines runs recurring work of a Project
// (docs/guide/agents-and-automation.md): on its schedule, in the service's
// local time, or on an event of the Project's repository, a routine starts a
// normal Thread with its prompt and model. A run never overlaps the previous
// one, a day allows at most MaxRunsPerDay runs, and a turn still running after
// MaxMinutes is cancelled. A run in a new worktree waits while maxWorktrees of
// the routine's earlier ones are on disk. A firing missed while the service was
// down runs once when it starts. A one-time routine is off after its firing
// (DoneRun), and one that would start more than maxOnceLate after its time does
// not run.
//
// The package has the list, the timer, the runs, the events seen and the
// routes. It does not make a Thread and knows none of its parts: the service
// starts and stops the Thread of a run, and says how it is (Core). It does not
// read a repository, and it is not the tool with which an agent changes a
// routine.
//
// Feature.mu guards the state and orders the writes of the routines to the
// file, which are made while it is held. The holder can call Core, whose
// methods take the service's own lock; so the service never calls this package
// with that lock held. The service can call it with the locks that it takes
// before its own (of the Projects, and of one operation with a Thread), so the
// holder of Feature.mu never waits for these: Core says which methods do.
package routines

import (
	"cmp"
	"context"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// Core is what routines need of the service. AwaitChange, StartRun, StopRun
// and RepoEvents can take long or wait for a Thread, and RoutineChanged asks the
// routines, so they are called without Feature.mu; each other method can be
// called with it.
type Core interface {
	// Now is the service's time.
	Now() time.Time
	// Go runs run in the background, and its stop waits for it; false when the
	// service stops, and run does not start. what names it in the log after a
	// panic.
	Go(what string, run func()) bool
	// BeginChange marks work that a backup must not cut in two: none starts
	// until done. While one runs, the work is refused with the reason. Work that
	// began may begin more inside it.
	BeginChange() (done func(), err error)
	// AwaitChange is BeginChange that waits for the backup to end. It fails only
	// when the service stops.
	AwaitChange() (done func(), err error)

	// ProjectDir is the folder of a Project; any other is not found.
	ProjectDir(id string) (string, error)
	// RoutineEventsOn is the setting for routines on an event.
	RoutineEventsOn() bool
	// NewThreadModel is the model that a new Thread starts with.
	NewThreadModel() (provider, model string)
	// CheckModel refuses a model that the provider does not offer.
	CheckModel(provider, model string) error
	// RunPlace is what a routine of the Project keeps for the place asked for, or
	// why its runs cannot work there; nil is the Project's folder.
	RunPlace(project string, asked Place) (*store.WebPlace, error)

	// SaveRoutines writes routines to the file by their ID, and deletes those
	// that are nil. When project is not "", it must be in the file: else nothing
	// is saved, and the answer is a feature.Error.
	SaveRoutines(routines map[string]*store.WebRoutine, project string) error
	// TellNextRuns gives the pages the coming runs, when they changed.
	TellNextRuns(runs []NextRun)

	// RunThread is the Thread id as it is now; limited says that its run was
	// asked to stop at its limit.
	RunThread(id string, limited bool) Thread
	// RunProgress is how the Thread of run is, for the end of the run. In the
	// same step it fails a Thread whose turn was interrupted, and ends the wait
	// for another try that the limit of the run does not allow.
	RunProgress(run Run) Progress
	// StartRun makes the Thread of a run of r, named name, and sends it prompt.
	// The answer can have the Thread and an error: it was made, and did not
	// start.
	StartRun(r store.WebRoutine, name, prompt string) (thread string, err error)
	// StopRun stops the turn of a run at its limit; detail says so in the Thread.
	StopRun(thread, detail string) error
	// RoutineChanged takes from the Threads of a routine that was changed what
	// OwnerDevices does not allow them any more.
	RoutineChanged(id string)
	// RunWorktrees counts the worktrees of the routine's runs that are on disk.
	RunWorktrees(routine string) int
	// RepoEvents are the events of the schedule in the repository of dir, oldest
	// first.
	RepoEvents(dir string, s store.RoutineSchedule) ([]Event, error)
}

// Thread is the Thread of an earlier run at one moment. The zero value is one
// that is deleted.
type Thread struct {
	// Unbegun is set while its first turn did not begin.
	Unbegun bool
	// Busy is set while it works, or waits for something but its owner.
	Busy bool
	// Outcome is what its agent said that it came to, "" when it did not.
	Outcome string
}

// Run is a run that goes on in its Thread. Its time counts from Started, which
// is the start of the Thread's first turn once Began is set.
type Run struct {
	Thread       string
	Now, Started time.Time
	Began        bool
	Limit        time.Duration
	// Limited is set once the run was asked to stop at its limit.
	Limited bool
}

// Progress is how the Thread of a run is.
type Progress struct {
	State ThreadState
	// Reason says why, for ThreadFailed and ThreadUnsent.
	Reason string
	// Began is the start of its first turn, zero before.
	Began time.Time
}

// ThreadState is what the end of a run depends on.
type ThreadState int

const (
	// ThreadWorks is also a Thread that waits for something but its owner.
	ThreadWorks ThreadState = iota
	// ThreadWaits did not start its first turn: a place, or a backup, holds it.
	ThreadWaits
	// ThreadGoesOn has no turn now, and UAM starts the next one by itself: after
	// a failure, or at the next start of the service.
	ThreadGoesOn
	ThreadDone
	ThreadStopped
	ThreadFailed
	// ThreadOverdue waited for another try until the limit of the run.
	ThreadOverdue
	// ThreadUnsent did not get its first message.
	ThreadUnsent
	ThreadGone
)

// Feature is the routines of all Projects.
type Feature struct {
	ctx  context.Context
	core Core
	// wake makes Run check at once. The service sends to it with its own lock
	// held.
	wake chan struct{}

	mu     sync.Mutex
	list   map[string]*store.WebRoutine
	active map[string]*activeRun
	// started is when the service loaded the routines: a firing due before it
	// was missed while the service was down.
	started time.Time
	// unsaved are the routines whose held state a failed write left off the
	// disk: the next write takes them too (save).
	unsaved map[string]bool
}

// New builds the routines over core. They run until ctx ends. A value in wake,
// which has room for one, makes Run check at once.
func New(ctx context.Context, wake chan struct{}, core Core) *Feature {
	return &Feature{ctx: ctx, core: core, wake: wake, list: map[string]*store.WebRoutine{}, active: map[string]*activeRun{}, unsaved: map[string]bool{}}
}

// keep is called before a change of the held routines that must not stand
// unsaved; restore puts them back as they were. The caller holds mu over both.
func (f *Feature) keep() (restore func()) {
	list, active := make(map[string]store.WebRoutine, len(f.list)), maps.Clone(f.active)
	for id, r := range f.list {
		kept := *r
		kept.Runs = slices.Clone(r.Runs)
		if r.Events != nil {
			events := *r.Events
			events.Seen = slices.Clone(events.Seen)
			kept.Events = &events
		}
		list[id] = kept
	}
	return func() {
		for id, r := range list {
			*f.list[id] = r
		}
		f.active = active
	}
}

// Routine is a routine as the browser sees it; Runs is newest first. Place is
// where each run's Thread works: absent is the Project's folder, else a new
// worktree for every run (mode worktree, with its base). Budget is the budget
// each run's Thread starts with (credits, quota_percent); absent is none.
// DoneRun is the run that used up a one-time routine; absent until then.
type Routine struct {
	ID            string                `json:"id"`
	ProjectID     string                `json:"project_id"`
	Name          string                `json:"name"`
	Prompt        string                `json:"prompt"`
	Provider      string                `json:"provider"`
	Model         string                `json:"model"`
	Schedule      store.RoutineSchedule `json:"schedule"`
	Enabled       bool                  `json:"enabled"`
	Mode          string                `json:"mode"`
	Autopilot     bool                  `json:"autopilot"`
	Subagents     bool                  `json:"subagents"`
	MyComputer    bool                  `json:"my_computer"`
	MyBrowser     bool                  `json:"my_browser"`
	MaxRunsPerDay int                   `json:"max_runs_per_day"`
	MaxMinutes    int                   `json:"max_minutes"`
	Place         *Place                `json:"place,omitempty"`
	Budget        *store.Budget         `json:"budget,omitempty"`
	CreatedAt     time.Time             `json:"created_at"`
	NextRun       time.Time             `json:"next_run,omitzero"`
	DoneRun       string                `json:"done_run,omitempty"`
	Runs          []store.WebRoutineRun `json:"runs"`
}

// Place is where the runs of a routine work: the Project's folder, or a new
// worktree from Base, and with Remote from origin's copy of it. Branch is only
// in what a page can send: no routine takes one.
type Place struct {
	Mode   string `json:"mode"`
	Base   string `json:"base,omitempty"`
	Branch string `json:"branch,omitempty"`
	Remote bool   `json:"remote,omitempty"`
}

var errNotFound = feature.Errorf(http.StatusNotFound, "routine not found")

func view(r *store.WebRoutine) Routine {
	runs := slices.Clone(r.Runs)
	slices.Reverse(runs)
	if runs == nil {
		runs = []store.WebRoutineRun{}
	}
	var place *Place
	if p := r.Place; p != nil {
		place = &Place{Mode: p.Mode, Base: p.Base, Remote: p.Remote}
	}
	return Routine{ID: r.ID, ProjectID: r.ProjectID, Name: r.Name, Prompt: r.Prompt, Provider: r.Provider, Model: r.Model, Schedule: r.Schedule,
		Enabled: r.Enabled, Mode: string(r.Mode), Autopilot: r.Autopilot, Subagents: !r.NoSubagents, MyComputer: r.MyComputer, MyBrowser: r.MyBrowser, MaxRunsPerDay: r.MaxRunsPerDay, MaxMinutes: r.MaxMinutes, Place: place, Budget: r.Budget, CreatedAt: r.CreatedAt, NextRun: r.NextRun, DoneRun: r.DoneRun, Runs: runs}
}

// Load takes the saved routines, by their ID, once the service has its
// Threads. The latest run still running when the service stopped is resolved
// from its Thread by the first check, or failed when it had no Thread yet;
// skips recorded after it do not change that. An enabled routine without a next
// run gets one; a one-time one takes its time, also when that has passed
// (fireOnce), and stays off once it is done.
func (f *Feature) Load(saved map[string]store.WebRoutine) {
	now := f.core.Now()
	f.mu.Lock()
	defer f.mu.Unlock()
	f.list, f.active, f.started = map[string]*store.WebRoutine{}, map[string]*activeRun{}, now
	var changed []string
	for _, id := range slices.Sorted(maps.Keys(saved)) {
		r := saved[id]
		dirty := false
		// Older saves have only the visible attempts. Recover what remains
		// without reducing a count that already includes evicted launches.
		day := now.Format(time.DateOnly)
		if r.RunDay != day {
			r.RunDay, r.RunsOnDay = day, 0
		}
		launches := 0
		latest := -1
		for i, run := range r.Runs {
			if run.Outcome != skipped && run.At.In(now.Location()).Format(time.DateOnly) == day {
				launches++
			}
			if run.Outcome == running {
				latest = i
			}
		}
		r.RunsOnDay = max(r.RunsOnDay, launches)
		for i := range r.Runs {
			run := &r.Runs[i]
			if run.Outcome == running && (run.TaskID == "" || i != latest) {
				run.Outcome, run.Reason, run.EndedAt = failed, "the uam web service stopped before the thread started", now
				dirty = true
			}
			if run.TaskID != "" {
				r.LastTask = store.RoutineTask{RunID: run.ID, TaskID: run.TaskID, At: run.At, Outcome: run.Outcome}
			}
		}
		if run := r.LastTask; run.TaskID != "" && run.Outcome == running {
			started := run.At
			if f.core.RunThread(run.TaskID, false).Unbegun {
				started = now // it still waits to start
			}
			f.active[id] = &activeRun{id: run.RunID, thread: run.TaskID, started: started}
		}
		if r.Enabled && r.DoneRun != "" {
			r.Enabled, r.NextRun = false, time.Time{}
			dirty = true
		}
		if r.Enabled && r.NextRun.IsZero() {
			if r.NextRun = nextRun(r.Schedule, time.Time{}, now); r.NextRun.IsZero() {
				r.NextRun = onceMoments(r.Schedule, now.Location())[0]
			}
			dirty = true
		}
		f.list[id] = &r
		if dirty {
			changed = append(changed, id)
		}
	}
	_ = f.save(changed...) // the next check tries again
}

// save writes the routines ids as held, with those an earlier write left
// unsaved, and tells the pages what runs next. A failed write is logged and
// tried again by the next check, unless the caller puts the routines back
// (keep). The caller holds mu.
func (f *Feature) save(ids ...string) error {
	for _, id := range ids {
		f.unsaved[id] = true
	}
	routines := make(map[string]*store.WebRoutine, len(f.unsaved))
	for id := range f.unsaved {
		routines[id] = f.list[id]
	}
	if len(routines) > 0 {
		if err := f.core.SaveRoutines(routines, ""); err != nil {
			log.Warn("save routines failed", "error", err)
			return err
		}
	}
	clear(f.unsaved)
	f.tellNextRuns()
	return nil
}

// errNotSaved refuses a change of a routine that could not be saved: the
// routine is as it was.
func errNotSaved(err error) error {
	return feature.Errorf(http.StatusServiceUnavailable, "the routine is as it was: UAM could not save the change: %s", feature.ShortError(err))
}

// List lists the routines of a Project, or of every one for "", oldest first.
func (f *Feature) List(projectID string) []Routine {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := []Routine{}
	for _, r := range f.list {
		if projectID == "" || r.ProjectID == projectID {
			out = append(out, view(r))
		}
	}
	slices.SortFunc(out, func(a, b Routine) int { return cmp.Or(a.CreatedAt.Compare(b.CreatedAt), strings.Compare(a.ID, b.ID)) })
	return out
}

// RemoveProject runs remove, which takes a Project and its routines out of the
// file in one write, and then forgets the routines. No routine is made, changed
// or fired meanwhile. When remove fails, they all stay.
func (f *Feature) RemoveProject(projectID string, remove func() error) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := remove(); err != nil {
		return err
	}
	for id, r := range f.list {
		if r.ProjectID == projectID {
			delete(f.list, id)
			delete(f.active, id)
		}
	}
	f.tellNextRuns()
	return nil
}

// Routes registers the routines' HTTP routes.
func (f *Feature) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/routines", f.handleAll)
	mux.HandleFunc("GET /api/projects/{id}/routines", f.handleList)
	mux.HandleFunc("POST /api/projects/{id}/routines", f.handleCreate)
	mux.HandleFunc("PATCH /api/routines/{id}", f.handleUpdate)
	mux.HandleFunc("DELETE /api/routines/{id}", f.handleDelete)
	mux.HandleFunc("POST /api/routines/{id}/run", f.handleRun)
}

func (f *Feature) handleList(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, err := f.core.ProjectDir(id); err != nil {
		feature.WriteFailure(w, err)
		return
	}
	feature.WriteJSON(w, http.StatusOK, map[string]any{"routines": f.List(id)})
}

func (f *Feature) handleAll(w http.ResponseWriter, _ *http.Request) {
	feature.WriteJSON(w, http.StatusOK, map[string]any{"routines": f.List("")})
}

func (f *Feature) handleCreate(w http.ResponseWriter, r *http.Request) {
	var body Input
	if !feature.DecodeBody(w, r, &body) {
		return
	}
	feature.Respond(w, http.StatusCreated)(f.Create(r.PathValue("id"), body, nil))
}

func (f *Feature) handleUpdate(w http.ResponseWriter, r *http.Request) {
	var body Input
	if !feature.DecodeBody(w, r, &body) {
		return
	}
	feature.Respond(w, http.StatusOK)(f.Update(r.PathValue("id"), body, nil))
}

func (f *Feature) handleDelete(w http.ResponseWriter, r *http.Request) {
	if err := f.Delete(r.PathValue("id"), nil); err != nil {
		feature.WriteFailure(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (f *Feature) handleRun(w http.ResponseWriter, r *http.Request) {
	feature.Respond(w, http.StatusAccepted)(f.Fire(r.PathValue("id"), nil))
}
