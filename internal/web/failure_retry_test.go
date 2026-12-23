package web

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

func retryOn(t *testing.T, m *Manager, on bool) {
	t.Helper()
	if _, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"failure_retry": on}}); err != nil {
		t.Fatal(err)
	}
}

// failTurn runs a turn that fails with kind and, when given, the provider's code.
func failTurn(conv *agenttest.Conversation, kind agentapi.ErrorKind, code ...string) {
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.Emit(agentapi.Event{Kind: agentapi.EventTurn, Turn: &agentapi.Turn{State: agentapi.TurnFailed, Error: "upstream said no", Failure: &agentapi.TurnFailure{Kind: kind, Code: strings.Join(code, "")}}})
}

func pendingRetry(m *Manager, id string) *FailureRetry {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sessions[id].retry
}

// fireRetry sends the pending continuation now, as its timer would.
func fireRetry(t *testing.T, m *Manager, id string) {
	t.Helper()
	r := pendingRetry(m, id)
	if r == nil {
		t.Fatal("no continuation pending")
	}
	m.mu.Lock()
	s := m.sessions[id]
	m.mu.Unlock()
	m.sendRetry(s, r)
}

const rateContinuation = "Continue where you stopped; the last turn hit a rate limit."

// A rate-limited turn is continued after 30s, 2m and 5m, never with the
// failed prompt; a fourth failure in a row stays failed with the queue
// paused, as with the setting off. A completed turn starts the count again.
func TestFailureRetryContinuesARateLimitThreeTimes(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	retryOn(t, m, true)
	now := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	setNow(m, now)
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: "count the files", RequestID: mustUUID(t)}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("prompt = %+v, %v", sub, err)
	}
	for i, wait := range retryWaits {
		failTurn(conv, agentapi.ErrorRateLimit)
		waitUntil(t, "the failure", func() bool { return mustSummary(t, m, sum.ID).Retry != nil })
		if got := *mustSummary(t, m, sum.ID).Retry; got != (FailureRetry{At: now.Add(wait), Attempt: i + 1, Of: 3}) {
			t.Fatalf("retry %d = %+v, want in %v", i+1, got, wait)
		}
		fireRetry(t, m, sum.ID)
		sends := waitSends(t, conv, i+2)
		if sends[i+1] != rateContinuation {
			t.Fatalf("continuation %d = %q", i+1, sends[i+1])
		}
	}
	failTurn(conv, agentapi.ErrorRateLimit)
	waitUntil(t, "the fourth failure", func() bool { return mustSummary(t, m, sum.ID).State == StateFailed })
	if got := mustSummary(t, m, sum.ID); got.Retry != nil || len(conv.Sends()) != 4 {
		t.Fatalf("after 3 continuations: retry %+v, %d sends", got.Retry, len(conv.Sends()))
	}
	for _, s := range conv.Sends() {
		if s == "count the files" && s != conv.Sends()[0] {
			t.Fatal("the failed prompt was sent again")
		}
	}
	if n := countOf(m, "failure_retries"); n != 3 {
		t.Fatalf("failure_retries = %d", n)
	}
	// The owner's next message starts the count again.
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "again", RequestID: mustUUID(t)}); err != nil {
		t.Fatal(err)
	}
	failTurn(conv, agentapi.ErrorRateLimit)
	waitUntil(t, "a new retry", func() bool { r := mustSummary(t, m, sum.ID).Retry; return r != nil && r.Attempt == 1 })
	fireRetry(t, m, sum.ID)
	waitSends(t, conv, 6)
	finishTurn(conv, "c", "Done.")
	waitUntil(t, "the completed turn", func() bool { return mustSummary(t, m, sum.ID).State == StateCompleted })
	failTurn(conv, agentapi.ErrorRateLimit)
	waitUntil(t, "a retry after a completed turn", func() bool { r := mustSummary(t, m, sum.ID).Retry; return r != nil && r.Attempt == 1 })
}

// Off, or for a failure waiting does not fix, nothing is pending.
func TestFailureRetrySkips(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		on   bool
		kind agentapi.ErrorKind
		code string
	}{
		"switch off": {false, agentapi.ErrorRateLimit, ""},
		"quota":      {true, agentapi.ErrorQuota, ""},
		"query":      {true, agentapi.ErrorQuery, ""},
		"auth":       {true, agentapi.ErrorAuthentication, ""},
		"other":      {true, agentapi.ErrorOther, ""},
		// A weekly limit does not lift within the waits.
		"weekly rate limit": {true, agentapi.ErrorRateLimit, "user_weekly_rate_limited"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, _ := newTestManager(t)
			sum, conv := createSession(t, m, prov)
			retryOn(t, m, c.on)
			failTurn(conv, c.kind, c.code)
			waitUntil(t, "the failure", func() bool { return mustSummary(t, m, sum.ID).State == StateFailed })
			if r := mustSummary(t, m, sum.ID).Retry; r != nil {
				t.Fatalf("retry = %+v", r)
			}
		})
	}
}

