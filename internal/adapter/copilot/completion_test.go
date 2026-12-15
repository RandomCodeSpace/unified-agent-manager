package copilot

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"runtime"
	"slices"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"
)

func completeData(success *bool, outcome string, summary string) *rpc.SessionTaskCompleteData {
	d := &rpc.SessionTaskCompleteData{Success: success, Summary: copilot.String(summary)}
	if outcome != "" {
		v := rpc.TaskCompletionOutcome(outcome)
		d.Outcome = &v
	}
	return d
}

func completionEvent(id, parent string, data rpc.SessionEventData) copilot.SessionEvent {
	e := ev(id, data)
	if parent != "" {
		e.ParentID = copilot.String(parent)
	}
	return e
}

func TestCompletionDecisionsPreserveTypedNativeFacts(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name    string
		success *bool
		outcome string
		want    agentapi.CompletionDecision
	}{
		{"success", copilot.Bool(true), "", agentapi.CompletionAccepted},
		{"completed", nil, "completed", agentapi.CompletionAccepted},
		{"accepted", copilot.Bool(true), "completed", agentapi.CompletionAccepted},
		{"rejected", copilot.Bool(false), "", agentapi.CompletionRejected},
		{"continue", nil, "continue", agentapi.CompletionRejected},
		{"blocked", copilot.Bool(false), "blocked", agentapi.CompletionBlocked},
		{"contradictory completed", copilot.Bool(false), "completed", agentapi.CompletionUnknown},
		{"contradictory continue", copilot.Bool(true), "continue", agentapi.CompletionUnknown},
		{"contradictory blocked", copilot.Bool(true), "blocked", agentapi.CompletionUnknown},
		{"unknown", copilot.Bool(true), "future", agentapi.CompletionUnknown},
		{"legacy summary", nil, "", agentapi.CompletionUnknown},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tr := newTranscript()
			tr.items(ev("user-event", userMessage("user-message", rpc.UserMessageDeliveryIdle, "root")))
			d := completeData(tc.success, tc.outcome, "  Native summary\x1b[31m  ")
			d.Reason = copilot.String("label-safe reason")
			d.Blocker = &rpc.TaskBlocker{Kind: "permission", Reason: "denied", Resumable: true}
			// Exercise the SDK union decoder, rather than a parallel event shape.
			b, err := json.Marshal(completionEvent("receipt", "user-event", d))
			if err != nil {
				t.Fatal(err)
			}
			var native copilot.SessionEvent
			if err := json.Unmarshal(b, &native); err != nil {
				t.Fatal(err)
			}
			got := tr.items(native)
			accepted := tc.want == agentapi.CompletionAccepted
			if accepted {
				// No reply since the prompt: the summary is the reply.
				if len(got) != 2 || got[0].Kind != agentapi.ItemAssistant || got[0].ID != "completion-reply:receipt" || got[0].Text != "  Native summary" || got[0].Time != native.Timestamp {
					t.Fatalf("reply=%+v", got)
				}
				got = got[1:]
			}
			if len(got) != 1 || got[0].Kind != agentapi.ItemNotice || got[0].ID != "receipt" || got[0].Time != native.Timestamp {
				t.Fatalf("receipt=%+v", got)
			}
			c := got[0].Completion
			summary := "  Native summary" // a first line keeps its indentation
			if accepted {
				summary = "" // shown once, as the reply
			}
			if c == nil || c.Decision != tc.want || c.UserItemID != "user-message" || c.Summary != summary || c.Reason != "label-safe reason" || c.Blocker == nil || c.Blocker.Kind != "permission" || c.Blocker.Reason != "denied" || !c.Blocker.Resumable {
				t.Fatalf("completion=%+v", c)
			}
			if strings.Contains(got[0].Text, "Summary") {
				t.Fatalf("notice carries the summary: %s", got[0].Text)
			}
			for _, fact := range []string{"Reason: ` label-safe reason `", "Blocker kind: ` permission `", "Blocker reason: ` denied `", "Resumable: yes"} {
				if !strings.Contains(got[0].Text, fact) {
					t.Fatalf("notice hides %q: %s", fact, got[0].Text)
				}
			}
		})
	}
	if got := newTranscript().items(ev("legacy", &rpc.SessionTaskCompleteData{})); len(got) != 0 {
		t.Fatalf("empty legacy receipt added noise: %+v", got)
	}
}

