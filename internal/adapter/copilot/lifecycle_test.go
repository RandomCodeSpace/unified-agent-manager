package copilot

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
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

// A session can shut down before Open has its handle, or while Open applies
// its settings. Neither leaves a conversation that holds up a CLI restart.
func TestWebSessionShutsDownDuringOpen(t *testing.T) {
	for _, when := range []string{"record usage", "read policy"} {
		t.Run(when, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				p, fc := titleProvider(nil)
				ctx := context.Background()
				t.Cleanup(func() { mustOK(t, p.Shutdown(ctx)) })
				shutdown := func() {
					fc.sessions[0].onEvent(ev("end", &rpc.SessionShutdownData{ShutdownType: rpc.ShutdownTypeError, ErrorReason: strp("runtime stopped")}))
					synctest.Wait()
				}
				var releases int
				p.SetUsageSessionRecorder(func(_ string, active bool) error {
					if !active {
						releases++
					} else if when == "record usage" {
						shutdown()
					}
					return nil
				})
				if when == "read policy" {
					fc.permCaps = func() (*rpc.PermissionsCapabilities, error) {
						shutdown()
						return nil, nil
					}
				}
				conv, err := p.Open(ctx, agentapi.OpenRequest{SessionID: "s-1", ConversationID: "c-1", Events: &recSink{}})
				if conv != nil || !errors.Is(err, agentapi.ErrClosed) || !strings.Contains(err.Error(), "runtime stopped") {
					t.Errorf("Open returned a conversation = %t, error = %v", conv != nil, err)
				}
				synctest.Wait()
				if !fc.sessions[0].isDisconnected() || releases != 1 {
					t.Errorf("detached = %t, usage releases = %d", fc.sessions[0].isDisconnected(), releases)
				}
				p.mu.Lock()
				p.outdated = true
				p.mu.Unlock()
				mustOK(t, p.RestartCLI(ctx, func() error { return nil }))
			})
		})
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

// A conversation that closes right after a subagent stopped is detached only
// when the CLI has heard that nobody answers the subagent's request.
func TestWebCloseWaitsForTheWithdrawalOfARequest(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	startTurn(t, h)
	startAgent(h, "agent", "", true)
	asked, answered := make(chan struct{}), make(chan struct{})
	h.fs.mu.Lock()
	h.fs.respondHook = func(context.Context, string, rpc.PermissionDecision) (bool, error) {
		close(asked)
		<-answered
		return true, nil
	}
	h.fs.mu.Unlock()
	h.fs.onEvent(agentEv("p-agent", "agent", shellRequest("p")))
	h.fs.onEvent(agentEv("stopped", "agent", &rpc.SubagentCompletedData{ToolCallID: "call-agent", Cancelled: option(true)}))
	<-asked
	closed := make(chan error, 1)
	go func() { closed <- h.conv.Close(context.Background()) }()
	select {
	case err := <-closed:
		t.Fatalf("closed before the withdrawal ended: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	close(answered)
	mustOK(t, <-closed)
}

// The CLI can still have a permission request after its subagent stops.
// A failed withdrawal gets one more try before the session detaches.
func TestWebPermissionWithdrawalRetriesBeforeDetach(t *testing.T) {
	for _, tc := range []struct {
		name            string
		stop            bool
		failures, calls int
	}{
		{"subagent stopped", true, 1, 2},
		{"subagent withdrawal fails", true, 2, 2},
		{"close withdrawal fails", false, 2, 2},
		{"request already gone", false, 0, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				h := openWeb(t)
				startTurn(t, h)
				startAgent(h, "agent", "", true)
				h.fs.onEvent(agentEv("request", "agent", shellRequest("p")))
				var calls int
				h.fs.respondHook = func(_ context.Context, id string, d rpc.PermissionDecision) (bool, error) {
					if _, ok := d.(*rpc.PermissionDecisionUserNotAvailable); !ok || id != "p" || h.fs.isDisconnected() {
						t.Errorf("unexpected withdrawal %q: %T, detached = %t", id, d, h.fs.isDisconnected())
					}
					calls++
					if calls <= tc.failures {
						return false, errors.New("transport unavailable")
					}
					return tc.failures != 0, nil
				}
				if tc.stop {
					h.fs.onEvent(agentEv("stopped", "agent", &rpc.SubagentCompletedData{ToolCallID: "call-agent", Cancelled: option(true)}))
				}
				err := h.conv.Close(context.Background())
				if tc.failures == tc.calls {
					if err == nil || !strings.Contains(err.Error(), "permission") || !strings.Contains(err.Error(), "transport unavailable") {
						t.Errorf("withdrawal error = %v", err)
					}
				} else {
					mustOK(t, err)
				}
				if calls != tc.calls || !h.fs.isDisconnected() || h.sink.interaction("p").State != agentapi.InteractionExpired {
					t.Fatalf("withdrawals = %d, detached = %t, permission = %s", calls, h.fs.isDisconnected(), h.sink.interaction("p").State)
				}
			})
		})
	}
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

