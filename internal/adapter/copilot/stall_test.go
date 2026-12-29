package copilot

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"testing/synctest"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// shortStall makes the stall bound test-sized.
func shortStall(t *testing.T) {
	t.Helper()
	shortStop(t)
	after := webStallAfter
	webStallAfter = 60 * time.Millisecond
	t.Cleanup(func() { webStallAfter = after })
}

// The browser regression pack's hook takes a positive Go duration; anything else keeps the bound.
func TestStallAfterTakesOnlyAPositiveDuration(t *testing.T) {
	t.Parallel()
	def := 3 * time.Minute
	for v, want := range map[string]time.Duration{
		"20s": 20 * time.Second, "1m30s": 90 * time.Second,
		"": def, "20": def, "0s": def, "-5s": def, "soon": def,
	} {
		if got := stallAfter(v, def); got != want {
			t.Errorf("stallAfter(%q) = %v, want %v", v, got, want)
		}
	}
}

func (s *fakeSession) abortCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.aborts
}

func (s *fakeSession) sentMessages() []copilot.MessageOptions {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]copilot.MessageOptions(nil), s.msgs...)
}

func (s *fakeSession) subagentCancels() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.subCancels...)
}

// subagentWaiting starts a turn whose main agent runs a subagent's task call
// and leaves the subagent waiting on a model request.
func subagentWaiting(t *testing.T, h webHarness) {
	t.Helper()
	startTurn(t, h)
	h.fs.onEvent(ev("ts-1", &rpc.AssistantTurnStartData{TurnID: "0"}))
	h.fs.onEvent(ev("msg-1", &rpc.AssistantMessageData{Content: "delegating", MessageID: "m-1"}))
	h.fs.onEvent(ev("task-1", &rpc.ToolExecutionStartData{ToolCallID: "task-call", ToolName: "task"}))
	h.fs.onEvent(agentEv("sub-start", "agent-1", &rpc.SubagentStartedData{ToolCallID: "task-call"}))
	h.fs.onEvent(agentEv("sub-ts-1", "agent-1", &rpc.AssistantTurnStartData{TurnID: "0"}))
}

func turnStates(sink *recSink) []agentapi.TurnState {
	var states []agentapi.TurnState
	for _, e := range sink.all() {
		if e.Kind == agentapi.EventTurn && (len(states) == 0 || states[len(states)-1] != e.Turn.State) {
			states = append(states, e.Turn.State)
		}
	}
	return states
}

// abortedIdle is what the CLI sends when a request is aborted.
func abortedIdle(h webHarness, n int) {
	h.fs.onEvent(ev(fmt.Sprintf("aidle-%d", n), &rpc.AssistantIdleData{Aborted: option(true)}))
	h.fs.onEvent(ev(fmt.Sprintf("sidle-%d", n), &rpc.SessionIdleData{Aborted: option(true)}))
}

// continuation is the CLI's record of uam's continuation message.
func continuation(h webHarness, id string) {
	h.fs.onEvent(ev("ev-"+id, &rpc.UserMessageData{Content: fmt.Sprintf(stallRetriedNote, seconds(webStallAfter)), Source: option(stallSource), MessageID: option(id), Delivery: option(rpc.UserMessageDeliveryIdle)}))
}

