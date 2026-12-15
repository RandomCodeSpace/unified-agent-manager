package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

var routineModels = []agentapi.Model{{ID: "m1", Name: "Model one"}}

func ptr[T any](v T) *T { return &v }

// newRoutineManager is a started Manager whose fake provider offers m1, and
// a Project in a temporary directory.
func newRoutineManager(t *testing.T) (*Manager, *agenttest.Provider, *store.Store, string) {
	t.Helper()
	prov := agenttest.NewProvider("fake", allCaps)
	prov.SetModels(routineModels, nil)
	st := openTestStore(t)
	m := startManager(t, st, prov)
	return m, prov, st, addProject(t, m, t.TempDir())
}

func hourly(name string) RoutineInput {
	return RoutineInput{Name: ptr(name), Prompt: ptr("check the dependencies"), Model: ptr("m1"), Schedule: &store.RoutineSchedule{Kind: store.ScheduleHours, Hours: 1}}
}

func mustRoutine(t *testing.T, m *Manager, project string, in RoutineInput) Routine {
	t.Helper()
	r, err := m.CreateRoutine(project, in)
	if err != nil {
		t.Fatalf("CreateRoutine: %v", err)
	}
	return r
}

// routine returns the routine id as listed in project.
func routine(t *testing.T, m *Manager, project, id string) Routine {
	t.Helper()
	list, err := m.Routines(project)
	noErr(t, err)
	for _, r := range list {
		if r.ID == id {
			return r
		}
	}
	t.Fatalf("routine %s not listed", id)
	return Routine{}
}

// runNow fires id and waits until the run has its Task or ended.
func runNow(t *testing.T, m *Manager, project, id string) store.WebRoutineRun {
	t.Helper()
	r, err := m.RunRoutine(id)
	if err != nil {
		t.Fatalf("RunRoutine: %v", err)
	}
	runID := r.Runs[0].ID
	var run store.WebRoutineRun
	waitUntil(t, "the run's task", func() bool {
		for _, got := range routine(t, m, project, id).Runs {
			if got.ID == runID {
				run = got
			}
		}
		return run.TaskID != "" || run.Outcome != RunRunning
	})
	return run
}

func TestNextRun(t *testing.T) {
	t.Parallel()
	loc := time.FixedZone("test", 2*3600)
	// Friday 2026-10-02 10:30 local.
	now := time.Date(2026, 10, 2, 10, 30, 0, 0, loc)
	at := func(d, h, mi int) time.Time { return time.Date(2026, 10, d, h, mi, 0, 0, loc) }
	for _, tc := range []struct {
		name  string
		s     store.RoutineSchedule
		prev  time.Time
		want  time.Time
		after time.Time
	}{
		{"daily later today", store.RoutineSchedule{Kind: store.ScheduleDaily, Time: "11:00"}, time.Time{}, at(2, 11, 0), now},
		{"daily passed today", store.RoutineSchedule{Kind: store.ScheduleDaily, Time: "09:00"}, time.Time{}, at(3, 9, 0), now},
		{"weekdays skips the weekend", store.RoutineSchedule{Kind: store.ScheduleWeekdays, Time: "09:00"}, time.Time{}, at(5, 9, 0), now},
		{"weekly on Wednesday", store.RoutineSchedule{Kind: store.ScheduleWeekly, Time: "08:15", Weekday: 3}, time.Time{}, at(7, 8, 15), now},
		{"weekly today later", store.RoutineSchedule{Kind: store.ScheduleWeekly, Time: "12:00", Weekday: 5}, time.Time{}, at(2, 12, 0), now},
		{"hours from now", store.RoutineSchedule{Kind: store.ScheduleHours, Hours: 6}, time.Time{}, at(2, 16, 30), now},
		{"hours from the due firing", store.RoutineSchedule{Kind: store.ScheduleHours, Hours: 6}, at(2, 10, 0), at(2, 16, 0), now},
		// Down for days: the next firing is the first step after now, not a backlog.
		{"hours after a long gap", store.RoutineSchedule{Kind: store.ScheduleHours, Hours: 6}, at(1, 4, 0).Add(-48 * time.Hour), at(2, 16, 0), now},
	} {
		if got := nextRun(tc.s, tc.prev, tc.after); !got.Equal(tc.want) {
			t.Errorf("%s: next = %v, want %v", tc.name, got, tc.want)
		}
	}
}

func TestRoutineScheduleValidation(t *testing.T) {
	t.Parallel()
	m, _, _, project := newRoutineManager(t)
	for _, s := range []store.RoutineSchedule{
		{Kind: "cron", Time: "09:00"},
		{Kind: store.ScheduleDaily, Time: "9am"},
		{Kind: store.ScheduleDaily, Time: "25:00"},
		{Kind: store.ScheduleHours, Hours: 0},
		{Kind: store.ScheduleHours, Hours: 25},
		{Kind: store.ScheduleWeekly, Time: "09:00", Weekday: 7},
		{Kind: store.ScheduleDaily, Time: "09:00", Weekday: 2},
	} {
		in := hourly("x")
		in.Schedule = &s
		if _, err := m.CreateRoutine(project, in); statusOf(err) != http.StatusBadRequest {
			t.Errorf("schedule %+v: err = %v, want 400", s, err)
		}
	}
	in := hourly("x")
	in.Model = ptr("not-offered")
	if _, err := m.CreateRoutine(project, in); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("unknown model: err = %v", err)
	}
	if _, err := m.CreateRoutine("nope", hourly("x")); statusOf(err) != http.StatusNotFound {
		t.Fatalf("unknown project: err = %v", err)
	}
	in = hourly("x")
	in.MaxMinutes = ptr(0)
	if _, err := m.CreateRoutine(project, in); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("zero minutes: err = %v", err)
	}
}

// commandProvider opens conversations that run typed commands, as Copilot's
// do, and records each command with its arguments.
type commandProvider struct {
	*agenttest.Provider
	mu       sync.Mutex
	commands []string
	// fail, when set, is what every command returns.
	fail error
	// noAutopilot is each sent prompt's NoAutopilot, in order.
	noAutopilot []bool
	// during, when set, runs while a command is with the provider.
	during func(*agenttest.Conversation)
}

type commandConversation struct {
	agentapi.Conversation
	p *commandProvider
}

func (p *commandProvider) Open(ctx context.Context, req agentapi.OpenRequest) (agentapi.Conversation, error) {
	conv, err := p.Provider.Open(ctx, req)
	if err != nil {
		return nil, err
	}
	return &commandConversation{Conversation: conv, p: p}, nil
}

