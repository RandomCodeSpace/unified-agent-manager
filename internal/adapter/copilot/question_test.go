package copilot

import (
	"context"
	"testing"

	copilot "github.com/microsoft/copilot-sdk/go/v2"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// A question is bare when no sentence of it states anything: a fact before
// it, after it or on its own line says why it asks; a path's dot, a short
// fragment and a second question do not.
func TestBareQuestion(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		text string
		bare bool
	}{
		{"Which region should I analyse?", true},
		{"Should I delete reports/low_stock.txt?", true},
		{"May I run `echo done && date` now?", true},
		{"Should I keep it? Or delete it?", true},
		{"Folder empty. Which format?", true},
		{"Which tests should I run? (Choose any that apply)", true},
		{"", true},
		{"The folder is empty, so there is no config to copy. Which export format should payouts use?", false},
		{"The old job left reports/low_stock.txt and nothing reads it.\nShould I delete it?", false},
		{"Which format should exports use? Finance reads CSV today.", false},
		{"Two jobs write the same file: which one should keep it?", false},
		{"I need the region to scope the analysis; which region should I analyse?", false},
	} {
		if got := bareQuestion(tc.text); got != tc.bare {
			t.Errorf("bareQuestion(%q) = %v, want %v", tc.text, got, tc.bare)
		}
	}
}

// A bare question gets uam's automatic answer once, with what to add, and
// never reaches the owner; the agent's next question goes to the owner
// whatever it says, and a question with its reason is never sent back.
func TestABareQuestionIsSentBackOnce(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	resp, err := c.askUser(copilot.UserInputRequest{Question: "Which export format?", Choices: []string{"CSV", "Parquet"}}, copilot.UserInputInvocation{})
	if err != nil || resp.Answer != bareQuestionNote || !resp.WasFreeform || resp.DecisionContext != nil {
		t.Fatalf("bare question = %+v, %v", resp, err)
	}
	c.mu.Lock()
	pending := len(c.pending)
	c.mu.Unlock()
	if pending != 0 {
		t.Fatalf("the owner was asked: %d pending", pending)
	}
	if note := c.sendBareQuestionBack("Which export format?"); note != "" {
		t.Fatalf("the second bare question was sent back again")
	}
	if note := c.sendBareQuestionBack("The folder is empty, so there is no config to copy. Which export format?"); note != "" {
		t.Fatalf("a question with its reason was sent back")
	}
	if note := c.sendBareQuestionBack("Which export format?"); note != bareQuestionNote {
		t.Fatalf("a later bare question went through")
	}
}

// ask_user's form asks through elicitation, which can only be accepted or
// declined, so a bare form goes back as the refusal of the call, once, before
// the owner sees it; a form with its reason goes on.
func TestABareAskUserFormIsRefusedOnce(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	form := func(message string) copilot.PreToolUseHookInput {
		return copilot.PreToolUseHookInput{ToolName: "ask_user", ToolCallID: "call-" + message, ToolArgs: map[string]any{
			"message":         message,
			"requestedSchema": map[string]any{"properties": map[string]any{"format": map[string]any{"type": "string", "enum": []any{"CSV", "Parquet"}}}},
		}}
	}
	out, err := c.preToolUse(form("Which export format?"), copilot.HookInvocation{})
	if err != nil || out == nil || out.PermissionDecision != "deny" || out.PermissionDecisionReason != bareQuestionNote {
		t.Fatalf("bare form = %+v, %v", out, err)
	}
	if out, err := c.preToolUse(form("Which export format?"), copilot.HookInvocation{}); err != nil || (out != nil && out.PermissionDecision == "deny") {
		t.Fatalf("the second bare form was refused again: %+v, %v", out, err)
	}
	if out, err := c.preToolUse(form("The folder is empty, so there is no config to copy. Which export format?"), copilot.HookInvocation{}); err != nil || (out != nil && out.PermissionDecision == "deny") {
		t.Fatalf("a form with its reason was refused: %+v, %v", out, err)
	}
	// The reason may sit in a field's title: the owner reads it there.
	if note := c.sendBareFormBack(copilot.PreToolUseHookInput{ToolName: "ask_user", ToolArgs: map[string]any{
		"message":         "",
		"requestedSchema": map[string]any{"properties": map[string]any{"a": map[string]any{"type": "string", "title": "Pick darwin if signing is not ready."}}},
	}}); note != "" {
		t.Fatal("a form whose field title gives the reason was refused")
	}
}

// uam's own refusal (a reached budget) comes before the bare-form note and
// does not spend it: the next bare form still goes back.
func TestABareAskUserFormYieldsToUamRefusal(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	deny := true
	c.hooks.Pre = func(context.Context, agentapi.ToolUse) agentapi.ToolVerdict {
		if deny {
			return agentapi.ToolVerdict{Deny: "uam budget: reached"}
		}
		return agentapi.ToolVerdict{}
	}
	bare := copilot.PreToolUseHookInput{ToolName: "ask_user", ToolArgs: map[string]any{
		"message":         "Which export format?",
		"requestedSchema": map[string]any{"properties": map[string]any{"format": map[string]any{"type": "string"}}},
	}}
	if out, err := c.preToolUse(bare, copilot.HookInvocation{}); err != nil || out == nil || out.PermissionDecisionReason != "uam budget: reached" {
		t.Fatalf("at the budget = %+v, %v", out, err)
	}
	deny = false
	if out, err := c.preToolUse(bare, copilot.HookInvocation{}); err != nil || out == nil || out.PermissionDecisionReason != bareQuestionNote {
		t.Fatalf("after the budget = %+v, %v", out, err)
	}
}
