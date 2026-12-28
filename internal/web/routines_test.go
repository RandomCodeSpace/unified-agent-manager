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
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/routines"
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

func hourly(name string) routines.Input {
	return routines.Input{Name: ptr(name), Prompt: ptr("check the dependencies"), Model: ptr("m1"), Schedule: &store.RoutineSchedule{Kind: store.ScheduleHours, Hours: 1}}
}

func mustRoutine(t *testing.T, m *Manager, project string, in routines.Input) routines.Routine {
	t.Helper()
	r, err := m.features.routines.Create(project, in, nil)
	if err != nil {
		t.Fatalf("CreateRoutine: %v", err)
	}
	return r
}

// routine returns the routine id as listed in project.
func routine(t *testing.T, m *Manager, project, id string) routines.Routine {
	t.Helper()
	for _, r := range m.features.routines.List(project) {
		if r.ID == id {
			return r
		}
	}
	t.Fatalf("routine %s not listed", id)
	return routines.Routine{}
}

// checkRoutines makes the routines of a started Manager check once, from the
// start to the end: the loop takes the second wake-up after the check that
// follows the first one, and the last one finds room only then.
func checkRoutines(m *Manager) {
	for range 3 {
		select {
		case m.routineWake <- struct{}{}:
		case <-m.ctx.Done():
			return
		}
	}
}

// startLater is startManager with a clock that later moves on.
func startLater(t *testing.T, st *store.Store, providers ...agentapi.Provider) (m *Manager, later func(time.Duration)) {
	t.Helper()
	var ahead atomic.Int64
	m = NewManager(st, providers)
	m.now = func() time.Time { return time.Now().Add(time.Duration(ahead.Load())) }
	noErr(t, m.Start(context.Background()))
	t.Cleanup(func() { _ = m.Shutdown(context.Background()) })
	return m, func(d time.Duration) { ahead.Add(int64(d)) }
}

// holdRoutines runs during with the lock of the routines held: the removal of a
// Project that has none.
func holdRoutines(m *Manager, during func()) {
	_ = m.features.routines.RemoveProject("no project", func() error { during(); return nil })
}

// runNow fires id and waits until the run has its Task or ended.
func runNow(t *testing.T, m *Manager, project, id string) store.WebRoutineRun {
	t.Helper()
	r, err := m.features.routines.Fire(id, nil)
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
		return run.TaskID != "" || run.Outcome != "running"
	})
	return run
}

