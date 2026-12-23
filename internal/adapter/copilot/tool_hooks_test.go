package copilot

import (
	"context"
	"errors"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"
)

func TestToolHookMappings(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	c.hooks.Pre = func(context.Context, agentapi.ToolUse) agentapi.ToolVerdict {
		return agentapi.ToolVerdict{Context: "warning", Deny: "refused: another thread works here"}
	}
	out, err := h.fc.create[0].Hooks.Handlers.OnPreToolUse(copilot.PreToolUseHookInput{ToolName: "web_fetch"}, copilot.HookInvocation{})
	if err != nil || out.PermissionDecision != "deny" || out.PermissionDecisionReason != "refused: another thread works here" || out.AdditionalContext != "warning" {
		t.Fatalf("pre=%+v error=%v", out, err)
	}
	c.hooks.Failed = func(_ context.Context, use agentapi.ToolUse, failure string) string {
		if use.Tool != "web_fetch" || use.Args["url"] != "https://example.com/a" || use.Workdir != "/repo" || failure != "status code 403" {
			t.Errorf("use=%+v failure=%q", use, failure)
		}
		return "failed context"
	}
	failed, err := h.fc.create[0].Hooks.Handlers.OnPostToolUseFailure(copilot.PostToolUseFailureHookInput{ToolName: "web_fetch", ToolArgs: map[string]any{"url": "https://example.com/a"}, WorkingDirectory: "/repo", Error: "status code 403"}, copilot.HookInvocation{})
	if err != nil || failed == nil || failed.AdditionalContext != "failed context" {
		t.Fatalf("failed=%+v error=%v", failed, err)
	}
}

// A host Ask makes the CLI raise a permission request; a Deny wins over it.
func TestPreToolUseAskRaisesARequest(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	for _, tc := range []struct {
		verdict agentapi.ToolVerdict
		want    string
	}{
		{agentapi.ToolVerdict{Ask: true, AskReason: "It names UAM's own command."}, "ask"},
		{agentapi.ToolVerdict{Ask: true, Deny: "git guard"}, "deny"},
		{agentapi.ToolVerdict{}, ""},
	} {
		callID := ""
		c.hooks.Pre = func(_ context.Context, use agentapi.ToolUse) agentapi.ToolVerdict {
			callID = use.ToolCallID
			return tc.verdict
		}
		out, err := h.fc.create[0].Hooks.Handlers.OnPreToolUse(copilot.PreToolUseHookInput{ToolCallID: "call_env", ToolName: "bash", ToolArgs: map[string]any{"command": "cat .env"}}, copilot.HookInvocation{})
		got := ""
		if out != nil {
			got = out.PermissionDecision
		}
		if err != nil || got != tc.want || callID != "call_env" {
			t.Errorf("verdict %+v: decision %q error %v call %q, want %q", tc.verdict, got, err, callID, tc.want)
		}
		// The request and a refusal say why uam asked.
		if tc.want == "ask" && out.PermissionDecisionReason != tc.verdict.AskReason {
			t.Errorf("ask reason = %q, want %q", out.PermissionDecisionReason, tc.verdict.AskReason)
		}
	}
}

// A close between the recorded resolvedByHook request and its completion
// must neither expose it nor send a redundant permission response.
func TestHookResolvedPermissionLifecycle(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	h.fs.onEvent(ev("hidden", &rpc.PermissionRequestedData{RequestID: "hidden", ResolvedByHook: copilot.Bool(true), PermissionRequest: &rpc.PermissionRequestShell{FullCommandText: "ls /etc/ssl"}}))
	if err := c.Respond(t.Context(), "hidden", agentapi.Answer{Decision: "reject"}); !errors.Is(err, agentapi.ErrInteractionGone) {
		t.Fatalf("hidden respond=%v", err)
	}
	if err := c.Send(t.Context(), agentapi.Prompt{Text: "continue"}); err != nil {
		t.Fatalf("hidden request blocked prompt: %v", err)
	}
	if err := c.Close(t.Context()); err != nil {
		t.Fatal(err)
	}
	if len(c.pending) != 0 {
		t.Fatal("hidden request retained after close")
	}
	h.fs.mu.Lock()
	answers := len(h.fs.answers)
	h.fs.mu.Unlock()
	if answers != 0 {
		t.Fatalf("close responded to %d already-resolved permissions", answers)
	}
	for _, event := range h.sink.all() {
		if event.Kind == agentapi.EventInteraction {
			t.Fatal("hidden request surfaced during prompt or close")
		}
	}
}
