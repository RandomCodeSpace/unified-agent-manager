package copilot

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"
)

type runtimeSession struct {
	*fakeSession
	runtimeMu sync.Mutex
	state     agentapi.ExecutionState
	sets      []rpc.SessionMode
	modeErr   error
	readErr   error
	stateErr  error // the mode can be read, its objective cannot
	reads     int
	// onInvoke runs as a command is invoked, for one that changes the mode itself.
	onInvoke func()
}

func (s *runtimeSession) InvokeCommand(ctx context.Context, name, input string) (rpc.SlashCommandInvocationResult, error) {
	if s.onInvoke != nil {
		s.onInvoke()
	}
	return s.fakeSession.InvokeCommand(ctx, name, input)
}

// set replaces what the runtime reports and how its calls fail.
func (s *runtimeSession) set(mode string, readErr, modeErr error) {
	s.runtimeMu.Lock()
	defer s.runtimeMu.Unlock()
	s.state.Mode, s.readErr, s.modeErr, s.sets = mode, readErr, modeErr, nil
}

func (s *runtimeSession) Execution(context.Context) (*agentapi.ExecutionState, error) {
	s.runtimeMu.Lock()
	defer s.runtimeMu.Unlock()
	s.reads++
	if s.readErr != nil {
		return nil, s.readErr
	}
	if s.stateErr != nil {
		return &agentapi.ExecutionState{Mode: s.state.Mode}, s.stateErr
	}
	out := s.state
	return &out, nil
}
func (s *runtimeSession) SetExecutionMode(_ context.Context, mode rpc.SessionMode) error {
	s.runtimeMu.Lock()
	defer s.runtimeMu.Unlock()
	s.sets = append(s.sets, mode)
	if s.modeErr != nil {
		return s.modeErr
	}
	s.state.Mode = string(mode)
	return nil
}
func runtimeHarness(t *testing.T) (webHarness, *runtimeSession) {
	h := openWeb(t)
	runtime := &runtimeSession{fakeSession: h.fs, state: agentapi.ExecutionState{Known: true, Mode: "interactive"}}
	c := h.conv.(*conversation)
	c.mu.Lock()
	c.sess = runtime
	c.mu.Unlock()
	c.refreshExecution(context.Background())
	h.fs.commands = []rpc.SlashCommandInfo{{Name: "autopilot", Aliases: []string{"goal"}, Kind: rpc.SlashCommandKindBuiltin, AllowDuringAgentExecution: true}, {Name: "review", Kind: rpc.SlashCommandKindBuiltin}}
	return h, runtime
}

func TestWebCommandResultsDoNotStartForeground(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		result rpc.SlashCommandInvocationResult
		kind   string
	}{
		{&rpc.SlashCommandTextResult{Text: "hello\x1b[31m", Markdown: copilot.Bool(true)}, "text"},
		{&rpc.SlashCommandCompletedResult{}, "completed"},
		{&rpc.SlashCommandSelectSubcommandResult{Command: "autopilot", Title: "Choose", Options: []rpc.SlashCommandSelectSubcommandOption{{Name: "on", Description: "Enable"}}}, "select"},
		{&rpc.SlashCommandAddTimelineEntryResult{Entry: rpc.SlashCommandTimelineEntry{Text: "status"}}, "text"},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			h, _ := runtimeHarness(t)
			h.fs.invoke = tc.result
			result, err := h.conv.(agentapi.CommandExecutor).ExecuteCommand(context.Background(), "goal", agentapi.Prompt{})
			if err != nil || result == nil || result.Kind != tc.kind {
				t.Fatalf("result=%+v err=%v", result, err)
			}
			if len(h.fs.msgs) != 0 || h.fs.invoked[0] != "autopilot " {
				t.Fatalf("invoke=%v messages=%v", h.fs.invoked, h.fs.msgs)
			}
			for _, ev := range h.sink.all() {
				if ev.Turn != nil {
					t.Fatal("nonprompt command started foreground")
				}
			}
		})
	}
}

func TestWebCommandTextKeepsLines(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name    string
		result  rpc.SlashCommandInvocationResult
		text    string
		prefill string
	}{
		{"text", &rpc.SlashCommandTextResult{Text: "Context Usage\r\n  System Prompt  9.5k\x1b[31m\n  Free Space  104.8k"}, "Context Usage\n  System Prompt  9.5k\n  Free Space  104.8k", ""},
		{"completed", &rpc.SlashCommandCompletedResult{Message: copilot.String("done\r\nnext")}, "done\nnext", ""},
		{"timeline", &rpc.SlashCommandAddTimelineEntryResult{Entry: rpc.SlashCommandTimelineEntry{Text: "a\nb"}, PrefillInput: copilot.String("fix\r\nthis")}, "a\nb", "fix\nthis"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h, _ := runtimeHarness(t)
			h.fs.invoke = tc.result
			result, err := h.conv.(agentapi.CommandExecutor).ExecuteCommand(context.Background(), "goal", agentapi.Prompt{})
			if err != nil || result == nil || result.Text != tc.text || result.PrefillInput != tc.prefill {
				t.Fatalf("result=%+v err=%v", result, err)
			}
		})
	}
}

func TestWebAutopilotLifecycleAndStop(t *testing.T) {
	t.Parallel()
	h, runtime := runtimeHarness(t)
	mode := rpc.SessionModeAutopilot
	h.fs.invoke = &rpc.SlashCommandAgentPromptResult{Prompt: "complete the objective", Mode: &mode}
	if _, err := h.conv.(agentapi.CommandExecutor).ExecuteCommand(context.Background(), "goal", agentapi.Prompt{Text: "objective"}); err != nil {
		t.Fatal(err)
	}
	if len(runtime.sets) != 1 || runtime.sets[0] != mode {
		t.Fatalf("mode mutations=%v", runtime.sets)
	}
	h.fs.onEvent(ev("assistant", &rpc.AssistantIdleData{}))
	h.fs.onEvent(ev("continue", &rpc.SessionIdleData{Mode: &mode}))
	for _, event := range h.sink.all() {
		if event.Turn != nil && event.Turn.State != agentapi.TurnWorking {
			t.Fatal("intermediate idle completed autopilot")
		}
	}
	h.fs.onEvent(ev("terminal", &rpc.SessionIdleData{}))
	// The idle's execution refresh runs in a goroutine and may emit after the
	// turn event, so the turn's last state is checked, not the last event.
	var last *agentapi.Turn
	for _, event := range h.sink.all() {
		if event.Turn != nil {
			last = event.Turn
		}
	}
	if last == nil || last.State != agentapi.TurnCompleted {
		t.Fatalf("terminal idle turn=%+v", last)
	}
	if runtime.state.Mode != "autopilot" {
		t.Fatal("final idle invented mode exit")
	}
	mustOK(t, h.conv.Cancel(context.Background()))
	if runtime.state.Mode != "interactive" || h.fs.aborts != 1 {
		t.Fatalf("stop state=%+v aborts=%d", runtime.state, h.fs.aborts)
	}
}