// A routine takes only a model that the provider offers, and its Project must
// exist.
func TestRoutineNeedsAModelAndAProject(t *testing.T) {
	t.Parallel()
	m, _, _, project := newRoutineManager(t)
	in := hourly("x")
	in.Model = ptr("not-offered")
	if _, err := m.features.routines.Create(project, in, nil); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("unknown model: err = %v", err)
	}
	if _, err := m.features.routines.Create("nope", hourly("x"), nil); !errors.Is(err, errProjectNotFound) {
		t.Fatalf("unknown project: err = %v", err)
	}
	r := store.WebRoutine{ID: "r", ProjectID: "gone"}
	if err := (core{m}).SaveRoutines(map[string]*store.WebRoutine{r.ID: &r}, r.ProjectID); !errors.Is(err, errProjectNotFound) {
		t.Fatalf("a project that went before the save: err = %v", err)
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

func (c *commandConversation) ExecuteCommand(ctx context.Context, name string, prompt agentapi.Prompt) (*agentapi.CommandResult, error) {
	if c.p.during != nil {
		c.p.during(c.Conversation.(*agenttest.Conversation))
	}
	c.p.mu.Lock()
	defer c.p.mu.Unlock()
	c.p.commands = append(c.p.commands, name+" "+prompt.Text)
	if c.p.fail != nil {
		return nil, c.p.fail
	}
	if name == "fleet" {
		return c.Conversation.(*agenttest.Conversation).PromptCommand(ctx, name, prompt)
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

// newCommandProvider is a provider whose conversations offer /autopilot.
func newCommandProvider() *commandProvider {
	prov := &commandProvider{Provider: agenttest.NewProvider("fake", allCaps)}
	prov.SetModels(routineModels, nil)
	prov.SetCommands([]agentapi.Command{{Name: "autopilot", AllowDuringTurn: true}}, nil)
	return prov
}

// newCommandRoutineManager is newRoutineManager with a newCommandProvider.
func newCommandRoutineManager(t *testing.T) (*Manager, *commandProvider, string) {
	t.Helper()
	prov := newCommandProvider()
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
	if edited, err := m.features.routines.Update(r.ID, routines.Input{Name: ptr("Renamed")}, nil); err != nil || !edited.Autopilot {
		t.Fatalf("edit = %+v, %v", edited, err)
	}
}

// Subagents are a routine's own choice too: a new one has none, and one from
// before the choice keeps them. The block ends when the owner writes in the
// Thread of a run, and holds after a restart until then.
func TestRoutineSubagentsAreByChoice(t *testing.T) {
	t.Parallel()
	m, prov, project := newCommandRoutineManager(t)
	starts := func(m *Manager, id string) bool {
		return m.preToolUse(t.Context(), budgetSession(t, m, id), agentapi.ToolUse{Tool: "task"}).Deny == ""
	}
	in := hourly("With subagents")
	in.Subagents = ptr(true)
	with := mustRoutine(t, m, project, in)
	if run := runNow(t, m, project, with.ID); !with.Subagents || !starts(m, run.TaskID) {
		t.Fatalf("a routine that allows subagents = %+v", with)
	}
	r := mustRoutine(t, m, project, hourly("Alone"))
	run := runNow(t, m, project, r.ID)
	conv := taskConv(t, prov.Provider, run.TaskID)
	if r.Subagents || starts(m, run.TaskID) || !strings.Contains(conv.Request().Instructions, "without subagents") {
		t.Fatalf("a new routine = %+v, instructions %q", r, conv.Request().Instructions)
	}
	if edited, err := m.features.routines.Update(r.ID, routines.Input{Name: ptr("Renamed")}, nil); err != nil || edited.Subagents {
		t.Fatalf("edit = %+v, %v", edited, err)
	}
	noErr(t, m.flush())
	cfg, err := m.store.Load()
	noErr(t, err)
	if !cfg.WebRoutines[r.ID].NoSubagents || cfg.WebRoutines[with.ID].NoSubagents || !cfg.Sessions[store.Key(prov.Name(), run.TaskID)].Web.NoSubagents {
		t.Fatal("the choice was not saved")
	}
	// A message that joins the run counts as one that starts a turn.
	mustSubmit(t, m, run.TaskID, "use subagents for it", mustUUID(t), ModeSteer, SubmissionAccepted)
	if !starts(m, run.TaskID) {
		t.Fatal("the owner's message did not end the block")
	}
	again := runNow(t, m, project, mustRoutine(t, m, project, hourly("Later")).ID)
	taskConv(t, prov.Provider, again.TaskID).EmitTurn(agentapi.TurnCompleted, "")
	if starts(m, again.TaskID) {
		t.Fatal("the end of the run ended the block")
	}
	mustSubmit(t, m, again.TaskID, "go on", mustUUID(t), ModeSend, SubmissionAccepted)
	if !starts(m, again.TaskID) {
		t.Fatal("the owner's next message did not end the block")
	}
}

// Only words of the owner that the agent has end the block: none that it
// refused, and no choice that says nothing to it.
func TestRoutineSubagentsWaitForTheOwnersWords(t *testing.T) {
	t.Parallel()
	m, prov, project := newCommandRoutineManager(t)
	prov.SetCommands([]agentapi.Command{{Name: "autopilot"}, {Name: "fleet"}, {Name: "context"}}, nil)
	starts := func(id string) bool {
		return m.preToolUse(t.Context(), budgetSession(t, m, id), agentapi.ToolUse{Tool: "task"}).Deny == ""
	}
	refused := errors.New("the agent refused it")
	command := func(id, name, args string) {
		sub, err := m.executeCommand(budgetSession(t, m, id), CommandRequest{RequestID: mustUUID(t), Name: name, Arguments: args})
		if err != nil || sub.Status != SubmissionAccepted {
			t.Fatalf("/%s = %+v, %v", name, sub, err)
		}
	}
	answer := func(conv *agenttest.Conversation, id string, ix agentapi.Interaction, a agentapi.Answer) {
		conv.Emit(agentapi.Event{Kind: agentapi.EventInteraction, Interaction: &ix})
		_, err := m.Answer(id, ix.ID, a)
		noErr(t, err)
	}
	plan := agentapi.Interaction{ID: "p", Kind: agentapi.InteractionPlanReview, Title: "Plan ready", State: agentapi.InteractionPending,
		Plan: &agentapi.PlanReview{RequestID: "p", Content: "One step", Actions: []agentapi.PlanAction{agentapi.PlanInteractive}}}
	for _, tc := range []struct {
		name string
		do   func(id string, conv *agenttest.Conversation)
		ends bool
	}{
		{"refused message", func(id string, conv *agenttest.Conversation) {
			conv.EmitTurn(agentapi.TurnCompleted, "")
			conv.SetSendHook(func(context.Context, string) error { return refused })
			mustSubmit(t, m, id, "use subagents", mustUUID(t), ModeSend, SubmissionRejected)
		}, false},
		{"refused steer", func(id string, conv *agenttest.Conversation) {
			conv.SetSteerHook(func(context.Context, string) error {
				if starts(id) {
					t.Error("the block ended before the agent had the message")
				}
				return refused
			})
			mustSubmit(t, m, id, "use subagents", mustUUID(t), ModeSteer, SubmissionRejected)
		}, false},
		{"command that starts a turn", func(id string, conv *agenttest.Conversation) {
			conv.EmitTurn(agentapi.TurnCompleted, "")
			command(id, "fleet", "use subagents")
		}, true},
		{"command that only reads", func(id string, conv *agenttest.Conversation) {
			conv.EmitTurn(agentapi.TurnCompleted, "")
			command(id, "context", "")
		}, false},
		{"plan feedback", func(id string, conv *agenttest.Conversation) {
			answer(conv, id, plan, agentapi.Answer{Plan: &agentapi.PlanAnswer{Feedback: "use subagents"}})
		}, true},
		{"answer", func(id string, conv *agenttest.Conversation) {
			answer(conv, id, question("q"), agentapi.Answer{Answers: [][]string{{"use subagents"}}})
		}, true},
		{"declined question", func(id string, conv *agenttest.Conversation) {
			answer(conv, id, question("q"), agentapi.Answer{Reject: true})
		}, false},
	} {
		run := runNow(t, m, project, mustRoutine(t, m, project, hourly(tc.name)).ID)
		tc.do(run.TaskID, taskConv(t, prov.Provider, run.TaskID))
		if starts(run.TaskID) != tc.ends {
			t.Errorf("%s: subagents allowed = %t, want %t", tc.name, !tc.ends, tc.ends)
		}
	}

	// A run that waits for its place starts with the words the owner put there.
	setLimit(t, m, 1)
	id := runNow(t, m, project, mustRoutine(t, m, project, hourly("Waiting")).ID).TaskID
	queue := detail(t, m, id).Queue
	if len(queue) != 1 || starts(id) {
		t.Fatalf("a run past the limit: queue = %+v", queue)
	}
	noErr(t, m.EditQueued(id, queue[0].RequestID, queue[0].Text))
	if starts(id) {
		t.Fatal("an edit that changed nothing ended the block")
	}
	noErr(t, m.EditQueued(id, queue[0].RequestID, "use subagents"))
	if !starts(id) {
		t.Fatal("the owner's own first message did not end the block")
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
	if run.Outcome != "failed" || !strings.Contains(run.Reason, "autopilot could not be turned on") || !strings.Contains(run.Reason, "catalogue is unavailable") || run.TaskID == "" {
		t.Fatalf("run = %+v", run)
	}
	if sends := taskConv(t, prov.Provider, run.TaskID).Sends(); len(sends) != 0 {
		t.Fatalf("the run started as an ordinary turn: sends = %q", sends)
	}
	// The failed run does not hold the next one back.
	prov.fail = nil
	if next := runNow(t, m, project, r.ID); next.Outcome != "running" || next.TaskID == "" {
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
	for _, in := range []routines.Input{safe, yolo} {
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
	if r.Mode != "safe" || r.Autopilot || !r.Enabled || r.MaxRunsPerDay != 24 || r.MaxMinutes != 30 || r.NextRun.IsZero() {
		t.Fatalf("created = %+v", r)
	}
	run := runNow(t, m, project, r.ID)
	if run.Trigger != "manual" || run.Outcome != "running" || run.TaskID == "" {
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
	checkRoutines(m)
	if got := routine(t, m, project, r.ID).Runs[0]; got.Outcome != "running" {
		t.Fatalf("run while working = %+v", got)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	checkRoutines(m)
	if got := routine(t, m, project, r.ID).Runs[0]; got.Outcome != "finished" || got.EndedAt.IsZero() {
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
		return routine(t, m, project, r.ID).Runs[0].Outcome == "finished"
	})
}

// A turn still running after the time limit is cancelled, and the run says
// so: the safety net of an autopilot run that never calls task_complete.
func TestRoutineTimeLimitCancelsTheTurn(t *testing.T) {
	t.Parallel()
	prov := newCommandProvider()
	m, later := startLater(t, openTestStore(t), prov)
	project := addProject(t, m, t.TempDir())
	in := hourly("Long one")
	in.MaxMinutes = ptr(5)
	in.Autopilot = ptr(true)
	r := mustRoutine(t, m, project, in)
	run := runNow(t, m, project, r.ID)
	if got := prov.ran(); !slices.Equal(got, []string{"autopilot on"}) {
		t.Fatalf("commands = %q", got)
	}
	conv := taskConv(t, prov.Provider, run.TaskID)
	checkRoutines(m)
	if conv.Cancels() != 0 {
		t.Fatal("cancelled within the limit")
	}
	later(6 * time.Minute)
	checkRoutines(m)
	// The scheduler's own pass, kicked when the run's Task was recorded, may
	// have armed the limit first and still be sending its cancel: the two
	// passes send one between them.
	waitUntil(t, "the cancel", func() bool { return conv.Cancels() == 1 })
	conv.EmitTurn(agentapi.TurnCancelled, "")
	checkRoutines(m)
	got := routine(t, m, project, r.ID).Runs[0]
	if got.Outcome != "time_limit" || !strings.Contains(got.Reason, "5 minutes") {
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
	checkRoutines(m2)
	got := routine(t, m2, project, missed.ID)
	if len(got.Runs) != 1 || got.Runs[0].Trigger != "missed" || !got.NextRun.After(time.Now()) || got.NextRun.After(time.Now().Add(time.Hour)) {
		t.Fatalf("missed routine = %+v", got)
	}
	if k := routine(t, m2, project, kept.ID); !k.NextRun.Equal(kept.NextRun) || len(k.Runs) != 1 {
		t.Fatalf("kept routine = %+v, next run was %v", k, kept.NextRun)
	} else if k.Runs[0].ID != interrupted.ID || k.Runs[0].Outcome != "failed" || k.Runs[0].Reason != restartedDetail {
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
	if again, err := m.features.routines.Fire(r.ID, nil); err != nil || again.Runs[0].Outcome != "skipped" {
		t.Fatalf("second run = %+v, %v", again.Runs, err)
	}
	taskConv(t, prov, run.TaskID).EmitTurn(agentapi.TurnCompleted, "")
	noErr(t, m.Shutdown(context.Background()))
	// The stored run is as the crash left it: still running.
	if err := st.Update(func(cfg *store.Config) error {
		stored := cfg.WebRoutines[r.ID]
		stored.Runs[0].Outcome, stored.Runs[0].EndedAt = "running", time.Time{}
		cfg.WebRoutines[r.ID] = stored
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	m2 := startManager(t, st, prov)
	checkRoutines(m2)
	runs := routine(t, m2, project, r.ID).Runs
	if len(runs) != 2 || runs[1].ID != run.ID || runs[1].Outcome != "finished" {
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

// The end of a run depends on how its Thread is.
func TestRunProgressOfAThread(t *testing.T) {
	t.Parallel()
	now := time.Now()
	began := now.Add(-time.Minute)
	turn := threadTurn{timings: []TurnTiming{{StartedAt: began}}}
	m := &Manager{sessions: map[string]*webSession{
		"stopped": {base: StateCancelled},
		"closed":  {base: StateClosed},
		"done":    {base: StateCompleted, turn: turn},
		"failed":  {base: StateFailed, detail: "no space"},
		"unsent":  {base: StateIdle},
		"refused": {base: StateIdle, sends: threadSends{last: &Submission{Error: "signed out"}}},
		"works":   {base: StateWorking, turn: turn},
	}}
	for id, want := range map[string]routines.Progress{
		"gone":    {State: routines.ThreadGone},
		"stopped": {State: routines.ThreadStopped},
		"closed":  {State: routines.ThreadStopped},
		"done":    {State: routines.ThreadDone, Began: began},
		"failed":  {State: routines.ThreadFailed, Reason: "no space"},
		"unsent":  {State: routines.ThreadUnsent, Reason: "the first message was not sent"},
		"refused": {State: routines.ThreadUnsent, Reason: "signed out"},
		"works":   {State: routines.ThreadWorks, Began: began},
	} {
		if got := (core{m}).RunProgress(routines.Run{Thread: id, Now: now, Started: now, Limit: time.Hour}); got != want {
			t.Errorf("%s: %+v, want %+v", id, got, want)
		}
	}
	// A service that stops leaves an interrupted run to its next start.
	m.closed, m.sessions["cut"] = true, &webSession{base: StateInterrupted}
	if got := (core{m}).RunProgress(routines.Run{Thread: "cut", Now: now, Started: now}); got.State != routines.ThreadGoesOn {
		t.Errorf("cut by the stop: %+v", got)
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
	checkRoutines(m)
	if got := routine(t, m, project, r.ID).Runs[0]; got.Outcome != "failed" || got.Reason != "interrupted" {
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
	if len(m.features.routines.List("")) != 0 {
		t.Fatal("routine still held")
	}
}

// Saved prompts were removed as a feature, but the ones already on disk stay
// there untouched: a settings change and removing the Project they named
// both keep them as written.
func TestStoredSavedPromptsSurvive(t *testing.T) {
	t.Parallel()
	m, prov, st, project := newRoutineManager(t)
	want := `[{"id":"p1","name":"Review","text":"review the diff","project_id":"` + project + `","created_at":"2026-09-30T10:00:00Z"},{"id":"p2","name":"Tests","text":"run the tests","created_at":"2026-09-30T10:01:00Z"}]`
	raw := func() map[string]json.RawMessage {
		t.Helper()
		var file map[string]json.RawMessage
		noErr(t, json.Unmarshal(stateJSON(t, st), &file))
		var web map[string]json.RawMessage
		noErr(t, json.Unmarshal(file["web_settings"], &web))
		return web
	}
	noErr(t, m.Shutdown(context.Background()))
	var file map[string]any
	noErr(t, json.Unmarshal(stateJSON(t, st), &file))
	web, _ := file["web_settings"].(map[string]any)
	if web == nil {
		web = map[string]any{}
	}
	web["saved_prompts"] = json.RawMessage(want)
	file["web_settings"] = web
	data, err := json.Marshal(file)
	noErr(t, err)
	st = importStore(t, string(data), nil)
	m = startManager(t, st, prov)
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
	prov := agenttest.NewProvider("fake", allCaps)
	prov.SetModels(routineModels, nil)
	m, later := startLater(t, openTestStore(t), prov)
	project := addProject(t, m, t.TempDir())
	r := mustRoutine(t, m, project, hourly("Scheduled"))
	later(time.Hour + time.Second)
	checkRoutines(m)
	got := routine(t, m, project, r.ID)
	if len(got.Runs) != 1 || got.Runs[0].Trigger != "schedule" || !got.NextRun.Equal(r.NextRun.Add(time.Hour)) {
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
	var got struct{ Routines []routines.Routine }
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
func worktreeRoutineManager(t *testing.T) (m *Manager, later func(time.Duration), prov *agenttest.Provider, st *store.Store, project, repo, root string) {
	t.Helper()
	repo = worktreeRepo(t)
	prov = agenttest.NewProvider("fake", allCaps)
	prov.SetModels(routineModels, nil)
	st = openTestStore(t)
	m, later = startLater(t, st, prov)
	return m, later, prov, st, addProject(t, m, repo), repo, useWorktreeRoot(t, m)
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
	m, _, prov, _, project, repo, root := worktreeRoutineManager(t)
	in := hourly("Deps check")
	in.Place = &routines.Place{Mode: placeWorktree, Base: "feature", Remote: true}
	if r := mustRoutine(t, m, project, in); r.Place == nil || !r.Place.Remote {
		t.Fatalf("a routine dropped its remote start: %+v", r.Place)
	}
	in = hourly("Deps check")
	in.Place = &routines.Place{Mode: placeWorktree, Base: "feature"}
	r := mustRoutine(t, m, project, in)
	if r.Place == nil || *r.Place != (routines.Place{Mode: placeWorktree, Base: "feature"}) || routinePlaceText(r.Place, false) != "New worktree from feature" {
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
	checkRoutines(m)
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
	m, _, _, _, project, _, _ := worktreeRoutineManager(t)
	plainDir := addProject(t, m, t.TempDir())
	worktree := func(base string) routines.Input {
		in := hourly("Deps check")
		in.Place = &routines.Place{Mode: placeWorktree, Base: base}
		return in
	}
	for _, c := range []struct{ name, project, base, want string }{
		{"a base that is gone", project, "gone", `"gone" is not a branch or commit of this repository`},
		{"no repository", plainDir, "", "Git"},
	} {
		r := mustRoutine(t, m, c.project, worktree(c.base))
		run := runNow(t, m, c.project, r.ID)
		if run.Outcome != "failed" || !strings.Contains(run.Reason, c.want) || run.TaskID != "" || run.EndedAt.IsZero() {
			t.Errorf("%s: run = %+v, want failed with %q", c.name, run, c.want)
		}
	}
	if list := m.List(); len(list) != 0 || folderRuns(m) != "0" {
		t.Fatalf("failed runs left threads %+v, project folder runs %s", list, folderRuns(m))
	}
}

// A routine whose runs each get a worktree starts no run while
// ten of those worktrees are on disk, on its schedule and on
// Run now alike, and removes nothing to make room. Folders are counted, not
// Threads: a settled Thread's worktree that stayed counts, a removed one does
// not. Runs in the Project's folder are never limited.
func TestRoutineWorktreeLimit(t *testing.T) {
	const routineWorktrees = 10
	m, later, prov, _, project, _, _ := worktreeRoutineManager(t)
	if _, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "caller"}); err != nil {
		t.Fatal(err)
	}
	caller := prov.Last()
	in := hourly("Deps check")
	in.Place = &routines.Place{Mode: placeWorktree}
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
		checkRoutines(m)
		return mustSummary(t, m, run.TaskID)
	}
	var threads []SessionSummary
	for range routineWorktrees {
		threads = append(threads, start("below the limit"))
	}
	want := fmt.Sprintf("%d earlier runs still have worktrees. Settle those threads, or remove the worktrees in Settings → Projects & worktrees.", routineWorktrees)
	listed, opens := len(m.List()), len(prov.Opens())
	skipped := func(what string, run store.WebRoutineRun, trigger string) {
		t.Helper()
		if run.Trigger != trigger || run.Outcome != "skipped" || run.Reason != want || run.TaskID != "" || run.EndedAt.IsZero() {
			t.Fatalf("%s: run = %+v, want skipped with %q", what, run, want)
		}
		if len(m.List()) != listed || len(prov.Opens()) != opens {
			t.Fatalf("%s: a run at the limit started a Thread", what)
		}
	}

	later(time.Hour + time.Second)
	checkRoutines(m)
	skipped("a scheduled firing", routine(t, m, project, r.ID).Runs[0], "schedule")
	now, err := m.features.routines.Fire(r.ID, nil)
	noErr(t, err)
	skipped("Run now", now.Runs[0], "manual")
	// The uam tool's routines list gives an agent the whole reason.
	var page uamTestPage
	uamReadJSON(t, caller, `{"op":"routines"}`, &page)
	if got := page.Rows[0]["runs"].([]any)[0].(map[string]any); got["outcome"] != "skipped" || got["reason"] != want {
		t.Fatalf("the routines list gives %+v, want %q", got, want)
	}

	// Settled, with an untracked file git will not remove: the folder stays.
	kept := threads[0]
	writeRepoFile(t, kept.Worktree.Path, "notes.txt", "kept\n")
	if _, err := m.Settle(kept.ID); err != nil {
		t.Fatal(err)
	}
	if now, err = m.features.routines.Fire(r.ID, nil); err != nil {
		t.Fatal(err)
	}
	skipped("beside a settled Thread's kept worktree", now.Runs[0], "manual")
	for _, thread := range threads {
		if worktreeGone(thread.Worktree.Path) {
			t.Fatalf("the worktree of %s was removed to make room", thread.Name)
		}
	}

	// In the Project's folder the same routine runs whatever is on disk.
	if _, err := m.features.routines.Update(r.ID, routines.Input{Place: &routines.Place{Mode: placeCurrent}}, nil); err != nil {
		t.Fatal(err)
	}
	if inFolder := start("in the Project folder"); inFolder.Worktree != (WorktreeInfo{}) {
		t.Fatalf("a Project folder run worked in %+v", inFolder.Worktree)
	}
	if _, err := m.features.routines.Update(r.ID, routines.Input{Place: &routines.Place{Mode: placeWorktree}}, nil); err != nil {
		t.Fatal(err)
	}
	listed, opens = len(m.List()), len(prov.Opens())
	if now, err = m.features.routines.Fire(r.ID, nil); err != nil {
		t.Fatal(err)
	}
	skipped("back in worktrees", now.Runs[0], "manual")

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
	in.Place = &routines.Place{Mode: placeWorktree, Base: "origin/main"}
	r := mustRoutine(t, m, project, in)
	for _, bad := range []routines.Place{{Mode: placeBranch}, {Mode: placeSwitch, Branch: "main"}, {Mode: placeWorktree, Base: "-x"}, {Mode: placeWorktree, Branch: "main"}} {
		if _, err := m.features.routines.Update(r.ID, routines.Input{Place: &bad}, nil); statusOf(err) != http.StatusBadRequest {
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
	paused, err := m2.features.routines.Update(r.ID, routines.Input{Enabled: ptr(false)}, nil)
	if err != nil || paused.Place == nil || *paused.Place != *in.Place || stored() == nil {
		t.Fatalf("after a restart and a pause: place %+v, stored %+v, %v", paused.Place, stored(), err)
	}
	for _, folder := range []string{placeCurrent, ""} {
		got, err := m2.features.routines.Update(r.ID, routines.Input{Place: &routines.Place{Mode: folder}}, nil)
		if err != nil || got.Place != nil || stored() != nil {
			t.Fatalf("mode %q: place %+v, stored %+v, %v", folder, got.Place, stored(), err)
		}
		if _, err := m2.features.routines.Update(r.ID, routines.Input{Place: in.Place}, nil); err != nil || stored() == nil {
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
	state := func(limited bool) routines.ThreadState {
		return core{m}.RunProgress(routines.Run{Thread: sum.ID, Now: now, Started: now, Limit: time.Minute, Limited: limited}).State
	}
	if got := state(false); got != routines.ThreadWorks || !(core{m}).RunThread(sum.ID, false).Busy {
		t.Fatalf("with a running subagent: %v", got)
	}
	conv.EmitSubagent(agentapi.Subagent{ID: "worker", Status: agentapi.SubagentCancelled})
	if got := state(true); got != routines.ThreadDone || (core{m}).RunThread(sum.ID, true).Busy {
		t.Fatalf("after its end: %v", got)
	}
}

// A routine's run, Run now included, names the previous run's outcome.
func TestRoutinePromptNamesThePreviousOutcome(t *testing.T) {
	t.Parallel()
	m, prov, _, project := newRoutineManager(t)
	r := mustRoutine(t, m, project, hourly("Deps"))
	first := runNow(t, m, project, r.ID)
	if sends := taskConv(t, prov, first.TaskID).Sends(); !slices.Equal(sends, []string{"check the dependencies"}) {
		t.Fatalf("first run sent %q", sends)
	}
	taskConv(t, prov, first.TaskID).EmitTurn(agentapi.TurnCompleted, "")
	checkRoutines(m)
	m.mu.Lock()
	m.sessions[first.TaskID].assist.outcome = "Bumped 2 modules"
	m.mu.Unlock()
	next := runNow(t, m, project, r.ID)
	sent := taskConv(t, prov, next.TaskID).Sends()[0]
	if !strings.HasPrefix(sent, "check the dependencies\n\n[uam] The previous run of this routine (") || !strings.HasSuffix(sent, ") ended finished. Its thread's outcome, quoted:\n> Bumped 2 modules") {
		t.Fatalf("second run sent:\n%s", sent)
	}
}
