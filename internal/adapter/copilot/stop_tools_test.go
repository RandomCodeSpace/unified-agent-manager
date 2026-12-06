package copilot

import (
	"context"
	"testing"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// The CLI reports no end for a call an abort interrupted: the stopped turn
// closes the main agent's open calls as stopped, live and in recorded
// history. A subagent's call is left, and an end reported late still wins.
func TestStoppedTurnClosesOpenToolCalls(t *testing.T) {
	t.Parallel()
	start := ev("start", &rpc.ToolExecutionStartData{ToolCallID: "t1", ToolName: "bash", Arguments: map[string]any{"command": "sleep 120"}})
	child := agentEv("child-start", "agent-1", &rpc.ToolExecutionStartData{ToolCallID: "t2", ToolName: "view"})
	statuses := func(items []agentapi.Item) map[string]agentapi.ToolStatus {
		out := map[string]agentapi.ToolStatus{}
		for _, it := range items {
			if it.Tool != nil {
				out[it.ID] = it.Tool.Status
			}
		}
		return out
	}

	h := openWeb(t)
	if err := h.conv.Send(context.Background(), agentapi.Prompt{Text: "wait"}); err != nil {
		t.Fatal(err)
	}
	h.fs.onEvent(start)
	h.fs.onEvent(child)
	h.fs.onEvent(ev("abort", &rpc.AbortData{Reason: "user_initiated"}))
	h.fs.onEvent(ev("idle", &rpc.AssistantIdleData{Aborted: copilot.Bool(true)}))
	var live []agentapi.Item
	for _, event := range h.sink.all() {
		if event.Item != nil {
			live = append(live, *event.Item)
		}
	}
	if got := statuses(live); got["t1"] != agentapi.ToolStopped || got["t2"] != agentapi.ToolRunning {
		t.Fatalf("live statuses = %v", got)
	}
	h.fs.onEvent(ev("late", &rpc.ToolExecutionCompleteData{ToolCallID: "t1", Success: true, Result: &rpc.ToolExecutionCompleteResult{Content: "done"}}))
	if it := h.sink.last().Item; it == nil || it.ID != "t1" || it.Tool.Status != agentapi.ToolCompleted {
		t.Fatalf("late end = %+v", h.sink.last())
	}

	recorded := history([]copilot.SessionEvent{start, child, ev("abort", &rpc.AbortData{Reason: "user_initiated"})})
	if got := statuses(recorded.Items); got["t1"] != agentapi.ToolStopped || got["t2"] != agentapi.ToolRunning {
		t.Fatalf("recorded statuses = %v", got)
	}
}