func (c *commandConversation) ExecuteCommand(_ context.Context, name string, prompt agentapi.Prompt) (*agentapi.CommandResult, error) {
	if c.p.during != nil {
		c.p.during(c.Conversation.(*agenttest.Conversation))
	}
	c.p.mu.Lock()
	defer c.p.mu.Unlock()
	c.p.commands = append(c.p.commands, name+" "+prompt.Text)
	if c.p.fail != nil {
		return nil, c.p.fail
	}
	return &agentapi.CommandResult{Kind: "completed"}, nil
}

func (c *commandConversation) Send(ctx context.Context, prompt agentapi.Prompt) error {
	c.p.mu.Lock()
	c.p.noAutopilot = append(c.p.noAutopilot, prompt.NoAutopilot)
	c.p.mu.Unlock()
	return c.Conversation.Send(ctx, prompt)
}

func (p *commandProvider) sentNoAutopilot() []bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return slices.Clone(p.noAutopilot)
}

func (p *commandProvider) ran() []string {
	p.mu.Lock()
	defer p.mu.Unlock()
	return slices.Clone(p.commands)
}

// newCommandRoutineManager is newRoutineManager with a provider whose
// conversations offer /autopilot.
func newCommandRoutineManager(t *testing.T) (*Manager, *commandProvider, string) {
	t.Helper()
	prov := &commandProvider{Provider: agenttest.NewProvider("fake", allCaps)}
	prov.SetModels(routineModels, nil)
	prov.SetCommands([]agentapi.Command{{Name: "autopilot", AllowDuringTurn: true}}, nil)
	m := startManager(t, openTestStore(t), prov)
	return m, prov, addProject(t, m, t.TempDir())
}

// The owner's Stop of a routine's new Thread, made while the run still turns
// autopilot on, is newer than the run: its first message is not sent, and
// the Thread stays stopped.
func TestStopDuringARoutinesSetupHoldsItsFirstPrompt(t *testing.T) {
	shortStopWait(t)
	m, prov, project := newCommandRoutineManager(t)
	in := hourly("Unattended")
	in.Autopilot = ptr(true)
	r := mustRoutine(t, m, project, in)
	prov.during = func(conv *agenttest.Conversation) {
		conv.Emit(agentapi.Event{Kind: agentapi.EventExecution, Execution: &agentapi.ExecutionState{Known: true, Mode: "autopilot"}})
		if _, err := m.Cancel(conv.Request().SessionID); err != nil {
			t.Errorf("Stop during the setup = %v", err)
		}
	}
	run := runNow(t, m, project, r.ID)
	conv := taskConv(t, prov.Provider, run.TaskID)
	if sends := conv.Sends(); len(sends) != 0 {
		t.Fatalf("the stopped run sent %q", sends)
	}
	if !turnIsStopped(m, run.TaskID, conv) {
		t.Fatal("the run's first message lifted the owner's Stop")
	}
}

// Autopilot is a routine's own choice: a new routine has none unless asked,
// and one that asks runs with it whatever Settings → Autopilot says. Its
// Task turns autopilot on before the first message goes, and that message
// keeps it; a later message in the Thread is the owner's, and leaves it.
func TestRoutineAutopilotIsByChoice(t *testing.T) {
	t.Parallel()
	m, prov, project := newCommandRoutineManager(t)
	if m.Settings().Autopilot {
		t.Fatal("the Autopilot setting is on by default")
	}
	plain := mustRoutine(t, m, project, hourly("One turn"))
	if plain.Mode != "yolo" || plain.Autopilot {
		t.Fatalf("created = %+v", plain)
	}
	runNow(t, m, project, plain.ID)
	if got := prov.ran(); len(got) != 0 {
		t.Fatalf("a routine that did not choose autopilot ran %q", got)
	}
	in := hourly("Unattended")
	in.Autopilot = ptr(true)
	r := mustRoutine(t, m, project, in)
	if r.Mode != "yolo" || !r.Autopilot {
		t.Fatalf("created = %+v", r)
	}
	run := runNow(t, m, project, r.ID)
	sum, err := m.Summary(run.TaskID)
	noErr(t, err)
	if sum.Mode != "yolo" {
		t.Fatalf("task mode = %q", sum.Mode)
	}
	if got := prov.ran(); !slices.Equal(got, []string{"autopilot on"}) {
		t.Fatalf("commands = %q", got)
	}
	conv := taskConv(t, prov.Provider, sum.ID)
	if sends := conv.Sends(); !slices.Equal(sends, []string{"check the dependencies"}) {
		t.Fatalf("sends = %q", sends)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	mustSubmit(t, m, sum.ID, "and the lock file", mustUUID(t), ModeSend, SubmissionAccepted)
	// The plain run's message, this run's first message, then the owner's.
	if got := prov.sentNoAutopilot(); !slices.Equal(got, []bool{true, false, true}) {
		t.Fatalf("prompts sent with NoAutopilot = %v", got)
	}
	// An edit that says nothing of autopilot keeps the routine's choice.
	if edited, err := m.UpdateRoutine(r.ID, RoutineInput{Name: ptr("Renamed")}); err != nil || !edited.Autopilot {
		t.Fatalf("edit = %+v, %v", edited, err)
	}
}

// A run whose autopilot cannot be turned on fails with the reason: it never
// starts as one ordinary turn. Its Thread stays linked, with nothing sent.
func TestRoutineRunFailsWhenAutopilotCannotStart(t *testing.T) {
	t.Parallel()
	m, prov, project := newCommandRoutineManager(t)
	prov.fail = errors.New("the command catalogue is unavailable")
	in := hourly("Unattended")
	in.Autopilot = ptr(true)
	r := mustRoutine(t, m, project, in)
	run := runNow(t, m, project, r.ID)
	if run.Outcome != RunFailed || !strings.Contains(run.Reason, "autopilot could not be turned on") || !strings.Contains(run.Reason, "catalogue is unavailable") || run.TaskID == "" {
		t.Fatalf("run = %+v", run)
	}
	if sends := taskConv(t, prov.Provider, run.TaskID).Sends(); len(sends) != 0 {
		t.Fatalf("the run started as an ordinary turn: sends = %q", sends)
	}
	// The failed run does not hold the next one back.
	prov.fail = nil
	if next := runNow(t, m, project, r.ID); next.Outcome != RunRunning || next.TaskID == "" {
		t.Fatalf("next run = %+v", next)
	}
}

// Safe, or Yolo without autopilot, is kept when asked for: no autopilot.
func TestRoutineExplicitModesSkipAutopilot(t *testing.T) {
	t.Parallel()
	m, prov, project := newCommandRoutineManager(t)
	safe := hourly("Watched")
	safe.Mode = ptr("safe")
	yolo := hourly("One turn")
	yolo.Mode, yolo.Autopilot = ptr("yolo"), ptr(false)
	for _, in := range []RoutineInput{safe, yolo} {
		r := mustRoutine(t, m, project, in)
		if r.Mode != *in.Mode || r.Autopilot {
			t.Fatalf("created = %+v", r)
		}
		run := runNow(t, m, project, r.ID)
		if sum, err := m.Summary(run.TaskID); err != nil || sum.Mode != *in.Mode {
			t.Fatalf("task = %+v, %v", sum, err)
		}
	}
	if got := prov.ran(); len(got) != 0 {
		t.Fatalf("commands = %q", got)
	}
}

// A run starts a normal Task in the Project: named after the routine and the
// date, in the routine's mode, marked as the routine's, without
// uam_create_task, with the prompt as its first message. Its turn's end is
// the run's outcome.
func TestRoutineRunStartsATaskAndRecordsItsOutcome(t *testing.T) {
	t.Parallel()
	m, prov, _, project := newRoutineManager(t)
	in := hourly("Deps check")
	in.Mode = ptr("safe")
	r := mustRoutine(t, m, project, in)
	if r.Mode != "safe" || r.Autopilot || !r.Enabled || r.MaxRunsPerDay != defaultRoutineRunsPerDay || r.MaxMinutes != defaultRoutineMinutes || r.NextRun.IsZero() {
		t.Fatalf("created = %+v", r)
	}
	run := runNow(t, m, project, r.ID)
	if run.Trigger != TriggerManual || run.Outcome != RunRunning || run.TaskID == "" {
		t.Fatalf("run = %+v", run)
	}
	sum, err := m.Summary(run.TaskID)
	noErr(t, err)
	if !strings.HasPrefix(sum.Name, "Deps check · ") || sum.RoutineID != r.ID || sum.Mode != "safe" || sum.ProjectID != project || sum.Model != "m1" || sum.State != StateWorking {
		t.Fatalf("task = %+v", sum)
	}
	conv := taskConv(t, prov, sum.ID)
	if sends := conv.Sends(); !slices.Equal(sends, []string{"check the dependencies"}) {
		t.Fatalf("sends = %q", sends)
	}
	if slices.Contains(toolNames(conv.Request().Tools), createTaskToolName) {
		t.Fatal("a routine's task got uam_create_task")
	}
	if stats := m.uamStats(); !slices.Contains(stats, SessionStat{"uam.routine_runs", "1"}) || !slices.Contains(stats, SessionStat{"uam.routine_runs_project_folder_no_budget", "1"}) {
		t.Fatalf("stats = %v", stats)
	}
	m.checkRoutines()
	if got := routine(t, m, project, r.ID).Runs[0]; got.Outcome != RunRunning {
		t.Fatalf("run while working = %+v", got)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	m.checkRoutines()
	if got := routine(t, m, project, r.ID).Runs[0]; got.Outcome != RunFinished || got.EndedAt.IsZero() {
		t.Fatalf("run after the turn = %+v", got)
	}
}

// A run ends when its Task's turn does, not at the scheduler's next tick.
func TestRoutineRunEndsWithItsTurn(t *testing.T) {
	t.Parallel()
	m, prov, _, project := newRoutineManager(t)
	r := mustRoutine(t, m, project, hourly("Deps check"))
	run := runNow(t, m, project, r.ID)
	taskConv(t, prov, run.TaskID).EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the run to finish before the next tick", func() bool {
		return routine(t, m, project, r.ID).Runs[0].Outcome == RunFinished
	})
}

