package copilot

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// The sections lose the CLI's working rules. What only the CLI knows stays,
// and so does a block that this version of uam does not know.
func TestOwnPromptReplacesTheWorkingRules(t *testing.T) {
	t.Parallel()
	p := openWeb(t)
	p.p.SetAgentPrompt("Work well.")
	if _, err := p.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-2", Workdir: "/work", OutputStyle: "Be terse.", Events: &recSink{}}); err != nil {
		t.Fatal(err)
	}
	got := p.fc.create[len(p.fc.create)-1].SystemMessage
	if got.Mode != "customize" || got.Content != ownTaskSystem+"\n\n"+noAttribution {
		t.Fatalf("mode %q, content %q", got.Mode, got.Content)
	}
	for _, c := range []struct{ section, now, want string }{
		{copilot.SectionIdentity, "You are the CLI.\n\n# Tone\n* Be long.\n\nVersion 1\n\nPowered by <model name=\"M\" id=\"m\" />.\nYour job is to work.", "Work well.\n\n# Output style\nBe terse.\n\nPowered by <model name=\"M\" id=\"m\" />."},
		{copilot.SectionIdentity, "You are the CLI.", "Work well.\n\n# Output style\nBe terse."},
		{copilot.SectionToolInstructions, "<bash>\nUse it.\n<example>\nls\n</example>\n</bash>\n<skill>\n<skill>\n<description>Use <bash>\n</bash> well</description>\n</skill>\n</skill>\n<task>\nDelegate.\n</task>\nIMPORTANT: when calling a tool whose parameter is an object, do so.\n<task_complete>\nCall it at the end.\n</task_complete>\n<grep>\nSearch.\n</grep>", "<skill>\n<skill>\n<description>Use <bash>\n</bash> well</description>\n</skill>\n</skill>\n<task_complete>\nCall it at the end.\n</task_complete>\n"},
		{copilot.SectionRuntimeInstructions, "<new_rules>\nSay more.\n</new_rules>\nFrom uam.\n\n<subagent_usage>\nDelegate.\n</subagent_usage>\n\n<session_context>\nSession folder: /s\n</session_context>", "<new_rules>\nSay more.\n</new_rules>\nFrom uam.\n\n<session_context>\nSession folder: /s\n</session_context>"},
	} {
		now, err := got.Sections[c.section].Transform(c.now)
		if err != nil || now != c.want {
			t.Errorf("%s = %q, %v; want %q", c.section, now, err, c.want)
		}
	}
	for _, section := range []string{copilot.SectionCodeChangeRules, copilot.SectionGuidelines, copilot.SectionLastInstructions} {
		if got.Sections[section].Action != copilot.SectionActionRemove {
			t.Errorf("%s stays", section)
		}
	}
	for _, section := range []string{copilot.SectionSafety, copilot.SectionCustomInstructions, copilot.SectionEnvironmentContext} {
		if _, changed := got.Sections[section]; changed {
			t.Errorf("%s changes", section)
		}
	}
	p.p.SetAgentPrompt("")
	if _, err := p.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-3", Workdir: "/work", Events: &recSink{}}); err != nil {
		t.Fatal(err)
	}
	if got := p.fc.create[len(p.fc.create)-1].SystemMessage; got.Mode != "append" || !strings.HasPrefix(got.Content, taskSystem) {
		t.Errorf("without a text: mode %q, content %.60q", got.Mode, got.Content)
	}
}

// What the real CLI sends with the owner's text: none of its own working rules,
// and everything else. A conversation takes the text when it opens again.
func TestAimockOwnPrompt(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	dir := t.TempDir()
	mustOK(t, os.WriteFile(filepath.Join(dir, "AGENTS.md"), []byte("PROJECT_RULE: greet.\n"), 0o600))
	mock := startAimock(t, []mockFixture{reply("one", "First."), reply("two", "Second."), reply("three", "Third.")})
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{Workdir: dir})
	th.send(t, ctx, "one")
	mustOK(t, th.conv.Close(ctx))
	th.p.SetAgentPrompt("OWN_RULE: work well.")
	conv, err := th.p.Open(ctx, agentapi.OpenRequest{SessionID: "again", ConversationID: th.conv.ID(), Workdir: dir, OutputStyle: "STYLE_RULE: be terse.", Events: th.sink})
	mustOK(t, err)
	th.conv = conv
	th.send(t, ctx, "two")
	mustOK(t, conv.(*conversation).sess.(executionSession).SetExecutionMode(ctx, rpc.SessionModeAutopilot))
	th.send(t, ctx, "three")
	var texts []string
	for _, chat := range mock.chats(t) {
		var system strings.Builder
		for _, m := range chat.Body.Messages {
			if text, ok := m["content"].(string); ok && m["role"] == "system" {
				system.WriteString(text)
			}
		}
		texts = append(texts, system.String())
	}
	if len(texts) < 3 {
		t.Fatalf("%d model calls, want 3", len(texts))
	}
	always := []string{"PROJECT_RULE", taskStart, taskRules, "<prohibited_actions>", "<available_skills>", "Session folder: ", "Powered by <model ", dir}
	rules := []string{"<bash>", "<sql>", "<task>", "<grep>", "<code_change_instructions>", "<tips_and_tricks>", "<tool_calling>", "You are GitHub Copilot", "Tone and style", subagentRule}
	own := []string{"OWN_RULE", "STYLE_RULE"}
	for i, want := range []struct{ has, lacks []string }{
		{append(rules, always...), own},
		{append(own, always...), rules},
		{append(own, append(always, "<task_complete>", "<autopilot_mode>")...), rules},
	} {
		for _, s := range want.has {
			if !strings.Contains(texts[i], s) {
				t.Errorf("request %d lacks %.60q", i+1, s)
			}
		}
		for _, s := range want.lacks {
			if strings.Contains(texts[i], s) {
				t.Errorf("request %d has %.60q", i+1, s)
			}
		}
	}
}