func TestCompletionBoundsAndReplay(t *testing.T) {
	t.Parallel()
	main := userMessage("exact-message-id", rpc.UserMessageDeliveryIdle, "root")
	steer := userMessage("steer-id", rpc.UserMessageDeliverySteering, "steer")
	auto := userMessage("auto-id", rpc.UserMessageDeliveryIdle, "")
	auto.IsAutopilotContinuation = copilot.Bool(true)
	d := completeData(copilot.Bool(true), "completed", strings.Repeat("界", 500))
	d.Reason = copilot.String(strings.Repeat("r", 500))
	d.Blocker = &rpc.TaskBlocker{Kind: rpc.TaskBlockerKind(strings.Repeat("k", 100)), Reason: rpc.TaskBlockerReason(strings.Repeat("r", 100))}
	journal := []copilot.SessionEvent{ev("user-native", main), completionEvent("steer", "user-native", steer), completionEvent("auto", "steer", auto), agentEv("child-user", "child", userMessage("child-message", rpc.UserMessageDeliveryIdle, "child")), agentEv("child-complete", "child", d), completionEvent("main-complete", "auto", d)}
	var live []agentapi.Item
	tr := newTranscript()
	for _, e := range journal {
		live = append(live, tr.items(e)...)
	}
	if len(live) != 7 {
		t.Fatalf("completion notices missing: %+v", live)
	}
	if r := live[5]; r.Kind != agentapi.ItemAssistant || r.Text != strings.Repeat("界", 500) {
		t.Fatalf("main summary not the whole reply: %+v", r)
	}
	for _, idx := range []int{4, 6} {
		c := live[idx].Completion
		want, summary := "exact-message-id", "" // the main summary is the reply above
		if idx == 4 {
			want, summary = "child-message", strings.Repeat("界", 500)
		}
		if c == nil || c.UserItemID != want || c.Summary != summary || len(c.Reason) > 256 || len(c.Blocker.Kind) > 64 || len(c.Blocker.Reason) > 64 {
			t.Fatalf("bounded receipt=%+v", c)
		}
	}
	if got := history(journal).Items; !reflect.DeepEqual(got, live) {
		t.Fatalf("replay differs: %+v", got)
	}
	fc := &fakeClient{journal: journal, pageSize: 2}
	p := readerProvider(fc)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	h, err := p.ReadHistory(context.Background(), agentapi.ReadRequest{ConversationID: "s", Workdir: "/work"})
	if err != nil || !reflect.DeepEqual(h.Items, live) {
		t.Fatalf("cold history=%+v %v", h.Items, err)
	}
	w, err := p.ReadHistoryWindow(context.Background(), agentapi.WindowRequest{ReadRequest: agentapi.ReadRequest{ConversationID: "s", Workdir: "/work"}, ItemID: "main-complete", Before: 10, After: 10})
	if err != nil || len(w.Items) == 0 {
		t.Fatalf("window=%+v %v", w, err)
	}
	for _, it := range w.Items {
		if it.Completion != nil && len(it.Completion.Reason) > 256 {
			t.Fatal("whole window escaped metadata bound")
		}
	}
	tr = newTranscript()
	tr.items(ev("event-id", &rpc.UserMessageData{Content: "no message ID"}))
	if got := tr.items(completionEvent("done", "event-id", d))[1].Completion.UserItemID; got != "event-id" {
		t.Fatalf("event fallback=%q", got)
	}
	tr.items(ev("too-long", userMessage(strings.Repeat("u", 257), rpc.UserMessageDeliveryIdle, "root")))
	if got := tr.items(ev("unsafe", d)); len(got) != 1 || got[0].Completion.UserItemID != "" {
		t.Fatal("identity was truncated or retained")
	}
}

func TestCompletionBoundsReleaseOversizedBacking(t *testing.T) {
	for _, tc := range []struct {
		name, unit string
	}{
		{"visible text clipped", "x"},
		{"control sequences removed", "\x1b[31m"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			runtime.GC()
			var before, after runtime.MemStats
			runtime.ReadMemStats(&before)
			c := func() *agentapi.TaskCompletion {
				large := "fact" + strings.Repeat(tc.unit, 1<<20)
				d := completeData(copilot.Bool(true), "completed", large)
				d.Reason = copilot.String(large)
				d.Blocker = &rpc.TaskBlocker{Kind: rpc.TaskBlockerKind(large), Reason: rpc.TaskBlockerReason(large)}
				return newTranscript().completion(ev("receipt", d), d)
			}()
			runtime.GC()
			runtime.ReadMemStats(&after)
			for _, field := range []struct {
				text  string
				limit int
			}{{c.Summary, maxCompletionSummary + len(summaryCutMarker)}, {c.Reason, 256}, {c.Blocker.Kind, 64}, {c.Blocker.Reason, 64}} {
				if !strings.HasPrefix(field.text, "fact") || len(field.text) > field.limit || !utf8.ValidString(field.text) {
					t.Fatalf("bounded facts changed: length=%d limit=%d", len(field.text), field.limit)
				}
			}
			runtime.KeepAlive(c)
			retained := int64(after.HeapAlloc) - int64(before.HeapAlloc)
			t.Logf("completion retained heap delta: %d bytes", retained)
			if retained > 1<<20 {
				t.Fatalf("compact completion retained oversized backing: %d bytes", retained)
			}
		})
	}
}

