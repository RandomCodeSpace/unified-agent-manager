package web

import (
	"cmp"
	"maps"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Routines are recurring work in a Project (docs/guide/agents-and-automation.md): on its schedule, in
// the service's local time, a routine starts a normal Task with its prompt and
// model. A run never overlaps the previous one, a day allows at most
// MaxRunsPerDay runs, and a turn still running after MaxMinutes is cancelled.
// A run in a new worktree waits while maxRoutineWorktrees of the routine's
// earlier ones are on disk. A firing missed while the service was down runs
// once when it starts. A one-time routine is off after its firing (DoneRun),
// and one that would start more than maxOnceLate after its time does not run.

// Run outcomes. A run is running from its firing until its Task's turn ends.
const (
	RunRunning   = "running"
	RunFinished  = "finished"
	RunFailed    = "failed"
	RunCancelled = "cancelled"
	RunTimeLimit = "time_limit"
	RunSkipped   = "skipped"
)

// Run triggers: the schedule, the schedule's firing missed while the service
// was down (run once on start), or Run now.
const (
	TriggerSchedule = "schedule"
	TriggerMissed   = "missed"
	TriggerManual   = "manual"
)

// routineState is the scheduler's state.
//
// mu guards list and active and orders routine writes to sessions.json, which
// are made while holding it. It is taken before Manager.mu, never while
// holding it, a Task's op or projectMu; RemoveProject takes it after
// projectMu.
type routineState struct {
	mu     sync.Mutex
	list   map[string]*store.WebRoutine
	active map[string]*activeRun
	// started is when the service loaded the routines: a firing due before it
	// was missed while the service was down.
	started time.Time
	kick    chan struct{}
	// unsaved are the routines whose held state a failed write left off the
	// disk: the next write takes them too (saveRoutinesLocked).
	unsaved map[string]bool
}

// keepLocked is called before a change of the held routines that must not
// stand unsaved; restore puts them back as they were. The caller holds mu
// over both.
func (rs *routineState) keepLocked() (restore func()) {
	list, active := make(map[string]store.WebRoutine, len(rs.list)), maps.Clone(rs.active)
	for id, r := range rs.list {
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
			*rs.list[id] = r
		}
		rs.active = active
	}
}

// Routine is a routine as the browser sees it; Runs is newest first. Place is
// where each run's Task works: absent is the Project's folder, else a new
// worktree for every run (mode worktree, with its base). Budget is the budget
// each run's Task starts with (credits, quota_percent); absent is none.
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
	MaxRunsPerDay int                   `json:"max_runs_per_day"`
	MaxMinutes    int                   `json:"max_minutes"`
	Place         *PlaceRequest         `json:"place,omitempty"`
	Budget        *store.Budget         `json:"budget,omitempty"`
	CreatedAt     time.Time             `json:"created_at"`
	NextRun       time.Time             `json:"next_run,omitzero"`
	DoneRun       string                `json:"done_run,omitempty"`
	Runs          []store.WebRoutineRun `json:"runs"`
}

var errRoutineNotFound = newError(http.StatusNotFound, "routine not found")

func routineView(r *store.WebRoutine) Routine {
	runs := slices.Clone(r.Runs)
	slices.Reverse(runs)
	if runs == nil {
		runs = []store.WebRoutineRun{}
	}
	return Routine{ID: r.ID, ProjectID: r.ProjectID, Name: r.Name, Prompt: r.Prompt, Provider: r.Provider, Model: r.Model, Schedule: r.Schedule,
		Enabled: r.Enabled, Mode: string(r.Mode), Autopilot: r.Autopilot, MaxRunsPerDay: r.MaxRunsPerDay, MaxMinutes: r.MaxMinutes, Place: routinePlace(r.Place), Budget: r.Budget, CreatedAt: r.CreatedAt, NextRun: r.NextRun, DoneRun: r.DoneRun, Runs: runs}
}

// routinePlace is a routine's stored place as the place each run's Task is
// created with; nil is the Project's folder.
func routinePlace(p *store.WebPlace) *PlaceRequest {
	if p == nil {
		return nil
	}
	return &PlaceRequest{Mode: p.Mode, Base: p.Base, Remote: p.Remote}
}

// routinePlaceText says where a routine's runs work, in the routine form's
// words; a No Project (scratch) routine's runs each get a new folder.
func routinePlaceText(p *PlaceRequest, scratch bool) string {
	switch {
	case scratch:
		return "New folder for each run"
	case p == nil:
		return "Project folder"
	case p.Base != "":
		return "New worktree from " + p.Base
	}
	return "New worktree"
}

// loadRoutines takes the stored routines at Start. The latest run still
// running when the service stopped is resolved from its Task by the first
// check, or failed when it had no Task yet; skips recorded after it do not
// change that. An enabled routine without a next run gets one; a one-time one
// takes its time, also when that has passed (fireOnceLocked), and stays off
// once it is done.
func (m *Manager) loadRoutines(cfg store.Config) {
	now := m.now()
	rs := &m.routines
	rs.mu.Lock()
	defer rs.mu.Unlock()
	rs.list, rs.active, rs.started = map[string]*store.WebRoutine{}, map[string]*activeRun{}, now
	rs.kick = make(chan struct{}, 1)
	var changed []string
	for _, id := range slices.Sorted(maps.Keys(cfg.WebRoutines)) {
		r := cfg.WebRoutines[id]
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
			if run.Outcome != RunSkipped && run.At.In(now.Location()).Format(time.DateOnly) == day {
				launches++
			}
			if run.Outcome == RunRunning {
				latest = i
			}
		}
		r.RunsOnDay = max(r.RunsOnDay, launches)
		for i := range r.Runs {
			run := &r.Runs[i]
			if run.Outcome == RunRunning && (run.TaskID == "" || i != latest) {
				run.Outcome, run.Reason, run.EndedAt = RunFailed, "the uam web service stopped before the thread started", now
				dirty = true
			}
			if run.TaskID != "" {
				r.LastTask = store.RoutineTask{RunID: run.ID, TaskID: run.TaskID, At: run.At, Outcome: run.Outcome}
			}
		}
		if run := r.LastTask; run.TaskID != "" && run.Outcome == RunRunning {
			started := run.At
			m.mu.Lock()
			if s := m.sessions[run.TaskID]; s != nil && len(s.turn.timings) == 0 {
				started = now // it still waits to start
			}
			m.mu.Unlock()
			rs.active[id] = &activeRun{runID: run.RunID, taskID: run.TaskID, started: started}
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
		rs.list[id] = &r
		if dirty {
			changed = append(changed, id)
		}
	}
	_ = m.saveRoutinesLocked(changed...) // the next check tries again
}

