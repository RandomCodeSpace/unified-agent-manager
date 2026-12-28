package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/routines"
)

// The uam tool's routine op: the main agent of a Thread the owner started
// creates, changes, starts and deletes routines of its own Project. Allow
// all needs no card where it may start Threads without one
// (launchesFreeLocked), unless the runs would spend outside the Thread's
// budget; Safe and Assisted show the owner one. An agent never writes a
// routine with a higher mode than its Thread has.

// maxAgentRoutines is how many routines a Project may have when an agent
// adds one; the owner can add more in Routines.
const maxAgentRoutines = 20

var errRoutineAboveMode = errors.New("the routine would run in Allow all, a higher mode than this thread has: give it mode safe, or leave it to the owner")

type uamRoutineArgs struct {
	Do            string                 `json:"do"`
	ID            string                 `json:"id"`
	Name          *string                `json:"name"`
	Prompt        *string                `json:"prompt"`
	Schedule      *store.RoutineSchedule `json:"schedule"`
	Enabled       *bool                  `json:"enabled"`
	Mode          *string                `json:"mode"`
	Model         *string                `json:"model"`
	MaxRunsPerDay *int                   `json:"max_runs_per_day"`
	MaxMinutes    *int                   `json:"max_minutes"`
	Budget        *routines.Budget       `json:"budget"`
	Worktree      *bool                  `json:"worktree"`
}

// input is the routine fields of a, or why the op cannot take them.
func (a uamRoutineArgs) input() (routines.Input, error) {
	in := routines.Input{Name: a.Name, Prompt: a.Prompt, Schedule: a.Schedule, Enabled: a.Enabled, Mode: a.Mode, Model: a.Model, MaxRunsPerDay: a.MaxRunsPerDay, MaxMinutes: a.MaxMinutes, Budget: a.Budget}
	if a.Worktree != nil {
		in.Place = &routines.Place{Mode: placeCurrent}
		if *a.Worktree {
			in.Place.Mode = placeWorktree
		}
	}
	empty := in == routines.Input{}
	switch a.Do {
	case "create":
		if a.ID != "" {
			return in, errors.New("create takes no id")
		}
		return in, nil
	case "change", "run", "delete":
	default:
		return in, errors.New("do must be create, change, run or delete")
	}
	switch {
	case a.ID == "":
		return in, errors.New("id is required; the routines op lists them")
	case a.Do == "change" && empty:
		return in, errors.New("nothing to change")
	case a.Do != "change" && !empty:
		return in, fmt.Errorf("%s takes only id", a.Do)
	}
	return in, nil
}

// mainCallerLocked is the Thread of a call only the main agent may make, in no
// automated run, and not once the owner stopped the Thread. The caller holds
// mu.
func (m *Manager) mainCallerLocked(ctx context.Context, call agentapi.HostToolCall) (*webSession, error) {
	caller, err := m.uamCallerLocked(ctx, call.TaskID)
	if err != nil {
		return nil, err
	}
	if caller.stop.ownerSeq != 0 {
		return nil, errors.New("the owner stopped this thread")
	}
	if !caller.mainAgent(call.AgentID) {
		return nil, errors.New("only the main agent can add projects, start threads or manage routines, and an automated run cannot")
	}
	return caller, nil
}

// ownerCallerLocked is mainCallerLocked for a call that starts Threads, now or
// through a routine: a child asks the Thread that started it. The caller holds
// mu.
func (m *Manager) ownerCallerLocked(ctx context.Context, call agentapi.HostToolCall) (*webSession, error) {
	caller, err := m.mainCallerLocked(ctx, call)
	if err == nil && !caller.ownerAgent(call.AgentID) {
		return nil, errors.New("a thread that another thread started cannot start threads or manage routines: ask the thread that started you, with uam_send when it is offered, else first in your final reply")
	}
	return caller, err
}