// The owner's message, Stop, settling and archiving (and so deleting) drop a
// pending continuation; the budget reached stops it being sent.
func TestFailureRetryIsCancelled(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"prompt", "queue", "stop", "settle", "archive", "budget"} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			m, prov, _ := newTestManager(t)
			sum, conv := createSession(t, m, prov)
			retryOn(t, m, true)
			failTurn(conv, agentapi.ErrorRateLimit)
			waitUntil(t, "the retry", func() bool { return mustSummary(t, m, sum.ID).Retry != nil })
			r := pendingRetry(m, sum.ID)
			var err error
			switch how {
			case "prompt":
				_, err = m.Submit(sum.ID, PromptRequest{Text: "mine", RequestID: mustUUID(t)})
			case "queue":
				_, err = m.Submit(sum.ID, PromptRequest{Text: "mine", RequestID: mustUUID(t), Mode: ModeQueue})
			case "stop":
				var stopped SessionSummary
				stopped, err = m.Cancel(sum.ID)
				if stopped.Retry != nil {
					t.Fatalf("stop still reports a retry: %+v", stopped.Retry)
				}
				if _, again := m.Cancel(sum.ID); statusOf(again) != http.StatusConflict {
					t.Fatalf("stop with nothing left = %v", again)
				}
			case "settle":
				_, err = m.Settle(sum.ID)
			case "archive":
				_, err = m.Archive(sum.ID)
			case "budget":
				m.mu.Lock()
				m.sessions[sum.ID].budget.Reached = true
				m.mu.Unlock()
			}
			noErr(t, err)
			m.mu.Lock()
			s := m.sessions[sum.ID]
			pending := s.retry
			m.mu.Unlock()
			if how == "budget" {
				m.sendRetry(s, r)
			} else if pending != nil {
				t.Fatalf("still pending: %+v", pending)
			}
			for _, sent := range conv.Sends() {
				if strings.HasPrefix(sent, "Continue where you stopped") {
					t.Fatalf("sent %q", sent)
				}
			}
		})
	}
}

// The owner's prompts queued behind the failed turn follow the continuation.
func TestFailureRetryKeepsTheQueueBehindIt(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	retryOn(t, m, true)
	if _, err := m.Submit(sum.ID, PromptRequest{Text: "first", RequestID: mustUUID(t)}); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	waitUntil(t, "the turn", func() bool { return mustSummary(t, m, sum.ID).State == StateWorking })
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: "second", RequestID: mustUUID(t), Mode: ModeQueue}); err != nil || sub.Status != SubmissionQueued {
		t.Fatalf("queue = %+v, %v", sub, err)
	}
	conv.Emit(agentapi.Event{Kind: agentapi.EventTurn, Turn: &agentapi.Turn{State: agentapi.TurnFailed, Error: "429", Failure: &agentapi.TurnFailure{Kind: agentapi.ErrorRateLimit}}})
	waitUntil(t, "the retry", func() bool { return mustSummary(t, m, sum.ID).Retry != nil })
	if d := detail(t, m, sum.ID); !d.QueuePaused || len(d.Queue) != 1 {
		t.Fatalf("queue while waiting = %+v paused %v", d.Queue, d.QueuePaused)
	}
	fireRetry(t, m, sum.ID)
	if sends := waitSends(t, conv, 2); sends[1] != rateContinuation {
		t.Fatalf("sends = %q", sends)
	}
	finishTurn(conv, "c", "Done.")
	if sends := waitSends(t, conv, 3); sends[2] != "second" {
		t.Fatalf("sends = %q", sends)
	}
}

func TestFailureRetryLeavesAFullQueuePausedAndIntact(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	retryOn(t, m, true)
	_, err := m.Submit(sum.ID, PromptRequest{Text: "first", RequestID: mustUUID(t)})
	noErr(t, err)
	conv.EmitTurn(agentapi.TurnWorking, "")
	waitUntil(t, "the turn", func() bool { return mustSummary(t, m, sum.ID).State == StateWorking })
	var ids []string
	for range maxQueue {
		id := mustUUID(t)
		_, err := m.Submit(sum.ID, PromptRequest{Text: "follow-up", RequestID: id, Mode: ModeQueue})
		noErr(t, err)
		ids = append(ids, id)
	}
	failTurn(conv, agentapi.ErrorRateLimit)
	waitUntil(t, "the retry", func() bool { return pendingRetry(m, sum.ID) != nil })
	fireRetry(t, m, sum.ID)
	d := detail(t, m, sum.ID)
	if d.Retry != nil || !d.QueuePaused || len(d.Queue) != len(ids) || len(conv.Sends()) != 1 {
		t.Fatalf("retry %v, paused %v, queued %d, sent %d", d.Retry, d.QueuePaused, len(d.Queue), len(conv.Sends()))
	}
	for i, q := range d.Queue {
		if q.RequestID != ids[i] {
			t.Fatalf("queued request %d changed from %s to %s", i, ids[i], q.RequestID)
		}
	}
}

// A full context is compacted, then continued once, with no wait.
func TestFailureRetryCompactsAFullContext(t *testing.T) {
	t.Parallel()
	m, prov, _, sum, conv, wrapped := commandManager(t)
	prov.SetCommands([]agentapi.Command{{Name: "compact"}}, nil)
	compacted := make(chan string, 2)
	wrapped.execute = func(_ context.Context, name string, _ agentapi.Prompt) (*agentapi.CommandResult, error) {
		compacted <- name
		return &agentapi.CommandResult{Kind: "completed"}, nil
	}
	retryOn(t, m, true)
	failTurn(conv, agentapi.ErrorContextLimit)
	if name := <-compacted; name != "compact" {
		t.Fatalf("ran /%s", name)
	}
	if sends := waitSends(t, conv, 1); sends[0] != "Continue where you stopped; the last turn hit the context limit." {
		t.Fatalf("sends = %q", sends)
	}
	failTurn(conv, agentapi.ErrorContextLimit)
	waitUntil(t, "the second failure", func() bool { return mustSummary(t, m, sum.ID).State == StateFailed })
	if r := mustSummary(t, m, sum.ID).Retry; r != nil {
		t.Fatalf("a second continuation: %+v", r)
	}
}
