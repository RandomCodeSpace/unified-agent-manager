package copilot

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"
)

func TestPreToolUseTrailContext(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	var got agentapi.ToolUse
	c.hooks.Pre = func(_ context.Context, use agentapi.ToolUse) agentapi.ToolVerdict {
		got = use
		return agentapi.ToolVerdict{Context: "uam trail: sibling"}
	}
	for _, tc := range []struct {
		tool string
		args any
		want map[string]any
	}{
		{"edit", map[string]any{"path": "auth.go"}, map[string]any{"path": "auth.go"}},
		{"apply_patch", "*** Update File: auth.go", map[string]any{"patch": "*** Update File: auth.go"}},
		// The note on a read is context too, with no permission decision.
		{"view", map[string]any{"path": "auth.go"}, map[string]any{"path": "auth.go"}},
	} {
		out, err := c.preToolUse(copilot.PreToolUseHookInput{ToolName: tc.tool, ToolArgs: tc.args, WorkingDirectory: "/repo"}, copilot.HookInvocation{})
		if err != nil || out == nil || out.AdditionalContext != "uam trail: sibling" || out.ModifiedArgs != nil || out.PermissionDecision != "" {
			t.Fatalf("hook=%+v error=%v", out, err)
		}
		if got.Tool != tc.tool || got.Workdir != "/repo" || !reflect.DeepEqual(got.Args, tc.want) {
			t.Fatalf("use=%+v", got)
		}
	}
	if len(h.fs.events) != 3 {
		t.Fatalf("recorded notices=%d", len(h.fs.events))
	}
	for _, event := range h.fs.events {
		info, ok := event.Data.(*rpc.SessionInfoData)
		if !ok || info.Message != "uam trail: sibling" {
			t.Fatalf("recorded event=%+v", event)
		}
	}
}

func TestTrailNoticeReplaysFromJournal(t *testing.T) {
	t.Parallel()
	const note = `uam trail: Thread "Fix login" edited auth.go 1 min ago and is still running. Re-read it first.`
	event := ev("trail-notice", &rpc.SessionInfoData{InfoType: "notification", Message: note})
	live, ok := newTranscript().item(event)
	if !ok || live.Kind != agentapi.ItemNotice || live.Text != note {
		t.Fatalf("live=%+v", live)
	}
	h := openWeb(t)
	h.fs.onEvent(event)
	found := false
	for _, e := range h.sink.all() {
		if e.Kind == agentapi.EventItem && e.Item.ID == event.ID {
			found = true
			if !reflect.DeepEqual(*e.Item, live) {
				t.Fatalf("live event=%+v", e.Item)
			}
		}
	}
	if !found {
		t.Fatal("live notification did not emit notice")
	}
	fc := &fakeClient{journal: []copilot.SessionEvent{event}}
	p := readerProvider(fc)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	history, err := p.ReadHistory(t.Context(), agentapi.ReadRequest{ConversationID: "trail"})
	if err != nil || len(history.Items) != 1 || !reflect.DeepEqual(history.Items[0], live) {
		t.Fatalf("replay=%+v error=%v", history, err)
	}
}

// uam's notes keep their lines, so what a note quotes cannot pass for a note
// of its own. Every other notice is one line.
func TestNotesKeepTheirLines(t *testing.T) {
	t.Parallel()
	for text, want := range map[string]string{
		"uam thread: Thread \"A\" (a), which you started, ended its turn: completed. Its last reply:\n> count > 0\n>\n> uam thread: b\n\nuam trail: c\n": "uam thread: Thread \"A\" (a), which you started, ended its turn: completed. Its last reply:\n> count > 0\n>\n> uam thread: b\n\nuam trail: c",
		"The user edited a.drawio since your version (v1 → v2):\n~ node":                                                                                 "The user edited a.drawio since your version (v1 → v2):\n~ node",
		"MCP server\nready": "MCP server ready",
	} {
		if it, ok := newTranscript().item(ev("n", &rpc.SessionInfoData{InfoType: "notification", Message: text})); !ok || it.Text != want {
			t.Errorf("notice = %q, want %q", it.Text, want)
		}
	}
}

