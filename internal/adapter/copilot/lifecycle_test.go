package copilot

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// An event can arrive before the open knows the session's ID, and after the
// conversation ended. Neither leaves an entry in the journal cache, and
// reading the ID does not race with the open that sets it.
func TestWebEventsAroundAnOpenLeaveNoJournal(t *testing.T) {
	t.Parallel()
	var events sync.WaitGroup
	fc := &fakeClient{wrap: func(s *fakeSession) sdkSession {
		s.onEvent(ev("first", &rpc.SessionTitleChangedData{Title: "early"}))
		events.Go(func() {
			for i := range 50 {
				s.onEvent(ev(fmt.Sprint("early-", i), &rpc.SessionTitleChangedData{Title: "early"}))
			}
		})
		return s
	}}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", Events: &recSink{}})
	mustOK(t, err)
	events.Wait()
	mustOK(t, conv.Close(context.Background()))
	fc.sessions[0].onEvent(ev("late", &rpc.SessionTitleChangedData{Title: "late"}))
	p.journals.mu.Lock()
	defer p.journals.mu.Unlock()
	if len(p.journals.live) != 0 {
		t.Fatalf("live journals = %v", p.journals.live)
	}
}

// The watchdog and the account reads call the client while another goroutine
// stops it: the SDK clears its RPC surface then, so no call may read it there.
func TestSDKClientAdapterCallsDuringAStop(t *testing.T) {
	t.Parallel()
	a := startFakeSDK(t, startFakeRuntime(t))
	var calls sync.WaitGroup
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	stopped := make(chan struct{})
	for range 4 {
		calls.Go(func() {
			for i := 0; ; i++ {
				select {
				case <-stopped:
					return
				default:
				}
				if i%2 == 0 {
					_ = a.Ping(ctx)
				} else {
					_, _ = a.AuthStatus(ctx)
				}
			}
		})
	}
	time.Sleep(20 * time.Millisecond)
	a.ForceStop()
	close(stopped)
	calls.Wait()
	if err := a.Ping(context.Background()); err == nil {
		t.Fatal("a stopped client answered")
	}
}

// Autopilot withholds a turn's end until the CLI is idle or another mode is
// known. The change to another mode, and the idle after it, end the turn also
// when the mode cannot be read, so the next message is not refused for good.
func TestWebAutopilotTurnEndsWithoutAModeRead(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"mode changed", "idle"} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			h, runtime := runtimeHarness(t)
			startTurn(t, h)
			h.fs.onEvent(ev("idle-1", &rpc.AssistantIdleData{}))
			h.fs.onEvent(ev("sidle-1", &rpc.SessionIdleData{}))
			runtime.set("autopilot", nil, nil)
			h.conv.(*conversation).refreshExecution(context.Background())
			startTurn(t, h)
			runtime.set("autopilot", errors.New("the runtime is busy"), nil)
			h.fs.onEvent(ev("idle-2", &rpc.AssistantIdleData{}))
			if turn := lastTurn(h.sink); turn.State != agentapi.TurnWorking {
				t.Fatalf("autopilot's idle ended the turn: %+v", turn)
			}
			if how == "idle" {
				// As before the mode change was seen: only the idle is left.
				c := h.conv.(*conversation)
				c.mu.Lock()
				c.autopilotTurn = false
				c.mu.Unlock()
				mode := rpc.SessionModeInteractive
				h.fs.onEvent(ev("sidle-2", &rpc.SessionIdleData{Mode: &mode}))
			} else {
				h.fs.onEvent(ev("mode", &rpc.SessionModeChangedData{PreviousMode: rpc.SessionModeAutopilot, NewMode: rpc.SessionModeInteractive}))
			}
			if turn := lastTurn(h.sink); turn.State != agentapi.TurnCompleted {
				t.Fatalf("the turn goes on: %+v", turn)
			}
			mustOK(t, h.conv.Send(context.Background(), agentapi.Prompt{Text: "next"}))
		})
	}
}

// startAgent reports a subagent of the main agent, or of parent, as started.
func startAgent(h webHarness, id, parent string, background bool) {
	d := &rpc.SubagentStartedData{ToolCallID: "call-" + id, AgentName: "general-purpose"}
	if background {
		d.ExecutionMode = option("background")
	}
	if parent != "" {
		d.ParentID = &parent
	}
	h.fs.onEvent(agentEv("start-"+id, id, d))
}

