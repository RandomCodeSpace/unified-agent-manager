package web

import (
	"cmp"
	"errors"
	"net/http"
	"os"
	"slices"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/routines"
)

// What the routines (the package routines) need of the service: the Threads of
// their runs, and the checks of what a run starts with.

const routineEventPoll = routines.EventPoll

// kickRoutines makes the routines look at once at what is due and at what
// ended. It only wakes their loop, so the caller can hold mu.
func (m *Manager) kickRoutines() {
	select {
	case m.routineWake <- struct{}{}:
	default:
	}
}

// routineOverLimit reports whether s is the Thread of a routine's run that
// has reached its time limit. The caller does not hold mu.
func (m *Manager) routineOverLimit(s *webSession) bool {
	m.mu.Lock()
	id := s.origin.routineID
	m.mu.Unlock()
	return m.features.routines.OverLimit(id, s.id)
}

// firstTurnLocked reports whether s has not ended its first turn. The caller
// holds mu.
func (s *webSession) firstTurnLocked() bool {
	turns := s.turn.timings
	return len(turns) == 0 || len(turns) == 1 && turns[0].EndedAt.IsZero()
}

// runsAlone reports whether s works on a routine's run without subagents. The
// caller does not hold mu.
func (m *Manager) runsAlone(s *webSession) bool {
	m.mu.Lock()
	id, first := s.origin.routineID, s.firstTurnLocked()
	m.mu.Unlock()
	return m.features.routines.Alone(id, s.id, first)
}

// ownerDevices are the owner's own computer and browser, as far as a Thread may
// use them. The settings count too, and are not in it.
type ownerDevices struct{ computer, browser bool }

var (
	errRunComputer = errors.New("an automated run can use the owner's computer only when its routine has the switch My computer on. Go on without it, and say what you could not do")
	errRunBrowser  = errors.New("an automated run can use the owner's browser only when its routine has the switch My browser on. Go on without it, and say what you could not do")
)

// ownerDevicesOf are the devices that s may use now. Nobody watches an automated
// run: one of a routine has what the owner chose for it, and an investigation,
// which has no switch, has none. The caller does not hold mu.
func (m *Manager) ownerDevicesOf(s *webSession) ownerDevices {
	m.mu.Lock()
	id, first, investigation := s.origin.routineID, s.firstTurnLocked(), s.origin.autoInvestigation
	m.mu.Unlock()
	if investigation {
		return ownerDevices{}
	}
	if id == "" {
		return ownerDevices{computer: true, browser: true}
	}
	computer, browser := m.features.routines.OwnerDevices(id, s.id, first)
	return ownerDevices{computer: computer, browser: browser}
}

// ComputerFor refuses the owner's computer to the Thread id, when it works on a
// run that may not use it. This and BrowserFor ask the routines, which wait for
// no other feature.
func (c core) ComputerFor(id string) error {
	s, err := c.m.lookup(id)
	if err == nil && !c.m.ownerDevicesOf(s).computer {
		err = errRunComputer
	}
	return err
}

// BrowserFor refuses the owner's browser as ComputerFor does the computer.
func (c core) BrowserFor(id string) error {
	s, err := c.m.lookup(id)
	if err == nil && !c.m.ownerDevicesOf(s).browser {
		err = errRunBrowser
	}
	return err
}

// RoutineChanged ends what the runs of the routine do on the owner's computer and
// in their browser once a switch is off. To refuse the next call is not enough:
// an agent uses the browser that it has from its shell, without a call of UAM.
func (c core) RoutineChanged(routine string) {
	var threads []string
	c.m.mu.Lock()
	for _, s := range c.m.sessions {
		if s.origin.routineID == routine {
			threads = append(threads, s.id)
		}
	}
	c.m.mu.Unlock()
	for _, id := range threads {
		if err := c.ComputerFor(id); err != nil {
			c.m.features.computer.EndCalls(id, err)
		}
		if err := c.BrowserFor(id); err != nil {
			c.m.features.browser.EndOwner(id, err)
		}
	}
}

// Go runs run in the background, and the stop waits for it: false when the
// service stops. A panic in run goes to the log with what.
func (c core) Go(what string, run func()) bool {
	c.m.mu.Lock()
	defer c.m.mu.Unlock()
	if c.m.closed {
		return false
	}
	c.m.wg.Add(1)
	go func() {
		defer log.Recover(what, &c.m.mu)
		defer c.m.wg.Done()
		run()
	}()
	return true
}

// BeginChange is beginChange.
func (c core) BeginChange() (done func(), err error) { return c.m.beginChange() }

// AwaitChange is awaitChange.
func (c core) AwaitChange() (done func(), err error) { return c.m.awaitChange() }