// Copilot CLI 1.0.89, live: an autopilot run continues after an assistant.idle
// with a continuation message and no session.idle; after task_complete it
// ends with session.idle still reporting the autopilot mode, which stays on.
func TestWebAutopilotTaskCompleteEndsTurn(t *testing.T) {
	t.Parallel()
	h, runtime := runtimeHarness(t)
	c := h.conv.(*conversation)
	runtime.state.Mode = "autopilot"
	c.refreshExecution(context.Background())
	mode := rpc.SessionModeAutopilot
	working := func(step string) {
		t.Helper()
		for _, event := range h.sink.all() {
			if event.Turn != nil && event.Turn.State != agentapi.TurnWorking {
				t.Fatalf("%s ended the autopilot turn: %+v", step, event.Turn)
			}
		}
	}
	mustOK(t, h.conv.Send(context.Background(), agentapi.Prompt{Text: "reply"}))
	h.fs.onEvent(ev("user", userMessage("p1", rpc.UserMessageDeliveryIdle, "reply")))
	h.fs.onEvent(ev("start", &rpc.AssistantTurnStartData{TurnID: "0"}))
	h.fs.onEvent(ev("end", &rpc.AssistantTurnEndData{TurnID: "0"}))
	h.fs.onEvent(ev("idle", &rpc.AssistantIdleData{}))
	continuation := userMessage("p2", rpc.UserMessageDeliveryIdle, "")
	continuation.IsAutopilotContinuation = copilot.Bool(true)
	h.fs.onEvent(ev("continue", continuation))
	h.fs.onEvent(ev("next", &rpc.AssistantTurnStartData{TurnID: "0"}))
	working("a continuation")
	// A completion the CLI does not accept is followed by another
	// continuation, which still keeps the turn working.
	h.fs.onEvent(ev("rejected", &rpc.SessionTaskCompleteData{}))
	h.fs.onEvent(ev("end-1", &rpc.AssistantTurnEndData{TurnID: "0"}))
	h.fs.onEvent(ev("idle-1", &rpc.AssistantIdleData{}))
	h.fs.onEvent(ev("continue-2", continuation))
	h.fs.onEvent(ev("next-2", &rpc.AssistantTurnStartData{TurnID: "0"}))
	h.fs.onEvent(agentEv("sub-done", "sub", &rpc.SessionTaskCompleteData{}))
	h.fs.onEvent(ev("boundary", &rpc.SessionIdleData{Mode: &mode}))
	working("an autopilot boundary after a continuation")
	h.fs.onEvent(ev("done", &rpc.SessionTaskCompleteData{}))
	h.fs.onEvent(ev("end-2", &rpc.AssistantTurnEndData{TurnID: "0"}))
	h.fs.onEvent(ev("idle-2", &rpc.AssistantIdleData{}))
	working("assistant.idle")
	h.fs.onEvent(ev("final", &rpc.SessionIdleData{Mode: &mode}))
	var last *agentapi.Turn
	for _, event := range h.sink.all() {
		if event.Turn != nil {
			last = event.Turn
		}
	}
	if last == nil || last.State != agentapi.TurnCompleted {
		t.Fatalf("idle after task_complete=%+v", last)
	}
	if runtime.state.Mode != "autopilot" {
		t.Fatal("completion invented a mode exit")
	}
}

// autopilotRun starts a turn in autopilot mode whose model call is running.
func autopilotRun(t *testing.T) webHarness {
	t.Helper()
	h, runtime := runtimeHarness(t)
	runtime.state.Mode = "autopilot"
	h.conv.(*conversation).refreshExecution(context.Background())
	mustOK(t, h.conv.Send(context.Background(), agentapi.Prompt{Text: "reply"}))
	h.fs.onEvent(ev("user", userMessage("p1", rpc.UserMessageDeliveryIdle, "reply")))
	h.fs.onEvent(ev("start", &rpc.AssistantTurnStartData{TurnID: "0"}))
	return h
}

// endedTurns lists the turn ends the sink saw.
func endedTurns(h webHarness) []agentapi.Turn {
	var ended []agentapi.Turn
	for _, event := range h.sink.all() {
		if event.Turn != nil && event.Turn.State != agentapi.TurnWorking {
			ended = append(ended, *event.Turn)
		}
	}
	return ended
}

// Copilot CLI 1.0.103, live: session.autopilot_stopped comes before the run's
// assistant.idle, and an attached shell withholds the session.idle after it,
// so the assistant.idle ends the turn.
func TestWebAutopilotStoppedEndsTurn(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		reason string
		want   agentapi.TurnState
	}{
		{"task_complete", agentapi.TurnCompleted},
		{"background_timeout", agentapi.TurnFailed},
		{"error", agentapi.TurnFailed},
		{"aborted", agentapi.TurnCancelled},
	} {
		t.Run(tc.reason, func(t *testing.T) {
			h := autopilotRun(t)
			h.fs.onEvent(ev("stopped", &rpc.SessionAutopilotStoppedData{Reason: tc.reason, RequestID: copilot.String("p1")}))
			if ended := endedTurns(h); len(ended) != 0 {
				t.Fatalf("autopilot_stopped alone ended the turn: %+v", ended)
			}
			h.fs.onEvent(ev("idle", &rpc.AssistantIdleData{Aborted: copilot.Bool(tc.reason == "aborted")}))
			ended := endedTurns(h)
			if len(ended) != 1 || ended[0].State != tc.want {
				t.Fatalf("turn ends = %+v, want one %s", ended, tc.want)
			}
			if tc.want == agentapi.TurnFailed && (ended[0].Error == "" || ended[0].Failure == nil || ended[0].Failure.Kind != agentapi.ErrorOther) {
				t.Fatalf("missing autopilot failure detail: %+v", ended[0])
			}
		})
	}
}

// A background timeout after the agent's accepted task_complete leaves the
// task finished; a message after an error stop does not clear the failure.
func TestWebAutopilotStoppedAfterCompletionOrMessage(t *testing.T) {
	t.Parallel()
	h := autopilotRun(t)
	h.fs.onEvent(ev("done", &rpc.SessionTaskCompleteData{}))
	h.fs.onEvent(ev("stopped", &rpc.SessionAutopilotStoppedData{Reason: "background_timeout"}))
	h.fs.onEvent(ev("idle", &rpc.AssistantIdleData{}))
	if ended := endedTurns(h); len(ended) != 1 || ended[0].State != agentapi.TurnCompleted {
		t.Fatalf("background timeout after task_complete: turn ends = %+v", ended)
	}

	h = autopilotRun(t)
	h.fs.onEvent(ev("stopped", &rpc.SessionAutopilotStoppedData{Reason: "error"}))
	h.fs.onEvent(completionEvent("after-stop", "start-stop", &rpc.AssistantMessageData{MessageID: "m", Content: "Stopping"}))
	h.fs.onEvent(ev("idle", &rpc.AssistantIdleData{}))
	if ended := endedTurns(h); len(ended) != 1 || ended[0].State != agentapi.TurnFailed {
		t.Fatalf("message after error stop: turn ends = %+v", ended)
	}
}

func TestWebAutopilotStoppedKeepsSessionError(t *testing.T) {
	t.Parallel()
	h := autopilotRun(t)
	h.fs.onEvent(ev("error", &rpc.SessionErrorData{ErrorType: "quota", Message: "quota exhausted"}))
	h.fs.onEvent(ev("idle", &rpc.AssistantIdleData{}))
	h.fs.onEvent(ev("stopped", &rpc.SessionAutopilotStoppedData{Reason: "error"}))
	ended := endedTurns(h)
	if len(ended) != 1 || ended[0].State != agentapi.TurnFailed || ended[0].Error != "quota exhausted" || ended[0].Failure == nil || ended[0].Failure.Kind != agentapi.ErrorQuota {
		t.Fatalf("turn ends = %+v", ended)
	}
}

// The session.idle after the stop ends nothing more, and a stop after an
// assistant.idle the run withheld ends the turn itself.
func TestWebAutopilotStoppedThenIdleEndsOnce(t *testing.T) {
	t.Parallel()
	mode := rpc.SessionModeAutopilot
	h := autopilotRun(t)
	h.fs.onEvent(ev("done", &rpc.SessionTaskCompleteData{}))
	h.fs.onEvent(ev("stopped", &rpc.SessionAutopilotStoppedData{Reason: "task_complete"}))
	h.fs.onEvent(ev("idle", &rpc.AssistantIdleData{}))
	h.fs.onEvent(ev("final", &rpc.SessionIdleData{Mode: &mode}))
	if ended := endedTurns(h); len(ended) != 1 || ended[0].State != agentapi.TurnCompleted {
		t.Fatalf("turn ends = %+v", ended)
	}

	h = autopilotRun(t)
	h.fs.onEvent(ev("idle", &rpc.AssistantIdleData{}))
	if ended := endedTurns(h); len(ended) != 0 {
		t.Fatalf("a withheld idle ended the turn: %+v", ended)
	}
	h.fs.onEvent(ev("stopped", &rpc.SessionAutopilotStoppedData{Reason: "task_complete"}))
	h.fs.onEvent(ev("final", &rpc.SessionIdleData{Mode: &mode}))
	if ended := endedTurns(h); len(ended) != 1 || ended[0].State != agentapi.TurnCompleted {
		t.Fatalf("turn ends after a withheld idle = %+v", ended)
	}
}

func TestWebAutopilotCompletedModeAndPartialFailure(t *testing.T) {
	t.Parallel()
	h, runtime := runtimeHarness(t)
	mode := rpc.SessionModeAutopilot
	h.fs.invoke = &rpc.SlashCommandCompletedResult{Mode: &mode}
	result, err := h.conv.(agentapi.CommandExecutor).ExecuteCommand(context.Background(), "autopilot", agentapi.Prompt{Text: "on"})
	if err != nil || result.Kind != "completed" || runtime.state.Mode != "autopilot" || len(h.fs.sent) > 0 {
		t.Fatalf("completed mode result=%+v state=%+v err=%v", result, runtime.state, err)
	}
	if _, err = h.conv.(agentapi.CommandExecutor).ExecuteCommand(context.Background(), "autopilot", agentapi.Prompt{Text: "on"}); err != nil || len(runtime.sets) != 1 {
		t.Fatalf("mode already applied repeated: %v %v", runtime.sets, err)
	}
	runtime.modeErr = errors.New("mode off failed")
	if err = h.conv.Cancel(context.Background()); err == nil || h.fs.aborts != 1 {
		t.Fatalf("partial stop=%v aborts=%d", err, h.fs.aborts)
	}
	if runtime.state.Mode != "autopilot" {
		t.Fatal("failed stop claimed interactive")
	}
}