// A model request that hears nothing (a pooled connection the network
// dropped) is aborted and the turn continued: one turn, no stop, a note in
// place of the continuation message, and the turn's own message unchanged.
func TestWebStalledModelRequestIsRetriedInTheSameTurn(t *testing.T) {
	shortStall(t)
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		startTurn(t, h)
		h.fs.onEvent(ev("user-1", &rpc.UserMessageData{Content: "work", MessageID: option("owner-1")}))
		h.fs.onEvent(ev("ts-1", &rpc.AssistantTurnStartData{TurnID: "0"}))
		waitFor(t, "the abort of the stalled request", func() bool { return h.fs.abortCount() == 1 })
		abortedIdle(h, 1)
		waitFor(t, "the continuation", func() bool { return len(h.fs.sentMessages()) == 2 })
		sent := h.fs.sentMessages()[1]
		if sent.Source != stallSource || sent.Prompt != stallPrompt || sent.DisplayPrompt == "" {
			t.Fatalf("continuation = %+v", sent)
		}
		continuation(h, "retry-1")
		conv := h.conv.(*conversation)
		conv.mu.Lock()
		user := conv.turnChangeUser
		conv.mu.Unlock()
		if user != "owner-1" {
			t.Fatalf("the turn's message became %q", user)
		}
		h.fs.onEvent(ev("ts-2", &rpc.AssistantTurnStartData{TurnID: "1"}))
		h.fs.onEvent(ev("info-1", &rpc.SessionInfoData{InfoType: "transport_reconnect"}))
		h.fs.onEvent(ev("msg-1", &rpc.AssistantMessageData{Content: "done", MessageID: "m-1"}))
		h.fs.onEvent(ev("idle-2", &rpc.AssistantIdleData{}))
		if got := turnStates(h.sink); len(got) != 2 || got[0] != agentapi.TurnWorking || got[1] != agentapi.TurnCompleted {
			t.Fatalf("turn states = %v", got)
		}
		// The turn reports its stall and the reconnect the CLI confirmed.
		if turn := lastTurn(h.sink); !turn.Stalled || turn.StallGaveUp || turn.Reconnects != 1 {
			t.Fatalf("turn = %+v", turn)
		}
		var note *agentapi.Item
		for _, e := range h.sink.all() {
			if e.Kind == agentapi.EventItem && e.Item.ID == "retry-1" {
				note = e.Item
			}
		}
		if note == nil || note.Kind != agentapi.ItemNotice || note.Text != fmt.Sprintf(stallRetriedNote, seconds(webStallAfter)) {
			t.Fatalf("continuation item = %+v", note)
		}
		if h.fs.abortCount() != 1 {
			t.Fatalf("aborts = %d", h.fs.abortCount())
		}
	})
}

// A running tool is not a stall.
func TestWebStallWatchLeavesRunningToolsAlone(t *testing.T) {
	shortStall(t)
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		startTurn(t, h)
		h.fs.onEvent(ev("ts-1", &rpc.AssistantTurnStartData{TurnID: "0"}))
		h.fs.onEvent(ev("tool-1", &rpc.ToolExecutionStartData{ToolCallID: "call-1", ToolName: "bash"}))
		time.Sleep(5 * webStallAfter)
		if n := h.fs.abortCount(); n != 0 {
			t.Fatalf("a running tool was aborted %d times", n)
		}
		// A model message ends the wait: a turn that is not waiting on the
		// model is never aborted, whatever its silence.
		h.fs.onEvent(ev("done-1", &rpc.ToolExecutionCompleteData{ToolCallID: "call-1", Success: true}))
		h.fs.onEvent(ev("msg-1", &rpc.AssistantMessageData{Content: "thinking out loud", MessageID: "m-1"}))
		time.Sleep(5 * webStallAfter)
		if n := h.fs.abortCount(); n != 0 {
			t.Fatalf("a turn not waiting on the model was aborted %d times", n)
		}
	})
}

// A model that writes a big file can send nothing until the file's whole text
// is complete. The reply has begun by then, so the silence is no lost
// connection: the request keeps the long bound, and gets it, too, when its
// first event was a thought or a text.
func TestWebSilenceAfterTheReplyBeganIsNoStall(t *testing.T) {
	shortStall(t)
	for name, begun := range map[string]rpc.SessionEventData{
		"bytes":     &rpc.AssistantStreamingDeltaData{TotalResponseSizeBytes: 6},
		"text":      &rpc.AssistantMessageDeltaData{MessageID: "m-1", DeltaContent: "Writing it."},
		"thought":   &rpc.AssistantReasoningDeltaData{ReasoningID: "r-1", DeltaContent: "A file."},
		"tool call": &rpc.AssistantToolCallDeltaData{ToolCallID: "call-1", ToolName: option("create")},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				h := openWeb(t)
				startTurn(t, h)
				h.fs.onEvent(ev("ts-1", &rpc.AssistantTurnStartData{TurnID: "0"}))
				h.fs.onEvent(ev("begun-1", begun))
				time.Sleep(longStallAfter() - webStallAfter)
				if n := h.fs.abortCount(); n != 0 {
					t.Fatalf("a request whose reply had begun was aborted %d times", n)
				}
				waitFor(t, "the abort at the long bound", func() bool { return h.fs.abortCount() == 1 })
			})
		})
	}
}