// The abort of the main turn stops the main agent and the subagents it waits
// for: their requests expire, and the CLI is told that nobody answers. A
// background subagent goes on, and so does one it waits for: their requests
// stay the owner's to answer.
func TestWebAbortKeepsTheRequestsOfBackgroundSubagents(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	startTurn(t, h)
	startAgent(h, "waited", "", false)
	startAgent(h, "background", "", true)
	startAgent(h, "nested", "background", false)
	h.fs.onEvent(ev("p-main", shellRequest("main")))
	for _, id := range []string{"waited", "background", "nested"} {
		h.fs.onEvent(agentEv("p-"+id, id, shellRequest(id)))
	}
	h.fs.onEvent(ev("aborted", &rpc.AssistantIdleData{Aborted: option(true)}))
	if turn := lastTurn(h.sink); turn.State != agentapi.TurnCancelled {
		t.Fatalf("turn = %+v", turn)
	}
	for _, id := range []string{"main", "waited"} {
		if ix := h.sink.interaction(id); ix.State != agentapi.InteractionExpired {
			t.Fatalf("%s after the abort: %+v", id, ix)
		}
		waitFor(t, "the answer to "+id, func() bool { return h.fs.answer(id) != nil })
		if _, ok := h.fs.answer(id).(*rpc.PermissionDecisionUserNotAvailable); !ok {
			t.Fatalf("%s was answered %T", id, h.fs.answer(id))
		}
	}
	for _, id := range []string{"background", "nested"} {
		if ix := h.sink.interaction(id); ix.State != agentapi.InteractionPending || h.fs.answer(id) != nil {
			t.Fatalf("%s after the abort: %+v, answered %v", id, ix, h.fs.answer(id))
		}
		mustOK(t, h.conv.Respond(context.Background(), id, agentapi.Answer{Decision: "approve_once"}))
		if ix := h.sink.interaction(id); ix.State != agentapi.InteractionAnswered {
			t.Fatalf("%s after the owner's answer: %+v", id, ix)
		}
	}
	// A request the CLI keeps after its subagent stopped is answered too.
	h.fs.onEvent(agentEv("p-last", "background", shellRequest("last")))
	h.fs.onEvent(agentEv("stopped", "background", &rpc.SubagentCompletedData{ToolCallID: "call-background", Cancelled: option(true)}))
	waitFor(t, "the answer after the stop", func() bool { return h.fs.answer("last") != nil })
}

// A request that ends while an answer to it is on its way, and fails, does
// not stay as a card, and gets no second answer when the conversation closes.
func TestWebRequestThatEndedDuringAFailedAnswerIsGone(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		end  copilot.SessionEvent
		want agentapi.InteractionState
	}{
		"completed": {ev("completed", &rpc.PermissionCompletedData{RequestID: "p", Result: &rpc.PermissionApproved{}}), agentapi.InteractionAnswered},
		"aborted":   {ev("aborted", &rpc.AssistantIdleData{Aborted: option(true)}), agentapi.InteractionExpired},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			h := openWeb(t)
			startTurn(t, h)
			h.fs.onEvent(ev("request", shellRequest("p")))
			var answers []string
			h.fs.respondHook = func(_ context.Context, _ string, d rpc.PermissionDecision) (bool, error) {
				answers = append(answers, fmt.Sprintf("%T", d))
				if len(answers) == 1 {
					h.fs.onEvent(tc.end)
				}
				return false, errors.New("transport unavailable")
			}
			err := h.conv.Respond(context.Background(), "p", agentapi.Answer{Decision: "approve_once"})
			if err == nil {
				t.Fatal("the failed answer was reported as taken")
			}
			if ix := h.sink.interaction("p"); ix.State != tc.want {
				t.Fatalf("the card stays: %+v", ix)
			}
			c := h.conv.(*conversation)
			c.mu.Lock()
			left := len(c.pending)
			c.mu.Unlock()
			if left != 0 {
				t.Fatalf("%d requests are still pending, which keeps the stall guard off", left)
			}
			mustOK(t, h.conv.Close(context.Background()))
			if len(answers) != 1 {
				t.Fatalf("answers = %v", answers)
			}
		})
	}
}