// RoutineEventsOn is the setting for routines on an event.
func (c core) RoutineEventsOn() bool { return c.m.Settings().RoutineEvents }

// RepoEvents are the events of schedule s in the repository of dir, oldest
// first.
func (c core) RepoEvents(dir string, s store.RoutineSchedule) ([]routines.Event, error) {
	ctx := codehost.ByItself(c.m.ctx)
	query := codehost.EventQuery{Kind: codehost.PipelineFailed, Label: s.Label, Every: routineEventPoll}
	switch s.Kind {
	case store.ScheduleIssueLabel:
		query.Kind = codehost.IssueLabeled
	case store.ScheduleRequestOpened:
		query.Kind = codehost.RequestOpened
	}
	read, err := c.m.host.Events(ctx, dir, query)
	events := make([]routines.Event, 0, len(read))
	for _, e := range read {
		event := routines.Event{Key: e.Key, Event: store.RoutineEvent{Ref: e.Ref, Title: e.Title, URL: e.URL}}
		if e.Allowed != nil {
			event.Allowed = func() (bool, error) { return e.Allowed(ctx) }
		}
		events = append(events, event)
	}
	return events, err
}

// NewThreadModel is the model that a new Thread starts with.
func (c core) NewThreadModel() (provider, model string) {
	c.m.mu.Lock()
	defer c.m.mu.Unlock()
	return c.m.newTaskSelectionLocked()
}

// CheckModel refuses a model that the provider does not offer.
func (c core) CheckModel(provider, model string) error {
	c.m.mu.Lock()
	defer c.m.mu.Unlock()
	return c.m.validateSelectionLocked(provider, model, "", "default")
}

// RunPlace is what a routine of the Project keeps for the place asked for: nil
// for the Project's folder, or a new worktree.
func (c core) RunPlace(project string, asked routines.Place) (*store.WebPlace, error) {
	if err := checkPlace(&PlaceRequest{Mode: asked.Mode, Base: asked.Base, Branch: asked.Branch, Remote: asked.Remote}); err != nil {
		return nil, err
	}
	switch asked.Mode {
	case placeWorktree:
		if asked.Branch != "" {
			return nil, newError(http.StatusBadRequest, "a routine's runs work on a new branch, never an existing one")
		}
		c.m.mu.Lock()
		p := c.m.projects[project]
		scratch := p != nil && p.Scratch
		c.m.mu.Unlock()
		if scratch {
			return nil, newError(http.StatusBadRequest, "No Project has no worktrees: each run gets a new folder of its own")
		}
		return &store.WebPlace{Mode: placeWorktree, Base: asked.Base, Remote: asked.Remote}, nil
	case "", placeCurrent:
		return nil, nil
	}
	// Modes branch and switch: a run nobody watches never switches the
	// branch of the folder the Project's other Threads share.
	return nil, newError(http.StatusBadRequest, "a routine's place mode must be current or worktree")
}