func TestCompletionForegroundGeneration(t *testing.T) {
	t.Parallel()
	for _, scenario := range []string{"current", "child", "unresolved", "delayed", "duplicate", "rejected", "synchronous send", "between send and boundary", "continuation before boundary"} {
		t.Run(scenario, func(t *testing.T) {
			h := openWeb(t)
			c := h.conv.(*conversation)
			d := completeData(copilot.Bool(true), "completed", "Finished native work")
			user := completionEvent("user-event", "", userMessage("same-root", rpc.UserMessageDeliveryIdle, "root"))
			start := completionEvent("start-1", "user-event", &rpc.AssistantTurnStartData{TurnID: "0"})
			answer := completionEvent("answer-1", "start-1", &rpc.AssistantMessageData{MessageID: "answer", Content: "Done"})
			if scenario == "synchronous send" {
				h.fs.beforeReturn = func(string) {
					h.fs.onEvent(user)
					h.fs.onEvent(start)
					h.fs.onEvent(answer)
					h.fs.onEvent(completionEvent("receipt", "answer-1", d))
				}
				if err := h.conv.Send(context.Background(), agentapi.Prompt{Text: "root"}); err != nil {
					t.Fatal(err)
				}
			} else {
				for _, e := range []copilot.SessionEvent{user, start, answer} {
					h.fs.onEvent(e)
				}
				if scenario == "continuation before boundary" {
					continuation := userMessage("auto", rpc.UserMessageDeliveryIdle, "")
					continuation.IsAutopilotContinuation = copilot.Bool(true)
					h.fs.onEvent(completionEvent("continue", "answer-1", continuation))
				}
				if scenario == "between send and boundary" {
					h.fs.onEvent(completionEvent("idle-1", "answer-1", &rpc.SessionIdleData{}))
					h.fs.beforeReturn = func(string) { h.fs.onEvent(completionEvent("receipt", "answer-1", d)) }
					if err := h.conv.Send(context.Background(), agentapi.Prompt{Text: "next prompt"}); err != nil {
						t.Fatal(err)
					}
				}
				if scenario == "duplicate" {
					h.fs.onEvent(completionEvent("receipt", "answer-1", d))
				}
				if scenario == "delayed" || scenario == "duplicate" {
					// Autopilot's new model call reuses the same root user item and
					// the same provider TurnID. Timestamps also stay identical.
					h.fs.onEvent(completionEvent("start-2", "answer-1", &rpc.AssistantTurnStartData{TurnID: "0"}))
				}
				receipt := completionEvent("receipt", "answer-1", d)
				if scenario == "child" {
					receipt.AgentID = copilot.String("child")
				}
				if scenario == "unresolved" {
					receipt.ParentID = copilot.String("unseen")
				}
				if scenario == "rejected" {
					receipt.Data = completeData(copilot.Bool(false), "continue", "More work")
				}
				h.fs.onEvent(receipt)
			}
			h.fs.onEvent(completionEvent("idle", "receipt", &rpc.SessionIdleData{}))
			var turn *agentapi.Turn
			for _, e := range h.sink.all() {
				if e.Turn != nil {
					turn = e.Turn
				}
			}
			if turn == nil || turn.State != agentapi.TurnCompleted {
				t.Fatalf("turn=%+v", turn)
			}
			want := scenario == "current" || scenario == "synchronous send" || scenario == "rejected"
			if (turn.Completion != nil) != want {
				t.Fatalf("receipt crossed foreground boundary: %+v", turn.Completion)
			}
			if want && turn.Completion.UserItemID != "same-root" {
				t.Fatalf("anchor=%+v", turn.Completion)
			}
			if scenario == "rejected" && c.taskCompleted {
				t.Fatal("rejected modern receipt ended autopilot")
			}
		})
	}
}

func TestCompletionRejectedOrConflictingReceiptKeepsAutopilotRunning(t *testing.T) {
	t.Parallel()
	for _, d := range []*rpc.SessionTaskCompleteData{
		completeData(copilot.Bool(false), "continue", "More work"),
		completeData(copilot.Bool(false), "", "Not done"),
	} {
		if ended := autopilotEndsAfterReceipt(t, "start", d); ended {
			t.Fatalf("rejected receipt %+v ended autopilot", d)
		}
	}
}

// Any other main-agent receipt ends the autopilot run, whether or not it
// can be matched to the foreground turn: the real CLI's receipt may not
// resolve to the turn's user message.
func TestCompletionNonRejectedReceiptEndsAutopilotEvenUnmatched(t *testing.T) {
	t.Parallel()
	for _, parent := range []string{"start", "unseen"} {
		for _, d := range []*rpc.SessionTaskCompleteData{
			completeData(copilot.Bool(true), "completed", "Done"),
			completeData(copilot.Bool(true), "", "Done"),
			completeData(copilot.Bool(false), "blocked", "Needs intervention"),
			completeData(copilot.Bool(false), "completed", "Conflict"),
			completeData(copilot.Bool(true), "continue", "Conflict"),
			{Summary: copilot.String("legacy")},
		} {
			if ended := autopilotEndsAfterReceipt(t, parent, d); !ended {
				t.Fatalf("receipt %+v (parent %s) left autopilot running", d, parent)
			}
		}
	}
}