// A firing while the previous run's Task still works is recorded as skipped
// and starts nothing.
func TestRoutineRunsNeverOverlap(t *testing.T) {
	t.Parallel()
	m, prov, _, project := newRoutineManager(t)
	r := mustRoutine(t, m, project, hourly("Flaky tests"))
	first := runNow(t, m, project, r.ID)
	opens := len(prov.Opens())
	second, err := m.RunRoutine(r.ID)
	noErr(t, err)
	if got := second.Runs[0]; got.Outcome != RunSkipped || got.Reason != "still running" || got.TaskID != "" {
		t.Fatalf("second run = %+v", got)
	}
	if len(prov.Opens()) != opens {
		t.Fatal("a skipped run opened a conversation")
	}
	// The run ended, but the owner sent its Task a follow-up: still running.
	conv := taskConv(t, prov, first.TaskID)
	conv.EmitTurn(agentapi.TurnCompleted, "")
	m.checkRoutines()
	mustSubmit(t, m, first.TaskID, "and the lock file", mustUUID(t), ModeSend, SubmissionAccepted)
	if third, _ := m.RunRoutine(r.ID); third.Runs[0].Outcome != RunSkipped {
		t.Fatalf("run beside a working follow-up = %+v", third.Runs[0])
	}
}

// A turn still running after the time limit is cancelled, and the run says
// so: the safety net of an autopilot run that never calls task_complete.
func TestRoutineTimeLimitCancelsTheTurn(t *testing.T) {
	t.Parallel()
	m, prov, project := newCommandRoutineManager(t)
	in := hourly("Long one")
	in.MaxMinutes = ptr(5)
	in.Autopilot = ptr(true)
	r := mustRoutine(t, m, project, in)
	run := runNow(t, m, project, r.ID)
	if got := prov.ran(); !slices.Equal(got, []string{"autopilot on"}) {
		t.Fatalf("commands = %q", got)
	}
	conv := taskConv(t, prov.Provider, run.TaskID)
	m.checkRoutines()
	if conv.Cancels() != 0 {
		t.Fatal("cancelled within the limit")
	}
	m.routines.mu.Lock()
	m.routines.active[r.ID].started = m.now().Add(-6 * time.Minute)
	m.routines.mu.Unlock()
	m.checkRoutines()
	// The scheduler's own pass, kicked when the run's Task was recorded, may
	// have armed the limit first and still be sending its cancel: the two
	// passes send one between them.
	waitUntil(t, "the cancel", func() bool { return conv.Cancels() == 1 })
	conv.EmitTurn(agentapi.TurnCancelled, "")
	m.checkRoutines()
	got := routine(t, m, project, r.ID).Runs[0]
	if got.Outcome != RunTimeLimit || !strings.Contains(got.Reason, "5 minutes") {
		t.Fatalf("run = %+v", got)
	}
	// The Task says the routine stopped it, not the owner.
	sum, err := m.Summary(run.TaskID)
	noErr(t, err)
	if sum.State != StateCancelled || sum.StateDetail != "Stopped at the routine's time limit (5 min)" || sum.StopReason != stopTimeLimit {
		t.Fatalf("task = %s, %q, %q", sum.State, sum.StateDetail, sum.StopReason)
	}
	// The owner's own Stop on a later turn records no such reason.
	mustSubmit(t, m, run.TaskID, "try again", mustUUID(t), ModeSend, SubmissionAccepted)
	if _, err := m.Cancel(run.TaskID); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnCancelled, "")
	if sum, _ := m.Summary(run.TaskID); sum.State != StateCancelled || sum.StateDetail != "" || sum.StopReason != stopOwner {
		t.Fatalf("task after the owner's stop = %s, %q, %q", sum.State, sum.StateDetail, sum.StopReason)
	}
}