// The CLI asks again after a failed request in the same step. The new request
// has no reply yet, so it is watched at the short bound again.
func TestWebARequestSentAgainIsWatchedAfresh(t *testing.T) {
	shortStall(t)
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		startTurn(t, h)
		h.fs.onEvent(ev("ts-1", &rpc.AssistantTurnStartData{TurnID: "0"}))
		h.fs.onEvent(ev("begun-1", &rpc.AssistantStreamingDeltaData{TotalResponseSizeBytes: 6}))
		// Another call of the same step, as Fusion makes them, is no new request.
		h.fs.onEvent(ev("call-2", &rpc.ModelCallStartData{TurnID: "0"}))
		time.Sleep(2 * webStallAfter)
		if n := h.fs.abortCount(); n != 0 {
			t.Fatalf("a second call beside the answer cut it %d times", n)
		}
		h.fs.onEvent(ev("retry-1", &rpc.AssistantTurnRetryData{TurnID: "0"}))
		time.Sleep(2 * webStallAfter)
		synctest.Wait()
		if n := h.fs.abortCount(); n != 1 {
			t.Fatalf("aborts = %d, want the request with no reply aborted at the short bound", n)
		}
	})
}

// The check a request with the long bound waits for does not hold back the
// check of a later request with the short one.
func TestWebALongWaitDoesNotDelayTheNextCheck(t *testing.T) {
	shortStall(t)
	for name, longWait := range map[string]func(*testing.T, webHarness){
		"a subagent": subagentWaiting,
		"a reply that began": func(t *testing.T, h webHarness) {
			startTurn(t, h)
			h.fs.onEvent(ev("ts-1", &rpc.AssistantTurnStartData{TurnID: "0"}))
			h.fs.onEvent(ev("begun-1", &rpc.AssistantStreamingDeltaData{TotalResponseSizeBytes: 6}))
		},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				h := openWeb(t)
				longWait(t, h)
				// Past the first check, which sees only the long wait.
				time.Sleep(webStallAfter * 3 / 2)
				h.fs.onEvent(ev("ts-next", &rpc.AssistantTurnStartData{TurnID: "1"}))
				time.Sleep(webStallAfter + webStallAfter/10)
				synctest.Wait()
				if n := h.fs.abortCount(); n != 1 {
					t.Fatalf("aborts = %d, want the later request aborted at its own bound", n)
				}
			})
		})
	}
}

// An abort that failed is no retry: the watch aborts again at the short bound.
func TestWebAFailedAbortIsTriedAgainAtTheShortBound(t *testing.T) {
	shortStall(t)
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		h.fs.mu.Lock()
		h.fs.abortErr = errors.New("the CLI is busy")
		h.fs.mu.Unlock()
		startTurn(t, h)
		h.fs.onEvent(ev("ts-1", &rpc.AssistantTurnStartData{TurnID: "0"}))
		waitFor(t, "the abort that fails", func() bool { return h.fs.abortCount() == 1 })
		h.fs.mu.Lock()
		h.fs.abortErr = nil
		h.fs.mu.Unlock()
		time.Sleep(webStallAfter + webStallAfter/10)
		synctest.Wait()
		if n := h.fs.abortCount(); n != 2 {
			t.Fatalf("aborts = %d, want a second one at the short bound", n)
		}
		abortedIdle(h, 1)
		waitFor(t, "the continuation", func() bool { return len(h.fs.sentMessages()) == 2 })
	})
}

// The abort of the main agent's request leaves a silent subagent watched, also
// when nothing more comes from the main agent.
func TestWebAMainStallKeepsTheSubagentWatched(t *testing.T) {
	shortStall(t)
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		subagentWaiting(t, h)
		h.fs.onEvent(ev("ts-2", &rpc.AssistantTurnStartData{TurnID: "1"}))
		waitFor(t, "the main request's abort", func() bool { return h.fs.abortCount() == 1 })
		time.Sleep(longStallAfter())
		synctest.Wait()
		if got := h.fs.subagentCancels(); len(got) != 1 {
			t.Fatalf("subagent cancels = %v, want the silent one", got)
		}
	})
}

