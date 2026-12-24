package web

import (
	"cmp"
	"fmt"
	"maps"
	"net/http"
	"os"
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Routine defaults for a create that leaves them out.
const (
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

// routineTaskName is a run's Task name: the routine's name and the firing's
// local date and time.
func routineTaskName(name string, at time.Time) string {
	return name + " · " + at.Format("2006-01-02 15:04")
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