// Runs that started a Task count against the day's limit; skips do not.
func TestRoutineDailyLimit(t *testing.T) {
	t.Parallel()
	m, prov, _, project := newRoutineManager(t)
	in := hourly("Twice a day")
	in.MaxRunsPerDay = ptr(2)
	r := mustRoutine(t, m, project, in)
	first := runNow(t, m, project, r.ID)
	if busy, err := m.RunRoutine(r.ID); err != nil || busy.Runs[0].Outcome != RunSkipped || busy.Runs[0].Reason != "still running" {
		t.Fatalf("run while busy = %+v, %v", busy.Runs, err)
	}
	taskConv(t, prov, first.TaskID).EmitTurn(agentapi.TurnCompleted, "")
	m.checkRoutines()
	second := runNow(t, m, project, r.ID)
	if second.TaskID == "" {
		t.Fatalf("second run = %+v, want a Task: the skip must not count", second)
	}
	taskConv(t, prov, second.TaskID).EmitTurn(agentapi.TurnCompleted, "")
	m.checkRoutines()
	again, err := m.RunRoutine(r.ID)
	noErr(t, err)
	if got := again.Runs[0]; got.Outcome != RunSkipped || !strings.Contains(got.Reason, "limit of 2 runs a day") {
		t.Fatalf("third run = %+v", got)
	}
}

func TestRoutineSkipsCannotDisplaceRunLimits(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, reason string
		limit        int
	}{
		{"daily", "limit of 1 run a day", 1},
		{"follow-up", "still running", 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, prov, st, project := newRoutineManager(t)
			in := hourly("Keep the previous run")
			in.MaxRunsPerDay = &tc.limit
			r := mustRoutine(t, m, project, in)
			first := runNow(t, m, project, r.ID)
			taskConv(t, prov, first.TaskID).EmitTurn(agentapi.TurnCompleted, "")
			m.checkRoutines()
			if tc.name == "follow-up" {
				mustSubmit(t, m, first.TaskID, "more work", mustUUID(t), ModeSend, SubmissionAccepted)
			}
			for i := range store.MaxRoutineRuns + 1 {
				got, err := m.RunRoutine(r.ID)
				noErr(t, err)
				if run := got.Runs[0]; run.Outcome != RunSkipped || !strings.Contains(run.Reason, tc.reason) {
					t.Fatalf("after %d skips: %+v", i, run)
				}
			}
			if tc.name == "follow-up" {
				taskConv(t, prov, first.TaskID).EmitTurn(agentapi.TurnCompleted, "")
			}
			noErr(t, m.Shutdown(context.Background()))
			reopened, err := store.Open(st.Path())
			noErr(t, err)
			m = startManager(t, reopened, prov)
			history := routine(t, m, project, r.ID).Runs
			if len(history) != store.MaxRoutineRuns || history[len(history)-1].Outcome != RunSkipped {
				t.Fatal("expected a full history of skipped runs")
			}
			if tc.name == "follow-up" {
				mustSubmit(t, m, first.TaskID, "after restart", mustUUID(t), ModeSend, SubmissionAccepted)
			}
			if run := runNow(t, m, project, r.ID); run.Outcome != RunSkipped || !strings.Contains(run.Reason, tc.reason) {
				t.Fatalf("after restart: %+v", run)
			}
			if tc.name == "follow-up" {
				taskConv(t, prov, first.TaskID).EmitTurn(agentapi.TurnCompleted, "")
				if next := runNow(t, m, project, r.ID); next.TaskID == "" {
					t.Fatalf("after follow-up finished: %+v", next)
				}
			}
		})
	}
}

func TestRoutineOldHistoryAndLocalMidnight(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 10, 2, 23, 59, 0, 0, time.FixedZone("local", 5*3600))
	m := NewManager(openTestStore(t), nil)
	m.now = func() time.Time { return now }
	// A pre-upgrade record has no daily count or separate Thread link.
	m.loadRoutines(store.Config{WebRoutines: map[string]store.WebRoutine{
		"r": {ID: "r", MaxRunsPerDay: 2, Runs: []store.WebRoutineRun{
			{At: now.Add(-24 * time.Hour), Outcome: RunFinished},
			{At: now.Add(-time.Hour), Outcome: RunFinished, TaskID: "previous"},
			{At: now.Add(-time.Minute), Outcome: RunFailed},
			{At: now, Outcome: RunSkipped},
		}},
	}})
	m.routines.mu.Lock()
	defer m.routines.mu.Unlock()
	r := m.routines.list["r"]
	if r.RunsOnDay != 2 || r.LastTask.TaskID != "previous" {
		t.Fatalf("restored %d attempts, last Thread %q", r.RunsOnDay, r.LastTask.TaskID)
	}
	if start, ok := m.fireLocked(r, TriggerSchedule, now); ok || start.run.Outcome != RunSkipped {
		t.Fatalf("scheduled before midnight: %+v", start.run)
	}
	if start, ok := m.fireLocked(r, TriggerEvent, now.Add(time.Minute)); !ok || r.RunsOnDay != 1 {
		t.Fatalf("event at local midnight: %+v, counted %d", start.run, r.RunsOnDay)
	}
}

func TestRoutineRestartWithOnlySkipsInHistory(t *testing.T) {
	t.Parallel()
	m := NewManager(openTestStore(t), nil)
	now := m.now()
	last := store.RoutineTask{RunID: "run", TaskID: "thread", At: now.Add(-time.Hour), Outcome: RunRunning}
	m.loadRoutines(store.Config{WebRoutines: map[string]store.WebRoutine{
		"r": {ID: "r", LastTask: last, Runs: []store.WebRoutineRun{{At: now, Outcome: RunSkipped}}},
	}})
	active := m.routines.active["r"]
	if active == nil || active.runID != last.RunID || active.taskID != last.TaskID || !active.started.Equal(last.At) {
		t.Fatalf("restored active run: %+v", active)
	}
	r := m.routines.list["r"]
	endRun(r, last.RunID, RunTimeLimit, "deadline", now)
	if r.LastTask.Outcome != RunTimeLimit || r.Runs[0].Outcome != RunSkipped {
		t.Fatalf("after deadline: last task %+v, history %+v", r.LastTask, r.Runs)
	}
}