// A request that stalls again after the retry ends the turn as stopped,
// with a note saying so.
func TestWebSecondStallEndsTheTurn(t *testing.T) {
	shortStall(t)
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		startTurn(t, h)
		h.fs.onEvent(ev("ts-1", &rpc.AssistantTurnStartData{TurnID: "0"}))
		waitFor(t, "the first abort", func() bool { return h.fs.abortCount() == 1 })
		abortedIdle(h, 1)
		waitFor(t, "the continuation", func() bool { return len(h.fs.sentMessages()) == 2 })
		continuation(h, "retry-1")
		h.fs.onEvent(ev("ts-2", &rpc.AssistantTurnStartData{TurnID: "1"}))
		// The retry is on a new connection, so its silence is more likely a
		// model that writes: it gets the long bound.
		time.Sleep(longStallAfter() - webStallAfter)
		if n := h.fs.abortCount(); n != 1 {
			t.Fatalf("aborts = %d, want the retry left to the long bound", n)
		}
		waitFor(t, "the second abort", func() bool { return h.fs.abortCount() == 2 })
		abortedIdle(h, 2)
		turn := lastTurn(h.sink)
		if turn.State != agentapi.TurnCancelled || turn.Error != fmt.Sprintf(stallGaveUpNote, seconds(longStallAfter())) {
			t.Fatalf("turn = %+v", turn)
		}
		if n := len(h.fs.sentMessages()); n != 2 {
			t.Fatalf("messages sent = %d", n)
		}
		// The next turn gets a retry of its own.
		startTurn(t, h)
		h.fs.onEvent(ev("ts-3", &rpc.AssistantTurnStartData{TurnID: "2"}))
		waitFor(t, "the next turn's abort", func() bool { return h.fs.abortCount() == 3 })
		abortedIdle(h, 3)
		waitFor(t, "the next turn's continuation", func() bool { return len(h.fs.sentMessages()) == 4 })
	})
}

// A Stop while uam aborts a stalled request ends the turn: no continuation.
func TestWebStopDuringAStallRetryEndsTheTurn(t *testing.T) {
	shortStall(t)
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		startTurn(t, h)
		h.fs.onEvent(ev("ts-1", &rpc.AssistantTurnStartData{TurnID: "0"}))
		waitFor(t, "the abort of the stalled request", func() bool { return h.fs.abortCount() == 1 })
		if err := h.conv.Cancel(context.Background()); err != nil {
			t.Fatal(err)
		}
		abortedIdle(h, 1)
		if turn := lastTurn(h.sink); turn.State != agentapi.TurnCancelled {
			t.Fatalf("turn = %+v", turn)
		}
		time.Sleep(3 * webStallAfter)
		if n := len(h.fs.sentMessages()); n != 1 {
			t.Fatalf("messages sent = %d, want no continuation", n)
		}
	})
}

// slowPingClient answers the ping a moment after the abort's idle.
type slowPingClient struct {
	*fakeClient
	ping, release chan struct{}
}

func (c *slowPingClient) Ping(ctx context.Context) error {
	close(c.ping)
	select {
	case <-c.release:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// The CLI confirms the abort after the grace period, during Stop's ping.
// The owner's Stop still rules out the automatic continuation.
func TestWebStopDuringAStallRetryWithALateIdle(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		fc := &slowPingClient{&fakeClient{}, make(chan struct{}), make(chan struct{})}
		p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
		t.Cleanup(func() { mustOK(t, p.Shutdown(context.Background())) })
		sink := &recSink{}
		conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", Events: sink})
		mustOK(t, err)
		h := webHarness{p: p, fc: fc.fakeClient, fs: fc.sessions[0], conv: conv, sink: sink}
		startTurn(t, h)
		h.fs.onEvent(ev("start", &rpc.AssistantTurnStartData{TurnID: "0"}))
		sleep(webStallAfter)
		if n := h.fs.abortCount(); n != 1 {
			t.Fatalf("stall aborts = %d", n)
		}
		mustOK(t, h.conv.Cancel(context.Background()))
		<-fc.ping
		abortedIdle(h, 1)
		synctest.Wait()
		close(fc.release)
		synctest.Wait()
		if n := len(h.fs.sentMessages()); n != 1 {
			t.Fatalf("messages sent = %d, want only the owner's prompt", n)
		}
		if turn := lastTurn(sink); turn.State != agentapi.TurnCancelled || h.fs.isDisconnected() {
			t.Fatalf("turn after the ping = %+v, detached = %t", turn, h.fs.isDisconnected())
		}
	})
}