func autopilotEndsAfterReceipt(t *testing.T, parent string, d *rpc.SessionTaskCompleteData) bool {
	t.Helper()
	h, runtime := runtimeHarness(t)
	runtime.state.Mode = "autopilot"
	h.conv.(*conversation).refreshExecution(context.Background())
	h.fs.onEvent(ev("user", userMessage("root", rpc.UserMessageDeliveryIdle, "root")))
	h.fs.onEvent(completionEvent("start", "user", &rpc.AssistantTurnStartData{TurnID: "0"}))
	h.fs.onEvent(completionEvent("receipt", parent, d))
	mode := rpc.SessionModeAutopilot
	h.fs.onEvent(completionEvent("idle", "receipt", &rpc.SessionIdleData{Mode: &mode}))
	for _, e := range h.sink.all() {
		if e.Turn != nil && e.Turn.State != agentapi.TurnWorking {
			return true
		}
	}
	return false
}

func TestCompletionCreateAndResumeLiveReceiptsReplayWithoutDuplicates(t *testing.T) {
	t.Parallel()
	journal := []copilot.SessionEvent{
		ev("user", userMessage("native-message", rpc.UserMessageDeliveryIdle, "root")),
		completionEvent("start", "user", &rpc.AssistantTurnStartData{TurnID: "0"}),
		completionEvent("accepted-1", "start", completeData(copilot.Bool(true), "completed", "First")),
		completionEvent("accepted-2", "accepted-1", completeData(copilot.Bool(true), "completed", "Second")),
	}
	journal = append(journal, journal[2])
	for _, resumed := range []bool{false, true} {
		fc := &fakeClient{}
		p := readerProvider(fc)
		t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
		sink := &recSink{}
		req := agentapi.OpenRequest{SessionID: "s", Workdir: "/work", Events: sink}
		if resumed {
			req.ConversationID = "previous"
		}
		conv, err := p.Open(context.Background(), req)
		if err != nil {
			t.Fatal(err)
		}
		for _, e := range journal {
			fc.sessions[0].onEvent(e)
		}
		fc.sessions[0].events = journal
		got, err := conv.History(context.Background())
		if err != nil || len(got.Items) != 5 || got.Items[1].Text != "First" || got.Items[3].Text != "Second" || got.Items[2].Completion == nil || got.Items[4].Completion == nil || got.Items[2].Completion.Summary != "" || got.Items[4].Completion.Summary != "" {
			t.Fatalf("create/resume=%v history=%+v %v", resumed, got.Items, err)
		}
		var receipts []agentapi.Item
		for _, e := range sink.all() {
			if e.Item != nil && e.Item.Completion != nil {
				receipts = append(receipts, *e.Item)
			}
		}
		if len(receipts) != 3 || receipts[0].ID != "accepted-1" || receipts[1].ID != "accepted-2" || !reflect.DeepEqual(receipts[0], receipts[2]) {
			t.Fatalf("live order/identity=%+v", receipts)
		}
		fc.sessions[0].onEvent(completionEvent("idle", "accepted-2", &rpc.SessionIdleData{}))
		var ended *agentapi.Turn
		waitFor(t, "the resumed todo snapshot and ending turn", func() bool {
			for _, e := range sink.all() {
				if e.Turn != nil {
					ended = e.Turn
				}
			}
			return ended != nil && ended.State == agentapi.TurnCompleted
		})
		if ended == nil || ended.Completion == nil || ended.Completion.Summary != "Second" {
			t.Fatalf("duplicate replaced latest receipt: %+v", ended)
		}
	}
}

func TestCompletionDelayedReceiptPreservesItsOriginalUserAnchor(t *testing.T) {
	t.Parallel()
	tr := newTranscript()
	journal := []copilot.SessionEvent{
		ev("user-1", userMessage("message-1", rpc.UserMessageDeliveryIdle, "old root")),
		completionEvent("start-1", "user-1", &rpc.AssistantTurnStartData{TurnID: "0"}),
		completionEvent("answer-1", "start-1", &rpc.AssistantMessageData{MessageID: "a1", Content: "Old reply"}),
		completionEvent("user-2", "answer-1", userMessage("message-2", rpc.UserMessageDeliveryIdle, "new root")),
		completionEvent("start-2", "user-2", &rpc.AssistantTurnStartData{TurnID: "0"}),
		completionEvent("late", "answer-1", completeData(copilot.Bool(true), "completed", "Old summary")),
		completionEvent("current", "start-2", completeData(copilot.Bool(true), "completed", "Current summary")),
	}
	var items []agentapi.Item
	for _, e := range journal {
		items = append(items, tr.items(e)...)
	}
	// The late receipt's turn had its reply; only the current one becomes one.
	if len(items) != 6 || items[3].Completion.UserItemID != "message-1" || items[3].Text != "Completion accepted" || items[3].Completion.Summary != "Old summary" || items[4].Text != "Current summary" || items[5].Completion.UserItemID != "message-2" {
		t.Fatalf("anchors=%+v", items)
	}
}

