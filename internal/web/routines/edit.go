package web

import (
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

const (
	defaultRoutineRunsPerDay = 24
	defaultRoutineMinutes    = 30
	// maxRoutineNameRunes leaves room in a Task name for " · " and the date.
	maxRoutineNameRunes = maxNameRunes - 20
)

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
