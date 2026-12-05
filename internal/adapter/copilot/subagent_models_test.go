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

func TestSubagentModelsAreCopied(t *testing.T) {
	t.Parallel()
	p := &webProvider{}
	in := []string{"a", "b"}
	p.SetSubagentModels(in)
	in[0] = "x"
	got := p.subagentModels()
	got[1] = "y"
	if again := p.subagentModels(); again[0] != "a" || again[1] != "b" {
		t.Fatalf("subagent models = %v", again)
	}
	p.SetSubagentModels(nil)
	if got := p.subagentModels(); len(got) != 0 {
		t.Fatalf("lifted limit = %v", got)
	}
}

func taskCall(args any) copilot.PreToolUseHookInput {
	return copilot.PreToolUseHookInput{ToolName: "task", ToolArgs: args}
}

func TestPreToolUseLeavesOtherCallsAlone(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	args := map[string]any{"model": "not-allowed"}
	if out, err := c.preToolUse(taskCall(args), copilot.HookInvocation{}); out != nil || err != nil {
		t.Fatalf("no allowlist: %+v %v", out, err)
	}
	h.p.SetSubagentModels([]string{"gpt-6-luna"})
	if out, err := c.preToolUse(copilot.PreToolUseHookInput{ToolName: "bash", ToolArgs: args}, copilot.HookInvocation{}); out != nil || err != nil {
		t.Fatalf("other tool: %+v %v", out, err)
	}
	if out, err := c.preToolUse(taskCall(map[string]any{"model": "gpt-6-luna"}), copilot.HookInvocation{}); out != nil || err != nil {
		t.Fatalf("allowed request: %+v %v", out, err)
	}
}

// A task call on a model outside the allowlist leaves on the Task's model
// when allowed, else the first allowed; the other arguments are kept and the
// SDK's arguments are not changed in place.
func TestPreToolUseRewritesModel(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	h.p.SetSubagentModels([]string{"gpt-6-luna", "deepseek-v4.1-flash"})
	for _, tc := range []struct {
		name, selected, turn string
		args                 any
		want                 map[string]any
	}{
		{"first allowed", "", "", map[string]any{"agent_type": "explore", "prompt": "look", "model": "other"}, map[string]any{"agent_type": "explore", "prompt": "look", "model": "gpt-6-luna"}},
		{"selected model", "deepseek-v4.1-flash", "gpt-6-luna", map[string]any{"prompt": "look", "model": "other"}, map[string]any{"prompt": "look", "model": "deepseek-v4.1-flash"}},
		{"turn model", "", "deepseek-v4.1-flash", map[string]any{"prompt": "look"}, map[string]any{"prompt": "look", "model": "deepseek-v4.1-flash"}},
		{"missing model", "", "", map[string]any{"prompt": "look"}, map[string]any{"prompt": "look", "model": "gpt-6-luna"}},
		{"no arguments", "", "", nil, map[string]any{"model": "gpt-6-luna"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c.mu.Lock()
			c.selected, c.turnModel = tc.selected, tc.turn
			c.mu.Unlock()
			var before map[string]any
			if m, ok := tc.args.(map[string]any); ok {
				before = maps.Clone(m)
			}
			out, err := c.preToolUse(taskCall(tc.args), copilot.HookInvocation{})
			if err != nil || out == nil {
				t.Fatalf("preToolUse = %+v, %v", out, err)
			}
			got, ok := out.ModifiedArgs.(map[string]any)
			if !ok || !maps.Equal(got, tc.want) || out.PermissionDecision != "" || !strings.Contains(out.AdditionalContext, "do not start it again") {
				t.Fatalf("output = %+v, want args %v", out, tc.want)
			}
			if m, ok := tc.args.(map[string]any); ok && !maps.Equal(m, before) {
				t.Fatalf("input args mutated: %v, was %v", m, before)
			}
		})
	}
}

func TestPreToolUseDeniesWhenNoAllowedModelIsUsable(t *testing.T) {
	t.Setenv("UAM_TEST_SUBAGENT_UNSET_KEY", "")
	h := openWeb(t)
	c := h.conv.(*conversation)
	h.p.SetCustomModels(subagentCustom)
	h.p.SetSubagentModels([]string{"nokey/m"})
	out, err := c.preToolUse(taskCall(map[string]any{"model": "nokey/m"}), copilot.HookInvocation{})
	if err != nil || out == nil || out.PermissionDecision != "deny" || out.PermissionDecisionReason == "" || out.ModifiedArgs != nil {
		t.Fatalf("preToolUse = %+v, %v", out, err)
	}
	// uam's note (taken from its queue) still reaches the model with the refusal.
	c.hooks.Pre = func(context.Context, agentapi.ToolUse) agentapi.ToolVerdict {
		return agentapi.ToolVerdict{Context: "uam thread: Thread \"x\" ended its turn."}
	}
	out, err = c.preToolUse(taskCall(map[string]any{"model": "nokey/m"}), copilot.HookInvocation{})
	if err != nil || out == nil || out.PermissionDecision != "deny" || out.AdditionalContext != "uam thread: Thread \"x\" ended its turn." {
		t.Fatalf("refusal with a note = %+v, %v", out, err)
	}
}