// Pausing clears the next run and stops firings; resuming sets the next one.
func TestRoutinePauseAndResume(t *testing.T) {
	t.Parallel()
	m, _, _, project := newRoutineManager(t)
	r := mustRoutine(t, m, project, hourly("Pausable"))
	paused, err := m.UpdateRoutine(r.ID, RoutineInput{Enabled: ptr(false)})
	if err != nil || paused.Enabled || !paused.NextRun.IsZero() {
		t.Fatalf("paused = %+v, %v", paused, err)
	}
	resumed, err := m.UpdateRoutine(r.ID, RoutineInput{Enabled: ptr(true), Mode: ptr("yolo")})
	if err != nil || !resumed.Enabled || resumed.NextRun.IsZero() || resumed.Mode != "yolo" {
		t.Fatalf("resumed = %+v, %v", resumed, err)
	}
	noErr(t, m.DeleteRoutine(r.ID))
	if list, _ := m.Routines(project); len(list) != 0 {
		t.Fatalf("routines after delete = %+v", list)
	}
}

// Across a restart the next run is kept, and a firing missed while the
// service was down runs once, not once per missed firing. A run whose turn
// the stop interrupted is recorded as failed.
func TestRoutineRestartRunsAMissedFiringOnce(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	prov.SetModels(routineModels, nil)
	st := openTestStore(t)
	m := NewManager(st, []agentapi.Provider{prov})
	noErr(t, m.Start(context.Background()))
	project := addProject(t, m, t.TempDir())
	kept := mustRoutine(t, m, project, hourly("Kept"))
	missed := mustRoutine(t, m, project, hourly("Missed"))
	interrupted := runNow(t, m, project, kept.ID)
	noErr(t, m.Shutdown(context.Background()))
	// Three days pass with the service down.
	if err := st.Update(func(cfg *store.Config) error {
		r := cfg.WebRoutines[missed.ID]
		r.NextRun = time.Now().Add(-72 * time.Hour).Truncate(time.Minute)
		cfg.WebRoutines[missed.ID] = r
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	// Subscribed before Start, whose first routine check sends the notice.
	m2 := NewManager(st, []agentapi.Provider{prov})
	sub, _, err := m2.Subscribe("")
	noErr(t, err)
	defer m2.Unsubscribe(sub)
	noErr(t, m2.Start(context.Background()))
	t.Cleanup(func() { _ = m2.Shutdown(context.Background()) })
	waitUntil(t, "the missed firing", func() bool { return len(routine(t, m2, project, missed.ID).Runs) > 0 })
	m2.checkRoutines()
	got := routine(t, m2, project, missed.ID)
	if len(got.Runs) != 1 || got.Runs[0].Trigger != TriggerMissed || !got.NextRun.After(time.Now()) || got.NextRun.After(time.Now().Add(time.Hour)) {
		t.Fatalf("missed routine = %+v", got)
	}
	if k := routine(t, m2, project, kept.ID); !k.NextRun.Equal(kept.NextRun) || len(k.Runs) != 1 {
		t.Fatalf("kept routine = %+v, next run was %v", k, kept.NextRun)
	} else if k.Runs[0].ID != interrupted.ID || k.Runs[0].Outcome != RunFailed || k.Runs[0].Reason != restartedDetail {
		t.Fatalf("interrupted run = %+v", k.Runs[0])
	}
	// The run's Thread failed, with the failure notice an unattended run needs.
	if s := mustSummary(t, m2, interrupted.TaskID); s.State != StateFailed || s.StateDetail != restartedDetail {
		t.Fatalf("interrupted run's thread = %s %q", s.State, s.StateDetail)
	}
	sent := notices(t, sub)
	if !slices.ContainsFunc(sent, func(n noticeEvent) bool { return n.SessionID == interrupted.TaskID && n.Kind == noticeFailed }) {
		t.Fatalf("notices = %+v, want a failure notice for the interrupted run", sent)
	}
}

// A running run followed by a "still running" skip is resolved from its Task
// after a restart, not failed as never started. The service stops before
// its check saw the turn end, as on a crash.
func TestRoutineRestartKeepsARunningRunBeforeASkip(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	prov.SetModels(routineModels, nil)
	st := openTestStore(t)
	m := NewManager(st, []agentapi.Provider{prov})
	noErr(t, m.Start(context.Background()))
	project := addProject(t, m, t.TempDir())
	r := mustRoutine(t, m, project, hourly("Busy"))
	run := runNow(t, m, project, r.ID)
	if again, err := m.RunRoutine(r.ID); err != nil || again.Runs[0].Outcome != RunSkipped {
		t.Fatalf("second run = %+v, %v", again.Runs, err)
	}
	taskConv(t, prov, run.TaskID).EmitTurn(agentapi.TurnCompleted, "")
	noErr(t, m.Shutdown(context.Background()))
	// The stored run is as the crash left it: still running.
	if err := st.Update(func(cfg *store.Config) error {
		stored := cfg.WebRoutines[r.ID]
		stored.Runs[0].Outcome, stored.Runs[0].EndedAt = RunRunning, time.Time{}
		cfg.WebRoutines[r.ID] = stored
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	m2 := startManager(t, st, prov)
	m2.checkRoutines()
	runs := routine(t, m2, project, r.ID).Runs
	if len(runs) != 2 || runs[1].ID != run.ID || runs[1].Outcome != RunFinished {
		t.Fatalf("runs after restart = %+v", runs)
	}
}

// A run's Task says in its export which routine started it, as a spawned or
// rerun Task names its origin.
func TestRoutineTaskExportNamesTheRoutine(t *testing.T) {
	t.Parallel()
	m, _, _, project := newRoutineManager(t)
	r := mustRoutine(t, m, project, hourly("Nightly"))
	run := runNow(t, m, project, r.ID)
	body, _, err := m.ExportMarkdown(context.Background(), run.TaskID)
	noErr(t, err)
	if !strings.Contains(string(body), "\n- Started by routine "+r.ID+"\n") {
		t.Fatalf("export = %s", body)
	}
}

// A run whose Thread was deleted failed, and one stopped in its Thread was cancelled.
func TestRunOutcomeNamesTheThread(t *testing.T) {
	t.Parallel()
	m := &Manager{sessions: map[string]*webSession{"stopped": {base: StateCancelled}}}
	r := &store.WebRoutine{MaxMinutes: 30}
	for id, want := range map[string][2]string{
		"gone":    {RunFailed, "the thread was deleted"},
		"stopped": {RunCancelled, "stopped in the thread"},
	} {
		if outcome, reason, _ := m.runOutcome(r, &activeRun{taskID: id}, time.Now()); outcome != want[0] || reason != want[1] {
			t.Fatalf("%s: outcome %q, reason %q", id, outcome, reason)
		}
	}
}

// An interruption that was not a uam restart is reported as such, still
// failing the run's Thread with the failure notice.
func TestRoutineRunInterruptedWithoutRestart(t *testing.T) {
	t.Parallel()
	m, _, _, project := newRoutineManager(t)
	r := mustRoutine(t, m, project, hourly("Cut"))
	run := runNow(t, m, project, r.ID)
	sub, _, err := m.Subscribe("")
	noErr(t, err)
	defer m.Unsubscribe(sub)
	m.mu.Lock()
	m.sessions[run.TaskID].setBase(StateInterrupted, "the provider exited")
	m.mu.Unlock()
	m.checkRoutines()
	if got := routine(t, m, project, r.ID).Runs[0]; got.Outcome != RunFailed || got.Reason != "interrupted" {
		t.Fatalf("run = %+v", got)
	}
	if s := mustSummary(t, m, run.TaskID); s.State != StateFailed || s.StateDetail != "interrupted" {
		t.Fatalf("thread = %s %q", s.State, s.StateDetail)
	}
	sent := notices(t, sub)
	if !slices.ContainsFunc(sent, func(n noticeEvent) bool { return n.SessionID == run.TaskID && n.Kind == noticeFailed }) {
		t.Fatalf("notices = %+v, want a failure notice", sent)
	}
}

// A spawned or rerun Thread's export names the Thread it came from.
func TestExportNamesTheOriginThread(t *testing.T) {
	t.Parallel()
	body := string(renderExport(exportTask{spawnedBy: "parent", rerunOf: "earlier"}, "", time.Now()))
	for _, want := range []string{"# New thread\n", "\n- Started by thread parent\n", "\n- Runs again the last message of thread earlier\n"} {
		if !strings.Contains(body, want) {
			t.Fatalf("export lacks %q:\n%s", want, body)
		}
	}
}

// A weekly routine on Sunday keeps its day in what the page reads: weekday 0
// is a day, not an empty value.
func TestWeeklyRoutineOnSundayListsItsDay(t *testing.T) {
	t.Parallel()
	m, _, _, project := newRoutineManager(t)
	in := hourly("Sunday review")
	in.Schedule = &store.RoutineSchedule{Kind: store.ScheduleWeekly, Time: "09:00", Weekday: 0}
	r := mustRoutine(t, m, project, in)
	body, err := json.Marshal(routine(t, m, project, r.ID))
	noErr(t, err)
	if !strings.Contains(string(body), `"schedule":{"kind":"weekly","time":"09:00","weekday":0}`) {
		t.Fatalf("listed routine = %s", body)
	}
}

// Removing a Project removes its routines, on disk too.
func TestRemoveProjectRemovesItsRoutines(t *testing.T) {
	t.Parallel()
	m, _, st, project := newRoutineManager(t)
	mustRoutine(t, m, project, hourly("Gone"))
	noErr(t, m.RemoveProject(project))
	cfg, err := st.Load()
	noErr(t, err)
	if len(cfg.WebRoutines) != 0 {
		t.Fatalf("stored routines = %+v", cfg.WebRoutines)
	}
	m.routines.mu.Lock()
	defer m.routines.mu.Unlock()
	if len(m.routines.list) != 0 {
		t.Fatal("routine still held")
	}
}

// Saved prompts were removed as a feature, but the ones already on disk stay
// there untouched: a settings change and removing the Project they named
// both keep them as written.
func TestStoredSavedPromptsSurvive(t *testing.T) {
	t.Parallel()
	m, _, st, project := newRoutineManager(t)
	want := `[{"id":"p1","name":"Review","text":"review the diff","project_id":"` + project + `","created_at":"2026-09-30T10:00:00Z"},{"id":"p2","name":"Tests","text":"run the tests","created_at":"2026-09-30T10:01:00Z"}]`
	raw := func() map[string]json.RawMessage {
		t.Helper()
		data, err := os.ReadFile(st.Path())
		noErr(t, err)
		var file map[string]json.RawMessage
		noErr(t, json.Unmarshal(data, &file))
		var web map[string]json.RawMessage
		noErr(t, json.Unmarshal(file["web_settings"], &web))
		return web
	}
	data, err := os.ReadFile(st.Path())
	noErr(t, err)
	var file map[string]any
	noErr(t, json.Unmarshal(data, &file))
	web, _ := file["web_settings"].(map[string]any)
	if web == nil {
		web = map[string]any{}
	}
	web["saved_prompts"] = json.RawMessage(want)
	file["web_settings"] = web
	if data, err = json.Marshal(file); err != nil {
		t.Fatal(err)
	}
	noErr(t, os.WriteFile(st.Path(), data, 0o600))
	if _, err := m.UpdateSettings(SettingsPatch{SendDefault: ptr(store.WebSendQueue)}); err != nil {
		t.Fatal(err)
	}
	noErr(t, m.RemoveProject(project))
	got := raw()
	var gotList, wantList any
	if err := json.Unmarshal(got["saved_prompts"], &gotList); err != nil {
		t.Fatalf("saved_prompts = %s: %v", got["saved_prompts"], err)
	}
	_ = json.Unmarshal([]byte(want), &wantList)
	if !reflect.DeepEqual(gotList, wantList) || string(got["send_default"]) != `"queue"` {
		t.Fatalf("web_settings after a save = %v", got)
	}
}

// A due firing while the service runs starts a run on the schedule and moves
// the next run one step on.
func TestRoutineFiresOnSchedule(t *testing.T) {
	t.Parallel()
	m, _, _, project := newRoutineManager(t)
	r := mustRoutine(t, m, project, hourly("Scheduled"))
	due := m.now().Add(-time.Second)
	m.routines.mu.Lock()
	// The service has run since before the firing was due.
	m.routines.started = due.Add(-time.Minute)
	m.routines.list[r.ID].NextRun = due
	m.routines.mu.Unlock()
	m.checkRoutines()
	got := routine(t, m, project, r.ID)
	if len(got.Runs) != 1 || got.Runs[0].Trigger != TriggerSchedule || !got.NextRun.Equal(due.Add(time.Hour)) {
		t.Fatalf("routine = %+v", got)
	}
	waitUntil(t, "the scheduled run's task", func() bool { return routine(t, m, project, r.ID).Runs[0].TaskID != "" })
}

// GET /api/routines lists every Project's routines, oldest first, behind
// the sign-in like the per-Project list.
func TestAllRoutinesListsEveryProject(t *testing.T) {
	t.Parallel()
	m, prov, _, a := newRoutineManager(t)
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m, prov: prov}
	b := addProject(t, ts.m, t.TempDir())
	first := mustRoutine(t, ts.m, a, hourly("First"))
	second := mustRoutine(t, ts.m, b, hourly("Second"))
	ts.want(t, http.StatusUnauthorized, http.MethodGet, "/api/routines", "")
	w := ts.do(http.MethodGet, "/api/routines", "", withCookie(ts))
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", w.Code, w.Body)
	}
	var got struct{ Routines []Routine }
	noErr(t, json.Unmarshal(w.Body.Bytes(), &got))
	ids := make([]string, 0, len(got.Routines))
	for _, r := range got.Routines {
		ids = append(ids, r.ProjectID+"/"+r.ID)
	}
	if want := []string{a + "/" + first.ID, b + "/" + second.ID}; !slices.Equal(ids, want) {
		t.Fatalf("listed = %v, want %v", ids, want)
	}
}

// worktreeRoutineManager is a started Manager with a Project at a repository
// (worktreeRepo), whose new worktrees go under the returned root.
func worktreeRoutineManager(t *testing.T) (m *Manager, prov *agenttest.Provider, st *store.Store, project, repo, root string) {
	t.Helper()
	repo = worktreeRepo(t)
	prov = agenttest.NewProvider("fake", allCaps)
	prov.SetModels(routineModels, nil)
	st = openTestStore(t)
	m = startManager(t, st, prov)
	return m, prov, st, addProject(t, m, repo), repo, useWorktreeRoot(t, m)
}

// folderRuns is the count of runs whose Thread worked in the Project's folder
// with no budget.
func folderRuns(m *Manager) string {
	for _, stat := range m.uamStats() {
		if stat.Key == "uam.routine_runs_project_folder_no_budget" {
			return stat.Value
		}
	}
	return "0"
}

// A routine with the worktree place runs each Thread in a new worktree and
// branch from its base, a fresh one for every run, and is not counted as a
// run in the Project's folder. A routine saved without a place runs there.
func TestRoutineRunsInItsOwnWorktree(t *testing.T) {
	m, prov, _, project, repo, root := worktreeRoutineManager(t)
	in := hourly("Deps check")
	in.Place = &PlaceRequest{Mode: placeWorktree, Base: "feature", Remote: true}
	if r := mustRoutine(t, m, project, in); r.Place == nil || !r.Place.Remote {
		t.Fatalf("a routine dropped its remote start: %+v", r.Place)
	}
	in = hourly("Deps check")
	in.Place = &PlaceRequest{Mode: placeWorktree, Base: "feature"}
	r := mustRoutine(t, m, project, in)
	if r.Place == nil || *r.Place != (PlaceRequest{Mode: placeWorktree, Base: "feature"}) || routinePlaceText(r.Place, false) != "New worktree from feature" {
		t.Fatalf("created place = %+v", r.Place)
	}
	first := mustSummary(t, m, runNow(t, m, project, r.ID).TaskID)
	if !strings.HasPrefix(first.Worktree.Branch, "uam/deps-check-") || !strings.HasPrefix(first.Workdir, root) || first.Worktree.Path != first.Workdir || first.RoutineID != r.ID {
		t.Fatalf("first run's thread = %+v", first)
	}
	if _, err := os.Stat(filepath.Join(first.Workdir, "feature-only.go")); err != nil {
		t.Fatalf("the worktree did not start from the routine's base: %v", err)
	}
	if got := folderRuns(m); got != "0" {
		t.Fatalf("a worktree run counted as %s runs in the project folder", got)
	}
	taskConv(t, prov, first.ID).EmitTurn(agentapi.TurnCompleted, "")
	m.checkRoutines()
	second := mustSummary(t, m, runNow(t, m, project, r.ID).TaskID)
	if second.Worktree.Path == "" || second.Worktree.Path == first.Worktree.Path || second.Worktree.Branch == first.Worktree.Branch {
		t.Fatalf("second run's place = %+v, first %+v", second.Worktree, first.Worktree)
	}
	if out := gitOutput(t, repo, "branch", "--show-current"); out != "main" {
		t.Fatalf("the project folder moved to %q", out)
	}

	plain := mustRoutine(t, m, project, hourly("Plain"))
	if plain.Place != nil || routinePlaceText(plain.Place, false) != "Project folder" {
		t.Fatalf("a routine without a place = %+v", plain.Place)
	}
	inFolder := mustSummary(t, m, runNow(t, m, project, plain.ID).TaskID)
	if inFolder.Worktree != (WorktreeInfo{}) || inFolder.Workdir != repo {
		t.Fatalf("a run without a place = %+v in %s", inFolder.Worktree, inFolder.Workdir)
	}
	if got := folderRuns(m); got != "1" || !slices.Contains(m.uamStats(), SessionStat{"uam.routine_runs", "3"}) {
		t.Fatalf("project folder runs = %s, stats %v", got, m.uamStats())
	}
}

// A run whose worktree cannot be made fails with the reason, and starts no
// Thread: it never moves to the Project's folder.
func TestRoutineRunFailsWhenItsWorktreeCannotBeMade(t *testing.T) {
	m, _, _, project, _, _ := worktreeRoutineManager(t)
	plainDir := addProject(t, m, t.TempDir())
	worktree := func(base string) RoutineInput {
		in := hourly("Deps check")
		in.Place = &PlaceRequest{Mode: placeWorktree, Base: base}
		return in
	}
	for _, c := range []struct{ name, project, base, want string }{
		{"a base that is gone", project, "gone", `"gone" is not a branch or commit of this repository`},
		{"no repository", plainDir, "", "Git"},
	} {
		r := mustRoutine(t, m, c.project, worktree(c.base))
		run := runNow(t, m, c.project, r.ID)
		if run.Outcome != RunFailed || !strings.Contains(run.Reason, c.want) || run.TaskID != "" || run.EndedAt.IsZero() {
			t.Errorf("%s: run = %+v, want failed with %q", c.name, run, c.want)
		}
	}
	if list := m.List(); len(list) != 0 || folderRuns(m) != "0" {
		t.Fatalf("failed runs left threads %+v, project folder runs %s", list, folderRuns(m))
	}
}

// A routine whose runs each get a worktree starts no run while
// maxRoutineWorktrees of those worktrees are on disk, on its schedule and on
// Run now alike, and removes nothing to make room. Folders are counted, not
// Threads: a settled Thread's worktree that stayed counts, a removed one does
// not. Runs in the Project's folder are never limited.
func TestRoutineWorktreeLimit(t *testing.T) {
	m, prov, _, project, _, _ := worktreeRoutineManager(t)
	if _, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "caller"}); err != nil {
		t.Fatal(err)
	}
	caller := prov.Last()
	in := hourly("Deps check")
	in.Place = &PlaceRequest{Mode: placeWorktree}
	r := mustRoutine(t, m, project, in)
	// start runs r now and ends the run's turn, so that the next firing is not
	// skipped as still running.
	start := func(what string) SessionSummary {
		t.Helper()
		run := runNow(t, m, project, r.ID)
		if run.TaskID == "" {
			t.Fatalf("%s: run = %+v, want a Thread", what, run)
		}
		taskConv(t, prov, run.TaskID).EmitTurn(agentapi.TurnCompleted, "")
		m.checkRoutines()
		return mustSummary(t, m, run.TaskID)
	}
	var threads []SessionSummary
	for range maxRoutineWorktrees {
		threads = append(threads, start("below the limit"))
	}
	want := fmt.Sprintf("%d earlier runs still have worktrees. Settle those threads, or remove the worktrees in Settings → Projects & worktrees.", maxRoutineWorktrees)
	listed, opens := len(m.List()), len(prov.Opens())
	skipped := func(what string, run store.WebRoutineRun, trigger string) {
		t.Helper()
		if run.Trigger != trigger || run.Outcome != RunSkipped || run.Reason != want || run.TaskID != "" || run.EndedAt.IsZero() {
			t.Fatalf("%s: run = %+v, want skipped with %q", what, run, want)
		}
		if len(m.List()) != listed || len(prov.Opens()) != opens {
			t.Fatalf("%s: a run at the limit started a Thread", what)
		}
	}

	due := m.now().Add(-time.Second)
	m.routines.mu.Lock()
	m.routines.started = due.Add(-time.Minute)
	m.routines.list[r.ID].NextRun = due
	m.routines.mu.Unlock()
	m.checkRoutines()
	skipped("a scheduled firing", routine(t, m, project, r.ID).Runs[0], TriggerSchedule)
	now, err := m.RunRoutine(r.ID)
	noErr(t, err)
	skipped("Run now", now.Runs[0], TriggerManual)
	// The uam tool's routines list gives an agent the whole reason.
	var page uamTestPage
	uamReadJSON(t, caller, `{"op":"routines"}`, &page)
	if got := page.Rows[0]["runs"].([]any)[0].(map[string]any); got["outcome"] != RunSkipped || got["reason"] != want {
		t.Fatalf("the routines list gives %+v, want %q", got, want)
	}

	// Settled, with an untracked file git will not remove: the folder stays.
	kept := threads[0]
	writeRepoFile(t, kept.Worktree.Path, "notes.txt", "kept\n")
	if _, err := m.Settle(kept.ID); err != nil {
		t.Fatal(err)
	}
	if now, err = m.RunRoutine(r.ID); err != nil {
		t.Fatal(err)
	}
	skipped("beside a settled Thread's kept worktree", now.Runs[0], TriggerManual)
	for _, thread := range threads {
		if worktreeGone(thread.Worktree.Path) {
			t.Fatalf("the worktree of %s was removed to make room", thread.Name)
		}
	}

	// In the Project's folder the same routine runs whatever is on disk.
	if _, err := m.UpdateRoutine(r.ID, RoutineInput{Place: &PlaceRequest{Mode: placeCurrent}}); err != nil {
		t.Fatal(err)
	}
	if inFolder := start("in the Project folder"); inFolder.Worktree != (WorktreeInfo{}) {
		t.Fatalf("a Project folder run worked in %+v", inFolder.Worktree)
	}
	if _, err := m.UpdateRoutine(r.ID, RoutineInput{Place: &PlaceRequest{Mode: placeWorktree}}); err != nil {
		t.Fatal(err)
	}
	listed, opens = len(m.List()), len(prov.Opens())
	if now, err = m.RunRoutine(r.ID); err != nil {
		t.Fatal(err)
	}
	skipped("back in worktrees", now.Runs[0], TriggerManual)

	// One worktree removed, as Settings does: the next run starts.
	noErr(t, m.RemoveWorktree(t.Context(), kept.Worktree.Path, true))
	if next := start("after one worktree was removed"); next.Worktree.Path == "" || worktreeGone(next.Worktree.Path) {
		t.Fatalf("the run after a removal worked in %+v", next.Worktree)
	}
}

