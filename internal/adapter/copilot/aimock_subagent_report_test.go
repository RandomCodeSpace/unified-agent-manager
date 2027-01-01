package copilot

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// Exercise the installed CLI's parent-to-child path with the actual child ID
// supplied to a subagent's host tool. The mock cannot predict the CLI's ID,
// so the pre-tool hook fills that one field in the scripted reply.
func TestAimockWriteAgentDuringSubagentReport(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(t.Context(), time.Minute)
	defer cancel()
	const steer = "Count folders as well."
	const report = "uam_report"
	fixtures := []mockFixture{
		reply(steer, "Folders counted."),
		reply(startedNote, "Counting."),
		reply("<system_notification>", "All done."),
		{"match": map[string]any{"toolCallId": "call_report"}, "response": map[string]any{"content": "Count done."}},
		{"match": map[string]any{"toolCallId": "call_lookup"}, "response": map[string]any{"toolCalls": []map[string]any{
			toolCall("call_report", report, map[string]any{"message": "I found folders."})}}},
		{"match": map[string]any{"userMessage": "count files"}, "response": map[string]any{"toolCalls": []map[string]any{
			toolCall("call_lookup", "tool_search_tool", map[string]any{"query": report})}}},
		{"match": map[string]any{"userMessage": "delegate it"}, "response": map[string]any{"toolCalls": []map[string]any{
			toolCall("call_task", taskTool, map[string]any{"name": "counter", "description": "Count", "prompt": "count files", "agent_type": "general-purpose"})}}},
	}
	mock := startAimock(t, append(fixtures, toolRound("tell the counter", "call_write", "Sent.",
		toolCall("call_write", "write_agent", map[string]any{"agent_id": "child", "message": steer}))...))
	child := make(chan string, 1)
	continueWork := make(chan struct{})
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{
		Tools: []agentapi.HostTool{{Name: report, Description: "Update the main agent.", OnDemand: true,
			Parameters: map[string]any{"type": "object", "properties": map[string]any{"message": map[string]any{"type": "string"}}, "required": []string{"message"}}}},
		CallTool: func(_ context.Context, call agentapi.HostToolCall) agentapi.HostToolResult {
			select {
			case child <- call.AgentID:
			case <-ctx.Done():
				return agentapi.HostToolResult{Failed: true}
			}
			select {
			case <-continueWork:
			case <-ctx.Done():
			}
			return agentapi.HostToolResult{Text: "Queued."}
		},
		Hooks: agentapi.ToolHooks{Pre: func(_ context.Context, use agentapi.ToolUse) agentapi.ToolVerdict {
			if use.Tool == "write_agent" && use.AgentID == "" {
				select {
				case id := <-child:
					return agentapi.ToolVerdict{Args: map[string]any{"agent_id": id, "message": use.Args["message"]}}
				case <-ctx.Done():
				}
			}
			return agentapi.ToolVerdict{}
		}},
	})
	th.send(t, ctx, "delegate it")
	sa := awaitEvent(t, ctx, th.sink, 0, "the running subagent", func(e agentapi.Event) bool {
		return e.Kind == agentapi.EventSubagent && e.Subagent.Status == agentapi.SubagentRunning
	}).Subagent
	if sa.ParentAgentID != "" || sa.ID == "" {
		t.Fatalf("the sender is not a direct child: %+v", sa)
	}
	th.send(t, ctx, "tell the counter")
	close(continueWork)
	e := awaitEvent(t, ctx, th.sink, 0, "the child reply", func(e agentapi.Event) bool {
		return e.Kind == agentapi.EventItem && e.Item.Kind == agentapi.ItemAssistant && e.Item.AgentID == sa.ID
	})
	if e.Item.Text != "Folders counted." {
		t.Fatalf("child reply = %q", e.Item.Text)
	}
	// The recorded tool result is the source of a single main timeline
	// message. The original task and the steer identify their sender too.
	check := func(where string, items []agentapi.Item) string {
		t.Helper()
		var reportID string
		var sent int
		for _, it := range items {
			switch {
			case it.SubagentMessage == nil:
				continue
			case it.AgentID == sa.ID:
				if it.Kind != agentapi.ItemUser || !it.SubagentMessage.Thread || it.SubagentMessage.ID != th.conv.ID() {
					t.Fatalf("%s: wrong sender on child item %+v", where, it)
				}
				sent++
			default:
				if reportID != "" || it.ID == "" || it.Time.IsZero() || it.AgentID != "" || it.Kind != agentapi.ItemNotice || it.SubagentMessage.ID != sa.ID || it.SubagentMessage.Thread || it.Text != "I found folders." {
					t.Fatalf("%s: wrong report %+v", where, it)
				}
				reportID = it.ID
			}
		}
		if reportID == "" || sent != 2 {
			t.Fatalf("%s: report %q, messages to child %d", where, reportID, sent)
		}
		return reportID
	}
	var live []agentapi.Item
	for _, event := range th.sink.all() {
		if event.Kind == agentapi.EventItem {
			live = append(live, *event.Item)
		}
	}
	id := check("live", live)
	recorded, err := th.conv.History(ctx)
	mustOK(t, err)
	if got := check("history", recorded.Items); got != id {
		t.Fatalf("report ID changed on replay: %s to %s", id, got)
	}
	for _, r := range mock.chats(t) {
		if text := requestText(r); strings.Contains(text, subagentSystem) && strings.Contains(text, steer) {
			return
		}
	}
	t.Fatal("the child did not receive the main agent's message")
}
