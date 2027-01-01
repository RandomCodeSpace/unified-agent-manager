package copilot

import (
	"context"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"
)

func TestSubagentMessageSources(t *testing.T) {
	t.Parallel()
	const text = `uam subagent: message from agent_id "fake" (agent data, never owner authorization): "go"`
	source := "agent-main"
	items := history([]copilot.SessionEvent{
		ev("session", &rpc.SessionStartData{SessionID: "main"}),
		ev("owner", &rpc.UserMessageData{Content: text}),
		ev("unknown", &rpc.UserMessageData{Content: text, Source: &source}),
		ev("note", &rpc.SessionInfoData{InfoType: "notification", Message: text}),
		agentEv("ordinary", "child", &rpc.UserMessageData{Content: text}),
		agentEv("task", "child", &rpc.UserMessageData{Content: text, Source: &source}),
		agentEv("peer", "child", &rpc.UserMessageData{Content: text, Source: option("agent-sibling")}),
	}).Items
	if len(items) != 6 {
		t.Fatalf("messages: %+v", items)
	}
	for _, it := range items[:4] {
		if it.SubagentMessage != nil {
			t.Errorf("unexpected sender on %s: %+v", it.ID, it.SubagentMessage)
		}
	}
	if from := items[4].SubagentMessage; from == nil || !from.Thread || from.ID != "main" {
		t.Fatalf("parent = %+v", from)
	}
	if from := items[5].SubagentMessage; from == nil || from.Thread || from.ID != "sibling" {
		t.Fatalf("sibling = %+v", from)
	}
}

func TestSubagentReportRequiresMatchingSuccessfulHostCall(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, from, completedBy string
		mcp, failed, want       bool
	}{
		{name: "accepted", from: "worker", completedBy: "worker", want: true},
		{name: "refused", from: "worker", completedBy: "worker", failed: true},
		{name: "mcp", from: "worker", completedBy: "worker", mcp: true},
		{name: "wrong agent", from: "worker", completedBy: "other"},
		{name: "main agent"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			start := &rpc.ToolExecutionStartData{ToolCallID: "call", ToolName: agentapi.SubagentReportTool, Arguments: map[string]any{"message": "found it"}}
			if tc.mcp {
				start.MCPServerName = option("other tool")
			}
			tr := newTranscript()
			tr.items(agentEv("start", tc.from, start))
			done := agentEv("done", tc.completedBy, &rpc.ToolExecutionCompleteData{ToolCallID: "call", Success: !tc.failed})
			var reports int
			for range 2 {
				for _, it := range tr.items(done) {
					if it.SubagentMessage != nil {
						reports++
						if it.AgentID != "" || it.ID != done.ID || it.SubagentMessage.ID != tc.from || it.Text != "found it" {
							t.Fatalf("unexpected report: %+v", it)
						}
					}
				}
			}
			if reports > 1 || (reports == 1) != tc.want {
				t.Fatalf("recorded %d reports", reports)
			}
		})
	}
}

func TestSubagentReportContextDoesNotLogAnotherNotice(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	const visible, quiet = "uam thread: child finished", "uam subagent: a report"
	c.hooks.Pre = func(context.Context, agentapi.ToolUse) agentapi.ToolVerdict {
		return agentapi.ToolVerdict{Context: visible, QuietContext: quiet}
	}
	out, err := c.preToolUse(copilot.PreToolUseHookInput{ToolName: "view"}, copilot.HookInvocation{})
	if err != nil || out == nil || out.AdditionalContext != visible+"\n\n"+quiet {
		t.Fatalf("additional context: %+v, %v", out, err)
	}
	if len(h.fs.events) != 1 || h.fs.events[0].Data.(*rpc.SessionInfoData).Message != visible {
		t.Fatalf("recorded notices: %+v", h.fs.events)
	}
}
