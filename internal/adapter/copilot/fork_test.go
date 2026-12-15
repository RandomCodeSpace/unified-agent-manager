package copilot

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

type forkClient struct {
	*fakeClient
	requests []rpc.SessionsForkRequest
	result   *rpc.SessionsForkResult
	err      error
}

func (f *forkClient) ForkSession(_ context.Context, req *rpc.SessionsForkRequest) (*rpc.SessionsForkResult, error) {
	f.requests = append(f.requests, *req)
	return f.result, f.err
}

func forkProvider(t *testing.T, f *forkClient) *webProvider {
	t.Helper()
	p := newWebProvider(func() (sdkClient, error) { return f, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	return p
}

func TestNativeForkBoundariesUseExactRecordedOwnerAndExcludeNextRoot(t *testing.T) {
	t.Parallel()
	auto := userMessage("auto", rpc.UserMessageDeliveryIdle, "continue")
	auto.IsAutopilotContinuation = copilot.Bool(true)
	f := &forkClient{fakeClient: &fakeClient{pageSize: 2, journal: []copilot.SessionEvent{
		ev("event-1", userMessage("message-1", rpc.UserMessageDeliveryIdle, "first")),
		agentEv("child-root", "child", userMessage("message-2", rpc.UserMessageDeliveryIdle, "child")),
		ev("steer-event", userMessage("steer", rpc.UserMessageDeliverySteering, "steer")),
		ev("auto-event", auto),
		ev("idle-1", &rpc.SessionIdleData{}),
		ev("event-2", userMessage("message-2", rpc.UserMessageDeliveryIdle, "middle")),
		ev("idle-2", &rpc.SessionIdleData{}),
		ev("event-3", userMessage("message-3", rpc.UserMessageDeliveryIdle, "last")),
		ev("idle-3", &rpc.SessionIdleData{}),
	}}, result: &rpc.SessionsForkResult{SessionID: "native-target"}}
	p := forkProvider(t, f)
	for _, tc := range []struct{ user, owner, next string }{
		{"message-1", "event-1", "event-2"},
		{"message-2", "event-2", "event-3"},
		{"message-3", "event-3", ""},
	} {
		req := agentapi.ForkBoundaryRequest{ConversationID: "native-source", UserItemID: tc.user}
		boundary, err := p.ReadForkBoundary(context.Background(), req)
		want := agentapi.ForkBoundary{UserEventID: tc.owner, ToEventID: tc.next, TailEventID: "idle-3"}
		if err != nil || boundary != want {
			t.Fatalf("%s boundary = %+v, %v; want %+v", tc.user, boundary, err, want)
		}
		id, err := p.Fork(context.Background(), agentapi.ForkRequest{ForkBoundaryRequest: req, Boundary: boundary})
		if err != nil || id != "native-target" {
			t.Fatalf("fork = %q, %v", id, err)
		}
		call := f.requests[len(f.requests)-1]
		if call.SessionID != "native-source" || (tc.next == "" && call.ToEventID != nil) || (tc.next != "" && (call.ToEventID == nil || *call.ToEventID != tc.next)) {
			t.Fatalf("RPC = %+v", call)
		}
	}
	if len(f.create) != 0 || len(f.resume) != 0 || len(f.deleted) != 0 {
		t.Fatal("fork opened, created or deleted a conversation")
	}
	for _, invalid := range []string{"event-1", "steer", "auto", "message", "missing"} {
		if _, err := p.ReadForkBoundary(context.Background(), agentapi.ForkBoundaryRequest{ConversationID: "native-source", UserItemID: invalid}); !errors.Is(err, agentapi.ErrItemNotFound) {
			t.Fatalf("invalid owner %q = %v", invalid, err)
		}
	}
}

func TestNativeForkRejectsChangedUnsettledAndAmbiguousBoundary(t *testing.T) {
	t.Parallel()
	f := &forkClient{fakeClient: &fakeClient{journal: []copilot.SessionEvent{
		ev("owner", userMessage("message", rpc.UserMessageDeliveryIdle, "prompt")),
		ev("idle", &rpc.SessionIdleData{}),
	}}, result: &rpc.SessionsForkResult{SessionID: "target"}}
	p := forkProvider(t, f)
	req := agentapi.ForkBoundaryRequest{ConversationID: "source", UserItemID: "message"}
	b, err := p.ReadForkBoundary(context.Background(), req)
	if err != nil {
		t.Fatal(err)
	}
	f.journal = append(f.journal, ev("later", userMessage("later", rpc.UserMessageDeliveryIdle, "later")))
	if _, err := p.Fork(context.Background(), agentapi.ForkRequest{ForkBoundaryRequest: req, Boundary: b}); err == nil || len(f.requests) != 0 {
		t.Fatalf("changed boundary = %v, RPCs %d", err, len(f.requests))
	}
	if _, err := p.ReadForkBoundary(context.Background(), agentapi.ForkBoundaryRequest{ConversationID: "source", UserItemID: "later"}); !errors.Is(err, agentapi.ErrBusy) {
		t.Fatalf("unsettled = %v", err)
	}
	f.journal = append(f.journal, ev("duplicate", userMessage("message", rpc.UserMessageDeliveryIdle, "same visible ID")), ev("last-idle", &rpc.SessionIdleData{}))
	if _, err := p.ReadForkBoundary(context.Background(), req); err == nil {
		t.Fatal("ambiguous visible owner accepted")
	}
}

func TestNativeForkRetriesOnlyTheReadAndPreservesUncertainRPC(t *testing.T) {
	t.Parallel()
	f := &forkClient{fakeClient: &fakeClient{pageSize: 1, expireRead: 2, journal: []copilot.SessionEvent{
		ev("owner", userMessage("message", rpc.UserMessageDeliveryIdle, "prompt")),
		ev("idle", &rpc.SessionIdleData{}),
	}}, err: context.DeadlineExceeded}
	p := forkProvider(t, f)
	req := agentapi.ForkBoundaryRequest{ConversationID: "source", UserItemID: "message"}
	b, err := p.ReadForkBoundary(context.Background(), req)
	if err != nil {
		t.Fatal(err)
	}
	before := append([]copilot.SessionEvent(nil), f.journal...)
	if _, err := p.Fork(context.Background(), agentapi.ForkRequest{ForkBoundaryRequest: req, Boundary: b}); !errors.Is(err, agentapi.ErrForkUncertain) || len(f.requests) != 1 {
		t.Fatalf("uncertain = %v, RPCs %d", err, len(f.requests))
	}
	if !reflect.DeepEqual(before, f.journal) {
		t.Fatal("source journal changed")
	}
}

// The CLI journal records no session.idle: a finished latest turn ends with
// the root assistant.turn_end of a step whose message requested no tools.
// Every prefix of the recorded journal (CLI 1.0.88) before that point is a
// turn still running, including the turn_end of a step that ran tools.
func TestNativeForkSettlesLatestTurnFromRecordedJournal(t *testing.T) {
	t.Parallel()
	journal := settledJournal(t)
	first, last := "1646b4db-ed12-43b2-939e-a64e751d79f6", "a99d019b-44fa-41e3-a780-147c973a5293"
	f := &forkClient{fakeClient: &fakeClient{journal: journal}, result: &rpc.SessionsForkResult{SessionID: "native-target"}}
	p := forkProvider(t, f)
	tail := journal[len(journal)-1].ID
	for _, tc := range []struct{ user, owner, next string }{{first, journal[2].ID, journal[19].ID}, {last, journal[19].ID, ""}} {
		req := agentapi.ForkBoundaryRequest{ConversationID: "native-source", UserItemID: tc.user}
		b, err := p.ReadForkBoundary(context.Background(), req)
		if want := (agentapi.ForkBoundary{UserEventID: tc.owner, ToEventID: tc.next, TailEventID: tail}); err != nil || b != want {
			t.Fatalf("%s boundary = %+v, %v; want %+v", tc.user, b, err, want)
		}
		if id, err := p.Fork(context.Background(), agentapi.ForkRequest{ForkBoundaryRequest: req, Boundary: b}); err != nil || id != "native-target" {
			t.Fatalf("fork = %q, %v", id, err)
		}
	}
	// Index 13 is the root turn_end after the tool-requesting message, 18 the
	// first turn's final turn_end, 19 the second prompt, 22 its turn_end.
	for n := 3; n <= len(journal); n++ {
		f.journal = journal[:n]
		user := first
		if n > 19 {
			user = last
		}
		_, err := p.ReadForkBoundary(context.Background(), agentapi.ForkBoundaryRequest{ConversationID: "native-source", UserItemID: user})
		if settled := n == 19 || n > 22; settled != (err == nil) || !settled && !errors.Is(err, agentapi.ErrBusy) {
			t.Fatalf("prefix %d (%s): %v, want settled %v", n, journal[n-1].Type(), err, settled)
		}
	}
}

// The recorded autopilot completion chain (an own Task's journal, structural
// fields only) ends at the receipt after the task_complete tool call; a step
// end may follow it. A rejected completion continues the run.
func TestNativeForkSettlesLatestTurnAtAcceptedTaskCompletion(t *testing.T) {
	t.Parallel()
	completed, cont, no := rpc.TaskCompletionOutcomeCompleted, rpc.TaskCompletionOutcomeContinue, false
	call := []rpc.AssistantMessageToolRequest{{Name: "task_complete", ToolCallID: "call"}}
	journal := func(receipt *rpc.SessionTaskCompleteData, end bool) []copilot.SessionEvent {
		evs := []copilot.SessionEvent{
			ev("owner", userMessage("message", rpc.UserMessageDeliveryIdle, "prompt")),
			ev("step", &rpc.AssistantTurnStartData{TurnID: "0"}),
			ev("reply", &rpc.AssistantMessageData{MessageID: "reply", ToolRequests: call}),
			ev("tool-start", &rpc.ToolExecutionStartData{ToolCallID: "call", ToolName: "task_complete"}),
			ev("tool-end", &rpc.ToolExecutionCompleteData{ToolCallID: "call", Success: true}),
			ev("receipt", receipt),
		}
		if end {
			evs = append(evs, ev("step-end", &rpc.AssistantTurnEndData{TurnID: "0"}))
		}
		return evs
	}
	req := agentapi.ForkBoundaryRequest{ConversationID: "source", UserItemID: "message"}
	for _, tc := range []struct {
		name    string
		journal []copilot.SessionEvent
		settled bool
	}{
		{"accepted", journal(&rpc.SessionTaskCompleteData{Outcome: &completed}, false), true},
		{"accepted step end", journal(&rpc.SessionTaskCompleteData{Outcome: &completed}, true), true},
		{"rejected", journal(&rpc.SessionTaskCompleteData{Outcome: &cont, Success: &no}, true), false},
		{"continued", append(journal(&rpc.SessionTaskCompleteData{Outcome: &completed}, true), ev("next-step", &rpc.AssistantTurnStartData{TurnID: "1"})), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := forkProvider(t, &forkClient{fakeClient: &fakeClient{journal: tc.journal}})
			_, err := p.ReadForkBoundary(context.Background(), req)
			if tc.settled != (err == nil) || !tc.settled && !errors.Is(err, agentapi.ErrBusy) {
				t.Fatalf("boundary = %v, want settled %v", err, tc.settled)
			}
		})
	}
}

func TestNativeForkAndRewindKeepStallRetryInOwnerTurn(t *testing.T) {
	t.Parallel()
	retry := userMessage("retry", rpc.UserMessageDeliveryIdle, stallPrompt)
	retry.Source = option(stallSource)
	f := &forkClient{fakeClient: &fakeClient{pageSize: 2, journal: []copilot.SessionEvent{
		ev("turn-1", userMessage("first", rpc.UserMessageDeliveryIdle, "one")),
		ev("stall", retry),
		ev("answer", &rpc.AssistantMessageData{MessageID: "answer", Content: "recovered"}),
		ev("end", &rpc.AssistantTurnEndData{}),
		ev("turn-2", userMessage("second", rpc.UserMessageDeliveryIdle, "two")),
	}}}
	p := forkProvider(t, f)
	req := agentapi.ForkBoundaryRequest{ConversationID: "source", UserItemID: "first"}
	b, suffix, turns, err := p.readBoundary(t.Context(), f, req)
	mustOK(t, err)
	if b.ToEventID != "turn-2" || turns != 2 || !reflect.DeepEqual(suffix, []string{"first", "second"}) {
		t.Fatalf("exclusive end %q, rewind removes %d prompts %v", b.ToEventID, turns, suffix)
	}
}

// The unflagged nudge of a /goal or /autopilot run reads as a note in the
// owner's turn (TestUnflaggedAutopilotNudgeIsANotice), so a branch from that
// turn keeps the whole run and rewind counts only the prompts it shows. A
// nudge that carries an attachment stays a prompt.
func TestNativeForkAndRewindKeepUnflaggedAutopilotNudgeInOwnerTurn(t *testing.T) {
	t.Parallel()
	nudge := func(id string, attachments ...copilot.Attachment) *rpc.UserMessageData {
		d := userMessage(id, rpc.UserMessageDeliveryIdle, "")
		d.Source, d.Attachments = option(autopilotSource), attachments
		return d
	}
	f := &forkClient{fakeClient: &fakeClient{pageSize: 2, journal: []copilot.SessionEvent{
		ev("turn-1", userMessage("first", rpc.UserMessageDeliveryIdle, "/goal one word")),
		ev("start-1", &rpc.AssistantTurnStartData{TurnID: "0"}),
		ev("reply-1", &rpc.AssistantMessageData{MessageID: "a1", Content: "working"}),
		ev("end-1", &rpc.AssistantTurnEndData{}),
		ev("nudge", nudge("continued")),
		ev("start-2", &rpc.AssistantTurnStartData{TurnID: "1"}),
		ev("reply-2", &rpc.AssistantMessageData{MessageID: "a2", Content: "goal"}),
		ev("end-2", &rpc.AssistantTurnEndData{}),
		ev("turn-2", userMessage("second", rpc.UserMessageDeliveryIdle, "two")),
		ev("attached", nudge("third", &rpc.AttachmentFile{Path: "/work/notes.md", DisplayName: "notes.md"})),
	}}}
	p := forkProvider(t, f)
	b, suffix, turns, err := p.readBoundary(t.Context(), f, agentapi.ForkBoundaryRequest{ConversationID: "source", UserItemID: "first"})
	mustOK(t, err)
	if b.ToEventID != "turn-2" || turns != 3 || !reflect.DeepEqual(suffix, []string{"first", "second", "third"}) {
		t.Fatalf("exclusive end %q, rewind removes %d prompts %v", b.ToEventID, turns, suffix)
	}
	b, _, _, err = p.readBoundary(t.Context(), f, agentapi.ForkBoundaryRequest{ConversationID: "source", UserItemID: "second"})
	mustOK(t, err)
	if b.ToEventID != "attached" {
		t.Fatalf("a nudge with an attachment ends the turn before it at %q", b.ToEventID)
	}
	if _, _, _, err := p.readBoundary(t.Context(), f, agentapi.ForkBoundaryRequest{ConversationID: "source", UserItemID: "continued"}); !errors.Is(err, agentapi.ErrItemNotFound) {
		t.Fatalf("the nudge as a branch point = %v", err)
	}
}

func TestNativeForkDrainsOversizedSnapshot(t *testing.T) {
	t.Parallel()
	f := &forkClient{fakeClient: &fakeClient{pageSize: 1}}
	for range webReadPages + 2 {
		f.journal = append(f.journal, ev("event", &rpc.SessionIdleData{}))
	}
	p := forkProvider(t, f)
	_, err := p.ReadForkBoundary(t.Context(), agentapi.ForkBoundaryRequest{ConversationID: "source", UserItemID: "first"})
	if err == nil || !strings.Contains(err.Error(), "too large") || len(f.reads) != len(f.journal) {
		t.Fatalf("read %d of %d pages, error = %v", len(f.reads), len(f.journal), err)
	}
}