// Stop can take the lock after the idle scheduled the continuation, before
// the goroutine that sends it gets the lock. The idle of that Stop can come
// first too, and then the turn is over already.
func TestWebStopBeforeTheStallContinuationStarts(t *testing.T) {
	for _, ended := range []bool{false, true} {
		t.Run(fmt.Sprintf("turn ended %v", ended), func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				h := openWeb(t)
				startTurn(t, h)
				h.fs.onEvent(ev("start", &rpc.AssistantTurnStartData{TurnID: "0"}))
				sleep(webStallAfter)
				c := h.conv.(*conversation)
				c.mu.Lock()
				c.finishTurnLocked(option(true), time.Now())
				queued := c.stall.sending
				c.watchStopLocked()
				if ended {
					c.finishTurnLocked(option(true), time.Now())
				}
				c.mu.Unlock()
				synctest.Wait()
				if !queued {
					t.Fatal("the aborted idle did not schedule a continuation")
				}
				if n := len(h.fs.sentMessages()); n != 1 {
					t.Fatalf("messages sent = %d, want only the owner's prompt", n)
				}
				if turn := lastTurn(h.sink); turn.State != agentapi.TurnCancelled {
					t.Fatalf("the aborted idle did not end the turn: %+v", turn)
				}
			})
		})
	}
}

func TestWebStopDetachesStalledTurnWithoutContinuation(t *testing.T) {
	shortStall(t)
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		startTurn(t, h)
		h.fs.onEvent(ev("start", &rpc.AssistantTurnStartData{TurnID: "0"}))
		waitFor(t, "the stall abort", func() bool { return h.fs.abortCount() == 1 })
		if err := h.conv.Cancel(context.Background()); err != nil {
			t.Fatal(err)
		}
		// The CLI acknowledges both aborts but sends no idle.
		waitFor(t, "the session detach", h.fs.isDisconnected)
		if turn := lastTurn(h.sink); turn.State != agentapi.TurnCancelled || turn.Error != stopUnconfirmed {
			t.Fatalf("turn after detach = %+v", turn)
		}
		time.Sleep(3 * webStallAfter)
		if n := len(h.fs.sentMessages()); n != 1 {
			t.Fatalf("messages sent = %d, want only the owner's prompt", n)
		}
	})
}

// A subagent's model request that hears nothing is cancelled through the
// subagent, once, and only at the long bound: a cancel loses its work. The
// main agent's request is left alone.
func TestWebStalledSubagentIsCancelledOnce(t *testing.T) {
	shortStall(t)
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		subagentWaiting(t, h)
		time.Sleep(longStallAfter() - webStallAfter)
		if got := h.fs.subagentCancels(); len(got) != 0 {
			t.Fatalf("a subagent was cancelled before the long bound: %v", got)
		}
		waitFor(t, "the stalled subagent's cancel", func() bool { return len(h.fs.subagentCancels()) == 1 })
		time.Sleep(2 * longStallAfter())
		if got := h.fs.subagentCancels(); len(got) != 1 || got[0] != "agent-1" {
			t.Fatalf("subagent cancels = %v", got)
		}
		if n := h.fs.abortCount(); n != 0 {
			t.Fatalf("the main request was aborted %d times", n)
		}
		if turn := lastTurn(h.sink); turn.State != agentapi.TurnWorking {
			t.Fatalf("turn = %+v", turn)
		}
	})
}