func TestWebCommandPostInvokeFailureIsUncertain(t *testing.T) {
	t.Parallel()
	h, _ := runtimeHarness(t)
	h.fs.invoke = &rpc.SlashCommandAgentPromptResult{Prompt: "review"}
	h.fs.sendErr = rejectedError{errors.New("rejected")}
	if _, err := h.conv.(agentapi.CommandExecutor).ExecuteCommand(context.Background(), "review", agentapi.Prompt{}); !errors.Is(err, agentapi.ErrSubmissionUncertain) {
		t.Fatalf("postinvoke failure=%v", err)
	}
	h.fs.invokeErr = errors.New("timeout")
	if _, err := h.conv.(agentapi.CommandExecutor).ExecuteCommand(context.Background(), "autopilot", agentapi.Prompt{}); !errors.Is(err, agentapi.ErrSubmissionUncertain) {
		t.Fatalf("invoke timeout=%v", err)
	}
	before := len(h.fs.invoked)
	if _, err := h.conv.(agentapi.CommandExecutor).ExecuteCommand(context.Background(), "autopilot", agentapi.Prompt{Attachments: []agentapi.Blob{{Name: "file"}}}); err == nil || len(h.fs.invoked) != before {
		t.Fatal("attachment rejected after invoking")
	}
}

func TestWebShellStopIsTypedAndKeepsForeground(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	shell := &rpc.TaskShellInfo{ID: "server", Command: "server", Status: rpc.TaskStatusRunning}
	h.fs.setTasks(shell, agentTaskInfo("agent", rpc.TaskStatusRunning, rpc.TaskExecutionModeBackground))
	controller := h.conv.(agentapi.BackgroundTaskController)
	snapshot, err := controller.CancelBackgroundTask(context.Background(), "server")
	if err != nil || !snapshot.Known || len(snapshot.Tasks) != 1 || snapshot.Tasks[0].Status != "running" {
		t.Fatalf("accepted pending=%+v %v", snapshot, err)
	}
	if h.fs.aborts != 0 || len(h.fs.subCancels) != 1 || h.fs.subCancels[0] != "server" {
		t.Fatalf("wrong cancellation=%v aborts=%d", h.fs.subCancels, h.fs.aborts)
	}
	if _, err = controller.CancelBackgroundTask(context.Background(), "agent"); !errors.Is(err, agentapi.ErrBackgroundTaskNotFound) || len(h.fs.subCancels) != 1 {
		t.Fatalf("subagent through shell route=%v", err)
	}
	// The CLI refuses and still lists the shell as running: it is marked,
	// and no longer counts as running work.
	h.fs.subCancelRejected = true
	snapshot, err = controller.CancelBackgroundTask(context.Background(), "server")
	if !errors.Is(err, agentapi.ErrBackgroundTaskStopRefused) || len(snapshot.Tasks) != 1 || !snapshot.Tasks[0].StopRefused || snapshot.Tasks[0].Running() {
		t.Fatalf("refused cancel = %+v %v", snapshot, err)
	}
	if got := h.sink.last().BackgroundTasks; got == nil || len(got.Tasks) != 1 || !got.Tasks[0].StopRefused {
		t.Fatalf("refused cancel not reported: %+v", got)
	}
	// It ended meanwhile: the mark goes with the running status.
	shell.Status = rpc.TaskStatusCompleted
	if snapshot, err = controller.CancelBackgroundTask(context.Background(), "server"); !errors.Is(err, agentapi.ErrBackgroundTaskInactive) || snapshot.Tasks[0].StopRefused {
		t.Fatalf("ended shell = %+v %v", snapshot, err)
	}
	shell.Status = rpc.TaskStatusRunning
	h.fs.tasksErr = errors.New("offline")
	snapshot, err = controller.CancelBackgroundTask(context.Background(), "server")
	if err == nil || snapshot.Known || len(snapshot.Tasks) != 1 {
		t.Fatalf("failed refresh=%+v %v", snapshot, err)
	}
}

// A refusal's mark goes with its running shell: once that shell ended, a
// shell listed under its ID again is not marked, and can be stopped.
func TestWebShellStopRefusalIsForgottenWithItsShell(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	shell := &rpc.TaskShellInfo{ID: "server", Command: "server", Status: rpc.TaskStatusRunning}
	h.fs.setTasks(shell)
	controller := h.conv.(agentapi.BackgroundTaskController)
	h.fs.subCancelRejected = true
	if _, err := controller.CancelBackgroundTask(context.Background(), "server"); !errors.Is(err, agentapi.ErrBackgroundTaskStopRefused) {
		t.Fatalf("refused cancel = %v", err)
	}
	shell.Status = rpc.TaskStatusCompleted
	if _, err := controller.CancelBackgroundTask(context.Background(), "server"); !errors.Is(err, agentapi.ErrBackgroundTaskInactive) {
		t.Fatalf("ended shell = %v", err)
	}
	shell.Status = rpc.TaskStatusRunning
	h.fs.subCancelRejected = false
	snapshot, err := controller.CancelBackgroundTask(context.Background(), "server")
	if err != nil || len(snapshot.Tasks) != 1 || snapshot.Tasks[0].StopRefused {
		t.Fatalf("the shell listed again = %+v %v", snapshot, err)
	}
}

func TestWebAutopilotIdleBoundaryEstablishesUnknownMode(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	c.mu.Lock()
	c.execution = &agentapi.ExecutionState{Known: false}
	c.mu.Unlock()
	mustOK(t, h.conv.Send(context.Background(), agentapi.Prompt{Text: "continue"}))
	mode := rpc.SessionModeAutopilot
	h.fs.onEvent(ev("continuation", &rpc.SessionIdleData{Mode: &mode}))
	h.fs.onEvent(ev("next-turn", &rpc.AssistantTurnStartData{}))
	h.fs.onEvent(ev("assistant", &rpc.AssistantIdleData{}))
	for _, event := range h.sink.all() {
		if event.Turn != nil && event.Turn.State != agentapi.TurnWorking {
			t.Fatalf("unknown initial mode finished early: %+v", event)
		}
	}
	h.fs.onEvent(ev("terminal", &rpc.SessionIdleData{}))
	if last := h.sink.last(); last.Turn == nil || last.Turn.State != agentapi.TurnCompleted {
		t.Fatalf("terminal event=%+v", last)
	}
}

func TestWebReadOnlyNativeCommandsRejectArgumentsBeforeInvoke(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.commands = []rpc.SlashCommandInfo{}
	for _, name := range []string{"env", "skills"} {
		h.fs.commands = append(h.fs.commands, rpc.SlashCommandInfo{Name: name, Kind: rpc.SlashCommandKindBuiltin, Input: &rpc.SlashCommandInput{Hint: "mutating options", Choices: []rpc.SlashCommandInputChoice{{Name: "change"}}}})
	}
	listed, err := h.conv.Commands(context.Background())
	mustOK(t, err)
	for _, cmd := range listed {
		if cmd.DisabledReason != "" || cmd.InputHint != "" || len(cmd.InputChoices) != 0 {
			t.Fatalf("wrong readonly catalog=%+v", cmd)
		}
	}
	h.fs.invoke = &rpc.SlashCommandTextResult{Text: "current state"}
	for _, name := range []string{"env", "skills"} {
		result, err := h.conv.(agentapi.CommandExecutor).ExecuteCommand(context.Background(), name, agentapi.Prompt{})
		if err != nil || result == nil || result.Text != "current state" {
			t.Fatalf("readonly result=%+v err=%v", result, err)
		}
		before := len(h.fs.invoked)
		if _, err := h.conv.(agentapi.CommandExecutor).ExecuteCommand(context.Background(), name, agentapi.Prompt{Text: "change"}); err == nil || len(h.fs.invoked) != before {
			t.Fatalf("argument invoked: %s err=%v", name, err)
		}
	}
}