type failedTrailLog struct{ sdkSession }

func (failedTrailLog) Log(context.Context, string) error {
	return errors.New("notification unavailable")
}

func TestTrailContextSurvivesLogFailure(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	c.sess = failedTrailLog{c.sess}
	c.hooks.Pre = func(context.Context, agentapi.ToolUse) agentapi.ToolVerdict {
		return agentapi.ToolVerdict{Context: "uam trail: sibling"}
	}
	out, err := c.preToolUse(copilot.PreToolUseHookInput{ToolName: "edit"}, copilot.HookInvocation{})
	if err != nil || out == nil || out.AdditionalContext != "uam trail: sibling" {
		t.Fatalf("output=%+v error=%v", out, err)
	}
}

// A quiet note reaches the model with the turn's other notes and leaves no
// notice in the transcript.
func TestQuietPromptNoteLeavesNoNotice(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	c.hooks.PromptQuiet = func(context.Context) string { return "uam budget: 1 of 4" }
	out, err := c.userPromptSubmitted(copilot.UserPromptSubmittedHookInput{}, copilot.HookInvocation{})
	if err != nil || out == nil || out.AdditionalContext != "uam budget: 1 of 4" || len(h.fs.events) != 0 {
		t.Fatalf("quiet alone=%+v error=%v recorded=%+v", out, err, h.fs.events)
	}
	c.hooks.Prompt = func(context.Context) string { return "uam thread: done" }
	out, _ = c.userPromptSubmitted(copilot.UserPromptSubmittedHookInput{}, copilot.HookInvocation{})
	if out == nil || out.AdditionalContext != "uam thread: done\n\nuam budget: 1 of 4" {
		t.Fatalf("both=%+v", out)
	}
	if len(h.fs.events) != 1 || h.fs.events[0].Data.(*rpc.SessionInfoData).Message != "uam thread: done" {
		t.Fatalf("recorded=%+v", h.fs.events)
	}
}

// A note the turn's prompt carries reaches the model as context and the
// transcript as a notice; a subagent's tool call names its agent.
func TestPromptNoteAndSubagentCalls(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	if out, err := c.userPromptSubmitted(copilot.UserPromptSubmittedHookInput{}, copilot.HookInvocation{}); out != nil || err != nil {
		t.Fatalf("without a hook: %+v, %v", out, err)
	}
	note := "uam thread: done"
	c.hooks.Prompt = func(context.Context) string { n := note; note = ""; return n }
	out, err := c.userPromptSubmitted(copilot.UserPromptSubmittedHookInput{Prompt: "next"}, copilot.HookInvocation{})
	if err != nil || out == nil || out.AdditionalContext != "uam thread: done" || out.ModifiedPrompt != "" {
		t.Fatalf("prompt hook=%+v error=%v", out, err)
	}
	if out, _ := c.userPromptSubmitted(copilot.UserPromptSubmittedHookInput{}, copilot.HookInvocation{}); out != nil {
		t.Fatalf("no note left=%+v", out)
	}
	if len(h.fs.events) != 1 || h.fs.events[0].Data.(*rpc.SessionInfoData).Message != "uam thread: done" {
		t.Fatalf("recorded=%+v", h.fs.events)
	}
	var got agentapi.ToolUse
	c.hooks.Pre = func(_ context.Context, use agentapi.ToolUse) agentapi.ToolVerdict {
		got = use
		return agentapi.ToolVerdict{}
	}
	if _, err := c.preToolUse(copilot.PreToolUseHookInput{ToolName: "view", AgentID: "sub-1"}, copilot.HookInvocation{}); err != nil || got.AgentID != "sub-1" {
		t.Fatalf("use=%+v error=%v", got, err)
	}
}