// A subagent uam stopped for silence says so, over its task call's error.
func TestWebStalledSubagentSaysWhyItStopped(t *testing.T) {
	shortStall(t)
	h := openWeb(t)
	told := make(chan string, 2)
	h.conv.(*conversation).hooks.SubagentStalled = func(id string) { told <- id }
	subagentWaiting(t, h)
	waitFor(t, "the accepted cancel", func() bool {
		c := h.conv.(*conversation)
		c.mu.Lock()
		defer c.mu.Unlock()
		return c.stoppedSubagents["agent-1"]
	})
	h.fs.onEvent(ev("task-done", &rpc.ToolExecutionCompleteData{ToolCallID: "task-call", Error: &rpc.ToolExecutionCompleteError{Message: "Agent was cancelled."}}))
	h.fs.onEvent(agentEv("sub-done", "agent-1", &rpc.SubagentCompletedData{ToolCallID: "task-call", Cancelled: copilot.Bool(true)}))
	want := fmt.Sprintf(stopCauseStall, seconds(longStallAfter()))
	if sa := h.sink.subagent("agent-1"); sa == nil || sa.Status != agentapi.SubagentCancelled || sa.Error != want {
		t.Fatalf("subagent = %+v, want error %q", sa, want)
	}
	// The host hears of this stop, and of no stop the owner asked for.
	if id := <-told; id != "agent-1" {
		t.Fatalf("told of %q", id)
	}
	h.fs.onEvent(agentEv("start-2", "agent-2", &rpc.SubagentStartedData{ToolCallID: "task-2"}))
	mustOK(t, h.conv.CancelSubagent(context.Background(), "agent-2"))
	if len(told) != 0 {
		t.Fatalf("told of the owner's stop of %q", <-told)
	}
}

// A subagent running a tool of its own is not stalled.
func TestWebSubagentStallWatchLeavesRunningToolsAlone(t *testing.T) {
	shortStall(t)
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		subagentWaiting(t, h)
		h.fs.onEvent(agentEv("sub-tool", "agent-1", &rpc.ToolExecutionStartData{ToolCallID: "sub-call", ToolName: "bash"}))
		time.Sleep(2 * longStallAfter())
		if got := h.fs.subagentCancels(); len(got) != 0 {
			t.Fatalf("a subagent with a running tool was cancelled: %v", got)
		}
		// Once its tool ends, the same silent request is a stall.
		h.fs.onEvent(agentEv("sub-done", "agent-1", &rpc.ToolExecutionCompleteData{ToolCallID: "sub-call", Success: true}))
		waitFor(t, "the stalled subagent's cancel", func() bool { return len(h.fs.subagentCancels()) == 1 })
	})
}

// Events of the subagent keep its request alive; its message ends the wait.
func TestWebSubagentEventsResetTheStallWatch(t *testing.T) {
	shortStall(t)
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		subagentWaiting(t, h)
		for i := range 6 {
			time.Sleep(longStallAfter() / 2)
			h.fs.onEvent(agentEv(fmt.Sprintf("sub-delta-%d", i), "agent-1", &rpc.AssistantMessageDeltaData{MessageID: "sm-1", DeltaContent: "x"}))
		}
		h.fs.onEvent(agentEv("sub-msg", "agent-1", &rpc.AssistantMessageData{Content: "done", MessageID: "sm-1"}))
		time.Sleep(2 * longStallAfter())
		if got := h.fs.subagentCancels(); len(got) != 0 {
			t.Fatalf("a subagent that was heard from was cancelled: %v", got)
		}
	})
}

// A tool call whose end was never reported, left over from a stopped turn,
// does not keep the stall watch off in the next turn.
func TestWebStallWatchIgnoresAToolLeftOverFromAnEarlierTurn(t *testing.T) {
	shortStall(t)
	h := openWeb(t)
	startTurn(t, h)
	h.fs.onEvent(ev("ts-1", &rpc.AssistantTurnStartData{TurnID: "0"}))
	h.fs.onEvent(ev("msg-1", &rpc.AssistantMessageData{Content: "running", MessageID: "m-1"}))
	h.fs.onEvent(ev("tool-1", &rpc.ToolExecutionStartData{ToolCallID: "call-1", ToolName: "bash"}))
	abortedIdle(h, 1)
	if turn := lastTurn(h.sink); turn.State != agentapi.TurnCancelled {
		t.Fatalf("stopped turn = %+v", turn)
	}
	before := h.fs.abortCount()
	startTurn(t, h)
	h.fs.onEvent(ev("ts-2", &rpc.AssistantTurnStartData{TurnID: "0"}))
	waitFor(t, "the abort of the stalled request", func() bool { return h.fs.abortCount() == before+1 })
}

// quickAnswer runs a turn whose model request answers at once.
func quickAnswer(t *testing.T, h webHarness) {
	t.Helper()
	startTurn(t, h)
	h.fs.onEvent(ev("ts-quick", &rpc.AssistantTurnStartData{TurnID: "0"}))
	h.fs.onEvent(ev("msg-quick", &rpc.AssistantMessageData{Content: "quick", MessageID: "m-quick"}))
	h.fs.onEvent(ev("idle-quick", &rpc.AssistantIdleData{}))
}