func TestCompletionDelayedDistinctStartCannotBorrowNewUserAnchor(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	events := []copilot.SessionEvent{
		ev("u1", userMessage("message-1", rpc.UserMessageDeliveryIdle, "first")),
		completionEvent("start1", "u1", &rpc.AssistantTurnStartData{TurnID: "0"}),
		completionEvent("answer1", "start1", &rpc.AssistantMessageData{MessageID: "a1", Content: "First reply"}),
		completionEvent("u2", "answer1", userMessage("message-2", rpc.UserMessageDeliveryIdle, "second")),
		completionEvent("start2", "u2", &rpc.AssistantTurnStartData{TurnID: "0"}),
		completionEvent("start3", "answer1", &rpc.AssistantTurnStartData{TurnID: "0"}),
		completionEvent("receipt", "start3", completeData(copilot.Bool(true), "completed", "First summary")),
		completionEvent("idle", "receipt", &rpc.SessionIdleData{}),
	}
	for _, e := range events {
		h.fs.onEvent(e)
	}
	var ended *agentapi.Turn
	var receipt *agentapi.Item
	for _, e := range h.sink.all() {
		if e.Turn != nil {
			ended = e.Turn
		}
		if e.Item != nil && e.Item.ID == "receipt" {
			receipt = e.Item
		}
	}
	if receipt == nil || receipt.Completion.UserItemID != "message-1" {
		t.Fatalf("parent anchor was replaced: %+v", receipt)
	}
	if ended == nil || ended.State != agentapi.TurnCompleted || ended.Completion != nil {
		t.Fatalf("conflicting start authorized latest outcome: %+v", ended)
	}
}

func TestCompletionNoticeFactsAreLiteralAndBounded(t *testing.T) {
	t.Parallel()
	d := completeData(copilot.Bool(false), "blocked", "[summary](https://example.com) `code`")
	d.Reason = copilot.String("**reason**")
	d.Blocker = &rpc.TaskBlocker{Kind: "permission", Reason: "denied", Resumable: false}
	it := newTranscript().items(ev("receipt", d))[0]
	if strings.Contains(it.Text, "summary") || it.Completion.Summary != "[summary](https://example.com) `code`" || !strings.Contains(it.Text, "Reason: ` **reason** `") || !strings.Contains(it.Text, "Blocker kind: ` permission ` · Blocker reason: ` denied ` · Resumable: no") {
		t.Fatalf("literal facts=%q", it.Text)
	}
	d.Summary, d.Reason = copilot.String(strings.Repeat("`", 1000)), copilot.String(strings.Repeat("`", 1000))
	d.Blocker.Kind, d.Blocker.Reason = rpc.TaskBlockerKind(strings.Repeat("`", 1000)), rpc.TaskBlockerReason(strings.Repeat("`", 1000))
	if text := newTranscript().items(ev("max", d))[0].Text; len(text) > 3072 {
		t.Fatalf("notice bytes=%d", len(text))
	}
}

