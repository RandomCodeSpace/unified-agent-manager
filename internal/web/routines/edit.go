package routines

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
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

const (
	defaultRunsPerDay = 24
	defaultMinutes    = 30
	// maxNameRunes leaves room in a Thread's name for " · " and the date.
	maxNameRunes = feature.MaxNameRunes - 20
)

// Input is the body of a routine's create (every field but Model,
// Enabled, Mode, Autopilot, Subagents, MyComputer, MyBrowser, Place, Budget and
// the limits required) or edit (only the fields given change). Place takes mode
// current (the Project's folder, also when a create leaves it out) or worktree,
// with its base. Budget takes credits and quota_percent as a Thread's budget
// does: a limit left out keeps its value (none in a create), zero removes it.
type Input struct {
	Name          *string                `json:"name"`
	Prompt        *string                `json:"prompt"`
	Model         *string                `json:"model"`
	Schedule      *store.RoutineSchedule `json:"schedule"`
	Enabled       *bool                  `json:"enabled"`
	Mode          *string                `json:"mode"`
	Autopilot     *bool                  `json:"autopilot"`
	Subagents     *bool                  `json:"subagents"`
	MyComputer    *bool                  `json:"my_computer"`
	MyBrowser     *bool                  `json:"my_browser"`
	MaxRunsPerDay *int                   `json:"max_runs_per_day"`
	MaxMinutes    *int                   `json:"max_minutes"`
	Place         *Place                 `json:"place"`
	Budget        *Budget                `json:"budget"`
}

// Budget is the limits of a routine's budget a create or an edit
// sets; one left out is unchanged.
type Budget struct {
	Credits      *float64 `json:"credits"`
	QuotaPercent *float64 `json:"quota_percent"`
}

// apply sets the fields in on r, checked as a create or an edit checks
// them. The model is checked against the catalog on a create and when an
// edit sets it, so pausing never depends on the catalog. The caller holds
// mu.
func (f *Feature) apply(r *store.WebRoutine, in Input, create bool, now time.Time) error {
	if in.Name != nil {
		name := strings.TrimSpace(displaytext.Sanitize(*in.Name))
		switch {
		case name == "":
			return feature.Errorf(http.StatusBadRequest, "name is required")
		case utf8.RuneCountInString(name) > maxNameRunes:
			return feature.Errorf(http.StatusBadRequest, "name is longer than %d characters", maxNameRunes)
		}
		r.Name = name
	}
	if in.Prompt != nil {
		if err := feature.CheckFirstMessage(*in.Prompt); err != nil {
			return feature.Errorf(http.StatusBadRequest, "%s", err.Error())
		}
		r.Prompt = *in.Prompt
	}
	if in.Schedule != nil {
		if err := in.Schedule.Validate(); err != nil {
			return feature.Errorf(http.StatusBadRequest, "%s", err.Error())
		}
		if in.Schedule.Event() && !f.core.RoutineEventsOn() {
			return feature.Errorf(http.StatusBadRequest, "turn on Event triggers for routines in Settings first")
		}
		if *in.Schedule != r.Schedule && nextRun(*in.Schedule, time.Time{}, now).IsZero() {
			return errOncePassed(now)
		}
		r.Schedule = *in.Schedule
	}
	if in.Mode != nil {
		// Nobody watches a run, so assisted is not offered.
		switch mode := store.Mode(*in.Mode); mode {
		case store.ModeSafe, store.ModeYolo:
			r.Mode = mode
		default:
			return feature.Errorf(http.StatusBadRequest, "mode must be safe or yolo")
		}
	}
	if in.Autopilot != nil {
		r.Autopilot = *in.Autopilot
	}
	if in.Subagents != nil {
		r.NoSubagents = !*in.Subagents
	}
	if in.MyComputer != nil {
		r.MyComputer = *in.MyComputer
	}
	if in.MyBrowser != nil {
		r.MyBrowser = *in.MyBrowser
	}
	if in.MaxRunsPerDay != nil {
		if *in.MaxRunsPerDay < 1 || *in.MaxRunsPerDay > store.MaxRoutineRunsPerDay {
			return feature.Errorf(http.StatusBadRequest, "runs a day must be 1 to %d", store.MaxRoutineRunsPerDay)
		}
		r.MaxRunsPerDay = *in.MaxRunsPerDay
	}
	if in.MaxMinutes != nil {
		if *in.MaxMinutes < 1 || *in.MaxMinutes > store.MaxRoutineMinutes {
			return feature.Errorf(http.StatusBadRequest, "minutes a run must be 1 to %d", store.MaxRoutineMinutes)
		}
		r.MaxMinutes = *in.MaxMinutes
	}
	if in.Place != nil {
		place, err := f.core.RunPlace(r.ProjectID, *in.Place)
		if err != nil {
			return err
		}
		r.Place = place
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
		if err := feature.CheckBudget(b.Credits, b.QuotaPercent); err != nil {
			return err
		}
		if r.Budget = nil; b != (store.Budget{}) {
			r.Budget = &b
		}
	}
	if !create && in.Model == nil {
		return nil
	}
	if in.Model != nil {
		r.Model = *in.Model
	}
	if r.Model == "" {
		return feature.Errorf(http.StatusBadRequest, "model is required")
	}
	return f.core.CheckModel(r.Provider, r.Model)
}

// errOncePassed refuses a one-time routine whose time is not after now.
func errOncePassed(now time.Time) error {
	return feature.Errorf(http.StatusBadRequest, "that time has passed: it is %s on the server. Set a new date and time", now.Format("2006-01-02 15:04"))
}

// Check looks at a routine for the last time before it is saved, starts or goes,
// and refuses that with its error. Its Project has kept routines then. It runs
// with the lock of the routines held, so nothing changes in between, and it
// must not call this package.
type Check func(next Routine, kept int) error