// uam's checks run on task calls too: a refusal (a reached budget) stops a
// subagent from starting, and uam's note comes along with the model rewrite.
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
	for _, allowed := range [][]string{nil, {"gpt-6-luna"}} {
		h.p.SetSubagentModels(allowed)
		out, err := c.preToolUse(taskCall(map[string]any{"model": "other"}), copilot.HookInvocation{})
		if err != nil || out == nil || out.PermissionDecision != "deny" || out.PermissionDecisionReason != "uam budget: reached" || out.ModifiedArgs != nil {
			t.Fatalf("allowed %v: task at the limit = %+v, %v", allowed, out, err)
		}
	}
	verdict = agentapi.ToolVerdict{Context: "uam budget: close"}
	out, err := c.preToolUse(taskCall(map[string]any{"model": "other"}), copilot.HookInvocation{})
	if got, _ := out.ModifiedArgs.(map[string]any); err != nil || got["model"] != "gpt-6-luna" || !strings.HasPrefix(out.AdditionalContext, "uam budget: close\n") || !strings.Contains(out.AdditionalContext, "do not start it again") {
		t.Fatalf("task with a note = %+v, %v", out, err)
	}
	h.p.SetSubagentModels(nil)
	if out, err := c.preToolUse(taskCall(map[string]any{"model": "other"}), copilot.HookInvocation{}); err != nil || out == nil || out.AdditionalContext != "uam budget: close" || out.ModifiedArgs != nil {
		t.Fatalf("task with a note, no allowlist = %+v, %v", out, err)
	}
	if len(seen) != 4 || seen[0] != "task" {
		t.Fatalf("uam checks ran for %v", seen)
	}
}

// Created and resumed sessions both carry the hook, bound to their
// conversation.
func TestWebPreToolUseHookOnCreateAndResume(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	if _, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-2", ConversationID: "s-1", Workdir: "/work", Events: &recSink{}}); err != nil {
		t.Fatal(err)
	}
	h.p.SetSubagentModels([]string{"gpt-6-luna"})
	for name, cfg := range map[string]*copilot.SessionHooks{"create": h.fc.create[0].Hooks.Handlers, "resume": h.fc.resume[0].Hooks.Handlers} {
		if cfg == nil || cfg.OnPreToolUse == nil {
			t.Fatalf("%s hooks = %+v", name, cfg)
		}
		out, err := cfg.OnPreToolUse(taskCall(map[string]any{"model": "other"}), copilot.HookInvocation{})
		if err != nil || out == nil {
			t.Fatalf("%s hook = %+v, %v", name, out, err)
		}
		if got, _ := out.ModifiedArgs.(map[string]any); got["model"] != "gpt-6-luna" {
			t.Fatalf("%s hook = %+v, %v", name, out, err)
		}
	}
	if !h.p.Capabilities().SubagentModels {
		t.Fatal("capability SubagentModels not set")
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

// Signed out, account models cannot run: a custom-model Task's subagent
// leaves on a custom model even when the allowlist names only account
// models. Signed in, the allowlist applies as before.
func TestPreToolUseKeepsSubagentsOnCustomModelsSignedOut(t *testing.T) {
	p, fc := accountProvider(t, nil)
	p.SetCustomModels(subagentCustom)
	p.SetSubagentModels([]string{"gpt-6-luna"})
	conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", Workdir: "/w", Model: "keyed/m", Events: &recSink{}})
	if err != nil {
		t.Fatal(err)
	}
	c := conv.(*conversation)
	out, err := c.preToolUse(taskCall(map[string]any{"prompt": "look", "model": "gpt-6-luna"}), copilot.HookInvocation{})
	if err != nil || out == nil {
		t.Fatalf("signed out preToolUse = %+v, %v", out, err)
	}
	if got, _ := out.ModifiedArgs.(map[string]any); got["model"] != "keyed/m" || !strings.Contains(out.AdditionalContext, "signed out") {
		t.Fatalf("signed out output = %+v", out)
	}
	fc.status = copilot.GetAuthStatusResponse{IsAuthenticated: true}
	if out, err := c.preToolUse(taskCall(map[string]any{"prompt": "look", "model": "gpt-6-luna"}), copilot.HookInvocation{}); out != nil || err != nil {
		t.Fatalf("signed in preToolUse = %+v, %v", out, err)
	}
}