// The real CLI's chain, structurally as a live check recorded it from a
// journal (types, ids, parents; synthetic content). parentId names the
// chronologically preceding durable event. The live stream lacks some of
// these links (session.usage_record is an internal durable record; the live
// assistant.usage stands in for it) and carries ephemeral events the
// journal does not, so a live receipt must still reach the same user item.
func TestCompletionLiveStreamMatchesJournalReplay(t *testing.T) {
	t.Parallel()
	journalLines := []string{
		`{"id":"user","parentId":"session-hook-end","type":"user.message","data":{"content":"Reply with the marker","messageId":"user-item","delivery":"idle"}}`,
		`{"id":"notice","parentId":"user","type":"session.mode_notice_delivered","data":{"mode":"autopilot"}}`,
		`{"id":"system","parentId":"notice","type":"system.message","data":{"content":"system prompt","role":"system"}}`,
		`{"id":"prompt-hook","parentId":"system","type":"hook.start","data":{"hookInvocationId":"h1","hookType":"userPromptSubmitted"}}`,
		`{"id":"prompt-hook-end","parentId":"prompt-hook","type":"hook.end","data":{"hookInvocationId":"h1","hookType":"userPromptSubmitted","success":true}}`,
		`{"id":"start","parentId":"prompt-hook-end","type":"assistant.turn_start","data":{"turnId":"0"}}`,
		`{"id":"usage-record","parentId":"start","type":"session.usage_record","data":{"usage":{}}}`,
		`{"id":"answer","parentId":"usage-record","type":"assistant.message","data":{"messageId":"answer-item","content":"MARKER"}}`,
		`{"id":"tool","parentId":"answer","type":"tool.execution_start","data":{"toolCallId":"call","toolName":"task_complete"}}`,
		`{"id":"pre-hook","parentId":"tool","type":"hook.start","data":{"hookInvocationId":"h2","hookType":"preToolUse"}}`,
		`{"id":"pre-hook-end","parentId":"pre-hook","type":"hook.end","data":{"hookInvocationId":"h2","hookType":"preToolUse","success":true}}`,
		`{"id":"post-hook","parentId":"pre-hook-end","type":"hook.start","data":{"hookInvocationId":"h3","hookType":"postToolUse"}}`,
		`{"id":"post-hook-end","parentId":"post-hook","type":"hook.end","data":{"hookInvocationId":"h3","hookType":"postToolUse","success":true}}`,
		`{"id":"tool-done","parentId":"post-hook-end","type":"tool.execution_complete","data":{"toolCallId":"call","success":true}}`,
		`{"id":"receipt","parentId":"tool-done","type":"session.task_complete","data":{"success":true,"summary":"Echoed the marker"}}`,
	}
	journal := make([]copilot.SessionEvent, len(journalLines))
	for i, line := range journalLines {
		// Exercise the SDK union decoder: the unknown usage record arrives raw.
		if err := json.Unmarshal([]byte(line), &journal[i]); err != nil {
			t.Fatalf("%s: %v", line, err)
		}
	}
	fc := &fakeClient{journal: journal, pageSize: 4}
	p := readerProvider(fc)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	cold, err := p.ReadHistory(context.Background(), agentapi.ReadRequest{ConversationID: "s", Workdir: "/work"})
	if err != nil {
		t.Fatal(err)
	}
	var want *agentapi.Item
	for i := range cold.Items {
		if cold.Items[i].ID == "receipt" {
			want = &cold.Items[i]
		}
	}
	if want == nil || want.Completion == nil || want.Completion.UserItemID != "user-item" {
		t.Fatalf("cold receipt=%+v", want)
	}
	ephemeral := func(id, parent string, data rpc.SessionEventData) copilot.SessionEvent {
		e := completionEvent(id, parent, data)
		e.Ephemeral = copilot.Bool(true)
		return e
	}
	for _, tc := range []struct {
		name    string
		missing []string
		flood   int
	}{
		{"complete", nil, 0},
		{"usage record", []string{"usage-record"}, 0},
		{"mode notice", []string{"notice"}, 0},
		{"system message", []string{"system"}, 0},
		{"hooks", []string{"prompt-hook", "prompt-hook-end", "pre-hook", "pre-hook-end", "post-hook", "post-hook-end"}, 0},
		{"every candidate", []string{"notice", "system", "prompt-hook", "prompt-hook-end", "usage-record", "pre-hook", "pre-hook-end", "post-hook", "post-hook-end"}, 0},
		{"streamed deltas", nil, maxCompletionEvents + 8},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h, runtime := runtimeHarness(t)
			runtime.state.Mode = "autopilot"
			h.conv.(*conversation).refreshExecution(context.Background())
			for _, e := range journal {
				if slices.Contains(tc.missing, e.ID) {
					continue
				}
				if e.ID == "answer" {
					for i := range tc.flood {
						h.fs.onEvent(ephemeral(fmt.Sprintf("delta-%d", i), "start", &rpc.AssistantMessageDeltaData{MessageID: "answer-item", DeltaContent: "M"}))
					}
					h.fs.onEvent(ephemeral("usage", "start", &rpc.AssistantUsageData{Model: "model"}))
				}
				h.fs.onEvent(e)
			}
			mode := rpc.SessionModeAutopilot
			h.fs.onEvent(ephemeral("idle", "receipt", &rpc.SessionIdleData{Mode: &mode}))
			var got *agentapi.Item
			var ended *agentapi.Turn
			for _, e := range h.sink.all() {
				if e.Item != nil && e.Item.ID == "receipt" {
					got = e.Item
				}
				if e.Turn != nil && e.Turn.State != agentapi.TurnWorking {
					ended = e.Turn
				}
			}
			if got == nil || !reflect.DeepEqual(*got, *want) {
				t.Fatalf("live receipt=%+v\ncold receipt=%+v", got, want)
			}
			// The receipt's summary is the reply; the turn's facts keep it.
			turn := *want.Completion
			turn.Summary = "Echoed the marker"
			if ended == nil || ended.State != agentapi.TurnCompleted || ended.Completion == nil || !reflect.DeepEqual(*ended.Completion, turn) {
				t.Fatalf("turn=%+v", ended)
			}
		})
	}
}