func TestWebUnknownExecutionDoesNotAssumeInteractiveCompletion(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	c.mu.Lock()
	c.execution = &agentapi.ExecutionState{Known: false}
	c.mu.Unlock()
	h.fs.onEvent(ev("start", &rpc.AssistantTurnStartData{}))
	h.fs.onEvent(ev("iteration-idle", &rpc.AssistantIdleData{}))
	for _, event := range h.sink.all() {
		if event.Turn != nil && event.Turn.State != agentapi.TurnWorking {
			t.Fatal("unknown mode treated as interactive")
		}
	}
	h.fs.onEvent(ev("terminal", &rpc.SessionIdleData{}))
	if last := h.sink.last(); last.Turn == nil || last.Turn.State != agentapi.TurnCompleted {
		t.Fatalf("terminal=%+v", last)
	}
}

// While a subagent runs the CLI withholds its idle, so a turn whose mode could
// not be read, neither before nor after its end, ends once a later read works.
func TestWebUnknownExecutionIsReadAgain(t *testing.T) {
	retry := webTasksRetry
	webTasksRetry = 10 * time.Millisecond
	t.Cleanup(func() { webTasksRetry = retry })
	h, runtime := unknownModeIdle(t)
	c := h.conv.(*conversation)
	// The reads so far, and the wait before the next one.
	next := func() (reads int, wait time.Duration) {
		c.mu.Lock()
		defer c.mu.Unlock()
		runtime.runtimeMu.Lock()
		defer runtime.runtimeMu.Unlock()
		return runtime.reads, c.modeWait
	}
	told := executions(h.sink)
	longest, last := modeRetryMax*webTasksRetry, time.Duration(0)
	waitFor(t, "the longest wait", func() bool {
		_, wait := next()
		if wait < last || wait > longest || wait%webTasksRetry != 0 {
			t.Errorf("a wait of %v after one of %v", wait, last)
		}
		last = wait
		return wait == longest
	})
	reads, _ := next()
	waitFor(t, "two more reads", func() bool { n, _ := next(); return n >= reads+2 })
	if _, wait := next(); wait != longest {
		t.Fatalf("the wait is %v after the longest one", wait)
	}
	if n := executions(h.sink); n != told {
		t.Fatalf("%d events for a mode that is still not known", n-told)
	}
	if turn := lastTurn(h.sink); turn.State != agentapi.TurnWorking {
		t.Fatalf("a turn in an unknown mode ended: %+v", turn)
	}
	runtime.set("interactive", nil, nil)
	waitFor(t, "the turn's end", func() bool { return lastTurn(h.sink).State == agentapi.TurnCompleted })
}

// unknownModeIdle is a turn whose main agent is idle in a mode that cannot be
// read, while a subagent runs.
func unknownModeIdle(t *testing.T) (webHarness, *runtimeSession) {
	t.Helper()
	h, runtime := runtimeHarness(t)
	c := h.conv.(*conversation)
	runtime.set("interactive", errors.New("the runtime is busy"), nil)
	c.mu.Lock()
	c.execution = nil
	c.mu.Unlock()
	c.refreshExecution(context.Background())
	startTurn(t, h)
	startAgent(h, "agent-1", "", true)
	h.fs.onEvent(ev("idle", &rpc.AssistantIdleData{}))
	return h, runtime
}

// executions counts the execution states sink was told.
func executions(sink *recSink) int {
	n := 0
	for _, e := range sink.all() {
		if e.Kind == agentapi.EventExecution {
			n++
		}
	}
	return n
}

// The end of the turn, whatever brings it, ends the reads that wait for it.
func TestWebTurnEndStopsTheReadsOfTheMode(t *testing.T) {
	t.Parallel()
	h, _ := unknownModeIdle(t)
	c := h.conv.(*conversation)
	timer := func() *time.Timer {
		c.mu.Lock()
		defer c.mu.Unlock()
		return c.retryMode
	}
	waitFor(t, "the next read", func() bool { return timer() != nil })
	h.fs.onEvent(ev("session-idle", &rpc.SessionIdleData{}))
	if turn := lastTurn(h.sink); turn.State != agentapi.TurnCompleted || timer() != nil {
		t.Fatalf("turn = %+v, reads again %t", turn, timer() != nil)
	}
}

// A mode that was read ends the turn also when the autopilot's objective
// cannot be read, which stays as it was last known.
func TestWebModeIsKeptWhenTheObjectiveCannotBeRead(t *testing.T) {
	t.Parallel()
	rt := startFakeRuntime(t)
	session := openFakeSDKSession(t, rt)
	rt.set("session.mode.get", `"interactive"`)
	rt.fail("session.autopilotObjective.getState", "busy")
	if state, err := session.Execution(t.Context()); err == nil || state == nil || state.Known || state.Mode != "interactive" {
		t.Fatalf("Execution = %+v, %v", state, err)
	}
	rt.set("session.autopilotObjective.getState", `null`)
	if state, err := session.Execution(t.Context()); state == nil || state.Mode != "interactive" {
		t.Fatalf("Execution without an objective = %+v, %v", state, err)
	}
	rt.fail("session.mode.get", "busy")
	if state, err := session.Execution(t.Context()); err == nil || state != nil {
		t.Fatalf("Execution without a mode = %+v, %v", state, err)
	}

	h, runtime := unknownModeIdle(t)
	c := h.conv.(*conversation)
	runtime.runtimeMu.Lock()
	runtime.readErr, runtime.stateErr = nil, errors.New("busy")
	runtime.runtimeMu.Unlock()
	c.refreshExecution(context.Background())
	if turn, last := lastTurn(h.sink), h.sink.last(); turn.State != agentapi.TurnCompleted || last.Execution == nil || last.Execution.Known || last.Execution.Mode != "interactive" {
		t.Fatalf("turn = %+v, last event %+v", turn, last)
	}
}

func TestWebLeavingAutopilotRestoresAssistantIdleCompletion(t *testing.T) {
	t.Parallel()
	h, runtime := runtimeHarness(t)
	c := h.conv.(*conversation)
	runtime.state.Mode = "autopilot"
	c.refreshExecution(context.Background())
	h.fs.onEvent(ev("start", &rpc.AssistantTurnStartData{}))
	runtime.state.Mode = "interactive"
	c.refreshExecution(context.Background())
	h.fs.onEvent(ev("foreground-idle", &rpc.AssistantIdleData{}))
	if last := h.sink.last(); last.Turn == nil || last.Turn.State != agentapi.TurnCompleted {
		t.Fatalf("interactive idle=%+v", last)
	}
}

func TestWebAutopilotContinuationItemRetainsStructuredDelivery(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	message := userMessage("continuation", rpc.UserMessageDeliveryIdle, "continue")
	message.IsAutopilotContinuation = copilot.Bool(true)
	event := ev("auto-user", message)
	h.fs.onEvent(event)
	if item := h.sink.last().Item; item == nil || item.Delivery != agentapi.DeliveryAutopilot {
		t.Fatalf("live continuation=%+v", item)
	}
	h.fs.events = []copilot.SessionEvent{event}
	recorded, err := h.conv.History(context.Background())
	if err != nil || len(recorded.Items) != 1 || recorded.Items[0].Delivery != agentapi.DeliveryAutopilot {
		t.Fatalf("recorded continuation=%+v err=%v", recorded.Items, err)
	}
}

