package copilot

import (
	"context"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"

	copilot "github.com/microsoft/copilot-sdk/go/v2"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// subagentCustom has a custom model whose key variable is unset and one
// with a saved key.
var subagentCustom = []agentapi.CustomModel{
	{Name: "nokey", BaseURL: "https://llm.example/v1", ModelID: "m", APIKeyEnv: "UAM_TEST_SUBAGENT_UNSET_KEY"},
	{Name: "keyed", BaseURL: "https://llm.example/v1", ModelID: "m", APIKey: "fixture-key"},
}

func TestSubagentModelChoice(t *testing.T) {
	t.Setenv("UAM_TEST_SUBAGENT_UNSET_KEY", "")
	p := &webProvider{}
	p.SetCustomModels(subagentCustom)
	for _, tc := range []struct {
		name, requested, task string
		allowed               []string
		want                  string
	}{
		{"requested allowed", "b", "a", []string{"a", "b"}, "b"},
		{"requested not allowed uses task", "c", "a", []string{"b", "a"}, "a"},
		{"task not allowed uses first", "c", "d", []string{"b", "a"}, "b"},
		{"none requested uses task", "", "a", []string{"b", "a"}, "a"},
		{"nothing requested or selected uses first", "", "", []string{"b", "a"}, "b"},
		{"requested custom without key skipped", "nokey/m", "keyed/m", []string{"nokey/m", "keyed/m"}, "keyed/m"},
		{"task custom without key skipped", "c", "nokey/m", []string{"nokey/m", "b"}, "b"},
		{"first custom without key skipped", "", "", []string{"nokey/m", "keyed/m"}, "keyed/m"},
		{"none usable", "nokey/m", "a", []string{"nokey/m"}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := p.subagentModel(tc.allowed, tc.requested, tc.task); got != tc.want {
				t.Fatalf("subagentModel(%v, %q, %q) = %q, want %q", tc.allowed, tc.requested, tc.task, got, tc.want)
			}
		})
	}
}

func taskCall(args any) copilot.PreToolUseHookInput {
	return copilot.PreToolUseHookInput{ToolName: "task", ToolArgs: args}
}

// Signed in, the CLI picks a subagent's model: a call that already starts
// its subagent in the background is not changed.
func TestPreToolUseLeavesCallsAlone(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	args := map[string]any{"mode": "background", "model": "any"}
	if out, err := c.preToolUse(taskCall(args), copilot.HookInvocation{}); out != nil || err != nil {
		t.Fatalf("task: %+v %v", out, err)
	}
	if out, err := c.preToolUse(copilot.PreToolUseHookInput{ToolName: "bash", ToolArgs: args}, copilot.HookInvocation{}); out != nil || err != nil {
		t.Fatalf("other tool: %+v %v", out, err)
	}
}

// uam's checks run on task calls too: a refusal (a reached budget) stops a
// subagent from starting, and uam's note reaches the model.
func TestPreToolUseRunsUamChecksOnTaskCalls(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	var seen []string
	verdict := agentapi.ToolVerdict{Deny: "uam budget: reached"}
	c.hooks.Pre = func(_ context.Context, use agentapi.ToolUse) agentapi.ToolVerdict {
		seen = append(seen, use.Tool)
		return verdict
	}
	out, err := c.preToolUse(taskCall(map[string]any{"mode": "background", "model": "other"}), copilot.HookInvocation{})
	if err != nil || out == nil || out.PermissionDecision != "deny" || out.PermissionDecisionReason != "uam budget: reached" || out.ModifiedArgs != nil {
		t.Fatalf("task at the limit = %+v, %v", out, err)
	}
	verdict = agentapi.ToolVerdict{Context: "uam budget: close"}
	if out, err := c.preToolUse(taskCall(map[string]any{"mode": "background", "model": "other"}), copilot.HookInvocation{}); err != nil || out == nil || out.AdditionalContext != "uam budget: close" || out.ModifiedArgs != nil {
		t.Fatalf("task with a note = %+v, %v", out, err)
	}
	if len(seen) != 2 || seen[0] != "task" {
		t.Fatalf("uam checks ran for %v", seen)
	}
}