// A receipt's summary is the turn's reply only when it is longer than every
// main-agent reply since the owner's prompt, as when the agent wrote only
// progress notes; then it keeps its lines for Markdown.
func TestCompletionSummaryIsTheReplyWhenItHoldsTheAnswer(t *testing.T) {
	t.Parallel()
	tr := newTranscript()
	accepted := func(id, parent, summary string) []agentapi.Item {
		return tr.items(completionEvent(id, parent, completeData(copilot.Bool(true), "completed", summary)))
	}
	tr.items(ev("u1", userMessage("m1", rpc.UserMessageDeliveryIdle, "first")))
	tr.items(completionEvent("a1", "u1", &rpc.AssistantMessageData{MessageID: "r1", Content: "The answer."}))
	if got := accepted("c1", "a1", "Done."); len(got) != 1 || got[0].Kind != agentapi.ItemNotice || got[0].Text != "Completion accepted" || got[0].Completion.Summary != "Done." {
		t.Fatalf("a turn with a reply = %+v", got)
	}
	tr.items(completionEvent("u2", "c1", userMessage("m2", rpc.UserMessageDeliveryIdle, "second")))
	tr.items(completionEvent("note", "u2", &rpc.AssistantMessageData{MessageID: "r2", Content: "Reading the data."}))
	sub := agentEv("sub", "child", &rpc.AssistantMessageData{MessageID: "r3", Content: strings.Repeat("a long child reply ", 20)})
	sub.ParentID = copilot.String("note")
	tr.items(sub)
	table := "Report:\n\n| Day | Units |\n|---|---|\n| 1 | 0.5 |"
	got := accepted("c2", "sub", "\x1b[31m"+table+"\n")
	if len(got) != 2 || got[0].Kind != agentapi.ItemAssistant || got[0].Text != table || got[1].Text != "Completion accepted" {
		t.Fatalf("a turn without a reply = %+v", got)
	}
	if again := accepted("c2", "sub", table); len(again) != 2 || !reflect.DeepEqual(again, got) {
		t.Fatalf("the receipt again = %+v", again)
	}
	if later := accepted("c3", "c2", "More."); len(later) != 1 {
		t.Fatalf("a second receipt in the turn = %+v", later)
	}
}

// The CLI's autopilot nudge has no content of its own: it reads as a note
// that autopilot continued, not as an empty message from the owner. One that
// carries text stays a message.
func TestEmptyAutopilotContinuationIsANotice(t *testing.T) {
	t.Parallel()
	tr := newTranscript()
	d := userMessage("m1", rpc.UserMessageDeliveryIdle, "")
	d.IsAutopilotContinuation = copilot.Bool(true)
	if got := tr.items(ev("auto", d)); len(got) != 1 || got[0].Kind != agentapi.ItemNotice || got[0].Text != "Autopilot continued." || got[0].Delivery != "" || got[0].ID != "m1" {
		t.Fatalf("empty continuation = %+v", got)
	}
	d = userMessage("m2", rpc.UserMessageDeliveryIdle, "keep going")
	d.IsAutopilotContinuation = copilot.Bool(true)
	if got := tr.items(ev("auto2", d)); len(got) != 1 || got[0].Kind != agentapi.ItemUser || got[0].Text != "keep going" || got[0].Delivery != agentapi.DeliveryAutopilot {
		t.Fatalf("continuation with text = %+v", got)
	}
}

// The CLI records the nudges of a /goal or /autopilot run with an objective
// without the continuation flag; its autopilot loop is still their source.
// An empty one reads as the same note. A message the owner sent in autopilot
// with only a file reference stays the owner's, and so does a nudge that
// carries an attachment.
func TestUnflaggedAutopilotNudgeIsANotice(t *testing.T) {
	t.Parallel()
	tr := newTranscript()
	autopilot := rpc.UserMessageAgentModeAutopilot
	nudge := func(id string, attachments ...copilot.Attachment) *rpc.UserMessageData {
		d := userMessage(id, rpc.UserMessageDeliveryIdle, "")
		d.Source, d.AgentMode, d.Attachments = copilot.String("autopilot"), &autopilot, attachments
		return d
	}
	// The owner's prompt stays the message the turn's Edit and rewind name.
	prompt := userMessage("m0", rpc.UserMessageDeliveryIdle, "/autopilot Reply with one word, then stop.")
	prompt.AgentMode = &autopilot
	if got := tr.items(ev("prompt", prompt)); len(got) != 1 || got[0].Kind != agentapi.ItemUser || got[0].ID != "m0" || got[0].Delivery != "" {
		t.Fatalf("owner's prompt = %+v", got)
	}
	if got := tr.items(ev("goal", nudge("m1"))); len(got) != 1 || got[0].Kind != agentapi.ItemNotice || got[0].Text != "Autopilot continued." || got[0].Delivery != "" || got[0].ID != "m1" {
		t.Fatalf("unflagged nudge = %+v", got)
	}
	file := &rpc.AttachmentFile{Path: "/work/notes.md", DisplayName: "notes.md"}
	owner := userMessage("m2", rpc.UserMessageDeliveryIdle, " ")
	owner.AgentMode, owner.Attachments = &autopilot, []copilot.Attachment{file}
	if got := tr.items(ev("owner", owner)); len(got) != 1 || got[0].Kind != agentapi.ItemUser || got[0].Text != "" || got[0].ID != "m2" {
		t.Fatalf("owner's file reference in autopilot = %+v", got)
	}
	if got := tr.items(ev("attached", nudge("m3", file))); len(got) != 1 || got[0].Kind != agentapi.ItemUser || got[0].ID != "m3" {
		t.Fatalf("nudge with an attachment = %+v", got)
	}
}