// A mode change shows at once, unconfirmed, and is then read back from the
// runtime, as is an objective change; a subagent's are ignored.
func TestWebModeAndObjectiveEventsRereadExecution(t *testing.T) {
	t.Parallel()
	h, runtime := runtimeHarness(t)
	executions := func() []*agentapi.ExecutionState {
		var out []*agentapi.ExecutionState
		for _, e := range h.sink.all() {
			if e.Kind == agentapi.EventExecution {
				out = append(out, e.Execution)
			}
		}
		return out
	}
	set := func(state agentapi.ExecutionState) {
		runtime.runtimeMu.Lock()
		defer runtime.runtimeMu.Unlock()
		runtime.state = state
	}
	before := len(executions())
	set(agentapi.ExecutionState{Known: true, Mode: "autopilot"})
	h.fs.onEvent(ev("mode", &rpc.SessionModeChangedData{NewMode: rpc.SessionModeAutopilot, PreviousMode: rpc.SessionModeInteractive}))
	if got := executions(); len(got) <= before || got[before].Known || got[before].Mode != "autopilot" {
		t.Fatalf("mode change = %+v", got[before:])
	}
	waitFor(t, "mode read back", func() bool {
		got := executions()
		last := got[len(got)-1]
		return last.Known && last.Mode == "autopilot"
	})

	set(agentapi.ExecutionState{Known: true, Mode: "autopilot", Objective: &agentapi.AutopilotObjective{ID: 1, Objective: "ship it", Status: "active"}})
	h.fs.onEvent(ev("goal", &rpc.SessionAutopilotObjectiveChangedData{Operation: "set"}))
	waitFor(t, "objective read back", func() bool {
		got := executions()
		last := got[len(got)-1]
		return last.Known && last.Objective != nil && last.Objective.Objective == "ship it"
	})

	h.fs.onEvent(agentEv("sub-mode", "agent-1", &rpc.SessionModeChangedData{NewMode: rpc.SessionModePlan}))
	h.fs.onEvent(agentEv("sub-goal", "agent-1", &rpc.SessionAutopilotObjectiveChangedData{Operation: "set"}))
	for _, e := range executions() {
		if e.Mode == "plan" {
			t.Fatalf("subagent mode change reached the Task: %+v", e)
		}
	}

	// Without runtime mode control the change is shown, and stays unconfirmed.
	plain := openWeb(t)
	plain.fs.onEvent(ev("mode", &rpc.SessionModeChangedData{NewMode: rpc.SessionModePlan}))
	if last := plain.sink.last(); last.Kind != agentapi.EventExecution || last.Execution.Known || last.Execution.Mode != "plan" {
		t.Fatalf("mode change without runtime = %+v", last)
	}
}

// A failed read keeps the last known state, marked unknown; a closed
// conversation reports none.
func TestWebExecutionReadFailureKeepsLastState(t *testing.T) {
	t.Parallel()
	h, runtime := runtimeHarness(t)
	c := h.conv.(*conversation)
	runtime.readErr = errors.New("offline")
	c.refreshExecution(context.Background())
	if last := h.sink.last(); last.Kind != agentapi.EventExecution || last.Execution.Known || last.Execution.Mode != "interactive" {
		t.Fatalf("failed read = %+v", last)
	}
	mustOK(t, h.conv.Close(context.Background()))
	n := len(h.sink.all())
	c.refreshExecution(context.Background())
	if len(h.sink.all()) != n {
		t.Fatalf("closed conversation emitted %+v", h.sink.all()[n:])
	}
}

type commandListFailure struct{ *fakeSession }

func (commandListFailure) ListCommands(context.Context) ([]rpc.SlashCommandInfo, error) {
	return nil, errors.New("catalog offline")
}

// The catalog describes the commands the Task's settings handle and marks
// those the web client cannot run; neither kind is ever invoked.
func TestWebCommandCatalogDescribesWebHandling(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	h.fs.commands = nil
	for _, name := range []string{"rename", allowAllCommand, "permissions", "model", "every", "share"} {
		h.fs.commands = append(h.fs.commands, rpc.SlashCommandInfo{Name: name, Description: "native", Kind: rpc.SlashCommandKindBuiltin, Input: &rpc.SlashCommandInput{Hint: "value", Required: copilot.Bool(true)}})
	}
	listed, err := h.conv.Commands(ctx)
	mustOK(t, err)
	byName := map[string]agentapi.Command{}
	for _, cmd := range listed {
		byName[cmd.Name] = cmd
	}
	if c := byName["rename"]; c.Description != "Rename this web thread" || c.InputHint != "Thread name (omit to open rename)" || c.InputRequired || c.DisabledReason != "" {
		t.Fatalf("rename = %+v", c)
	}
	if c := byName[allowAllCommand]; !strings.Contains(c.Description, "permission policy") || c.DisabledReason != "" {
		t.Fatalf("allow-all = %+v", c)
	}
	if c := byName["permissions"]; c.Description != "Manage this thread's Safe/Allow all permission policy" || c.DisabledReason != "" {
		t.Fatalf("permissions = %+v", c)
	}
	for name, reason := range map[string]string{"every": "Scheduled commands", "share": "Publishing and remote sessions"} {
		if !strings.Contains(byName[name].DisabledReason, reason) {
			t.Fatalf("%s = %+v", name, byName[name])
		}
	}
	for _, name := range []string{"rename", allowAllCommand, "permissions", "model", "every", "share"} {
		if _, err := h.conv.(agentapi.CommandExecutor).ExecuteCommand(ctx, name, agentapi.Prompt{Text: "value"}); err == nil {
			t.Fatalf("%s ran", name)
		}
	}
	if len(h.fs.invoked) != 0 {
		t.Fatalf("invoked %v", h.fs.invoked)
	}
}

// Commands are refused before invocation when they cannot run as asked;
// an outcome the web client cannot show is reported as uncertain.
func TestWebCommandRefusalsAndUncertainOutcomes(t *testing.T) {
	t.Parallel()
	h, runtime := runtimeHarness(t)
	exec := h.conv.(agentapi.CommandExecutor)
	ctx := context.Background()
	h.fs.commands = append(h.fs.commands, rpc.SlashCommandInfo{Name: "init", Kind: rpc.SlashCommandKindBuiltin, Input: &rpc.SlashCommandInput{Hint: "what", Required: copilot.Bool(true)}})
	if _, err := exec.ExecuteCommand(ctx, "init", agentapi.Prompt{}); err == nil || !strings.Contains(err.Error(), "requires arguments") {
		t.Fatalf("init without arguments = %v", err)
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := exec.ExecuteCommand(cancelled, "review", agentapi.Prompt{}); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled command = %v", err)
	}
	if len(h.fs.invoked) != 0 {
		t.Fatalf("refused commands invoked %v", h.fs.invoked)
	}

	autopilot, sandbox := rpc.SessionModeAutopilot, rpc.SandboxSessionChange("enabled")
	for name, result := range map[string]rpc.SlashCommandInvocationResult{
		"empty prompt":   &rpc.SlashCommandAgentPromptResult{Prompt: " "},
		"sandbox change": &rpc.SlashCommandTextResult{Text: "done", SandboxSessionChange: &sandbox},
		"no result":      nil,
	} {
		h.fs.invoke = result
		if _, err := exec.ExecuteCommand(ctx, "goal", agentapi.Prompt{}); !errors.Is(err, agentapi.ErrSubmissionUncertain) {
			t.Fatalf("%s: err = %v", name, err)
		}
	}
	// A prompt whose mode cannot be applied is not sent.
	runtime.modeErr = errors.New("mode refused")
	h.fs.invoke = &rpc.SlashCommandAgentPromptResult{Prompt: "complete the objective", Mode: &autopilot}
	if _, err := exec.ExecuteCommand(ctx, "goal", agentapi.Prompt{Text: "objective"}); !errors.Is(err, agentapi.ErrSubmissionUncertain) || len(h.fs.sent) != 0 {
		t.Fatalf("unapplied mode err = %v, sent %v", err, h.fs.sent)
	}

	// Without runtime mode control a mode change is never assumed.
	plain := openWeb(t)
	plain.fs.commands = []rpc.SlashCommandInfo{{Name: "autopilot", Kind: rpc.SlashCommandKindBuiltin}}
	plain.fs.invoke = &rpc.SlashCommandCompletedResult{Mode: &autopilot}
	if _, err := plain.conv.(agentapi.CommandExecutor).ExecuteCommand(ctx, "autopilot", agentapi.Prompt{Text: "on"}); !errors.Is(err, agentapi.ErrSubmissionUncertain) {
		t.Fatalf("mode without runtime control = %v", err)
	}

	// A runtime offering no supported plan action is refused, never granted.
	if res, err := plain.fc.create[0].Interaction.OnAttributedExitPlanModeRequest(copilot.ExitPlanModeRequest{}, copilot.ExitPlanModeInvocation{}); err != nil || res.Approved || res.Feedback == "" {
		t.Fatalf("plan exit = %+v, %v", res, err)
	}
}

func TestWebCommandsFailWithTheCatalogOrConversation(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	c := h.conv.(*conversation)
	c.mu.Lock()
	c.sess = commandListFailure{h.fs}
	c.mu.Unlock()
	if _, err := h.conv.Commands(ctx); err == nil || !strings.Contains(err.Error(), "copilot commands: catalog offline") {
		t.Fatalf("Commands = %v", err)
	}
	if _, err := h.conv.(agentapi.CommandExecutor).ExecuteCommand(ctx, "usage", agentapi.Prompt{}); err == nil || !strings.Contains(err.Error(), "catalog offline") {
		t.Fatalf("ExecuteCommand = %v", err)
	}
	mustOK(t, h.conv.Close(ctx))
	if _, err := h.conv.Commands(ctx); !errors.Is(err, agentapi.ErrClosed) {
		t.Fatalf("closed Commands = %v", err)
	}
	if _, err := h.conv.(agentapi.CommandExecutor).ExecuteCommand(ctx, "usage", agentapi.Prompt{}); !errors.Is(err, agentapi.ErrClosed) {
		t.Fatalf("closed ExecuteCommand = %v", err)
	}
}