// saveRoutinesLocked writes the routines ids as held, with those an earlier
// write left unsaved, and tells the pages what runs next. A failed write is logged and tried again by the next
// check, unless the caller puts the routines back (keepLocked). The caller
// holds routines.mu.
func (m *Manager) saveRoutinesLocked(ids ...string) error {
	rs := &m.routines
	if rs.unsaved == nil {
		rs.unsaved = map[string]bool{}
	}
	for _, id := range ids {
		rs.unsaved[id] = true
	}
	routines := make(map[string]*store.WebRoutine, len(rs.unsaved))
	for id := range rs.unsaved {
		routines[id] = rs.list[id]
	}
	err := m.storeRoutines(routines)
	if err != nil {
		log.Warn("save routines failed", "error", err)
		return err
	}
	clear(rs.unsaved)
	m.tellNextRuns()
	return nil
}

// storeRoutines writes routines by their ID, or deletes those that are nil.
func (m *Manager) storeRoutines(routines map[string]*store.WebRoutine) error {
	if len(routines) == 0 {
		return nil
	}
	return m.store.Update(func(cfg *store.Config) error {
		for id, r := range routines {
			if r == nil {
				delete(cfg.WebRoutines, id)
				continue
			}
			if cfg.WebRoutines == nil {
				cfg.WebRoutines = map[string]store.WebRoutine{}
			}
			cfg.WebRoutines[id] = *r
		}
		return nil
	})
}

// errRoutineNotSaved refuses a change of a routine that could not be saved:
// the routine is as it was.
func errRoutineNotSaved(err error) error {
	return newError(http.StatusServiceUnavailable, "the routine is as it was: UAM could not save the change: %s", shortError(err))
}

// Routines lists a Project's routines, oldest first.
func (m *Manager) Routines(projectID string) ([]Routine, error) {
	m.mu.Lock()
	known := m.projects[projectID] != nil
	m.mu.Unlock()
	if !known {
		return nil, errProjectNotFound
	}
	return m.listRoutines(projectID), nil
}

// AllRoutines lists every Project's routines, oldest first.
func (m *Manager) AllRoutines() []Routine {
	return m.listRoutines("")
}

// listRoutines lists projectID's routines, or every routine when it is
// empty, oldest first.
func (m *Manager) listRoutines(projectID string) []Routine {
	rs := &m.routines
	rs.mu.Lock()
	defer rs.mu.Unlock()
	out := []Routine{}
	for _, r := range rs.list {
		if projectID == "" || r.ProjectID == projectID {
			out = append(out, routineView(r))
		}
	}
	slices.SortFunc(out, func(a, b Routine) int { return cmp.Or(a.CreatedAt.Compare(b.CreatedAt), strings.Compare(a.ID, b.ID)) })
	return out
}

// forgetRoutinesLocked drops a removed Project's routines; RemoveProject
// deletes them from the store in its own write. The caller holds
// routines.mu.
func (m *Manager) forgetRoutinesLocked(projectID string) {
	for id, r := range m.routines.list {
		if r.ProjectID == projectID {
			delete(m.routines.list, id)
			delete(m.routines.active, id)
		}
	}
	m.tellNextRuns()
}

func (s *Server) routineRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/routines", s.handleAllRoutines)
	mux.HandleFunc("GET /api/projects/{id}/routines", s.handleRoutines)
	mux.HandleFunc("POST /api/projects/{id}/routines", s.handleCreateRoutine)
	mux.HandleFunc("PATCH /api/routines/{id}", s.handleUpdateRoutine)
	mux.HandleFunc("DELETE /api/routines/{id}", s.handleDeleteRoutine)
	mux.HandleFunc("POST /api/routines/{id}/run", s.handleRunRoutine)
}

func (s *Server) handleRoutines(w http.ResponseWriter, r *http.Request) {
	list, err := s.m.Routines(r.PathValue("id"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"routines": list})
}

func (s *Server) handleAllRoutines(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"routines": s.m.AllRoutines()})
}

func (s *Server) handleCreateRoutine(w http.ResponseWriter, r *http.Request) {
	var body RoutineInput
	if !decodeBody(w, r, &body) {
		return
	}
	respond(w, http.StatusCreated)(s.m.CreateRoutine(r.PathValue("id"), body))
}

func (s *Server) handleUpdateRoutine(w http.ResponseWriter, r *http.Request) {
	var body RoutineInput
	if !decodeBody(w, r, &body) {
		return
	}
	respond(w, http.StatusOK)(s.m.UpdateRoutine(r.PathValue("id"), body))
}

func (s *Server) handleDeleteRoutine(w http.ResponseWriter, r *http.Request) {
	writeNoContent(w, s.m.DeleteRoutine(r.PathValue("id")))
}

func (s *Server) handleRunRoutine(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusAccepted)(s.m.RunRoutine(r.PathValue("id")))
}