// SaveRoutines writes changed by their ID, or deletes those that are nil. When
// project is not "", it must still exist.
func (c core) SaveRoutines(changed map[string]*store.WebRoutine, project string) error {
	return c.m.store.Update(func(cfg *store.Config) error {
		if _, ok := cfg.WebProjects[project]; project != "" && !ok {
			return errProjectNotFound
		}
		for id, r := range changed {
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

// RunThread is the Thread id as it is now; limited says that its run was asked
// to stop at its limit.
func (c core) RunThread(id string, limited bool) routines.Thread {
	c.m.mu.Lock()
	defer c.m.mu.Unlock()
	s := c.m.sessions[id]
	if s == nil {
		return routines.Thread{}
	}
	return routines.Thread{Unbegun: len(s.turn.timings) == 0, Busy: s.routineBusyLocked(limited), Outcome: s.assist.outcome}
}

// RunProgress is how the Thread of run is, for the end of the run. It fails a
// Thread whose turn was interrupted, and gives up a retry that the limit of the
// run does not allow, in the same step.
func (c core) RunProgress(run routines.Run) routines.Progress {
	m := c.m
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[run.Thread]
	if s == nil {
		return routines.Progress{State: routines.ThreadGone}
	}
	var p routines.Progress
	started := run.Started
	if len(s.turn.timings) > 0 {
		p.Began = s.turn.timings[0].StartedAt
		if !run.Began {
			started = p.Began
		}
	} else if !run.Began && m.waitsLocked(s) {
		p.State = routines.ThreadWaits
		return p
	}
	if s.routineBusyLocked(run.Limited) {
		return p
	}
	switch s.state() {
	case StateCompleted:
		p.State = routines.ThreadDone
	case StateCancelled, StateClosed:
		p.State = routines.ThreadStopped
	case StateInterrupted:
		if m.closed {
			// A stopping service records no notice, so it leaves the run to the
			// next start.
			p.State = routines.ThreadGoesOn
			break
		}
		p.State, p.Reason = routines.ThreadFailed, m.failInterruptedLocked(s)
	case StateFailed:
		switch {
		case s.retry.pending == nil:
			p.State, p.Reason = routines.ThreadFailed, cmp.Or(s.detail, "the turn failed")
		case run.Now.Sub(started) < run.Limit:
			p.State = routines.ThreadGoesOn // uam continues the turn (failure_retry.go)
		default:
			m.giveUpRetryLocked(s)
			p.State = routines.ThreadOverdue
		}
	case StateIdle:
		p.State, p.Reason = routines.ThreadUnsent, "the first message was not sent"
		if s.sends.last != nil && s.sends.last.Error != "" {
			p.Reason = s.sends.last.Error
		}
	}
	return p
}

// failInterruptedLocked fails the Thread of a run whose turn was interrupted,
// and returns why. The run is not re-run: its Thread fails, which sends the
// failure notice an unattended run needs. Only uam's stop or startup recovery
// sets interruptedDetail; anything else is reported as interrupted. The caller
// holds mu.
func (m *Manager) failInterruptedLocked(s *webSession) (reason string) {
	reason = "interrupted"
	if s.detail == interruptedDetail {
		reason = restartedDetail
	}
	before := m.summaryLocked(s)
	s.setBase(StateFailed, reason)
	m.changedLocked(s, before)
	return reason
}

// routineBusyLocked reports whether the Thread of a run works, or waits for
// something but its owner. A paused queue waits for the owner. In particular,
// Stop pauses it at the deadline; its presence alone must not keep a cancelled
// run open. The caller holds mu.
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

// StartRun creates a run's Thread as Create would, in the place of r and with
// prompt as its first message, and returns its ID, also with the error of a
// Thread that was made and did not start. A worktree that cannot be made is an
// error: the run never moves to the Project's folder. The caller has begun a
// change (beginChange).
func (c core) StartRun(r store.WebRoutine, name, prompt string) (thread string, err error) {
	m := c.m
	req := CreateRequest{ProjectID: r.ProjectID, Provider: r.Provider, Model: r.Model, Name: name, Prompt: prompt, Mode: string(r.Mode), routineID: r.ID, autopilot: r.Autopilot}
	if p := r.Place; p != nil {
		req.Place = &PlaceRequest{Mode: p.Mode, Base: p.Base, Remote: p.Remote}
	}
	// A routine made before new worktrees started from origin keeps its start.
	if p := req.Place; p != nil && p.Mode == placeWorktree && p.Base == "" && !p.Remote {
		dir, _ := c.ProjectDir(r.ProjectID)
		if m.worktreeBaseRef(m.ctx, dir) != baseRefDefault {
			p.Base = "HEAD"
		}
	}
	if r.Budget != nil {
		req.budget = *r.Budget
	}
	prov, workdir, mode, err := m.checkCreate(&req)
	if err != nil {
		return "", err
	}
	// createChecked holds the Thread's first message when the cached
	// quotas are past its limit: they must be a reading made now.
	if req.budget.QuotaPercent > 0 && !m.currentQuota(prov.Name()) {
		return "", newError(http.StatusBadGateway, "the account quota could not be read, so the run's quota limit could not be checked")
	}
	summary, err := m.createChecked(req, prov, workdir, mode)
	if err == nil {
		m.countRoutineRun(summary.ID)
	}
	return summary.ID, err
}

// countRoutineRun counts a run whose Thread started, and whether that Thread
// works in the Project folder (no worktree) with no budget.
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

// StopRun stops the turn of a run at its limit; detail says so in the Thread.
func (c core) StopRun(thread, detail string) error {
	_, err := c.m.cancelBecause(thread, stopTimeLimit, detail)
	return err
}

// RunWorktrees counts the worktrees of the routine's runs that are on
// disk, whatever the stage of their Threads: a settled Thread's worktree that
// could not be removed counts, a Thread whose worktree is gone does not. A
// run's Thread keeps the routine's id and its worktree's path until it is
// deleted, so the count does not depend on the runs still listed. A deleted
// Thread's leftover worktree is not counted: nothing ties it to the routine.
// The folders are read after mu is released.
func (c core) RunWorktrees(routine string) int {
	var paths []string
	c.m.mu.Lock()
	for _, s := range c.m.sessions {
		if !s.removed && s.origin.routineID == routine && s.folder.place != nil && s.folder.place.Worktree != "" {
			paths = append(paths, s.folder.place.Worktree)
		}
	}
	c.m.mu.Unlock()
	n := 0
	for _, path := range paths {
		if info, err := os.Lstat(path); err == nil && info.IsDir() {
			n++
		}
	}
	return n
}