// Created and resumed sessions both carry the hook, bound to their
// conversation.
func TestWebPreToolUseHookOnCreateAndResume(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	resumed, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-2", ConversationID: "s-1", Workdir: "/work", Events: &recSink{}})
	if err != nil {
		t.Fatal(err)
	}
	convs := map[string]agentapi.Conversation{"create": h.conv, "resume": resumed}
	for name, cfg := range map[string]*copilot.SessionHooks{"create": h.fc.create[0].Hooks.Handlers, "resume": h.fc.resume[0].Hooks.Handlers} {
		if cfg == nil || cfg.OnPreToolUse == nil {
			t.Fatalf("%s hooks = %+v", name, cfg)
		}
		convs[name].(*conversation).hooks.Pre = func(context.Context, agentapi.ToolUse) agentapi.ToolVerdict {
			return agentapi.ToolVerdict{Context: "uam note: " + name}
		}
		out, err := cfg.OnPreToolUse(taskCall(map[string]any{"model": "other"}), copilot.HookInvocation{})
		if err != nil || out == nil || out.AdditionalContext != "uam note: "+name {
			t.Fatalf("%s hook = %+v, %v", name, out, err)
		}
	}
}

func TestWebSucceededToolUseHookOnCreateAndResume(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	var calls []agentapi.ToolUse
	hooks := agentapi.ToolHooks{Succeeded: func(_ context.Context, use agentapi.ToolUse) { calls = append(calls, use) }}
	for _, conversationID := range []string{"", "s-1"} {
		if _, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-2", ConversationID: conversationID, Workdir: "/work", Events: &recSink{}, Hooks: hooks}); err != nil {
			t.Fatal(err)
		}
	}
	for name, cfg := range map[string]*copilot.SessionHooks{"create": h.fc.create[1].Hooks.Handlers, "resume": h.fc.resume[0].Hooks.Handlers} {
		if cfg == nil || cfg.OnPostToolUse == nil {
			t.Fatalf("%s success hook missing", name)
		}
		out, err := cfg.OnPostToolUse(copilot.PostToolUseHookInput{ToolName: "bash", WorkingDirectory: "/work", ToolArgs: map[string]any{"command": "git commit -m fix"}, ToolResult: "untrusted result"}, copilot.HookInvocation{})
		if err != nil || out != nil {
			t.Fatalf("%s success hook = %+v, %v", name, out, err)
		}
	}
	if len(calls) != 2 {
		t.Fatalf("success callbacks = %d", len(calls))
	}
	for _, call := range calls {
		if call.Tool != "bash" || call.Workdir != "/work" || call.Args["command"] != "git commit -m fix" {
			t.Fatalf("success callback = %+v", call)
		}
	}
}