// A finished subagent that takes a follow-up while the main agent is idle is
// watched like any other: its silent model request is cancelled.
func TestWebStalledSubagentFollowUpBetweenTurnsIsCancelled(t *testing.T) {
	shortStall(t)
	h := openWeb(t)
	startTurn(t, h)
	h.fs.onEvent(ev("ts-1", &rpc.AssistantTurnStartData{TurnID: "0"}))
	h.fs.onEvent(ev("msg-1", &rpc.AssistantMessageData{Content: "delegating", MessageID: "m-1"}))
	h.fs.onEvent(ev("task-1", &rpc.ToolExecutionStartData{ToolCallID: "task-call", ToolName: "task"}))
	h.fs.onEvent(agentEv("sub-start", "agent-1", &rpc.SubagentStartedData{ToolCallID: "task-call"}))
	h.fs.onEvent(agentEv("sub-done", "agent-1", &rpc.SubagentCompletedData{ToolCallID: "task-call"}))
	h.fs.onEvent(ev("task-end", &rpc.ToolExecutionCompleteData{ToolCallID: "task-call", Success: true}))
	h.fs.onEvent(ev("idle-1", &rpc.AssistantIdleData{}))
	if turn := lastTurn(h.sink); turn.State != agentapi.TurnCompleted {
		t.Fatalf("turn = %+v", turn)
	}
	followUp := agentEv("sub-ts-2", "agent-1", &rpc.AssistantTurnStartData{TurnID: "1"})
	followUp.Timestamp = time.Now().Add(time.Hour)
	h.fs.onEvent(followUp)
	waitFor(t, "the stalled follow-up's cancel", func() bool { return len(h.fs.subagentCancels()) == 1 })
	if n := h.fs.abortCount(); n != 0 {
		t.Fatalf("the idle main agent was aborted %d times", n)
	}
}

// A subagent still waiting on the model when the main turn ends keeps its
// watch: the turn's end does not drop it.
func TestWebSubagentStallWatchOutlivesTheTurn(t *testing.T) {
	shortStall(t)
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		subagentWaiting(t, h)
		h.fs.onEvent(ev("idle-1", &rpc.AssistantIdleData{}))
		if turn := lastTurn(h.sink); turn.State != agentapi.TurnCompleted {
			t.Fatalf("turn = %+v", turn)
		}
		waitFor(t, "the stalled subagent's cancel", func() bool { return len(h.fs.subagentCancels()) == 1 })
		time.Sleep(2 * longStallAfter())
		if got := h.fs.subagentCancels(); len(got) != 1 || got[0] != "agent-1" {
			t.Fatalf("subagent cancels = %v", got)
		}
	})
}

// A task call the CLI starts with no assistant message before it ends the
// model wait all the same: the main agent is not aborted while its subagent
// works in silence.
func TestWebStallWatchLeavesATaskCallWithoutAMessageAlone(t *testing.T) {
	shortStall(t)
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		startTurn(t, h)
		h.fs.onEvent(ev("ts-1", &rpc.AssistantTurnStartData{TurnID: "0"}))
		h.fs.onEvent(ev("task-1", &rpc.ToolExecutionStartData{ToolCallID: "task-call", ToolName: "task"}))
		h.fs.onEvent(agentEv("sub-start", "agent-1", &rpc.SubagentStartedData{ToolCallID: "task-call"}))
		time.Sleep(5 * webStallAfter)
		if n := h.fs.abortCount(); n != 0 {
			t.Fatalf("the main agent was aborted %d times while its subagent ran", n)
		}
		if turn := lastTurn(h.sink); turn.State != agentapi.TurnWorking {
			t.Fatalf("turn = %+v", turn)
		}
	})
}