// A routine's place is saved, survives a restart and later edits of other
// fields, and an edit back to the Project's folder sticks. Only the Project's
// folder and a new worktree are places a routine takes.
func TestRoutinePlaceIsStoredAndEdited(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", allCaps)
	prov.SetModels(routineModels, nil)
	st := openTestStore(t)
	m := NewManager(st, []agentapi.Provider{prov})
	noErr(t, m.Start(context.Background()))
	project := addProject(t, m, t.TempDir())
	in := hourly("Deps check")
	in.Place = &PlaceRequest{Mode: placeWorktree, Base: "origin/main"}
	r := mustRoutine(t, m, project, in)
	for _, bad := range []PlaceRequest{{Mode: placeBranch}, {Mode: placeSwitch, Branch: "main"}, {Mode: placeWorktree, Base: "-x"}, {Mode: placeWorktree, Branch: "main"}} {
		if _, err := m.UpdateRoutine(r.ID, RoutineInput{Place: &bad}); statusOf(err) != http.StatusBadRequest {
			t.Errorf("place %+v: err = %v, want 400", bad, err)
		}
	}
	noErr(t, m.Shutdown(context.Background()))
	stored := func() *store.WebPlace {
		t.Helper()
		cfg, err := st.Load()
		noErr(t, err)
		return cfg.WebRoutines[r.ID].Place
	}
	if p := stored(); p == nil || *p != (store.WebPlace{Mode: placeWorktree, Base: "origin/main"}) {
		t.Fatalf("stored place = %+v", p)
	}

	m2 := startManager(t, st, prov)
	paused, err := m2.UpdateRoutine(r.ID, RoutineInput{Enabled: ptr(false)})
	if err != nil || paused.Place == nil || *paused.Place != *in.Place || stored() == nil {
		t.Fatalf("after a restart and a pause: place %+v, stored %+v, %v", paused.Place, stored(), err)
	}
	for _, folder := range []string{placeCurrent, ""} {
		got, err := m2.UpdateRoutine(r.ID, RoutineInput{Place: &PlaceRequest{Mode: folder}})
		if err != nil || got.Place != nil || stored() != nil {
			t.Fatalf("mode %q: place %+v, stored %+v, %v", folder, got.Place, stored(), err)
		}
		if _, err := m2.UpdateRoutine(r.ID, RoutineInput{Place: in.Place}); err != nil || stored() == nil {
			t.Fatalf("back to a worktree: stored %+v, %v", stored(), err)
		}
	}
}

func TestRoutineWaitsForWorkBetweenTurns(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	conv.EmitSubagent(agentapi.Subagent{ID: "worker", Status: agentapi.SubagentRunning})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	now := m.now()
	r := store.WebRoutine{MaxMinutes: 1, LastTask: store.RoutineTask{TaskID: sum.ID}}
	run := activeRun{taskID: sum.ID, started: now}
	if end, _, stop := m.runOutcome(&r, &run, now); end != "" || stop || !m.lastRunBusy(&r) {
		t.Fatalf("ended with a running subagent: outcome=%q stop=%v", end, stop)
	}
	if end, _, stop := m.runOutcome(&r, &run, now.Add(time.Minute)); end != "" || !stop {
		t.Fatalf("missed deadline: outcome=%q stop=%v", end, stop)
	}
	conv.EmitSubagent(agentapi.Subagent{ID: "worker", Status: agentapi.SubagentCancelled})
	if end, _, _ := m.runOutcome(&r, &run, now.Add(time.Minute)); end != RunTimeLimit {
		t.Fatalf("after deadline: outcome=%q", end)
	}
}