// A view of a file in uam's skill folders is allowed without a permission
// request; nothing else is, and uam's own refusal still wins.
func TestPreToolUseAllowsSkillFileViews(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	dir := t.TempDir()
	skills := filepath.Join(dir, "skills")
	ref := filepath.Join(skills, "uam", "references", "files.md")
	secret := filepath.Join(dir, "secret.txt")
	if err := os.MkdirAll(filepath.Dir(ref), 0o700); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{ref, secret} {
		if err := os.WriteFile(f, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	link := filepath.Join(skills, "uam", "link.md")
	if err := os.Symlink(secret, link); err != nil {
		t.Fatal(err)
	}
	c.skillDirs = []string{skills}
	view := func(tool, path string) string {
		out, err := c.preToolUse(copilot.PreToolUseHookInput{ToolName: tool, ToolArgs: map[string]any{"path": path}}, copilot.HookInvocation{})
		if err != nil {
			t.Fatal(err)
		}
		if out == nil {
			return ""
		}
		return out.PermissionDecision
	}
	if got := view("view", ref); got != "allow" {
		t.Fatalf("reference file = %q, want allow", got)
	}
	for _, tc := range []struct{ tool, path string }{
		{"view", secret},
		{"view", link},
		{"view", filepath.Join(skills, "uam", "..", "..", "secret.txt")},
		{"view", "uam/references/files.md"},
		{"bash", ref},
	} {
		if got := view(tc.tool, tc.path); got == "allow" {
			t.Errorf("%s %s allowed", tc.tool, tc.path)
		}
	}
	c.hooks.Pre = func(context.Context, agentapi.ToolUse) agentapi.ToolVerdict {
		return agentapi.ToolVerdict{Deny: "refused"}
	}
	if got := view("view", ref); got != "deny" {
		t.Fatalf("refused reference file = %q, want deny", got)
	}
}

// Signed out, account models cannot run: a custom-model Thread's subagent
// leaves on a custom model, the Thread's when the requested one is not
// custom. The other arguments are kept, the SDK's arguments are not changed
// in place and uam's note comes along. Signed in, the call is left alone.
func TestPreToolUseKeepsSubagentsOnCustomModelsSignedOut(t *testing.T) {
	p, fc := accountProvider(t, nil)
	p.SetCustomModels(subagentCustom)
	conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", Workdir: "/w", Model: "keyed/m", Events: &recSink{}})
	if err != nil {
		t.Fatal(err)
	}
	c := conv.(*conversation)
	c.hooks.Pre = func(context.Context, agentapi.ToolUse) agentapi.ToolVerdict {
		return agentapi.ToolVerdict{Context: "uam budget: close"}
	}
	args := map[string]any{"agent_type": "explore", "prompt": "look", "mode": "background", "model": "gpt-6-luna"}
	before := maps.Clone(args)
	out, err := c.preToolUse(taskCall(args), copilot.HookInvocation{})
	if err != nil || out == nil {
		t.Fatalf("signed out preToolUse = %+v, %v", out, err)
	}
	want := map[string]any{"agent_type": "explore", "prompt": "look", "mode": "background", "model": "keyed/m"}
	if got, _ := out.ModifiedArgs.(map[string]any); !maps.Equal(got, want) || out.PermissionDecision != "" || !strings.HasPrefix(out.AdditionalContext, "uam budget: close\n") || !strings.Contains(out.AdditionalContext, "signed out") || !strings.Contains(out.AdditionalContext, "do not start it again") {
		t.Fatalf("signed out output = %+v", out)
	}
	if !maps.Equal(args, before) {
		t.Fatalf("input args mutated: %v, was %v", args, before)
	}
	c.hooks.Pre = nil
	if out, err := c.preToolUse(taskCall(map[string]any{"prompt": "look", "mode": "background", "model": "keyed/m"}), copilot.HookInvocation{}); out != nil || err != nil {
		t.Fatalf("requested custom model = %+v, %v", out, err)
	}
	if out, err := c.preToolUse(taskCall(nil), copilot.HookInvocation{}); err != nil || out == nil || !maps.Equal(out.ModifiedArgs.(map[string]any), map[string]any{"mode": "background", "model": "keyed/m"}) {
		t.Fatalf("no arguments = %+v, %v", out, err)
	}
	fc.status = copilot.GetAuthStatusResponse{IsAuthenticated: true}
	if out, err := c.preToolUse(taskCall(map[string]any{"prompt": "look", "mode": "background", "model": "gpt-6-luna"}), copilot.HookInvocation{}); out != nil || err != nil {
		t.Fatalf("signed in preToolUse = %+v, %v", out, err)
	}
}

// Signed out with no custom model that has its key, a subagent cannot run:
// the launch is refused, and uam's note still reaches the model.
func TestPreToolUseDeniesSignedOutWithoutAUsableCustomModel(t *testing.T) {
	t.Setenv("UAM_TEST_SUBAGENT_UNSET_KEY", "")
	p, _ := accountProvider(t, nil)
	p.SetCustomModels(subagentCustom)
	conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", Workdir: "/w", Model: "keyed/m", Events: &recSink{}})
	if err != nil {
		t.Fatal(err)
	}
	c := conv.(*conversation)
	p.SetCustomModels(subagentCustom[:1])
	c.mu.Lock()
	c.selected = "nokey/m"
	c.mu.Unlock()
	out, err := c.preToolUse(taskCall(map[string]any{"model": "nokey/m"}), copilot.HookInvocation{})
	if err != nil || out == nil || out.PermissionDecision != "deny" || out.PermissionDecisionReason == "" || out.ModifiedArgs != nil {
		t.Fatalf("preToolUse = %+v, %v", out, err)
	}
	c.hooks.Pre = func(context.Context, agentapi.ToolUse) agentapi.ToolVerdict {
		return agentapi.ToolVerdict{Context: "uam thread: Thread \"x\" ended its turn."}
	}
	out, err = c.preToolUse(taskCall(map[string]any{"model": "nokey/m"}), copilot.HookInvocation{})
	if err != nil || out == nil || out.PermissionDecision != "deny" || out.AdditionalContext != "uam thread: Thread \"x\" ended its turn." {
		t.Fatalf("refusal with a note = %+v, %v", out, err)
	}
}