// failingRefresh answers the first task listing and fails the rest.
type failingRefresh struct {
	*fakeSession
	lists int
}

func (s *failingRefresh) ListTasks(ctx context.Context) ([]rpc.TaskInfo, error) {
	s.lists++
	if s.lists > 1 {
		return nil, errors.New("offline")
	}
	return s.fakeSession.ListTasks(ctx)
}

func TestWebShellStopFailures(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	controller := h.conv.(agentapi.BackgroundTaskController)
	ctx := context.Background()
	h.fs.setTasks(&rpc.TaskShellInfo{ID: "done", Command: "make", Status: rpc.TaskStatusCompleted}, &rpc.TaskShellInfo{ID: "server", Command: "server", Status: rpc.TaskStatusRunning})
	if _, err := controller.CancelBackgroundTask(ctx, "done"); !errors.Is(err, agentapi.ErrBackgroundTaskInactive) || len(h.fs.subCancels) != 0 {
		t.Fatalf("finished task = %v, cancels %v", err, h.fs.subCancels)
	}
	h.fs.subCancelErr = errors.New("refused")
	if _, err := controller.CancelBackgroundTask(ctx, "server"); err == nil || !strings.Contains(err.Error(), "cancel shell task: refused") {
		t.Fatalf("refused cancel = %v", err)
	}
	h.fs.subCancelErr = nil
	c := h.conv.(*conversation)
	c.mu.Lock()
	c.sess = &failingRefresh{fakeSession: h.fs}
	c.mu.Unlock()
	if snapshot, err := controller.CancelBackgroundTask(ctx, "server"); err == nil || !strings.Contains(err.Error(), "refresh failed") || snapshot.Known {
		t.Fatalf("failed refresh = %+v, %v", snapshot, err)
	}
	mustOK(t, h.conv.Close(ctx))
	if _, err := controller.CancelBackgroundTask(ctx, "server"); !errors.Is(err, agentapi.ErrClosed) {
		t.Fatalf("closed = %v", err)
	}
}

// A finished /compact reports its outcome in the transcript notice, built from
// the structured compaction event. Copilot's own text repeats it and can name
// a negative token count, so the command result only says it completed.
func TestWebCompactResultLeavesTheOutcomeToTheNotice(t *testing.T) {
	t.Parallel()
	h, _ := runtimeHarness(t)
	h.fs.commands = append(h.fs.commands, rpc.SlashCommandInfo{Name: "compact", Kind: rpc.SlashCommandKindBuiltin})
	h.fs.invoke = &rpc.SlashCommandTextResult{Text: "Compacted conversation history and removed 1 message and -393 tokens."}
	result, err := h.conv.(agentapi.CommandExecutor).ExecuteCommand(context.Background(), "compact", agentapi.Prompt{})
	if err != nil || result == nil || result.Kind != "completed" || result.Text != "" {
		t.Fatalf("result=%+v err=%v", result, err)
	}
}

// A prompt or command marked NoAutopilot stays out of autopilot: the
// autopilot command is refused before it is invoked unless it leaves
// autopilot, another command's result that asks for autopilot is
// refused without sending its prompt, and a conversation still in autopilot
// leaves it before the next turn starts, or sends nothing when it cannot.
func TestWebNoAutopilotRefusesAndLeaves(t *testing.T) {
	t.Parallel()
	h, runtime := runtimeHarness(t)
	ctx := context.Background()
	exec := h.conv.(agentapi.CommandExecutor)
	autopilot := rpc.SessionModeAutopilot
	h.fs.invoke = &rpc.SlashCommandCompletedResult{Mode: &autopilot}
	for _, c := range [][2]string{{"autopilot", "on"}, {"goal", "ship it"}, {"autopilot", ""}} {
		if _, err := exec.ExecuteCommand(ctx, c[0], agentapi.Prompt{Text: c[1], NoAutopilot: true}); !errors.Is(err, errAutopilotOff) {
			t.Fatalf("/%s %q = %v", c[0], c[1], err)
		}
	}
	if len(h.fs.invoked) != 0 || len(runtime.sets) != 0 {
		t.Fatalf("refused commands invoked %v, set modes %v", h.fs.invoked, runtime.sets)
	}
	// Another command whose result asks for autopilot: nothing is applied or sent.
	h.fs.invoke = &rpc.SlashCommandAgentPromptResult{Prompt: "review it all", Mode: &autopilot}
	if _, err := exec.ExecuteCommand(ctx, "review", agentapi.Prompt{NoAutopilot: true}); !errors.Is(err, errAutopilotOff) || len(runtime.sets) != 0 || len(h.fs.sent) != 0 {
		t.Fatalf("mode result = %v, set modes %v, sent %v", err, runtime.sets, h.fs.sent)
	}
	// Still in autopilot from before: leaving works, and a prompt leaves first.
	runtime.runtimeMu.Lock()
	runtime.state.Mode = "autopilot"
	runtime.runtimeMu.Unlock()
	h.conv.(*conversation).refreshExecution(ctx)
	interactive := rpc.SessionModeInteractive
	h.fs.invoke = &rpc.SlashCommandCompletedResult{Mode: &interactive}
	if _, err := exec.ExecuteCommand(ctx, "autopilot", agentapi.Prompt{Text: "off", NoAutopilot: true}); err != nil || runtime.state.Mode != "interactive" {
		t.Fatalf("/autopilot off = %v, mode %q", err, runtime.state.Mode)
	}
	runtime.runtimeMu.Lock()
	runtime.state.Mode, runtime.sets = "autopilot", nil
	runtime.modeErr = errors.New("mode refused")
	runtime.runtimeMu.Unlock()
	h.conv.(*conversation).refreshExecution(ctx)
	if err := h.conv.Send(ctx, agentapi.Prompt{Text: "next", NoAutopilot: true}); !errors.Is(err, errAutopilotOff) || errors.Is(err, agentapi.ErrSubmissionUncertain) || len(h.fs.sent) != 0 {
		t.Fatalf("send that could not leave autopilot = %v, sent %v", err, h.fs.sent)
	}
	runtime.runtimeMu.Lock()
	runtime.modeErr = nil
	runtime.runtimeMu.Unlock()
	if err := h.conv.Send(ctx, agentapi.Prompt{Text: "next", NoAutopilot: true}); err != nil || runtime.state.Mode != "interactive" || len(h.fs.sent) != 1 {
		t.Fatalf("send = %v, mode %q, sent %v", err, runtime.state.Mode, h.fs.sent)
	}
	// Unmarked, a prompt keeps the mode the conversation is in.
	h.fs.onEvent(ev("done", &rpc.SessionIdleData{}))
	runtime.runtimeMu.Lock()
	runtime.state.Mode, runtime.sets = "autopilot", nil
	runtime.runtimeMu.Unlock()
	h.conv.(*conversation).refreshExecution(ctx)
	if err := h.conv.Send(ctx, agentapi.Prompt{Text: "keep going"}); err != nil || len(runtime.sets) != 0 {
		t.Fatalf("unmarked send = %v, set modes %v", err, runtime.sets)
	}
}

// A mode that was never read (the read at open failed) is read before a
// prompt marked NoAutopilot goes, so a conversation the CLI kept in
// autopilot still leaves it.
func TestWebNoAutopilotReadsAnUnreadMode(t *testing.T) {
	t.Parallel()
	h, runtime := runtimeHarness(t)
	c := h.conv.(*conversation)
	runtime.runtimeMu.Lock()
	runtime.state.Mode = "autopilot"
	runtime.runtimeMu.Unlock()
	c.mu.Lock()
	c.execution = &agentapi.ExecutionState{}
	c.mu.Unlock()
	if err := h.conv.Send(context.Background(), agentapi.Prompt{Text: "next", NoAutopilot: true}); err != nil || runtime.state.Mode != "interactive" || len(h.fs.sent) != 1 {
		t.Fatalf("send = %v, mode %q, sent %v", err, runtime.state.Mode, h.fs.sent)
	}
}