// check runs check, when there is one, on r. The caller holds mu.
func (f *Feature) check(check Check, r *store.WebRoutine) error {
	if check == nil {
		return nil
	}
	kept := 0
	for _, held := range f.list {
		if held.ProjectID == r.ProjectID {
			kept++
		}
	}
	return check(view(r), kept)
}

// Create adds a routine to a Project. Without a model it takes the one a new
// Thread starts with; it is enabled, with the default limits unless the
// input says otherwise. Nobody watches a run, so it is Yolo unless the input
// says otherwise; autopilot is on only when the input asks for it. check can be
// nil, here and in the functions that follow.
func (f *Feature) Create(projectID string, in Input, check Check) (Routine, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	r, err := f.made(projectID, in)
	if err == nil {
		err = f.check(check, &r)
	}
	if err != nil {
		return Routine{}, err
	}
	if err := f.core.SaveRoutines(map[string]*store.WebRoutine{r.ID: &r}, projectID); err != nil {
		// The Project can be gone, which is an answer of its own.
		if refused := (*feature.Error)(nil); errors.As(err, &refused) {
			return Routine{}, refused
		}
		return Routine{}, fmt.Errorf("save routine: %w", err)
	}
	f.list[r.ID] = &r
	f.tellNextRuns()
	log.Info("routine created", "routine", r.ID, "project", projectID)
	return view(&r), nil
}

// made is the routine a create with in makes, checked and not saved. The caller
// holds mu.
func (f *Feature) made(projectID string, in Input) (store.WebRoutine, error) {
	if in.Name == nil || in.Prompt == nil || in.Schedule == nil {
		return store.WebRoutine{}, feature.Errorf(http.StatusBadRequest, "name, prompt and schedule are required")
	}
	id, err := feature.NewUUID()
	if err != nil {
		return store.WebRoutine{}, fmt.Errorf("generate routine id: %w", err)
	}
	if _, err := f.core.ProjectDir(projectID); err != nil {
		return store.WebRoutine{}, err
	}
	now := f.core.Now()
	r := store.WebRoutine{ID: id, ProjectID: projectID, Enabled: true, Mode: store.ModeYolo, NoSubagents: true, MaxRunsPerDay: defaultRunsPerDay, MaxMinutes: defaultMinutes, CreatedAt: now}
	r.Provider, r.Model = f.core.NewThreadModel()
	if in.Enabled != nil {
		r.Enabled = *in.Enabled
	}
	if err := f.apply(&r, in, true, now); err != nil {
		return store.WebRoutine{}, err
	}
	if r.Enabled {
		r.NextRun = nextRun(r.Schedule, time.Time{}, now)
	}
	return r, nil
}

// Update edits a routine. Pausing clears its next run; resuming it, or
// changing its schedule while enabled, sets the next one from now. A new
// schedule sets a one-time routine that is done again. A run in progress is
// not affected, but for the switches of what its agent can use.
func (f *Feature) Update(id string, in Input, check Check) (Routine, error) {
	out, err := f.update(id, in, check)
	if err == nil {
		f.core.RoutineChanged(id)
	}
	return out, err
}

func (f *Feature) update(id string, in Input, check Check) (Routine, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	held := f.list[id]
	if held == nil {
		return Routine{}, errNotFound
	}
	next, err := f.edited(held, in)
	if err == nil {
		err = f.check(check, &next)
	}
	if err != nil {
		return Routine{}, err
	}
	if err := f.core.SaveRoutines(map[string]*store.WebRoutine{id: &next}, ""); err != nil {
		return Routine{}, errNotSaved(err)
	}
	*held = next
	delete(f.unsaved, id)
	f.tellNextRuns()
	return view(held), nil
}

// edited is held with in applied, checked and not saved. The caller holds mu.
func (f *Feature) edited(held *store.WebRoutine, in Input) (store.WebRoutine, error) {
	next := *held
	next.Runs = slices.Clone(held.Runs)
	now := f.core.Now()
	if err := f.apply(&next, in, false, now); err != nil {
		return store.WebRoutine{}, err
	}
	if next.Schedule != held.Schedule && held.DoneRun != "" {
		next.Enabled, next.DoneRun = true, ""
	}
	if in.Enabled != nil {
		next.Enabled = *in.Enabled
	}
	if next.Enabled && next.DoneRun != "" {
		return store.WebRoutine{}, feature.Errorf(http.StatusBadRequest, "this routine is done, and it runs one time. Set a new date and time to run it again")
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

// Preview is the routine id of the Project as in would leave it, or the one in
// would create for "", checked but not saved.
func (f *Feature) Preview(projectID, id string, in Input, check Check) (Routine, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var next store.WebRoutine
	var err error
	if id == "" {
		next, err = f.made(projectID, in)
	} else {
		held := f.list[id]
		if held == nil || held.ProjectID != projectID {
			return Routine{}, errors.New("no routine of this project has that id")
		}
		next, err = f.edited(held, in)
	}
	if err == nil {
		err = f.check(check, &next)
	}
	return view(&next), err
}

// Delete removes a routine and its run history. Threads its runs started stay,
// a running one included.
func (f *Feature) Delete(id string, check Check) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	held := f.list[id]
	if held == nil {
		return errNotFound
	}
	if err := f.check(check, held); err != nil {
		return err
	}
	if err := f.core.SaveRoutines(map[string]*store.WebRoutine{id: nil}, ""); err != nil {
		return errNotSaved(err)
	}
	delete(f.list, id)
	delete(f.active, id)
	delete(f.unsaved, id)
	f.tellNextRuns()
	log.Info("routine deleted", "routine", id)
	return nil
}