// However a conversation ends, nothing of it runs on: no timer, no tool call
// and no aside question.
func TestWebNothingOutlivesAConversation(t *testing.T) {
	t.Parallel()
	for name, end := range map[string]func(webHarness){
		"close":   func(h webHarness) { _ = h.conv.Close(context.Background()) },
		"restart": func(h webHarness) { _ = h.p.RestartRuntime(context.Background(), "restarted") },
		"fail":    func(h webHarness) { h.p.fail(h.fc, "the CLI stopped") },
		"shut down": func(h webHarness) {
			h.fs.onEvent(ev("shutdown", &rpc.SessionShutdownData{ShutdownType: rpc.ShutdownTypeError}))
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			h := openWeb(t)
			c := h.conv.(*conversation)
			asked, cancelled := context.WithCancel(context.Background())
			defer cancelled()
			c.mu.Lock()
			c.tools = newToolGate()
			c.aside = cancelled
			c.mu.Unlock()
			startTurn(t, h)
			h.fs.onEvent(ev("ts", &rpc.AssistantTurnStartData{TurnID: "0"}))
			h.fs.onEvent(ev("todos", &rpc.SessionTodosChangedData{}))
			c.mu.Lock()
			c.wake = time.AfterFunc(time.Hour, func() {})
			c.retryTasks = time.AfterFunc(time.Hour, func() {})
			c.retryMode = time.AfterFunc(time.Hour, func() {})
			stall, todos, wake, retry, mode := c.stall.timer, c.todos.timer, c.wake, c.retryTasks, c.retryMode
			c.mu.Unlock()
			if stall == nil || todos == nil {
				t.Fatalf("stall timer %v, todos timer %v", stall, todos)
			}
			end(h)
			for what, timer := range map[string]*time.Timer{"stall": stall, "todos": todos, "wake": wake, "task list": retry, "mode": mode} {
				if timer.Stop() {
					t.Errorf("the %s timer still runs", what)
				}
			}
			c.mu.Lock()
			if c.stall.timer != nil || c.todos.timer != nil {
				t.Error("a timer was armed as the conversation ended")
			}
			c.mu.Unlock()
			if asked.Err() == nil {
				t.Error("the aside question still waits")
			}
			if c.tools.stopCtx.Err() == nil {
				t.Error("the tools still run")
			}
			h.p.journals.mu.Lock()
			defer h.p.journals.mu.Unlock()
			if len(h.p.journals.live) != 0 {
				t.Errorf("live journals = %v", h.p.journals.live)
			}
		})
	}
}

// slowSendSession's Send uses up its whole context, and its Abort keeps what
// its own context had left.
type slowSendSession struct {
	*fakeSession
	sendErr error
	aborted chan error
	sending chan struct{}
}

