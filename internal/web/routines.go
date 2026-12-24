package web

import (
	"cmp"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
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

// Routine defaults for a create that leaves them out.
const (
	defaultRoutineRunsPerDay = 24
	defaultRoutineMinutes    = 30
	// maxRoutineNameRunes leaves room in a Task name for " · " and the date.
	maxRoutineNameRunes = maxNameRunes - 20
	// routineCancelRetry is how long a run over its time limit waits before
	// asking again to cancel a turn that is still running.
	routineCancelRetry = time.Minute
	// maxRoutineWorktrees is how many worktrees of a routine's earlier runs
	// may still be on disk when a run of it starts in a new one: at that many
	// the firing is skipped. Nothing is removed to make room.
	maxRoutineWorktrees = 10
	// maxOnceLate is how long after its time a one-time routine still runs.
	maxOnceLate = 12 * time.Hour
)

// routineTick is how often the scheduler checks for due firings and ended
// runs; a var for tests.
var routineTick = 10 * time.Second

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

// activeRun is a routine's running run. taskID is empty while its Task is
// being created; limited is set once the time limit asked to cancel it.
//
// started is when its first turn began, from which the time limit counts:
// until then the launch, moved on while the Thread waits to start. began is
// set once it is the turn's.
type activeRun struct {
	runID, taskID string
	started       time.Time
	began         bool
	limited       bool
	cancelAt      time.Time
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

// RoutineInput is the body of a routine's create (every field but Model,
// Enabled, Mode, Autopilot, Place, Budget and the limits required) or edit
// (only the fields given change). Place takes mode current (the Project's
// folder, also when a create leaves it out) or worktree, with its base.
// Budget takes credits and quota_percent as a Thread's budget does: a limit
// left out keeps its value (none in a create), zero removes it.
type RoutineInput struct {
	Name          *string                `json:"name"`
	Prompt        *string                `json:"prompt"`
	Model         *string                `json:"model"`
	Schedule      *store.RoutineSchedule `json:"schedule"`
	Enabled       *bool                  `json:"enabled"`
	Mode          *string                `json:"mode"`
	Autopilot     *bool                  `json:"autopilot"`
	MaxRunsPerDay *int                   `json:"max_runs_per_day"`
	MaxMinutes    *int                   `json:"max_minutes"`
	Place         *PlaceRequest          `json:"place"`
	Budget        *RoutineBudget         `json:"budget"`
}

// RoutineBudget is the limits of a routine's budget a create or an edit
// sets; one left out is unchanged.
type RoutineBudget struct {
	Credits      *float64 `json:"credits"`
	QuotaPercent *float64 `json:"quota_percent"`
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

// nextRun is a schedule's first firing after now. Every N hours steps from
// prev, the firing just due, or from now when there is none; the other kinds
// take the next clock time on a day they allow, in now's location
// (clockMoments). It is zero for a one-time schedule whose time has passed.
func nextRun(s store.RoutineSchedule, prev, now time.Time) time.Time {
	if s.Event() {
		// An event routine polls at once, then every routineEventPoll.
		if prev.IsZero() {
			return now
		}
		return now.Add(routineEventPoll)
	}
	if s.Kind == store.ScheduleHours {
		step := time.Duration(s.Hours) * time.Hour
		if prev.IsZero() {
			return now.Truncate(time.Minute).Add(step)
		}
		next := prev.Add(step)
		if !next.After(now) {
			next = next.Add(step * (now.Sub(next)/step + 1))
		}
		return next
	}
	if s.Kind == store.ScheduleOnce {
		for _, t := range onceMoments(s, now.Location()) {
			if t.After(now) {
				return t
			}
		}
		return time.Time{}
	}
	hour, minute, _ := s.Clock()
	for d := 0; d <= 7; d++ {
		// The first one: a time that comes twice runs once.
		t := clockMoments(now.Year(), now.Month(), now.Day()+d, hour, minute, now.Location())[0]
		if !t.After(now) {
			continue
		}
		switch wd := t.Weekday(); {
		case s.Kind == store.ScheduleWeekdays && (wd == time.Saturday || wd == time.Sunday):
			continue
		case s.Kind == store.ScheduleWeekly && int(wd) != s.Weekday:
			continue
		}
		return t
	}
	return now.Add(7 * 24 * time.Hour)
}

// onceMoments are the clockMoments of a one-time schedule.
func onceMoments(s store.RoutineSchedule, loc *time.Location) []time.Time {
	day, _ := time.Parse(time.DateOnly, s.Date)
	hour, minute, _ := s.Clock()
	return clockMoments(day.Year(), day.Month(), day.Day(), hour, minute, loc)
}

// clockMoments are the moments at which the clock in loc shows a time: two
// when it goes back over it that day. When it goes forward over it, the time
// never comes, and the moment is that of the change.
func clockMoments(year int, month time.Month, day, hour, minute int, loc *time.Location) []time.Time {
	t := time.Date(year, month, day, hour, minute, 0, 0, loc)
	from, to := t.ZoneBounds()
	_, offset := t.Zone()
	want := time.Date(year, month, day, hour, minute, 0, 0, time.UTC)
	switch shown := t.Add(time.Duration(offset) * time.Second); {
	case shown.After(want):
		return []time.Time{from}
	case shown.Before(want):
		return []time.Time{to}
	}
	// The same time under the offset before, and after, this one.
	under := func(at time.Time) time.Time {
		_, other := at.Zone()
		return t.Add(time.Duration(offset-other) * time.Second)
	}
	if !from.IsZero() {
		if first := under(from.Add(-1)); first.Before(from) {
			return []time.Time{first, t}
		}
	}
	if !to.IsZero() {
		if second := under(to); !second.Before(to) {
			return []time.Time{t, second}
		}
	}
	return []time.Time{t}
}

// routineTaskName is a run's Task name: the routine's name and the firing's
// local date and time.
func routineTaskName(name string, at time.Time) string {
	return name + " · " + at.Format("2006-01-02 15:04")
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

func (m *Manager) routineLoop() {
	ticker := time.NewTicker(routineTick)
	defer ticker.Stop()
	for {
		m.checkRoutines()
		select {
		case <-m.ctx.Done():
			return
		case <-ticker.C:
		case <-m.routines.kick:
		}
	}
}

func (m *Manager) kickRoutines() {
	select {
	case m.routines.kick <- struct{}{}:
	default:
	}
}

// routineStart is a run whose Task is to be created.
type routineStart struct {
	routine store.WebRoutine
	run     store.WebRoutineRun
}

// checkRoutines ends the runs whose Task's turn ended, cancels the turns over
// their time limit, and fires the routines that are due. A due firing moves
// the routine's next run past now first, so a firing missed while the
// service was down runs once, not once per missed firing. When that cannot be
// saved nothing fires, as a restart would fire it again: the next check does.
func (m *Manager) checkRoutines() {
	// What is due while a backup or restore runs fires once it is done
	// (releaseTurnsLocked).
	done, err := m.beginChange()
	if err != nil {
		return
	}
	defer done()
	rs := &m.routines
	// cancels maps each Task over its run's time limit to its stop reason.
	cancels := map[string]string{}
	var starts []routineStart
	var polls []store.WebRoutine
	rs.mu.Lock()
	if len(rs.list) == 0 {
		rs.mu.Unlock()
		return
	}
	now := m.now()
	restore := rs.keepLocked()
	changed := map[string]bool{}
	for _, id := range slices.Sorted(maps.Keys(rs.active)) {
		run, r := rs.active[id], rs.list[id]
		if r == nil {
			delete(rs.active, id)
			continue
		}
		outcome, reason, cancel := m.runOutcome(r, run, now)
		if cancel {
			cancels[run.taskID] = fmt.Sprintf("Stopped at the routine's time limit (%d min)", r.MaxMinutes)
		}
		if outcome != "" {
			endRun(r, run.runID, outcome, reason, now)
			delete(rs.active, id)
			changed[id] = true
		}
	}
	for _, id := range slices.Sorted(maps.Keys(rs.list)) {
		r := rs.list[id]
		if !r.Enabled || r.NextRun.IsZero() || r.NextRun.After(now) {
			continue
		}
		trigger := TriggerSchedule
		if r.NextRun.Before(rs.started) {
			trigger = TriggerMissed
		}
		changed[id] = true
		if r.Schedule.Kind == store.ScheduleOnce {
			if start, ok := m.fireOnceLocked(r, trigger, now); ok {
				starts = append(starts, start)
			}
			continue
		}
		r.NextRun = nextRun(r.Schedule, r.NextRun, now)
		if r.Schedule.Event() {
			if m.Settings().RoutineEvents {
				polls = append(polls, *r)
			} else {
				// Off, it reads nothing; turned on again, it starts from what is there then.
				r.Events = nil
			}
			continue
		}
		if start, ok := m.fireLocked(r, trigger, now); ok {
			starts = append(starts, start)
		}
		changed[id] = true
	}
	if m.saveRoutinesLocked(slices.Sorted(maps.Keys(changed))...) != nil {
		restore()
		starts, polls = nil, nil
	}
	rs.mu.Unlock()
	for _, id := range slices.Sorted(maps.Keys(cancels)) {
		if _, err := m.cancelBecause(id, stopTimeLimit, cancels[id]); err != nil {
			log.Warn("cancel a routine run over its time limit failed", "thread", id, "error", err)
		}
	}
	for _, start := range starts {
		m.goRun(start)
	}
	for _, r := range polls {
		m.mu.Lock()
		if !m.closed {
			m.wg.Add(1)
			go m.pollRoutineEvents(r)
		}
		m.mu.Unlock()
	}
}

// goRun starts a run's Task in the background, unless the service is
// stopping: then the run stays running without a Task, and the next start
// records it as failed. The caller has begun a change, which the run goes on
// with.
func (m *Manager) goRun(start routineStart) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return
	}
	m.wg.Add(1)
	go m.startRun(start, m.markChangeLocked())
}

// runOutcome is how run ended, from its Task's state, or "" while its turn
// runs; cancel asks to cancel a turn over the time limit. The caller holds
// routines.mu.
func (m *Manager) runOutcome(r *store.WebRoutine, run *activeRun, now time.Time) (outcome, reason string, cancel bool) {
	limit := time.Duration(r.MaxMinutes) * time.Minute
	limitReason := fmt.Sprintf("cancelled after the limit of %d %s", r.MaxMinutes, plural(r.MaxMinutes, "minute", "minutes"))
	if run.taskID == "" {
		return "", "", false
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[run.taskID]
	if s == nil {
		return RunFailed, "the thread was deleted", false
	}
	switch {
	case run.began:
	case len(s.turn.timings) > 0:
		run.started, run.began = s.turn.timings[0].StartedAt, true
	case m.waitsLocked(s):
		run.started = now
		return "", "", false
	}
	if !s.routineBusyLocked(run.limited) {
		switch state := s.state(); state {
		case StateCompleted:
			if run.limited {
				return RunTimeLimit, limitReason, false
			}
			return RunFinished, "", false
		case StateCancelled, StateClosed:
			if run.limited {
				return RunTimeLimit, limitReason, false
			}
			return RunCancelled, "stopped in the thread", false
		case StateInterrupted:
			return m.failInterruptedLocked(s)
		case StateFailed:
			if s.retry.pending == nil {
				return RunFailed, cmp.Or(s.detail, "the turn failed"), false
			}
			if now.Sub(run.started) < limit {
				return "", "", false // uam continues the turn (failure_retry.go)
			}
			m.giveUpRetryLocked(s)
			return RunTimeLimit, limitReason, false
		case StateIdle:
			if run.limited {
				return RunTimeLimit, limitReason, false
			}
			reason := "the first message was not sent"
			if s.sends.last != nil && s.sends.last.Error != "" {
				reason = s.sends.last.Error
			}
			return RunFailed, reason, false
		}
	}
	if now.Sub(run.started) < limit || now.Before(run.cancelAt) {
		return "", "", false
	}
	run.limited, run.cancelAt = true, now.Add(routineCancelRetry)
	return "", "", true
}

// routineOverLimit reports whether s is the Thread of a routine's run that
// has reached its time limit. The caller holds neither routines.mu nor mu.
func (m *Manager) routineOverLimit(s *webSession) bool {
	m.mu.Lock()
	id := s.origin.routineID
	m.mu.Unlock()
	rs := &m.routines
	rs.mu.Lock()
	defer rs.mu.Unlock()
	run, r := rs.active[id], rs.list[id]
	return run != nil && r != nil && run.taskID == s.id && m.now().Sub(run.started) >= time.Duration(r.MaxMinutes)*time.Minute
}

// endRun records how r's run runID ended.
func endRun(r *store.WebRoutine, runID, outcome, reason string, now time.Time) {
	if r.LastTask.RunID == runID {
		r.LastTask.Outcome = outcome
	}
	for i := range r.Runs {
		if r.Runs[i].ID == runID {
			r.Runs[i].Outcome, r.Runs[i].Reason, r.Runs[i].EndedAt = outcome, clipRunes(reason, maxDetailRunes), now
		}
	}
}

// fireLocked records a firing of r: skipped while its previous run, or its
// last run's Task, is still working, once the day's runs reached the limit,
// or while maxRoutineWorktrees worktrees of its earlier runs are on disk;
// else running, to be started. The caller holds routines.mu.
func (m *Manager) fireLocked(r *store.WebRoutine, trigger string, now time.Time) (routineStart, bool) {
	id, err := newUUID()
	if err != nil {
		log.Warn("generate routine run id failed", "routine", r.ID, "error", err)
		return routineStart{}, false
	}
	run := store.WebRoutineRun{ID: id, At: now, Trigger: trigger}
	if day := now.Format(time.DateOnly); r.RunDay != day {
		r.RunDay, r.RunsOnDay = day, 0
	}
	switch {
	case m.routines.active[r.ID] != nil || m.lastRunBusy(r):
		run.Outcome, run.Reason, run.EndedAt = RunSkipped, "still running", now
	case r.RunsOnDay >= r.MaxRunsPerDay:
		run.Outcome, run.Reason, run.EndedAt = RunSkipped, fmt.Sprintf("the limit of %d %s a day was reached", r.MaxRunsPerDay, plural(r.MaxRunsPerDay, "run", "runs")), now
	case r.Place != nil && m.routineWorktrees(r.ID) >= maxRoutineWorktrees:
		run.Outcome, run.Reason, run.EndedAt = RunSkipped, fmt.Sprintf("%d earlier runs still have worktrees. Settle those threads, or remove the worktrees in Settings → Projects & worktrees.", maxRoutineWorktrees), now
	default:
		r.RunsOnDay++
		run.Outcome = RunRunning
		m.routines.active[r.ID] = &activeRun{runID: run.ID, started: now}
	}
	addRun(r, run)
	return routineStart{routine: *r, run: run}, run.Outcome == RunRunning
}

// fireOnceLocked is the one firing of a one-time routine that is due: it is
// off after it, whatever a restart or the clock does. Too late, it is recorded
// as missed at its time. The caller holds routines.mu.
func (m *Manager) fireOnceLocked(r *store.WebRoutine, trigger string, now time.Time) (routineStart, bool) {
	due := r.NextRun
	r.Enabled, r.NextRun = false, time.Time{}
	if now.Sub(due) <= maxOnceLate {
		start, ok := m.fireLocked(r, trigger, now)
		r.DoneRun = start.run.ID
		return start, ok
	}
	id, err := newUUID()
	if err != nil {
		log.Warn("generate routine run id failed", "routine", r.ID, "error", err)
		return routineStart{}, false
	}
	r.DoneRun = id
	addRun(r, store.WebRoutineRun{ID: id, At: due, Trigger: TriggerMissed, Outcome: RunSkipped, Reason: "UAM was off until more than 12 hours later", EndedAt: now})
	return routineStart{}, false
}

// addRun adds run to r's history and cuts it to the newest.
func addRun(r *store.WebRoutine, run store.WebRoutineRun) {
	r.Runs = append(r.Runs, run)
	if n := len(r.Runs); n > store.MaxRoutineRuns {
		r.Runs = slices.Clone(r.Runs[n-store.MaxRoutineRuns:])
	}
	log.Info("routine fired", "routine", r.ID, "trigger", run.Trigger, "outcome", run.Outcome)
}

// A paused queue waits for the owner. In particular, Stop pauses it at
// the deadline; its presence alone must not keep a cancelled run open.
func (s *webSession) routineBusyLocked(limited bool) bool {
	// After the deadline, a failed provider list is no evidence of live
	// shells. Keep waiting for work we can still observe.
	if limited && s.subagents.backgroundTasks != nil && !s.subagents.backgroundTasks.Known {
		return busy(s.state()) || s.subagents.running() > 0 || s.asking ||
			s.queue.sending != nil || len(s.queue.prompts) > 0 && !s.queue.paused ||
			slices.ContainsFunc(s.asks.all, func(ix *interaction) bool { return ix.State == agentapi.InteractionPending }) ||
			s.execution.state != nil && s.execution.state.Objective != nil && s.execution.state.Objective.Status == "active"
	}
	if s.queue.paused && !busy(s.state()) && s.subagents.running() == 0 && s.runningBackgroundTasks() == 0 {
		return false
	}
	return s.runsOrWaitsLocked()
}

// lastRunBusy reports whether the Task of r's latest run with one is still
// working, for example on a follow-up the owner sent it.
func (m *Manager) lastRunBusy(r *store.WebRoutine) bool {
	if r.LastTask.TaskID == "" {
		return false
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[r.LastTask.TaskID]
	return s != nil && s.routineBusyLocked(r.LastTask.Outcome == RunTimeLimit)
}

// routineWorktrees counts the worktrees of the routine's runs that are on
// disk, whatever the stage of their Threads: a settled Thread's worktree that
// could not be removed counts, a Thread whose worktree is gone does not. A
// run's Thread keeps the routine's id and its worktree's path until it is
// deleted, so the count does not depend on the runs still listed. A deleted
// Thread's leftover worktree is not counted: nothing ties it to the routine.
// The folders are read after Manager.mu is released.
func (m *Manager) routineWorktrees(id string) int {
	var paths []string
	m.mu.Lock()
	for _, s := range m.sessions {
		if !s.removed && s.origin.routineID == id && s.folder.place != nil && s.folder.place.Worktree != "" {
			paths = append(paths, s.folder.place.Worktree)
		}
	}
	m.mu.Unlock()
	n := 0
	for _, path := range paths {
		if info, err := os.Lstat(path); err == nil && info.IsDir() {
			n++
		}
	}
	return n
}

// startRun creates a run's Task as Create would, in the routine's place and
// with its prompt as its first message, and records the Task, or the
// failure, on the run. A worktree that cannot be made fails the run: it
// never moves to the Project's folder. done ends its change (beginChange).
func (m *Manager) startRun(start routineStart, done func()) {
	defer log.Recover("routine run", &m.mu)
	defer m.wg.Done()
	defer done()
	r := start.routine
	req := CreateRequest{ProjectID: r.ProjectID, Provider: r.Provider, Model: r.Model, Name: routineTaskName(r.Name, start.run.At), Prompt: m.routineRunPrompt(r, start.run), Mode: string(r.Mode), Place: routinePlace(r.Place), routineID: r.ID, autopilot: r.Autopilot}
	// A routine made before new worktrees started from origin keeps its start.
	if p := req.Place; p != nil && p.Mode == placeWorktree && p.Base == "" && !p.Remote {
		m.mu.Lock()
		dir := ""
		if project := m.projects[r.ProjectID]; project != nil {
			dir = project.Dir
		}
		m.mu.Unlock()
		if m.worktreeBaseRef(m.ctx, dir) != baseRefDefault {
			p.Base = "HEAD"
		}
	}
	if r.Budget != nil {
		req.budget = *r.Budget
	}
	summary, err := func() (SessionSummary, error) {
		prov, workdir, mode, err := m.checkCreate(&req)
		if err != nil {
			return SessionSummary{}, err
		}
		// createChecked holds the Thread's first message when the cached
		// quotas are past its limit: they must be a reading made now.
		if req.budget.QuotaPercent > 0 && !m.currentQuota(prov.Name()) {
			return SessionSummary{}, newError(http.StatusBadGateway, "the account quota could not be read, so the run's quota limit could not be checked")
		}
		return m.createChecked(req, prov, workdir, mode)
	}()
	if err == nil {
		m.countRoutineRun(summary.ID)
	}
	rs := &m.routines
	rs.mu.Lock()
	defer rs.mu.Unlock()
	held, run := rs.list[r.ID], rs.active[r.ID]
	if held == nil || run == nil || run.runID != start.run.ID {
		return
	}
	// A Thread made before a failure (for example, enabling autopilot)
	// stays linked. A failure before creation leaves the previous link alone.
	if summary.ID != "" {
		run.taskID = summary.ID
		held.LastTask = store.RoutineTask{RunID: run.runID, TaskID: summary.ID, At: run.started, Outcome: RunRunning}
		for i := range held.Runs {
			if held.Runs[i].ID == run.runID {
				held.Runs[i].TaskID = summary.ID
			}
		}
	}
	if err != nil {
		log.Warn("routine run did not start its task", "routine", r.ID, "error", err)
		_, msg := errorStatus(err)
		endRun(held, run.runID, RunFailed, msg, m.now())
		delete(rs.active, r.ID)
	}
	_ = m.saveRoutinesLocked(r.ID) // the next check tries again
	m.kickRoutines()
}

// countRoutineRun counts a run whose Task started, and whether that Task works
// in the Project folder (no worktree) with no budget.
func (m *Manager) countRoutineRun(id string) {
	m.mu.Lock()
	s := m.sessions[id]
	shared := s != nil && (s.folder.place == nil || s.folder.place.Worktree == "") && s.budget.limit.Credits == 0 && s.budget.limit.QuotaPercent == 0
	m.mu.Unlock()
	m.count("routine_runs")
	if shared {
		m.count("routine_runs_project_folder_no_budget")
	}
}

// launchRequestPrefix marks the request ID of the command a launch runs to
// turn autopilot on. That command is no message: the Thread's first message
// after it is still titled (untitledFirstLocked).
const launchRequestPrefix = "uam-launch-"

// startAutopilot turns autopilot on in a run's new Task before its first
// message, as /autopilot on does: the Task then keeps working until the agent
// calls task_complete, or the run's time limit stops it. It is the routine's
// own choice, so Settings → Autopilot does not gate it. An error means
// autopilot is not on, and the run must not start as an ordinary turn. A
// provider without typed commands would take the command as a prompt: it is
// refused. stopMark is the launch's: the owner's Stop since refuses it too.
func (m *Manager) startAutopilot(s *webSession, stopMark uint64) error {
	s.op.Lock()
	defer s.op.Unlock()
	return m.startAutopilotLocked(s, stopMark)
}

// startAutopilotLocked is startAutopilot for a caller that holds s.op.
func (m *Manager) startAutopilotLocked(s *webSession, stopMark uint64) error {
	m.mu.Lock()
	_, typed := s.conv.(agentapi.CommandExecutor)
	m.mu.Unlock()
	if !typed {
		return errors.New("the provider has no autopilot command")
	}
	reqID, err := newUUID()
	if err != nil {
		return err
	}
	sub, err := m.executeCommandLocked(s, CommandRequest{RequestID: launchRequestPrefix + reqID, Name: agentapi.AutopilotCommand, Arguments: "on", routine: true}, stopMark)
	if err == nil && sub.Status != SubmissionAccepted {
		err = errors.New(sub.Error)
	}
	if err == nil {
		m.mu.Lock()
		s.execution.autopilotGen = s.gen
		m.mu.Unlock()
	}
	return err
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

// applyRoutine sets the fields in on r, checked as a create or an edit checks
// them. The model is checked against the catalog on a create and when an
// edit sets it, so pausing never depends on the catalog. The caller holds
// routines.mu.
func (m *Manager) applyRoutine(r *store.WebRoutine, in RoutineInput, create bool, now time.Time) error {
	if in.Name != nil {
		name := strings.TrimSpace(displaytext.Sanitize(*in.Name))
		switch {
		case name == "":
			return newError(http.StatusBadRequest, "name is required")
		case utf8.RuneCountInString(name) > maxRoutineNameRunes:
			return newError(http.StatusBadRequest, "name is longer than %d characters", maxRoutineNameRunes)
		}
		r.Name = name
	}
	if in.Prompt != nil {
		if err := checkSpawnPrompt(*in.Prompt); err != nil {
			return newError(http.StatusBadRequest, "%s", err.Error())
		}
		r.Prompt = *in.Prompt
	}
	if in.Schedule != nil {
		if err := in.Schedule.Validate(); err != nil {
			return newError(http.StatusBadRequest, "%s", err.Error())
		}
		if in.Schedule.Event() && !m.Settings().RoutineEvents {
			return newError(http.StatusBadRequest, "turn on Event triggers for routines in Settings first")
		}
		if *in.Schedule != r.Schedule && nextRun(*in.Schedule, time.Time{}, now).IsZero() {
			return errOncePassed(now)
		}
		r.Schedule = *in.Schedule
	}
	if in.Mode != nil {
		mode, err := parseDefaultMode(*in.Mode)
		if err != nil {
			return err
		}
		r.Mode = mode
	}
	if in.Autopilot != nil {
		r.Autopilot = *in.Autopilot
	}
	if in.MaxRunsPerDay != nil {
		if *in.MaxRunsPerDay < 1 || *in.MaxRunsPerDay > store.MaxRoutineRunsPerDay {
			return newError(http.StatusBadRequest, "runs a day must be 1 to %d", store.MaxRoutineRunsPerDay)
		}
		r.MaxRunsPerDay = *in.MaxRunsPerDay
	}
	if in.MaxMinutes != nil {
		if *in.MaxMinutes < 1 || *in.MaxMinutes > store.MaxRoutineMinutes {
			return newError(http.StatusBadRequest, "minutes a run must be 1 to %d", store.MaxRoutineMinutes)
		}
		r.MaxMinutes = *in.MaxMinutes
	}
	if in.Place != nil {
		if err := checkPlace(in.Place); err != nil {
			return err
		}
		switch in.Place.Mode {
		case placeWorktree:
			if in.Place.Branch != "" {
				return newError(http.StatusBadRequest, "a routine's runs work on a new branch, never an existing one")
			}
			m.mu.Lock()
			p := m.projects[r.ProjectID]
			scratch := p != nil && p.Scratch
			m.mu.Unlock()
			if scratch {
				return newError(http.StatusBadRequest, "No Project has no worktrees: each run gets a new folder of its own")
			}
			r.Place = &store.WebPlace{Mode: placeWorktree, Base: in.Place.Base, Remote: in.Place.Remote}
		case "", placeCurrent:
			r.Place = nil
		default:
			// Modes branch and switch: a run nobody watches never switches the
			// branch of the folder the Project's other Threads share.
			return newError(http.StatusBadRequest, "a routine's place mode must be current or worktree")
		}
	}
	if in.Budget != nil {
		var b store.Budget
		if r.Budget != nil {
			b = store.Budget{Credits: r.Budget.Credits, QuotaPercent: r.Budget.QuotaPercent}
		}
		if in.Budget.Credits != nil {
			b.Credits = *in.Budget.Credits
		}
		if in.Budget.QuotaPercent != nil {
			b.QuotaPercent = *in.Budget.QuotaPercent
		}
		if err := checkBudgetLimits(b.Credits, b.QuotaPercent); err != nil {
			return err
		}
		r.Budget = budgetRecord(b)
	}
	if !create && in.Model == nil {
		return nil
	}
	if in.Model != nil {
		r.Model = *in.Model
	}
	if r.Model == "" {
		return newError(http.StatusBadRequest, "model is required")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.validateSelectionLocked(r.Provider, r.Model, "", "default")
}

// errOncePassed refuses a one-time routine whose time is not after now.
func errOncePassed(now time.Time) error {
	return newError(http.StatusBadRequest, "that time has passed: it is %s on the server. Set a new date and time", now.Format("2006-01-02 15:04"))
}

// failInterruptedLocked ends a run whose turn was interrupted. The run is not
// re-run: its Thread fails, which sends the failure notice an unattended run
// needs. Only uam's stop or startup recovery sets interruptedDetail; anything
// else is reported as interrupted. A stopping service records no notice, so
// it leaves the run to the next start.
func (m *Manager) failInterruptedLocked(s *webSession) (outcome, reason string, cancel bool) {
	if m.closed {
		return "", "", false
	}
	reason = "interrupted"
	if s.detail == interruptedDetail {
		reason = restartedDetail
	}
	before := m.summaryLocked(s)
	s.setBase(StateFailed, reason)
	m.changedLocked(s, before)
	return RunFailed, reason, false
}

// CreateRoutine adds a routine to a Project. Without a model it takes the one
// New task starts with; it is enabled, with the default limits unless the
// input says otherwise. Nobody watches a run, so it is Yolo unless the input
// says otherwise; autopilot is on only when the input asks for it.
func (m *Manager) CreateRoutine(projectID string, in RoutineInput) (Routine, error) {
	return m.createRoutine(projectID, in, nil)
}

// createRoutine is CreateRoutine with a last check of the routine, when not
// nil, before it is saved.
func (m *Manager) createRoutine(projectID string, in RoutineInput, check func(*store.WebRoutine) error) (Routine, error) {
	rs := &m.routines
	rs.mu.Lock()
	defer rs.mu.Unlock()
	r, err := m.newRoutine(projectID, in)
	if err == nil && check != nil {
		err = check(&r)
	}
	if err != nil {
		return Routine{}, err
	}
	if err := m.saveNewRoutine(r); err != nil {
		return Routine{}, err
	}
	rs.list[r.ID] = &r
	m.tellNextRuns()
	log.Info("routine created", "routine", r.ID, "project", projectID)
	return routineView(&r), nil
}

// newRoutine is the routine a create with in makes, checked and not saved.
// The caller holds routines.mu.
func (m *Manager) newRoutine(projectID string, in RoutineInput) (store.WebRoutine, error) {
	if in.Name == nil || in.Prompt == nil || in.Schedule == nil {
		return store.WebRoutine{}, newError(http.StatusBadRequest, "name, prompt and schedule are required")
	}
	id, err := newUUID()
	if err != nil {
		return store.WebRoutine{}, fmt.Errorf("generate routine id: %w", err)
	}
	now := m.now()
	r := store.WebRoutine{ID: id, ProjectID: projectID, Enabled: true, Mode: store.ModeYolo, MaxRunsPerDay: defaultRoutineRunsPerDay, MaxMinutes: defaultRoutineMinutes, CreatedAt: now}
	m.mu.Lock()
	known := m.projects[projectID] != nil
	r.Provider, r.Model = m.newTaskSelectionLocked()
	m.mu.Unlock()
	if !known {
		return store.WebRoutine{}, errProjectNotFound
	}
	if in.Enabled != nil {
		r.Enabled = *in.Enabled
	}
	if err := m.applyRoutine(&r, in, true, now); err != nil {
		return store.WebRoutine{}, err
	}
	if r.Enabled {
		r.NextRun = nextRun(r.Schedule, time.Time{}, now)
	}
	return r, nil
}

// saveNewRoutine stores r under its Project, which must still exist.
func (m *Manager) saveNewRoutine(r store.WebRoutine) error {
	err := m.store.Update(func(cfg *store.Config) error {
		if _, ok := cfg.WebProjects[r.ProjectID]; !ok {
			return errProjectNotFound
		}
		if cfg.WebRoutines == nil {
			cfg.WebRoutines = map[string]store.WebRoutine{}
		}
		cfg.WebRoutines[r.ID] = r
		return nil
	})
	if err != nil && !errors.Is(err, errProjectNotFound) {
		return fmt.Errorf("save routine: %w", err)
	}
	return err
}

// UpdateRoutine edits a routine. Pausing clears its next run; resuming it,
// or changing its schedule while enabled, sets the next one from now. A new
// schedule sets a one-time routine that is done again. A run in progress is
// not affected.
func (m *Manager) UpdateRoutine(id string, in RoutineInput) (Routine, error) {
	return m.updateRoutine(id, in, nil)
}

// updateRoutine is UpdateRoutine with a last check of the edited routine,
// when not nil, before it replaces the old one.
func (m *Manager) updateRoutine(id string, in RoutineInput, check func(*store.WebRoutine) error) (Routine, error) {
	rs := &m.routines
	rs.mu.Lock()
	defer rs.mu.Unlock()
	held := rs.list[id]
	if held == nil {
		return Routine{}, errRoutineNotFound
	}
	next, err := m.editedRoutine(held, in)
	if err == nil && check != nil {
		err = check(&next)
	}
	if err != nil {
		return Routine{}, err
	}
	if err := m.storeRoutines(map[string]*store.WebRoutine{id: &next}); err != nil {
		return Routine{}, errRoutineNotSaved(err)
	}
	*held = next
	delete(rs.unsaved, id)
	m.tellNextRuns()
	return routineView(held), nil
}

// editedRoutine is held with in applied, checked and not saved. The caller
// holds routines.mu.
func (m *Manager) editedRoutine(held *store.WebRoutine, in RoutineInput) (store.WebRoutine, error) {
	next := *held
	next.Runs = slices.Clone(held.Runs)
	now := m.now()
	if err := m.applyRoutine(&next, in, false, now); err != nil {
		return store.WebRoutine{}, err
	}
	if next.Schedule != held.Schedule && held.DoneRun != "" {
		next.Enabled, next.DoneRun = true, ""
	}
	if in.Enabled != nil {
		next.Enabled = *in.Enabled
	}
	if next.Enabled && next.DoneRun != "" {
		return store.WebRoutine{}, newError(http.StatusBadRequest, "this routine is done, and it runs one time. Set a new date and time to run it again")
	}
	switch {
	case !next.Enabled:
		next.NextRun = time.Time{}
	case !held.Enabled || next.Schedule != held.Schedule:
		if next.NextRun = nextRun(next.Schedule, time.Time{}, now); next.NextRun.IsZero() {
			return store.WebRoutine{}, errOncePassed(now)
		}
		// An event routine starts from the events there now.
		next.Events = nil
	}
	return next, nil
}

// DeleteRoutine removes a routine and its run history. Tasks its runs
// started stay, a running one included.
func (m *Manager) DeleteRoutine(id string) error { return m.deleteRoutine(id, nil) }

// deleteRoutine is DeleteRoutine with a last check of the routine, when not
// nil, before it goes.
func (m *Manager) deleteRoutine(id string, check func(*store.WebRoutine) error) error {
	rs := &m.routines
	rs.mu.Lock()
	defer rs.mu.Unlock()
	held := rs.list[id]
	if held == nil {
		return errRoutineNotFound
	}
	if check != nil {
		if err := check(held); err != nil {
			return err
		}
	}
	if err := m.storeRoutines(map[string]*store.WebRoutine{id: nil}); err != nil {
		return errRoutineNotSaved(err)
	}
	delete(rs.list, id)
	delete(rs.active, id)
	delete(rs.unsaved, id)
	m.tellNextRuns()
	log.Info("routine deleted", "routine", id)
	return nil
}

// RunRoutine fires a routine now, paused or not, under the same rules as its
// schedule (fireLocked): a firing that may not start is recorded as skipped.
// Its next scheduled run does not move.
func (m *Manager) RunRoutine(id string) (Routine, error) { return m.runRoutine(id, nil) }

// runRoutine is RunRoutine with a last check of the routine, when not nil,
// before it fires.
func (m *Manager) runRoutine(id string, check func(*store.WebRoutine) error) (Routine, error) {
	done, err := m.beginChange()
	if err != nil {
		return Routine{}, err
	}
	defer done()
	rs := &m.routines
	rs.mu.Lock()
	defer rs.mu.Unlock()
	held := rs.list[id]
	if held == nil {
		return Routine{}, errRoutineNotFound
	}
	if check != nil {
		if err := check(held); err != nil {
			return Routine{}, err
		}
	}
	restore := rs.keepLocked()
	start, ok := m.fireLocked(held, TriggerManual, m.now())
	if err := m.saveRoutinesLocked(id); err != nil {
		restore()
		return Routine{}, newError(http.StatusServiceUnavailable, "the routine did not start: UAM could not save its run: %s", shortError(err))
	}
	view := routineView(held)
	if ok {
		m.goRun(start)
	}
	return view, nil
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