// A prompt marked NoAutopilot never goes while the mode is not known: a
// reading that is stale or was never taken is taken again, and when that
// fails the conversation is set to interactive, or nothing is sent.
func TestWebNoAutopilotFailsClosedOnAnUnknownMode(t *testing.T) {
	t.Parallel()
	failed := errors.New("failed")
	for _, tc := range []struct {
		name             string
		last             agentapi.ExecutionState
		readErr, modeErr error
		sent             bool
	}{
		{"a stale reading of another mode is read again", agentapi.ExecutionState{Mode: "interactive"}, nil, nil, true},
		{"an unread mode whose read fails is set to interactive", agentapi.ExecutionState{}, failed, nil, true},
		{"a stale reading whose read fails is set to interactive", agentapi.ExecutionState{Mode: "plan"}, failed, nil, true},
		{"nothing is sent when the mode can be neither read nor set", agentapi.ExecutionState{}, failed, failed, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h, runtime := runtimeHarness(t)
			c := h.conv.(*conversation)
			runtime.set("autopilot", tc.readErr, tc.modeErr)
			c.mu.Lock()
			c.execution = &tc.last
			c.mu.Unlock()
			err := h.conv.Send(context.Background(), agentapi.Prompt{Text: "next", NoAutopilot: true})
			if !tc.sent {
				if !errors.Is(err, errAutopilotOff) || len(h.fs.sent) != 0 {
					t.Fatalf("send = %v, sent %v", err, h.fs.sent)
				}
				return
			}
			if err != nil || runtime.mode() != "interactive" || len(h.fs.sent) != 1 {
				t.Fatalf("send = %v, mode %q, sent %v", err, runtime.mode(), h.fs.sent)
			}
		})
	}
}

// A command marked NoAutopilot starts no turn in autopilot and leaves no
// conversation in it: any command's prompt leaves autopilot first, and a
// command that switched the mode itself is switched back and refused. A run
// already in autopilot keeps going.
func TestWebNoAutopilotCommandsStayOut(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	autopilot := rpc.SessionModeAutopilot
	open := func(t *testing.T) (webHarness, *runtimeSession, agentapi.CommandExecutor) {
		h, runtime := runtimeHarness(t)
		h.fs.commands = append(h.fs.commands, rpc.SlashCommandInfo{Name: "plan", Kind: rpc.SlashCommandKindBuiltin, AllowDuringAgentExecution: true})
		return h, runtime, h.conv.(agentapi.CommandExecutor)
	}
	t.Run("a prompt from any command leaves autopilot first", func(t *testing.T) {
		h, runtime, exec := open(t)
		runtime.set("autopilot", nil, nil)
		h.conv.(*conversation).refreshExecution(ctx)
		h.fs.invoke = &rpc.SlashCommandAgentPromptResult{Prompt: "plan it"}
		if _, err := exec.ExecuteCommand(ctx, "plan", agentapi.Prompt{NoAutopilot: true}); err != nil || runtime.mode() != "interactive" || len(h.fs.sent) != 1 {
			t.Fatalf("/plan = %v, mode %q, sent %v", err, runtime.mode(), h.fs.sent)
		}
	})
	t.Run("its prompt is not sent when autopilot cannot be left", func(t *testing.T) {
		h, runtime, exec := open(t)
		runtime.set("autopilot", nil, errors.New("mode refused"))
		h.conv.(*conversation).refreshExecution(ctx)
		h.fs.invoke = &rpc.SlashCommandAgentPromptResult{Prompt: "plan it"}
		if _, err := exec.ExecuteCommand(ctx, "plan", agentapi.Prompt{NoAutopilot: true}); !errors.Is(err, errAutopilotOff) || len(h.fs.sent) != 0 {
			t.Fatalf("/plan = %v, sent %v", err, h.fs.sent)
		}
	})
	for name, result := range map[string]rpc.SlashCommandInvocationResult{
		"with no mode in its result": &rpc.SlashCommandCompletedResult{},
		"with a text result":         &rpc.SlashCommandTextResult{Text: "done"},
		"with autopilot as its mode": &rpc.SlashCommandCompletedResult{Mode: &autopilot},
		"with a prompt to send":      &rpc.SlashCommandAgentPromptResult{Prompt: "plan it"},
	} {
		t.Run("a command that switched to autopilot itself is switched back and refused, "+name, func(t *testing.T) {
			h, runtime, exec := open(t)
			runtime.onInvoke = func() { runtime.set("autopilot", nil, nil) }
			h.fs.invoke = result
			if _, err := exec.ExecuteCommand(ctx, "plan", agentapi.Prompt{NoAutopilot: true}); !errors.Is(err, errAutopilotOff) || runtime.mode() != "interactive" || len(h.fs.sent) != 0 {
				t.Fatalf("/plan = %v, mode %q, sent %v", err, runtime.mode(), h.fs.sent)
			}
		})
	}
	t.Run("a running turn whose mode could not be read is left to finish", func(t *testing.T) {
		h, runtime, exec := open(t)
		mustOK(t, h.conv.Send(ctx, agentapi.Prompt{Text: "go"}))
		runtime.set("autopilot", errors.New("read failed"), nil)
		h.conv.(*conversation).refreshExecution(ctx)
		runtime.onInvoke = func() { runtime.set("autopilot", nil, nil) }
		h.fs.invoke = &rpc.SlashCommandTextResult{Text: "plan shown"}
		if res, err := exec.ExecuteCommand(ctx, "plan", agentapi.Prompt{NoAutopilot: true}); err != nil || res.Text != "plan shown" || len(runtime.sets) != 0 {
			t.Fatalf("/plan during a run = %+v, %v, set modes %v", res, err, runtime.sets)
		}
	})
	t.Run("a run already in autopilot is left to finish", func(t *testing.T) {
		h, runtime, exec := open(t)
		runtime.set("autopilot", nil, nil)
		h.conv.(*conversation).refreshExecution(ctx)
		mustOK(t, h.conv.Send(ctx, agentapi.Prompt{Text: "go"}))
		h.fs.invoke = &rpc.SlashCommandTextResult{Text: "plan shown"}
		if res, err := exec.ExecuteCommand(ctx, "plan", agentapi.Prompt{NoAutopilot: true}); err != nil || res.Text != "plan shown" || len(runtime.sets) != 0 {
			t.Fatalf("/plan during the run = %+v, %v, set modes %v", res, err, runtime.sets)
		}
	})
}

// With no turn running the CLI starts a new turn with a steer, so one marked
// NoAutopilot leaves autopilot first; a steer into a running turn changes
// nothing.
func TestWebNoAutopilotSteerLeavesWhenIdle(t *testing.T) {
	t.Parallel()
	h, runtime := runtimeHarness(t)
	ctx := context.Background()
	c := h.conv.(*conversation)
	runtime.set("autopilot", nil, nil)
	c.refreshExecution(ctx)
	mustOK(t, h.conv.Send(ctx, agentapi.Prompt{Text: "go"}))
	if err := h.conv.Steer(ctx, agentapi.Prompt{Text: "during", NoAutopilot: true}); err != nil || len(runtime.sets) != 0 {
		t.Fatalf("steer into a running turn = %v, set modes %v", err, runtime.sets)
	}
	c.mu.Lock()
	c.finishTurnLocked(nil, time.Now())
	c.mu.Unlock()
	if err := h.conv.Steer(ctx, agentapi.Prompt{Text: "after", NoAutopilot: true}); err != nil || runtime.mode() != "interactive" || len(h.fs.sent) != 3 {
		t.Fatalf("steer after the turn = %v, mode %q, sent %v", err, runtime.mode(), h.fs.sent)
	}
	runtime.set("autopilot", nil, errors.New("mode refused"))
	c.refreshExecution(ctx)
	if err := h.conv.Steer(ctx, agentapi.Prompt{Text: "refused", NoAutopilot: true}); !errors.Is(err, errAutopilotOff) || len(h.fs.sent) != 3 {
		t.Fatalf("steer that could not leave autopilot = %v, sent %v", err, h.fs.sent)
	}
}