// uamRoutine runs the routine op.
func (m *Manager) uamRoutine(ctx context.Context, call agentapi.HostToolCall, raw json.RawMessage) (string, error) {
	var args uamRoutineArgs
	if err := uamDecode(raw, &args); err != nil {
		return "", err
	}
	in, err := args.input()
	if err != nil {
		return "", err
	}
	callerLocked := func() (*webSession, error) {
		caller, err := m.ownerCallerLocked(ctx, call)
		if err == nil && caller.budget.limit.Reached {
			err = errors.New("this thread reached its budget")
		}
		return caller, err
	}
	m.mu.Lock()
	caller, err := callerLocked()
	if err != nil {
		m.mu.Unlock()
		return "", err
	}
	project, across, leftYolo := caller.projectID, caller.allowAllThread(), caller.modeChange.leftYolo
	budgeted := caller.budget.limit.Credits != 0 || caller.budget.limit.QuotaPercent != 0
	free := m.launchesFreeLocked(caller)
	scratch := m.projects[project] != nil && m.projects[project].Scratch
	m.mu.Unlock()
	if args.Do == "create" && in.Mode == nil && !across {
		in.Mode = new(string(store.ModeSafe))
	}
	// Pausing and deleting only lower what runs.
	pausing := args.Do == "change" && in == routines.Input{Enabled: in.Enabled} && !*in.Enabled
	lowers := pausing || args.Do == "delete"
	resuming := args.Do == "change" && in == routines.Input{Enabled: in.Enabled} && !pausing
	card := !across || (budgeted || !free) && !lowers
	// check runs where the routine is about to change, with nothing in between:
	// the Thread may have left Allow all, got a budget or another Thread's message
	// since, also while a card waited.
	check := func(next routines.Routine, kept int) error {
		if args.Do == "create" && kept >= maxAgentRoutines {
			return fmt.Errorf("this project already has %d routines; change or delete one, or leave it to the owner", kept)
		}
		m.mu.Lock()
		defer m.mu.Unlock()
		caller, err := callerLocked()
		switch {
		case err != nil:
			return err
		case (args.Do == "create" || args.Do == "change" && !pausing && !resuming) && next.Mode == string(store.ModeYolo) && !caller.allowAllThread():
			return errRoutineAboveMode
		case !card && (!caller.allowAllThread() || caller.modeChange.leftYolo != leftYolo || !lowers && (caller.budget.limit.Credits != 0 || caller.budget.limit.QuotaPercent != 0 || !m.launchesFreeLocked(caller))):
			return errors.New("what this thread may do without asking changed, and the owner was not asked: try again")
		}
		return nil
	}
	next, err := m.features.routines.Preview(project, args.ID, in, check)
	if err != nil {
		return "", err
	}
	if card {
		verb := map[string]string{"create": "Create", "change": "Change", "run": "Start", "delete": "Delete"}[args.Do]
		switch {
		case pausing:
			verb = "Pause"
		case resuming:
			verb = "Resume"
		}
		ok, err := m.askOwner(ctx, call.TaskID, call.CallID, verb+" a routine", m.routineCard(verb, next, budgeted), verb+" routine")
		if err != nil {
			return "", err
		}
		if !ok {
			return "", errors.New("the owner declined. Do not retry or ask again")
		}
	}
	var out routines.Routine
	switch args.Do {
	case "create":
		out, err = m.features.routines.Create(project, in, check)
	case "change":
		out, err = m.features.routines.Update(args.ID, in, check)
	case "run":
		out, err = m.features.routines.Fire(args.ID, check)
	default:
		out, err = next, m.features.routines.Delete(args.ID, check)
	}
	if err != nil {
		return "", err
	}
	row := uamRoutineRow(out, scratch)
	if args.Do == "delete" {
		row = map[string]any{"deleted": out.ID}
	}
	return uamJSON(row)
}

// routinePlaceText says where a routine's runs work, in the routine form's
// words; a No Project (scratch) routine's runs each get a new folder.
func routinePlaceText(p *routines.Place, scratch bool) string {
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

// routineCard is the question the owner answers: what happens to r and, for
// all but a pause and a delete, when, how and with what it then runs.
func (m *Manager) routineCard(verb string, r routines.Routine, budgeted bool) string {
	mode := "Safe mode"
	if r.Mode == string(store.ModeYolo) {
		mode = "Allow all"
	}
	m.mu.Lock()
	model := firstNonEmpty(m.modelLocked(r.Provider, r.Model).Name, r.Model)
	m.mu.Unlock()
	runs := fmt.Sprintf("runs %s, in %s, on %s", scheduleText(r.Schedule), mode, model)
	if r.Schedule.Kind != store.ScheduleOnce {
		runs += fmt.Sprintf(", at most %d times a day", r.MaxRunsPerDay)
	}
	runs += "."
	changed := "It then " + runs
	switch {
	case r.DoneRun != "":
		changed = "It is done and stays so without a new date and time."
	case !r.Enabled:
		changed = "It stays paused until it is resumed. " + changed
	}
	var text string
	switch verb {
	case "Pause":
		return fmt.Sprintf("Pause the routine %q?", r.Name)
	case "Delete":
		return fmt.Sprintf("Delete the routine %q and its run history? The threads it started stay.", r.Name)
	case "Create":
		text = fmt.Sprintf("Create the routine %q in this Project? It %s", r.Name, runs)
		if !r.Enabled {
			text = fmt.Sprintf("Create the routine %q in this Project? %s", r.Name, changed)
		}
	case "Start":
		text = fmt.Sprintf("Start the routine %q now? It runs in %s, on %s.", r.Name, mode, model)
	case "Resume":
		text = fmt.Sprintf("Resume the routine %q? It %s", r.Name, runs)
	default:
		text = fmt.Sprintf("Change the routine %q? %s", r.Name, changed)
	}
	if budgeted {
		text += " Its runs spend outside this thread's budget."
	}
	return text + " Its first message: " + clipRunes(strings.Join(strings.Fields(r.Prompt), " "), maxLaunchPrompt)
}

// scheduleText says when a routine with schedule s runs, inside a sentence.
func scheduleText(s store.RoutineSchedule) string {
	switch s.Kind {
	case store.ScheduleHours:
		if s.Hours == 1 {
			return "every hour"
		}
		return fmt.Sprintf("every %d hours", s.Hours)
	case store.ScheduleWeekdays:
		return "every weekday at " + s.Time
	case store.ScheduleWeekly:
		return fmt.Sprintf("every %s at %s", time.Weekday(s.Weekday), s.Time)
	case store.ScheduleOnce:
		return fmt.Sprintf("once, on %s at %s", s.Date, s.Time)
	case store.ScheduleIssueLabel:
		return fmt.Sprintf("when an issue gets the label %q", s.Label)
	case store.ScheduleRequestOpened:
		return "when a pull or merge request opens"
	case store.SchedulePipelineFailed:
		return "when a pipeline fails"
	}
	return "every day at " + s.Time
}