func (s *slowSendSession) Send(ctx context.Context, _ copilot.MessageOptions) (string, error) {
	close(s.sending)
	<-ctx.Done()
	return "m", s.sendErr
}

func (s *slowSendSession) Abort(ctx context.Context) error {
	s.aborted <- ctx.Err()
	return nil
}

// A continuation that took its whole time and met a Stop is aborted with time
// of its own. One refused after the conversation closed arms no timer again.
func TestWebStallContinuationAfterItsTimeOrTheConversation(t *testing.T) {
	shortStop(t)
	for _, end := range []string{"stop", "close"} {
		h := openWeb(t)
		c := h.conv.(*conversation)
		s := &slowSendSession{fakeSession: h.fs, aborted: make(chan error, 1), sending: make(chan struct{})}
		startTurn(t, h)
		startAgent(h, "a", "", true)
		h.fs.onEvent(agentEv("a-ts", "a", &rpc.AssistantTurnStartData{TurnID: "0"}))
		if end == "close" {
			s.sendErr = errors.New("the session is gone")
		}
		c.mu.Lock()
		c.stall.aborting, c.stall.sending = true, true
		c.mu.Unlock()
		done := make(chan struct{})
		c.goOwned("continuation", nil, func(ctx context.Context) { defer close(done); c.sendContinuation(ctx, s, time.Minute) })
		<-s.sending
		if end == "stop" {
			c.mu.Lock()
			c.watchStopLocked()
			c.mu.Unlock()
			if err := <-s.aborted; err != nil {
				t.Fatalf("the abort had no time left: %v", err)
			}
			<-done
			continue
		}
		mustOK(t, h.conv.Close(context.Background()))
		<-done
		c.mu.Lock()
		if c.stall.timer != nil {
			t.Error("the closed conversation watches for stalls again")
		}
		c.mu.Unlock()
	}
}