// A receipt after an unflagged nudge answers the owner's prompt, and the
// replies before the nudge still count against its summary.
func TestUnflaggedAutopilotNudgeKeepsTheOwnersReceipt(t *testing.T) {
	t.Parallel()
	nudge := userMessage("m1", rpc.UserMessageDeliveryIdle, "")
	nudge.Source = copilot.String(autopilotSource)
	tr := newTranscript()
	var got []agentapi.Item
	for _, e := range []copilot.SessionEvent{
		completionEvent("e0", "", userMessage("m0", rpc.UserMessageDeliveryIdle, "/goal Reply with one word.")),
		completionEvent("r1", "e0", &rpc.AssistantMessageData{MessageID: "a1", Content: "A reply longer than the summary."}),
		completionEvent("e1", "r1", nudge),
		completionEvent("done", "e1", completeData(copilot.Bool(true), "completed", "Short.")),
	} {
		got = append(got, tr.items(e)...)
	}
	if len(got) != 4 || got[2].Kind != agentapi.ItemNotice {
		t.Fatalf("items = %+v", got)
	}
	if c := got[3].Completion; c == nil || c.UserItemID != "m0" || c.Summary != "Short." {
		t.Fatalf("receipt = %+v", got[3])
	}
}

// A receipt's summary under a longer reply stays whole and keeps its lines
// in the receipt's facts; the notice names the decision alone.
func TestCompletionSummaryIsWholeWithItsLines(t *testing.T) {
	t.Parallel()
	tr := newTranscript()
	tr.items(ev("u1", userMessage("m1", rpc.UserMessageDeliveryIdle, "first")))
	summary := "## Done\n\n> [!WARNING]\n> A draft.\n\n" + strings.Repeat("- one more line of the summary\n", 40) + "The end."
	tr.items(completionEvent("a1", "u1", &rpc.AssistantMessageData{MessageID: "r1", Content: summary + " And the reply says more."}))
	got := tr.items(completionEvent("c1", "a1", completeData(copilot.Bool(true), "completed", "\x1b[31m"+summary+"\r\n")))
	if len(got) != 1 || got[0].Kind != agentapi.ItemNotice || got[0].Text != "Completion accepted" || got[0].Completion == nil || got[0].Completion.Summary != summary {
		t.Fatalf("receipt = %+v", got)
	}
}

// A summary is bounded once, here: a huge one ends at a whole rune with the
// cut marked, as the receipt's fact and as the reply it becomes. Its first
// line keeps the indentation Markdown reads as a code block.
func TestCompletionSummaryIsBoundedAndKeepsItsIndentation(t *testing.T) {
	t.Parallel()
	tr := newTranscript()
	tr.items(ev("u1", userMessage("m1", rpc.UserMessageDeliveryIdle, "first")))
	got := tr.items(completionEvent("c1", "u1", completeData(copilot.Bool(true), "completed", strings.Repeat("界", 4<<20/3))))
	if len(got) != 2 || got[0].Kind != agentapi.ItemAssistant || got[1].Completion.Summary != "" {
		t.Fatalf("huge summary = %d items", len(got))
	}
	if s := got[0].Text; len(s) > maxCompletionSummary+len(summaryCutMarker) || len(s) < maxCompletionSummary || !strings.HasSuffix(s, summaryCutMarker) || !utf8.ValidString(s) {
		t.Fatalf("cut reply: %d bytes, tail %q", len(s), s[max(0, len(s)-32):])
	}
	d := completeData(copilot.Bool(false), "continue", " \n\n    go test ./...\n\nRan the tests.  \n\n")
	if c := tr.completion(ev("c2", d), d); c.Summary != "    go test ./...\n\nRan the tests." {
		t.Fatalf("indented summary = %q", c.Summary)
	}
	d = completeData(copilot.Bool(false), "continue", " \n\t\n")
	if c := tr.completion(ev("c3", d), d); c.Summary != "" {
		t.Fatalf("blank summary = %q", c.Summary)
	}
}

// Whether an accepted summary becomes the turn's reply is judged on its
// whole length: the cut and its marker do not change the answer.
func TestCompletionReplyIsJudgedOnTheWholeSummary(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		reply, summary int
		promoted       bool
	}{
		"longer summary past the cut":          {70 << 10, 80 << 10, true},
		"shorter summary the marker lengthens": {maxCompletionSummary + 10, maxCompletionSummary + 1, false},
	} {
		t.Run(name, func(t *testing.T) {
			tr := newTranscript()
			tr.items(ev("u1", userMessage("m1", rpc.UserMessageDeliveryIdle, "first")))
			tr.items(ev("a1", &rpc.AssistantMessageData{MessageID: "a1", Content: strings.Repeat("r", tc.reply)}))
			got := tr.items(completionEvent("c1", "u1", completeData(copilot.Bool(true), "completed", strings.Repeat("s", tc.summary))))
			if promoted := len(got) == 2 && got[0].Kind == agentapi.ItemAssistant; promoted != tc.promoted {
				t.Fatalf("promoted = %v (%d items), want %v", promoted, len(got), tc.promoted)
			}
		})
	}
}
