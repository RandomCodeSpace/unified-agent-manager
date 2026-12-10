package copilot

import (
	"context"
	"maps"
	"strings"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// The main agent's task call leaves in the background mode, whatever mode
// it asked for; a subagent's own call stays.
func TestPreToolUseStartsSubagentsInTheBackground(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	for _, tc := range []struct {
		name string
		args map[string]any
	}{
		{"no mode", map[string]any{"prompt": "look"}},
		{"sync", map[string]any{"prompt": "look", "mode": "sync"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			before := maps.Clone(tc.args)
			out, err := c.preToolUse(taskCall(tc.args), copilot.HookInvocation{})
			if err != nil || out == nil || out.PermissionDecision != "" || out.AdditionalContext != "" {
				t.Fatalf("preToolUse = %+v, %v", out, err)
			}
			if got, _ := out.ModifiedArgs.(map[string]any); !maps.Equal(got, map[string]any{"prompt": "look", "mode": "background"}) {
				t.Fatalf("arguments = %v", out.ModifiedArgs)
			}
			if !maps.Equal(tc.args, before) {
				t.Fatalf("input arguments changed: %v", tc.args)
			}
		})
	}
	if out, err := c.preToolUse(taskCall(nil), copilot.HookInvocation{}); err != nil || out == nil || !maps.Equal(out.ModifiedArgs.(map[string]any), map[string]any{"mode": "background"}) {
		t.Fatalf("no arguments = %+v, %v", out, err)
	}
	nested := copilot.PreToolUseHookInput{ToolName: "task", ToolArgs: map[string]any{"prompt": "look"}, AgentID: "agent-1"}
	if out, err := c.preToolUse(nested, copilot.HookInvocation{}); out != nil || err != nil {
		t.Fatalf("a subagent's own task call = %+v, %v", out, err)
	}
	// uam's note for the call still reaches the model.
	c.hooks.Pre = func(context.Context, agentapi.ToolUse) agentapi.ToolVerdict {
		return agentapi.ToolVerdict{Context: "uam budget: close"}
	}
	out, err := c.preToolUse(taskCall(map[string]any{"prompt": "look"}), copilot.HookInvocation{})
	if err != nil || out == nil || out.AdditionalContext != "uam budget: close" || !maps.Equal(out.ModifiedArgs.(map[string]any), map[string]any{"prompt": "look", "mode": "background"}) {
		t.Fatalf("with a note = %+v, %v", out, err)
	}
}

// A wait on a running subagent becomes a plain read, with the reason: the
// CLI delivers no steer while read_agent waits.
func TestPreToolUseTurnsAWaitOnARunningSubagentIntoARead(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	h.fs.onEvent(agentEv("start", "agent-1", &rpc.SubagentStartedData{ToolCallID: "call_1", ExecutionMode: copilot.String("background")}))
	read := func(agent string, args map[string]any) copilot.PreToolUseHookInput {
		return copilot.PreToolUseHookInput{ToolName: "read_agent", ToolArgs: args, AgentID: agent}
	}
	wait := map[string]any{"agent_id": "agent-1", "wait": true, "timeout": float64(180)}
	before := maps.Clone(wait)
	out, err := c.preToolUse(read("", wait), copilot.HookInvocation{})
	if err != nil || out == nil || out.PermissionDecision != "" || out.AdditionalContext != waitNote {
		t.Fatalf("wait on a running subagent = %+v, %v", out, err)
	}
	if got, _ := out.ModifiedArgs.(map[string]any); !maps.Equal(got, map[string]any{"agent_id": "agent-1", "wait": false}) {
		t.Fatalf("arguments = %v", out.ModifiedArgs)
	}
	if !maps.Equal(wait, before) {
		t.Fatalf("input arguments changed: %v", wait)
	}
	for name, in := range map[string]copilot.PreToolUseHookInput{
		"no wait":           read("", map[string]any{"agent_id": "agent-1"}),
		"an unknown agent":  read("", map[string]any{"agent_id": "agent-9", "wait": true}),
		"a subagent's call": read("agent-2", wait),
	} {
		if out, err := c.preToolUse(in, copilot.HookInvocation{}); out != nil || err != nil {
			t.Fatalf("%s = %+v, %v", name, out, err)
		}
	}
	// uam's own note for the call comes first.
	c.hooks.Pre = func(context.Context, agentapi.ToolUse) agentapi.ToolVerdict {
		return agentapi.ToolVerdict{Context: "uam budget: close"}
	}
	if out, err := c.preToolUse(read("", wait), copilot.HookInvocation{}); err != nil || out == nil || out.AdditionalContext != "uam budget: close\n"+waitNote || out.ModifiedArgs == nil {
		t.Fatalf("with a note = %+v, %v", out, err)
	}
	c.hooks.Pre = nil
	// A finished subagent's result is read as asked.
	h.fs.onEvent(ev("turn", &rpc.AssistantTurnStartData{TurnID: "0"}))
	h.fs.onEvent(agentEv("done", "agent-1", &rpc.SubagentCompletedData{ToolCallID: "call_1"}))
	if out, err := c.preToolUse(read("", wait), copilot.HookInvocation{}); out != nil || err != nil {
		t.Fatalf("wait on a finished subagent = %+v, %v", out, err)
	}
}

// turnStates lists the turn states r received from event from on.
func (r *recSink) turnStates(from int) string {
	var out []string
	for _, e := range r.all()[from:] {
		if e.Kind == agentapi.EventTurn {
			out = append(out, string(e.Turn.State))
		}
	}
	return strings.Join(out, ",")
}

// backgroundTurn runs a turn that starts agent-1 in the background and ends
// with it still running, and returns the sink's length after it.
func backgroundTurn(t *testing.T, h webHarness) int {
	t.Helper()
	mustOK(t, h.conv.Send(context.Background(), agentapi.Prompt{Text: "delegate"}))
	h.fs.onEvent(agentEv("start", "agent-1", &rpc.SubagentStartedData{ToolCallID: "call_1", ExecutionMode: copilot.String("background")}))
	h.fs.onEvent(ev("idle", &rpc.AssistantIdleData{}))
	if e := h.sink.last(); e.Kind != agentapi.EventTurn || e.Turn.State != agentapi.TurnCompleted {
		t.Fatalf("after the first idle = %+v", e)
	}
	if sa := h.sink.subagent("agent-1"); sa == nil || sa.Status != agentapi.SubagentRunning || !sa.Background {
		t.Fatalf("subagent after its turn = %+v", sa)
	}
	return len(h.sink.all())
}

// A background subagent that ends between turns: the turn Copilot hands its
// result over in starts before the end is reported, so nothing reads
// finished in between.
func TestWebBackgroundSubagentEndStartsTheWakeTurn(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	from := backgroundTurn(t, h)
	h.fs.onEvent(agentEv("done", "agent-1", &rpc.SubagentCompletedData{ToolCallID: "call_1"}))
	var order []string
	for _, e := range h.sink.all()[from:] {
		switch {
		case e.Kind == agentapi.EventTurn:
			order = append(order, "turn:"+string(e.Turn.State))
		case e.Kind == agentapi.EventSubagent:
			order = append(order, "subagent:"+string(e.Subagent.Status))
		}
	}
	if got := strings.Join(order, " "); !strings.HasPrefix(got, "turn:working subagent:completed") {
		t.Fatalf("events at the subagent's end = %s", got)
	}
	// Copilot's own start and end of that turn end it once.
	h.fs.onEvent(ev("wake", &rpc.AssistantTurnStartData{TurnID: "0"}))
	h.fs.onEvent(ev("idle2", &rpc.AssistantIdleData{}))
	if got := h.sink.turnStates(from); !strings.HasSuffix(got, "working,completed") || strings.Count(got, "completed") != 1 {
		t.Fatalf("turn states = %s", got)
	}
	c := h.conv.(*conversation)
	c.mu.Lock()
	wake := c.wake
	c.mu.Unlock()
	if wake != nil {
		t.Fatal("the wait for Copilot's start outlived the turn")
	}
}

// Without Copilot's start the turn uam started ends by itself; a subagent
// that was waited on, or one that ends during a turn, starts none.
func TestWebBackgroundWakeTurnEndsWithoutCopilot(t *testing.T) {
	grace := wakeGrace
	wakeGrace = 30 * time.Millisecond
	t.Cleanup(func() { wakeGrace = grace })
	h := openWeb(t)
	from := backgroundTurn(t, h)
	h.fs.onEvent(agentEv("done", "agent-1", &rpc.SubagentCompletedData{ToolCallID: "call_1"}))
	waitFor(t, "the turn uam started to end", func() bool {
		return strings.HasSuffix(h.sink.turnStates(from), "working,completed")
	})

	// A waited-on subagent (not background) that ends between turns starts no turn.
	h2 := openWeb(t)
	mustOK(t, h2.conv.Send(context.Background(), agentapi.Prompt{Text: "delegate"}))
	h2.fs.onEvent(agentEv("start", "agent-1", &rpc.SubagentStartedData{ToolCallID: "call_1"}))
	h2.fs.onEvent(ev("idle", &rpc.AssistantIdleData{}))
	from = len(h2.sink.all())
	h2.fs.onEvent(agentEv("done", "agent-1", &rpc.SubagentCompletedData{ToolCallID: "call_1"}))
	if got := h2.sink.turnStates(from); got != "" {
		t.Fatalf("turn states after a waited-on subagent's end = %s", got)
	}

	// One that ends while a turn runs is handed over in that turn.
	h3 := openWeb(t)
	mustOK(t, h3.conv.Send(context.Background(), agentapi.Prompt{Text: "delegate"}))
	h3.fs.onEvent(agentEv("start", "agent-1", &rpc.SubagentStartedData{ToolCallID: "call_1", ExecutionMode: copilot.String("background")}))
	from = len(h3.sink.all())
	h3.fs.onEvent(agentEv("done", "agent-1", &rpc.SubagentCompletedData{ToolCallID: "call_1"}))
	time.Sleep(3 * wakeGrace)
	if got := h3.sink.turnStates(from); got != "" {
		t.Fatalf("turn states after an end during a turn = %s", got)
	}
}

// A finished background subagent takes the owner's follow-up, and the end of
// that follow-up starts the turn Copilot tells the main agent in.
func TestWebBackgroundSubagentFollowUpWakesTheMainAgent(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	backgroundTurn(t, h)
	h.fs.setTasks(agentTaskInfo("agent-1", rpc.TaskStatusIdle, rpc.TaskExecutionModeBackground))
	h.fs.onEvent(agentEv("done", "agent-1", &rpc.SubagentCompletedData{ToolCallID: "call_1"}))
	h.fs.onEvent(ev("wake", &rpc.AssistantTurnStartData{TurnID: "0"}))
	h.fs.onEvent(ev("idle2", &rpc.AssistantIdleData{}))
	settleTasks(t, h, 1)
	if sa := h.sink.subagent("agent-1"); sa.Status != agentapi.SubagentIdle {
		t.Fatalf("finished background subagent = %+v, want idle", sa)
	}
	mustOK(t, h.conv.PromptSubagent(context.Background(), "agent-1", "one more thing"))
	from := len(h.sink.all())
	task := agentTaskInfo("agent-1", rpc.TaskStatusIdle, rpc.TaskExecutionModeBackground).(*rpc.TaskAgentInfo)
	task.IdleSince = option(time.Now().Add(time.Second))
	h.fs.setTasks(task)
	h.fs.onEvent(ev("changed", &rpc.SessionBackgroundTasksChangedData{}))
	waitFor(t, "the follow-up to settle", func() bool { return h.sink.subagent("agent-1").Status == agentapi.SubagentIdle })
	if got := h.sink.turnStates(from); got != "working" {
		t.Fatalf("turn states at the follow-up's end = %s", got)
	}
	h.fs.onEvent(ev("wake2", &rpc.AssistantTurnStartData{TurnID: "1"}))
	h.fs.onEvent(ev("idle3", &rpc.AssistantIdleData{}))
	if got := h.sink.turnStates(from); !strings.HasSuffix(got, "working,completed") {
		t.Fatalf("turn states after the wake = %s", got)
	}
}