// What a conversation keeps does not grow with its length: a subagent and a
// call that ended leave only the records of the latest subagents.
func TestWebALongThreadKeepsABoundedMemory(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	const agents = 3 * maxSubagentRecords
	for i := range agents {
		id := fmt.Sprint("agent-", i)
		startTurn(t, h)
		h.fs.onEvent(ev(id+"-ts", &rpc.AssistantTurnStartData{TurnID: id}))
		h.fs.onEvent(ev(id+"-task", &rpc.ToolExecutionStartData{ToolCallID: "call-" + id, ToolName: taskTool, Arguments: map[string]any{"description": "Look at part " + id}}))
		startAgent(h, id, "", false)
		h.fs.onEvent(agentEv(id+"-a-ts", id, &rpc.AssistantTurnStartData{TurnID: "0"}))
		h.fs.onEvent(agentEv(id+"-think", id, &rpc.AssistantReasoningDeltaData{ReasoningID: "r", DeltaContent: "hm"}))
		h.fs.onEvent(agentEv(id+"-sql", id, &rpc.ToolExecutionStartData{ToolCallID: "sql-" + id, ToolName: "sql", Arguments: map[string]any{"query": "insert into todos values (1)"}}))
		h.fs.onEvent(agentEv(id+"-msg", id, &rpc.AssistantMessageData{MessageID: "m-" + id, Content: "found", ReasoningText: option(strings.Repeat("why ", 100))}))
		h.fs.onEvent(agentEv(id+"-end", id, &rpc.SubagentCompletedData{ToolCallID: "call-" + id, Cancelled: option(i%2 == 0)}))
		h.fs.onEvent(ev(id+"-task-end", &rpc.ToolExecutionCompleteData{ToolCallID: "call-" + id, Success: i%2 != 0, Error: &rpc.ToolExecutionCompleteError{Message: "stopped"}}))
		h.fs.onEvent(ev(id+"-idle", &rpc.AssistantIdleData{}))
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	sizes := map[string]int{
		"subagents": len(c.subs.byID), "order": len(c.subs.order), "calls": len(c.subs.byCall), "asked": len(c.subs.asked),
		"live tool calls": len(c.subs.tools), "call errors": len(c.subs.callErr), "todo calls": len(c.subs.todoCalls), "wrote todos": len(c.subs.wroteTodos),
		"streamed": len(c.streamed), "step starts": len(c.tr.stepStart), "reasoned": len(c.tr.reasoned), "stopped": len(c.stoppedSubagents), "stall watch": len(c.stall.subWait),
	}
	for what, n := range sizes {
		if n > maxSubagentRecords {
			t.Errorf("%d %s are kept after %d subagents", n, what, agents)
		}
	}
	for _, what := range []string{"asked", "live tool calls", "streamed", "step starts", "reasoned", "todo calls"} {
		if sizes[what] != 0 {
			t.Errorf("%d %s are kept, and every call has ended", sizes[what], what)
		}
	}
	// The latest records stay: a follow-up can run a finished subagent again.
	last := fmt.Sprint("agent-", agents-1)
	if sa := c.subs.byID[last]; sa == nil || sa.Description != "Look at part "+last {
		t.Fatalf("the latest subagent = %+v", sa)
	}
}

// A Copilot Fusion draft that is never committed leaves nothing: not after a
// failed route, a completed one or an aborted turn.
func TestWebFusionDraftsAreForgotten(t *testing.T) {
	t.Parallel()
	for name, end := range map[string]copilot.SessionEvent{
		"route failed": ev("failed", &rpc.SessionFusionRouteFailedData{}),
		"completed":    ev("completed", &rpc.SessionFusionCompletedData{}),
		"aborted":      ev("aborted", &rpc.AssistantIdleData{Aborted: option(true)}),
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			h := openWeb(t)
			startTurn(t, h)
			draft := ev("draft", &rpc.AssistantMessageData{MessageID: "m", Content: "draft", Fusion: &rpc.FusionAttribution{}})
			draft.Ephemeral = option(true)
			h.fs.onEvent(draft)
			c := h.conv.(*conversation)
			kept := func() int { c.mu.Lock(); defer c.mu.Unlock(); return len(c.tr.live) }
			if kept() != 1 {
				t.Fatalf("%d drafts before the end", kept())
			}
			h.fs.onEvent(end)
			if kept() != 0 {
				t.Fatalf("%d drafts are kept", kept())
			}
		})
	}
}

// A compaction that holds the conversation ends with what stopped it, also
// when the CLI never reports its end: else the Thread would take no message
// and send nothing from its queue.
func TestWebAStoppedCompactionHoldsNothing(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		turn bool
		end  copilot.SessionEvent
	}{
		"the turn is aborted": {true, ev("end", &rpc.AssistantIdleData{Aborted: option(true)})},
		"the turn ends":       {true, ev("end", &rpc.AssistantIdleData{})},
		"compact is aborted":  {false, ev("end", &rpc.AbortData{Reason: rpc.AbortReasonUserInitiated})},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			h := openWeb(t)
			compacting := func() (on bool) {
				for _, e := range h.sink.all() {
					if e.Kind == agentapi.EventCompaction {
						on = e.Compacting || e.CompactingBackground
					}
				}
				return on
			}
			if tc.turn {
				startTurn(t, h)
			}
			h.fs.onEvent(ev("compact", &rpc.SessionCompactionStartData{}))
			if !compacting() {
				t.Fatal("the compaction does not show")
			}
			if tc.turn {
				// Of an earlier turn, or late: it says nothing of this one.
				h.fs.onEvent(agentEv("child", "child", &rpc.AbortData{Reason: rpc.AbortReasonUserInitiated}))
				if !compacting() {
					t.Fatal("a subagent's abort ended the compaction")
				}
			}
			h.fs.onEvent(tc.end)
			if compacting() {
				t.Fatal("the conversation compacts for good")
			}
		})
	}
}