// A subagent's tool call whose end was never reported ends with the
// subagent: it does not keep the stall watch off its later follow-up.
func TestWebSubagentStallWatchIgnoresAToolLeftOverFromAnEarlierRun(t *testing.T) {
	shortStall(t)
	h := openWeb(t)
	subagentWaiting(t, h)
	h.fs.onEvent(agentEv("sub-msg", "agent-1", &rpc.AssistantMessageData{Content: "running", MessageID: "sm-1"}))
	h.fs.onEvent(agentEv("sub-tool", "agent-1", &rpc.ToolExecutionStartData{ToolCallID: "sub-call", ToolName: "bash"}))
	h.fs.onEvent(agentEv("sub-done", "agent-1", &rpc.SubagentCompletedData{ToolCallID: "task-call"}))
	followUp := agentEv("sub-ts-2", "agent-1", &rpc.AssistantTurnStartData{TurnID: "1"})
	followUp.Timestamp = time.Now().Add(time.Hour)
	h.fs.onEvent(followUp)
	waitFor(t, "the stalled follow-up's cancel", func() bool { return len(h.fs.subagentCancels()) == 1 })
}

// A subagent whose own task call starts with no message before it is not
// waiting on the model while the nested subagent works.
func TestWebSubagentStallWatchLeavesItsTaskCallAlone(t *testing.T) {
	shortStall(t)
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		subagentWaiting(t, h)
		h.fs.onEvent(agentEv("sub-task", "agent-1", &rpc.ToolExecutionStartData{ToolCallID: "nested-call", ToolName: "task"}))
		h.fs.onEvent(agentEv("nested-start", "agent-2", &rpc.SubagentStartedData{ToolCallID: "nested-call"}))
		time.Sleep(2 * longStallAfter())
		if got := h.fs.subagentCancels(); len(got) != 0 {
			t.Fatalf("a subagent running a subagent of its own was cancelled: %v", got)
		}
	})
}

// A turn's stall timer ends with the turn: the next turn's request is
// checked at its own bound, not when the earlier turn's timer would fire.
func TestWebNextTurnIsCheckedAtItsOwnStallBound(t *testing.T) {
	shortStall(t)
	h := openWeb(t)
	quickAnswer(t, h)
	startTurn(t, h)
	h.fs.onEvent(ev("ts-1", &rpc.AssistantTurnStartData{TurnID: "0"}))
	waitFor(t, "the abort at the bound", func() bool { return h.fs.abortCount() == 1 })
}

// A Stop that comes while the continuation of a stalled turn is on its way
// stops what the continuation starts: the Stop's own abort reached the CLI
// before the continuation did.
func TestWebStopOvertakingAStallContinuationAbortsIt(t *testing.T) {
	shortStall(t)
	h := openWeb(t)
	startTurn(t, h)
	h.fs.onEvent(ev("ts-1", &rpc.AssistantTurnStartData{TurnID: "0"}))
	waitFor(t, "the abort of the stalled request", func() bool { return h.fs.abortCount() == 1 })
	h.fs.mu.Lock()
	h.fs.beforeReturn = func(string) {
		if err := h.conv.Cancel(context.Background()); err != nil {
			t.Error(err)
		}
	}
	h.fs.mu.Unlock()
	abortedIdle(h, 1)
	// The stalled request's abort, the Stop's, and the continuation's.
	waitFor(t, "the abort of the continuation", func() bool { return h.fs.abortCount() == 3 })
	abortedIdle(h, 2)
	if turn := lastTurn(h.sink); turn == nil || turn.State != agentapi.TurnCancelled {
		t.Fatalf("turn = %+v", turn)
	}
}

func TestWebOnlyMainAgentProgressExtendsMainStallWait(t *testing.T) {
	shortStall(t)
	synctest.Test(t, func(t *testing.T) {
		h := openWeb(t)
		startTurn(t, h)
		h.fs.onEvent(ev("start", &rpc.AssistantTurnStartData{TurnID: "0"}))
		for i := range 3 {
			h.fs.onEvent(ev(fmt.Sprintf("delta-%d", i), &rpc.AssistantMessageDeltaData{MessageID: "main", DeltaContent: "a"}))
			time.Sleep(longStallAfter() * 3 / 5)
			synctest.Wait()
		}
		if h.fs.abortCount() != 0 {
			t.Fatal("main agent progress did not extend the wait")
		}
		h.fs.onEvent(agentEv("child-delta", "child", &rpc.AssistantMessageDeltaData{MessageID: "child", DeltaContent: "b"}))
		time.Sleep(longStallAfter() * 3 / 5)
		synctest.Wait()
		if h.fs.abortCount() != 1 {
			t.Fatal("child activity kept a silent main request alive")
		}
	})
}
