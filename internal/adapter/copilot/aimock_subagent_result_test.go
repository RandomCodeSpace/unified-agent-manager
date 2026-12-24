package copilot

import (
	"context"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// startedNote is in the last message of the request after a subagent's start
// (checkToolUse): a fixture that matches the call does not match it, and
// the CLI asks again until the subagent ended.
const startedNote = "UAM started this subagent on "

// requestText is what the messages of a model request say.
func requestText(r aimockRequest) string {
	var b strings.Builder
	for _, m := range r.Body.Messages {
		text, _ := m["content"].(string)
		b.WriteString(text + "\n")
	}
	return b.String()
}

// The Copilot CLI tells the main agent that a background subagent ended and
// gives it the result in the same request: after its note it adds a
// read_agent call of its own with the answer, which costs no model call. A
// result over toolOutputCap comes as a saved file with its first part. So uam
// hands no result over itself. If this test fails, the CLI has stopped doing
// it, and each result costs the main agent one more model call.
func TestAimockSubagentResultComesWithItsNote(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	long := "RESULT-long\n" + strings.Repeat("a line of a long result\n", 500)
	task := func(name string) map[string]any {
		return toolCall("call_"+name, taskTool, map[string]any{"name": name, "description": "Find " + name, "prompt": "find " + name, "agent_type": "general-purpose"})
	}
	const note = "<system_notification>\nAgent \""
	mock := startAimock(t, []mockFixture{
		reply(note, "Noted."),
		reply(startedNote, "Both run."),
		reply("find short", "RESULT-short"),
		reply("find long", long),
		{"match": map[string]any{"userMessage": "delegate both"}, "response": map[string]any{"toolCalls": []map[string]any{task("short"), task("long")}}},
	})
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{})
	mustOK(t, th.conv.Send(ctx, agentapi.Prompt{Text: "delegate both"}))

	var main []aimockRequest
	for notes := 0; notes < 2; time.Sleep(50 * time.Millisecond) {
		if ctx.Err() != nil {
			t.Fatal("timed out waiting for a request with both notes")
		}
		main = nil
		for _, r := range mock.chats(t) {
			if all := requestText(r); !strings.Contains(all, subagentSystem) {
				main, notes = append(main, r), strings.Count(all, note)
			}
		}
	}
	for i, r := range main {
		all := requestText(r)
		for name, result := range map[string]string{"short": "RESULT-short", "long": "RESULT-long"} {
			if strings.Contains(all, `Agent "`+name+`"`) && !strings.Contains(all, result) {
				t.Errorf("main request %d has the note of %s and not its result:\n%s", i+1, name, all)
			}
		}
		if i == 0 {
			continue
		}
		// The start of the request stays, so the prompt cache does too.
		before := main[i-1].Body.Messages
		if len(r.Body.Messages) < len(before) || !reflect.DeepEqual(r.Body.Messages[:len(before)], before) {
			t.Errorf("main request %d changed the messages of the one before", i+1)
		}
	}
	all := requestText(main[len(main)-1])
	if strings.Contains(all, long) {
		t.Error("the long result is in the request whole")
	}
	_, saved, _ := strings.Cut(all, "Saved to: ")
	saved, _, _ = strings.Cut(saved, "\n")
	if text, _, err := agentapi.ReadSavedOutput(saved, maxDigestRead); err != nil || !strings.Contains(text, long) {
		t.Errorf("saved result %q = %d bytes, %v; want the whole result", saved, len(text), err)
	}
}

// Notes of uam wait while a subagent starts and ends. The CLI runs the prompt
// hook for the subagent's first prompt and for its own note too, and gives
// the context of the latter to nobody: the main agent must get each note, with
// its next tool call or prompt, once.
func TestAimockNotesReachTheMainAgent(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	const cliNote = "<system_notification>"
	// It ends after the first turn, so its note starts a turn of its own.
	found := reply("find it", "RESULT")
	found["latency"] = 1000
	mock := startAimock(t, []mockFixture{
		found,
		reply(startedNote, "It runs."),
		// Only a call that brings the second note gets this reply.
		reply("uam thread: note two", "Noted."),
		{"match": map[string]any{"userMessage": cliNote}, "response": map[string]any{"toolCalls": []map[string]any{toolCall("call_list", "list_agents", map[string]any{})}}},
		reply("go on", "Gone on."),
		{"match": map[string]any{"userMessage": "delegate it"}, "response": map[string]any{"toolCalls": []map[string]any{
			toolCall("call_task", taskTool, map[string]any{"name": "finder", "description": "Find it", "prompt": "find it", "agent_type": "general-purpose"})}}},
	})
	// The host's side: a note waits until a hook takes it. The second one comes
	// right after the first prompt took its own, before the subagent starts.
	var mu sync.Mutex
	waiting, next := "uam thread: note one", "uam thread: note two"
	th := openAimock(t, ctx, mock, agentapi.OpenRequest{Hooks: agentapi.ToolHooks{Prompt: func(context.Context) string {
		mu.Lock()
		defer mu.Unlock()
		note := waiting
		waiting, next = next, ""
		return note
	}}})
	th.send(t, ctx, "delegate it")
	// The turn in which the CLI hands the result over calls a tool.
	awaitEvent(t, ctx, th.sink, 0, "the reply after the subagent's end", func(e agentapi.Event) bool {
		return e.Kind == agentapi.EventItem && e.Item.Kind == agentapi.ItemAssistant && e.Item.Text == "Noted."
	})
	mu.Lock()
	waiting += "uam thread: note three"
	mu.Unlock()
	for th.conv.Send(ctx, agentapi.Prompt{Text: "go on"}) != nil {
		if ctx.Err() != nil {
			t.Fatal("timed out sending the last prompt")
		}
		time.Sleep(20 * time.Millisecond)
	}
	awaitEvent(t, ctx, th.sink, 0, "the last reply", func(e agentapi.Event) bool {
		return e.Kind == agentapi.EventItem && e.Item.Kind == agentapi.ItemAssistant && e.Item.Text == "Gone on."
	})
	chats := mock.chats(t)
	for i, r := range chats {
		all := requestText(r)
		if strings.Contains(all, subagentSystem) && strings.Contains(all, "uam thread: note") {
			t.Errorf("request %d gives the subagent a note for the main agent:\n%s", i+1, all)
		}
	}
	last := requestText(chats[len(chats)-1])
	for _, note := range []string{"note one", "note two", "note three"} {
		if n := strings.Count(last, "uam thread: "+note); n != 1 {
			t.Errorf("the main agent has %s %d times, want once:\n%s", note, n, last)
		}
		shown := 0
		for _, e := range th.sink.all() {
			if e.Kind == agentapi.EventItem && e.Item.Kind == agentapi.ItemNotice && strings.Contains(e.Item.Text, note) {
				shown++
			}
		}
		if shown != 1 {
			t.Errorf("the conversation shows %s %d times, want once", note, shown)
		}
	}
}