// A command's agent prompt is sent only once the caller's BeforeTurn let it
// start a turn; a result that sends no prompt does not ask.
func TestCommandPromptAsksBeforeItStartsATurn(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	h, _ := runtimeHarness(t)
	exec := h.conv.(agentapi.CommandExecutor)
	var refusal error
	asked, sentWhenAsked := 0, 0
	args := agentapi.Prompt{BeforeTurn: func() error {
		asked++
		sentWhenAsked = len(h.fs.sent)
		return refusal
	}}
	h.fs.invoke = &rpc.SlashCommandTextResult{Text: "nothing to review"}
	if res, err := exec.ExecuteCommand(ctx, "review", args); err != nil || res == nil || asked != 0 {
		t.Fatalf("text result = %+v, %v, asked %d times", res, err, asked)
	}
	h.fs.invoke = &rpc.SlashCommandAgentPromptResult{Prompt: "review it"}
	refusal = errors.New("stopped first")
	if _, err := exec.ExecuteCommand(ctx, "review", args); !errors.Is(err, refusal) || errors.Is(err, agentapi.ErrSubmissionUncertain) || asked != 1 || len(h.fs.sent) != 0 {
		t.Fatalf("refused prompt = %v, asked %d times, sent %v", err, asked, h.fs.sent)
	}
	refusal = nil
	if _, err := exec.ExecuteCommand(ctx, "review", args); err != nil || asked != 2 || sentWhenAsked != 0 || len(h.fs.sent) != 1 {
		t.Fatalf("prompt = %v, asked %d times with %d sent, sent %v", err, asked, sentWhenAsked, h.fs.sent)
	}
}

// A Thread the owner reopened starts interactive, whatever mode the runtime
// kept; a resume without LeaveAutopilot keeps the runtime's mode, and a
// runtime that does not leave autopilot fails the open.
func TestWebOpenLeavesAutopilotWhenAsked(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name    string
		leave   bool
		mode    string
		modeErr error
		want    string
		sets    int
		fails   bool
	}{
		{name: "reopened", leave: true, mode: "autopilot", want: "interactive", sets: 1},
		{name: "kept", mode: "autopilot", want: "autopilot"},
		{name: "already interactive", leave: true, mode: "interactive", want: "interactive"},
		{name: "refused", leave: true, mode: "autopilot", modeErr: errors.New("refused"), want: "autopilot", sets: 1, fails: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			fc := &fakeClient{}
			var runtime *runtimeSession
			fc.wrap = func(fs *fakeSession) sdkSession {
				runtime = &runtimeSession{fakeSession: fs, state: agentapi.ExecutionState{Known: true, Mode: tc.mode}, modeErr: tc.modeErr}
				return runtime
			}
			p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
			t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
			_, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", ConversationID: "c-1", Workdir: "/work", Events: &recSink{}, LeaveAutopilot: tc.leave})
			if (err != nil) != tc.fails {
				t.Fatalf("Open error = %v, want failure %t", err, tc.fails)
			}
			runtime.runtimeMu.Lock()
			defer runtime.runtimeMu.Unlock()
			if runtime.state.Mode != tc.want || len(runtime.sets) != tc.sets {
				t.Fatalf("mode %q after sets %v, want %q after %d", runtime.state.Mode, runtime.sets, tc.want, tc.sets)
			}
		})
	}
}

// emptyContinuationRun is an autopilot run whose first reply is done and
// whose automatic continuation then gives the reply content (no tool call)
// before its assistant.idle (R3-1, CLI 1.0.130 live: five continuations,
// each one an empty assistant.message, up to the CLI's limit).
func emptyContinuationRun(t *testing.T, content string) webHarness {
	t.Helper()
	h := autopilotRun(t)
	h.fs.onEvent(ev("m1", &rpc.AssistantMessageData{MessageID: "m1", Content: "ok"}))
	h.fs.onEvent(ev("end", &rpc.AssistantTurnEndData{TurnID: "0"}))
	h.fs.onEvent(ev("idle", &rpc.AssistantIdleData{}))
	continuation := userMessage("p2", rpc.UserMessageDeliveryIdle, "")
	continuation.IsAutopilotContinuation = copilot.Bool(true)
	h.fs.onEvent(ev("continue", continuation))
	h.fs.onEvent(ev("next", &rpc.AssistantTurnStartData{TurnID: "1"}))
	h.fs.onEvent(ev("m2", &rpc.AssistantMessageData{MessageID: "m2", Content: content}))
	h.fs.onEvent(ev("end-1", &rpc.AssistantTurnEndData{TurnID: "1"}))
	h.fs.onEvent(ev("idle-1", &rpc.AssistantIdleData{}))
	return h
}

func abortsOf(h webHarness) int {
	h.fs.mu.Lock()
	defer h.fs.mu.Unlock()
	return h.fs.aborts
}

// An automatic continuation that gives no reply and no tool call is not
// continued again: uam aborts the request, and the aborted idle ends the
// run completed, with a note that says why.
func TestWebEmptyAutopilotContinuationEndsTheRun(t *testing.T) {
	t.Parallel()
	h := emptyContinuationRun(t, "")
	waitFor(t, "the abort", func() bool { return abortsOf(h) == 1 })
	if ended := endedTurns(h); len(ended) != 0 {
		t.Fatalf("the idle before the abort ended the turn: %+v", ended)
	}
	h.fs.onEvent(ev("abort", &rpc.AbortData{Reason: "user_initiated"}))
	h.fs.onEvent(ev("stopped", &rpc.SessionAutopilotStoppedData{Reason: "aborted"}))
	h.fs.onEvent(ev("idle-2", &rpc.AssistantIdleData{Aborted: copilot.Bool(true)}))
	ended := endedTurns(h)
	if len(ended) != 1 || ended[0].State != agentapi.TurnCompleted || ended[0].Error != "" {
		t.Fatalf("turn ends = %+v, want one completed", ended)
	}
	if got := notices(h.sink.all()); !slices.Contains(got, "autopilot-empty:continue|"+emptyContinuationNote) {
		t.Fatalf("notices = %q", got)
	}
	// The next run starts clean: its first idle is not taken for this one.
	c := h.conv.(*conversation)
	c.mu.Lock()
	empty, stop := c.emptyContinuation, c.emptyStop
	c.mu.Unlock()
	if empty != "" || stop != "" {
		t.Fatalf("left over: continuation %q, stop %q", empty, stop)
	}
}

// A continuation that replies or calls a tool goes on as the CLI decides.
func TestWebAutopilotContinuationWithOutputGoesOn(t *testing.T) {
	t.Parallel()
	replied := emptyContinuationRun(t, "Second pass done.")
	h := autopilotRun(t)
	continuation := userMessage("p2", rpc.UserMessageDeliveryIdle, "")
	continuation.IsAutopilotContinuation = copilot.Bool(true)
	h.fs.onEvent(ev("idle", &rpc.AssistantIdleData{}))
	h.fs.onEvent(ev("continue", continuation))
	h.fs.onEvent(ev("tool", &rpc.ToolExecutionStartData{ToolCallID: "c1", ToolName: "bash"}))
	h.fs.onEvent(ev("m2", &rpc.AssistantMessageData{MessageID: "m2"}))
	h.fs.onEvent(ev("idle-1", &rpc.AssistantIdleData{}))
	time.Sleep(20 * time.Millisecond)
	if n, m := abortsOf(replied), abortsOf(h); n != 0 || m != 0 {
		t.Fatalf("aborts: after a reply %d, after a tool call %d", n, m)
	}
	if ended := append(endedTurns(replied), endedTurns(h)...); len(ended) != 0 {
		t.Fatalf("turn ends = %+v", ended)
	}
}

// A refused abort leaves the CLI to continue, and the next empty
// continuation is tried again.
func TestWebEmptyAutopilotContinuationAbortRefused(t *testing.T) {
	t.Parallel()
	h := autopilotRun(t)
	h.fs.mu.Lock()
	h.fs.abortErr = errors.New("no")
	h.fs.mu.Unlock()
	continuation := userMessage("p2", rpc.UserMessageDeliveryIdle, "")
	continuation.IsAutopilotContinuation = copilot.Bool(true)
	c := h.conv.(*conversation)
	// The CLI goes on from the idle of the refused continuation to the next
	// continuation, with no idle between them.
	h.fs.onEvent(ev("idle", &rpc.AssistantIdleData{}))
	for i := 1; i <= 2; i++ {
		h.fs.onEvent(ev(fmt.Sprint("continue-", i), continuation))
		h.fs.onEvent(ev(fmt.Sprint("m-", i), &rpc.AssistantMessageData{MessageID: fmt.Sprint("m-", i)}))
		h.fs.onEvent(ev(fmt.Sprint("idle-after-", i), &rpc.AssistantIdleData{}))
		waitFor(t, "the abort and its refusal", func() bool {
			if abortsOf(h) != i {
				return false
			}
			c.mu.Lock()
			defer c.mu.Unlock()
			return c.emptyStop == ""
		})
	}
	if ended := endedTurns(h); len(ended) != 0 {
		t.Fatalf("a refused abort ended the turn: %+v", ended)
	}
}