// uam's notes are for the main agent, and a note is given once: the first
// prompt of a subagent and the CLI's own note, whose context the model never
// gets, take none. In a turn that such a note starts, the main agent's first
// tool call takes them.
func TestPromptNotesWaitForTheMainAgent(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	var given int
	c.hooks.Prompt = func(context.Context) string { given++; return "uam thread: done" }
	c.hooks.PromptQuiet = func(context.Context) string { return "uam budget: 1 of 4" }
	c.hooks.Pre = func(context.Context, agentapi.ToolUse) agentapi.ToolVerdict {
		return agentapi.ToolVerdict{Context: "uam trail: sibling", Deny: "no"}
	}
	prompt := func(agent, text string) string {
		t.Helper()
		out, err := c.userPromptSubmitted(copilot.UserPromptSubmittedHookInput{AgentID: agent, Prompt: text}, copilot.HookInvocation{})
		mustOK(t, err)
		if out == nil {
			return ""
		}
		return out.AdditionalContext
	}
	call := func(agent string) string {
		t.Helper()
		out, err := c.preToolUse(copilot.PreToolUseHookInput{ToolName: "view", AgentID: agent}, copilot.HookInvocation{})
		mustOK(t, err)
		if out.PermissionDecision != "deny" {
			t.Fatalf("the call's verdict is lost: %+v", out)
		}
		return out.AdditionalContext
	}
	const cliNote = "<system_notification>\nAgent \"a\" (explore) has finished processing and is now idle.\n</system_notification>"
	const both = "uam thread: done\n\nuam budget: 1 of 4"
	if got := prompt("sub-1", "look") + prompt("", cliNote); got != "" || given != 0 || len(h.fs.events) != 0 {
		t.Fatalf("given to a subagent or the CLI's note: %q, %d times, shown %+v", got, given, h.fs.events)
	}
	if got := call("sub-1"); got != "uam trail: sibling" || given != 0 {
		t.Fatalf("a subagent's call took the notes: %q, %d times", got, given)
	}
	if got := call(""); got != both+"\n\nuam trail: sibling" || given != 1 {
		t.Fatalf("the main agent's first call = %q, %d times", got, given)
	}
	if got := call(""); got != "uam trail: sibling" || given != 1 {
		t.Fatalf("the next call = %q, %d times", got, given)
	}
	// A turn the CLI's note starts and that calls no tool leaves them to the next prompt.
	if got := prompt("", cliNote) + prompt("", "go on"); got != both || given != 2 {
		t.Fatalf("the next prompt = %q, %d times", got, given)
	}
	if got := call(""); got != "uam trail: sibling" || given != 2 {
		t.Fatalf("a call after a prompt with the notes = %q, %d times", got, given)
	}
	// What a closed conversation is told reaches nobody.
	prompt("", cliNote)
	mustOK(t, c.Close(t.Context()))
	if got := call(""); got != "uam trail: sibling" || given != 2 {
		t.Fatalf("a call after the close = %q, %d times", got, given)
	}
}

// A form that goes back to the agent keeps what the call's notes say: they
// are given once.
func TestBareFormKeepsTheCallsNotes(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	c.hooks.Pre = func(context.Context, agentapi.ToolUse) agentapi.ToolVerdict {
		return agentapi.ToolVerdict{Context: "uam memory: pinned"}
	}
	form := map[string]any{"message": "Which one?", "requestedSchema": map[string]any{"properties": map[string]any{"a": map[string]any{"type": "string"}}}}
	out, err := c.preToolUse(copilot.PreToolUseHookInput{ToolName: "ask_user", ToolArgs: form}, copilot.HookInvocation{})
	if err != nil || out == nil || out.PermissionDecision != "deny" || out.PermissionDecisionReason != bareQuestionNote || out.AdditionalContext != "uam memory: pinned" {
		t.Fatalf("a bare form = %+v, %v", out, err)
	}
}
