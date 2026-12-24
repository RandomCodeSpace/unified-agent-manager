package web

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func retryOn(t *testing.T, m *Manager, on bool) {
	t.Helper()
	if _, err := m.UpdateSettings(SettingsPatch{FailureRetry: &on}); err != nil {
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
	return m.sessions[id].retry.pending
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
		// A weekly limit does not lift within the waits, nor may a reset
		// more than a day away.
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
				m.sessions[sum.ID].budget.limit.Reached = true
				m.mu.Unlock()
			}
			noErr(t, err)
			m.mu.Lock()
			s := m.sessions[sum.ID]
			pending := s.retry.pending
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

// The continuation takes no place in the owner's queue, so a full one does
// not hold it.
func TestFailureRetryGoesAheadOfAFullQueue(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	mustSubmit(t, m, sum.ID, "first", mustUUID(t), ModeSend, SubmissionAccepted)
	conv.EmitTurn(agentapi.TurnWorking, "")
	for range maxQueue {
		mustSubmit(t, m, sum.ID, "follow-up", mustUUID(t), ModeQueue, SubmissionQueued)
	}
	failTurn(conv, agentapi.ErrorRateLimit)
	fireRetry(t, m, sum.ID)
	if sends := waitSends(t, conv, 2); sends[1] != rateContinuation {
		t.Fatalf("sends = %q", sends)
	}
	if d := detail(t, m, sum.ID); d.QueuePaused || len(d.Queue) != maxQueue {
		t.Fatalf("paused %v, queued %d", d.QueuePaused, len(d.Queue))
	}
}

// Without the compaction the continuation would fail the same way.
func TestFailureRetryEndsWhenTheCompactionFails(t *testing.T) {
	t.Parallel()
	m, prov, _, sum, conv, wrapped := commandManager(t)
	prov.SetCommands([]agentapi.Command{{Name: "compact"}}, nil)
	wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
		return nil, errors.New("too large")
	}
	failTurn(conv, agentapi.ErrorContextLimit)
	waitUntil(t, "the alert", func() bool { return countOf(m, "notices_"+noticeFailed) == 1 })
	if d := detail(t, m, sum.ID); d.Retry != nil || d.State != StateFailed || len(conv.Sends()) != 0 {
		t.Fatalf("retry %+v, state %s, sends %q", d.Retry, d.State, conv.Sends())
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

// limitUntil runs a turn that fails on a rate limit the provider says
// lifts at reset.
func limitUntil(conv *agenttest.Conversation, code string, reset time.Time) {
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.Emit(agentapi.Event{Kind: agentapi.EventTurn, Turn: &agentapi.Turn{State: agentapi.TurnFailed, Error: "429", Failure: &agentapi.TurnFailure{Kind: agentapi.ErrorRateLimit, Code: code, ResetAt: reset}}})
}

// The reset the provider reports is waited for, with a small random part so
// Threads do not come back together; a reset more than a day away gets no
// retry.
func TestFailureRetryWaitsForTheReportedReset(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 23, 9, 0, 0, 0, time.UTC)
	for name, c := range map[string]struct {
		code  string
		reset time.Duration
		from  time.Duration // the earliest retry; negative for none
	}{
		"hours":              {"rate_limited", 5 * time.Hour, 5 * time.Hour},
		"weekly, ends today": {"user_weekly_rate_limited", 3 * time.Hour, 3 * time.Hour},
		"passed already":     {"rate_limited", -time.Minute, 0},
		"a day":              {"rate_limited", 24 * time.Hour, 24 * time.Hour},
		"over a day":         {"rate_limited", 25 * time.Hour, -1},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, _ := newTestManager(t)
			sum, conv := createSession(t, m, prov)
			setNow(m, now)
			limitUntil(conv, c.code, now.Add(c.reset))
			waitUntil(t, "the failure", func() bool { return mustSummary(t, m, sum.ID).State == StateFailed })
			r := mustSummary(t, m, sum.ID).Retry
			if c.from < 0 {
				if r != nil {
					t.Fatalf("retry = %+v", r)
				}
				return
			}
			if r == nil || r.Attempt != 1 || r.Of != 3 || r.At.Before(now.Add(c.from)) || !r.At.Before(now.Add(c.from+retrySpread)) {
				t.Fatalf("retry = %+v, want within %v of %v", r, retrySpread, now.Add(c.from))
			}
		})
	}
}

// Retrying is on until the owner turns it off; their off survives a restart
// and ends the waits at once.
func TestFailureRetryIsOnByDefault(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	failTurn(conv, agentapi.ErrorRateLimit)
	waitUntil(t, "the retry", func() bool { return mustSummary(t, m, sum.ID).Retry != nil })
	retryOn(t, m, false)
	if r := mustSummary(t, m, sum.ID).Retry; r != nil {
		t.Fatalf("off, still waiting: %+v", r)
	}
	noErr(t, m.Shutdown(context.Background()))
	next := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	if next.Settings().retriesFailures() {
		t.Fatal("the owner's off was lost")
	}
}

// restartWaiting stops a Manager with a Thread that waits for its retry and
// starts the next one at now.
func restartWaiting(t *testing.T, m *Manager, st *store.Store, conv string, now time.Time) (*Manager, *agenttest.Provider) {
	t.Helper()
	noErr(t, m.Shutdown(context.Background()))
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(conv, nil)
	next := NewManager(st, []agentapi.Provider{p})
	next.now = func() time.Time { return now }
	noErr(t, next.Start(context.Background()))
	t.Cleanup(func() { _ = next.Shutdown(context.Background()) })
	return next, p
}

// A waiting retry survives a restart of uam and still sends its
// continuation, once; one the owner stopped does not come back, and one that
// fell due while uam was down follows shortly after the start.
func TestFailureRetrySurvivesARestart(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 23, 9, 0, 0, 0, time.UTC)
	waiting := func(t *testing.T) (*Manager, *store.Store, SessionSummary, *FailureRetry) {
		t.Helper()
		m, prov, st := newTestManager(t)
		sum, conv := createSession(t, m, prov)
		setNow(m, now)
		limitUntil(conv, "", now.Add(5*time.Hour))
		waitUntil(t, "the retry", func() bool { return mustSummary(t, m, sum.ID).Retry != nil })
		return m, st, sum, mustSummary(t, m, sum.ID).Retry
	}
	t.Run("waits on", func(t *testing.T) {
		t.Parallel()
		m, st, sum, r := waiting(t)
		next, p := restartWaiting(t, m, st, sum.ConversationID, now.Add(time.Hour))
		got := mustSummary(t, next, sum.ID).Retry
		if got == nil || !got.At.Equal(r.At) || got.Attempt != 1 || got.Of != 3 {
			t.Fatalf("after the restart: %+v, want %+v", got, r)
		}
		fireRetry(t, next, sum.ID)
		waitUntil(t, "the continuation", func() bool { return p.Last() != nil && len(p.Last().Sends()) == 1 })
		if sent := p.Last().Sends(); sent[0] != rateContinuation {
			t.Fatalf("sent %q", sent)
		}
		// Saved as over before it was sent: no later start sends it again.
		if rec, _ := loadRecord(t, st, p.Name(), sum.ID); rec.Web.Retry != nil {
			t.Fatalf("still saved as waiting: %+v", rec.Web.Retry)
		}
		// The next failure in a row is the second try.
		failTurn(p.Last(), agentapi.ErrorRateLimit)
		waitUntil(t, "the second try", func() bool { r := mustSummary(t, next, sum.ID).Retry; return r != nil && r.Attempt == 2 })
	})
	t.Run("stopped", func(t *testing.T) {
		t.Parallel()
		m, st, sum, _ := waiting(t)
		_, err := m.Cancel(sum.ID)
		noErr(t, err)
		next, _ := restartWaiting(t, m, st, sum.ConversationID, now)
		if r := mustSummary(t, next, sum.ID).Retry; r != nil {
			t.Fatalf("a stopped retry came back: %+v", r)
		}
	})
	t.Run("fell due", func(t *testing.T) {
		t.Parallel()
		m, st, sum, _ := waiting(t)
		late := now.Add(8 * time.Hour)
		next, _ := restartWaiting(t, m, st, sum.ConversationID, late)
		r := mustSummary(t, next, sum.ID).Retry
		if r == nil || r.At.Before(late) || !r.At.Before(late.Add(retrySpread)) {
			t.Fatalf("retry = %+v, want within %v of the start", r, retrySpread)
		}
	})
	t.Run("switched off", func(t *testing.T) {
		t.Parallel()
		m, st, sum, _ := waiting(t)
		noErr(t, m.Shutdown(context.Background()))
		noErr(t, st.Update(func(cfg *store.Config) error { cfg.WebSettings.FailureRetry = new(false); return nil }))
		if r := mustSummary(t, startManager(t, st, agenttest.NewProvider("fake", allCaps)), sum.ID).Retry; r != nil {
			t.Fatalf("retry = %+v with the setting off", r)
		}
	})
}

// A saved wait that no version would make is dropped.
func TestLoadedRetryIsChecked(t *testing.T) {
	t.Parallel()
	good := store.WebRetry{At: time.Now(), Attempt: 2, Of: 3}
	if r := loadedRetry(&good, StateFailed, agentapi.ErrorRateLimit); r == nil || *r != good || r == &good {
		t.Fatalf("a good wait loaded as %+v", r)
	}
	for name, r := range map[string]*FailureRetry{
		"none":           loadedRetry(nil, StateFailed, agentapi.ErrorRateLimit),
		"not failed":     loadedRetry(&good, StateCompleted, agentapi.ErrorRateLimit),
		"other failure":  loadedRetry(&good, StateFailed, agentapi.ErrorQuota),
		"too many":       loadedRetry(&store.WebRetry{At: good.At, Attempt: 4, Of: 3}, StateFailed, agentapi.ErrorRateLimit),
		"without a time": loadedRetry(&store.WebRetry{Attempt: 1, Of: 3}, StateFailed, agentapi.ErrorRateLimit),
	} {
		if r != nil {
			t.Errorf("%s: %+v", name, r)
		}
	}
}

// Reaching the budget ends a wait at once.
func TestBudgetEndsAWaitingRetry(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	failTurn(conv, agentapi.ErrorRateLimit)
	waitUntil(t, "the retry", func() bool { return mustSummary(t, m, sum.ID).Retry != nil })
	m.mu.Lock()
	s := m.sessions[sum.ID]
	s.budget.limit.Reached = true
	m.checkBudgetLocked(s)
	r := s.retry.pending
	m.mu.Unlock()
	if r != nil {
		t.Fatalf("still waiting: %+v", r)
	}
}

// A failure that uam retries by itself needs nobody: no alert and no count
// until the retries run out. The owner's Stop of a wait is no news either.
func TestWaitingRetryAlertsNobody(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	failTurn(conv, agentapi.ErrorRateLimit)
	waitUntil(t, "the retry", func() bool { return mustSummary(t, m, sum.ID).Retry != nil })
	needs := func() int { m.mu.Lock(); defer m.mu.Unlock(); return m.needsYouLocked() }
	if n := countOf(m, "notices_"+noticeFailed); n != 0 || needs() != 0 {
		t.Fatalf("while waiting: %d alerts, %d need the owner", n, needs())
	}
	_, err := m.Cancel(sum.ID)
	noErr(t, err)
	if n := countOf(m, "notices_"+noticeFailed); n != 0 {
		t.Fatalf("the owner's Stop alerted %d times", n)
	}
	failTurn(conv, agentapi.ErrorQuery)
	waitUntil(t, "an alert", func() bool { return countOf(m, "notices_"+noticeFailed) == 1 && needs() == 1 })
}

// A child Thread that waits for its retry has not ended for its creator:
// no note and no wake, which could start the same work twice. It tells its
// end once the retried turn ends.
func TestWaitingRetryDoesNotWakeTheCreator(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	target := namedProject(t, m, "Target")
	child, childConv := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","wake":true,"name":"One"}`, target))
	notes := func() int {
		m.mu.Lock()
		defer m.mu.Unlock()
		return len(m.sessions[caller.ID].family.childNotes) + len(m.sessions[caller.ID].queue.prompts)
	}
	failTurn(childConv, agentapi.ErrorRateLimit)
	waitUntil(t, "the retry", func() bool { return mustSummary(t, m, child.ID).Retry != nil })
	if n := notes(); n != 0 || len(conv.Sends()) != 0 {
		t.Fatalf("the creator got %d notes and %d turns while its child waits", n, len(conv.Sends()))
	}
	fireRetry(t, m, child.ID)
	waitUntil(t, "the continuation", func() bool { return mustSummary(t, m, child.ID).State == StateWorking })
	finishTurn(childConv, "c", "Done.")
	waitSends(t, conv, 1)
	if note := conv.Request().Hooks.Prompt(t.Context()); strings.Count(note, "ended its turn: completed") != 1 || strings.Contains(note, "failed") {
		t.Fatalf("the creator got %q", note)
	}
}

// startedLongAgo puts the start of r's run before its time limit. The routine
// loop reads the clock, so a running manager keeps its own.
func startedLongAgo(m *Manager, r Routine) {
	m.routines.mu.Lock()
	defer m.routines.mu.Unlock()
	run := m.routines.active[r.ID]
	run.started, run.began = m.now().Add(-time.Duration(r.MaxMinutes+1)*time.Minute), true
}

// A routine's run goes on while uam continues its failed turn, and ends at
// its time limit when the wait takes longer.
func TestWaitingRetryKeepsARoutineRunGoing(t *testing.T) {
	t.Parallel()
	m, prov, _, project := newRoutineManager(t)
	r := mustRoutine(t, m, project, hourly("Deps check"))
	run := runNow(t, m, project, r.ID)
	failTurn(taskConv(t, prov, run.TaskID), agentapi.ErrorRateLimit)
	waitUntil(t, "the retry", func() bool { return mustSummary(t, m, run.TaskID).Retry != nil })
	m.checkRoutines()
	if got := routine(t, m, project, r.ID).Runs[0]; got.Outcome != RunRunning {
		t.Fatalf("while waiting the run is %+v", got)
	}
	startedLongAgo(m, r)
	m.checkRoutines()
	if got := routine(t, m, project, r.ID).Runs[0]; got.Outcome != RunTimeLimit || mustSummary(t, m, run.TaskID).Retry != nil {
		t.Fatalf("past its limit the run is %+v, retry %+v", got, mustSummary(t, m, run.TaskID).Retry)
	}
}

// needs is how many Threads need the owner.
func needs(m *Manager) int { m.mu.Lock(); defer m.mu.Unlock(); return m.needsYouLocked() }

// told is what a creator was told and is yet to be told of the Threads it
// started.
func told(t *testing.T, m *Manager, id string) string {
	t.Helper()
	m.mu.Lock()
	defer m.mu.Unlock()
	var notes []string
	for _, n := range m.sessions[id].family.childNotes {
		notes = append(notes, n.Text)
	}
	return strings.Join(notes, "|")
}

// A continuation on its way, or refused with tries left, is still the retry:
// the Thread has not failed for its row, its notices or its creator.
func TestARetryOnItsWayHasNotEndedTheTurn(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := createSession(t, m, prov)
	child, childConv := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","name":"One"}`, namedProject(t, m, "Target")))
	mustSubmit(t, m, child.ID, "mine", mustUUID(t), ModeQueue, SubmissionQueued)
	failTurn(childConv, agentapi.ErrorRateLimit)
	waits := func(when string, attempt int) {
		t.Helper()
		d := detail(t, m, child.ID)
		if d.Retry == nil || d.Retry.Attempt != attempt || queueTexts(d) != "mine" || told(t, m, caller.ID) != "" || needs(m) != 0 || countOf(m, "notices_"+noticeFailed) != 0 {
			t.Fatalf("%s: retry %+v, queue %q, creator told %q, %d need the owner, %d alerts", when, d.Retry, queueTexts(d), told(t, m, caller.ID), needs(m), countOf(m, "notices_"+noticeFailed))
		}
	}
	waits("waiting", 1)
	s := mustLookup(t, m, child.ID)
	s.op.Lock() // as a commit or a slow open holds it
	r, sent := pendingRetry(m, child.ID), make(chan struct{})
	go func() { defer close(sent); m.sendRetry(s, r) }()
	for range 20 {
		waits("on its way", 1)
		time.Sleep(5 * time.Millisecond)
	}
	childConv.SetSendHook(func(context.Context, string) error { return errors.New("not now") })
	s.op.Unlock()
	<-sent
	quiet(m, child.ID)
	waits("refused", 2)
	if d := detail(t, m, child.ID); d.State != StateFailed || d.FailureKind != string(agentapi.ErrorRateLimit) || !d.QueuePaused {
		t.Fatalf("state %s, kind %q, paused %t", d.State, d.FailureKind, d.QueuePaused)
	}
	childConv.SetSendHook(nil)
	fireRetry(t, m, child.ID)
	waitUntil(t, "the continuation", func() bool { return mustSummary(t, m, child.ID).State == StateWorking })
	finishTurn(childConv, "c", "Done.")
	waitUntil(t, "the end", func() bool { return strings.Count(told(t, m, caller.ID), "ended its turn") == 1 })
	if got := told(t, m, caller.ID); !strings.Contains(got, "ended its turn: completed") {
		t.Fatalf("the creator was told %q", got)
	}
}

// A retry that waiting cannot help, or without tries left, ends as a failed
// turn: the owner and the creator hear it once, and the owner's queue is as
// it was, paused.
func TestARetryUAMGivesUpIsAFailedTurn(t *testing.T) {
	t.Parallel()
	for _, why := range []string{"signed out", "refused each time", "maybe sent"} {
		t.Run(why, func(t *testing.T) {
			t.Parallel()
			m, prov, _ := newTestManager(t)
			caller, conv := createSession(t, m, prov)
			child, childConv := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","name":"One"}`, namedProject(t, m, "Target")))
			mustSubmit(t, m, child.ID, "mine", mustUUID(t), ModeQueue, SubmissionQueued)
			before := len(childConv.Sends())
			failTurn(childConv, agentapi.ErrorRateLimit)
			tries := 1
			switch why {
			case "signed out":
				m.mu.Lock()
				info := m.infos[prov.Name()]
				info.Available, info.SignedOut = false, true
				m.infos[prov.Name()] = info
				m.mu.Unlock()
				prov.SetCheckError(agentapi.ErrSignedOut)
			case "refused each time":
				tries = len(retryWaits)
				childConv.SetSendHook(func(context.Context, string) error { return errors.New("not now") })
			case "maybe sent":
				childConv.SetSendHook(func(context.Context, string) error { return agentapi.ErrSubmissionUncertain })
			}
			m.MarkRead([]string{child.ID})
			for i := range tries {
				if n := countOf(m, "notices_"+noticeFailed); n != 0 {
					t.Fatalf("%d alerts before try %d", n, i+1)
				}
				fireRetry(t, m, child.ID)
				quiet(m, child.ID)
			}
			d := detail(t, m, child.ID)
			if d.Retry != nil || d.State != StateFailed || queueTexts(d) != "mine" || !d.QueuePaused {
				t.Fatalf("retry %+v, state %s, queue %q, paused %t", d.Retry, d.State, queueTexts(d), d.QueuePaused)
			}
			if why == "signed out" && len(childConv.Sends()) != before {
				t.Fatalf("sent %q while signed out", childConv.Sends())
			}
			if n := countOf(m, "notices_"+noticeFailed); n != 1 || needs(m) != 1 {
				t.Errorf("%d alerts, %d need the owner", n, needs(m))
			}
			if got := told(t, m, caller.ID); strings.Count(got, "ended its turn: failed") != 1 {
				t.Errorf("the creator was told %q", got)
			}
		})
	}
}

// A timer that fires while uam stops leaves the wait for the next start.
func TestARetryDueWhileUAMStopsIsKept(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	failTurn(conv, agentapi.ErrorRateLimit)
	s, r := mustLookup(t, m, sum.ID), pendingRetry(m, sum.ID)
	conv.SetCloseHook(func(context.Context) { m.sendRetry(s, r) })
	noErr(t, m.Shutdown(context.Background()))
	if rec, _ := loadRecord(t, st, prov.Name(), sum.ID); rec.Web.Retry == nil || rec.Web.Retry.Attempt != 1 {
		t.Fatalf("saved wait = %+v", rec.Web.Retry)
	}
}

// The creator hears the end of a turn whose wait ended after a restart,
// dropped by uam at the start or stopped by the owner.
func TestARetryThatEndsAfterARestartTellsTheCreator(t *testing.T) {
	t.Parallel()
	for _, dropped := range []bool{true, false} {
		t.Run(fmt.Sprintf("dropped=%t", dropped), func(t *testing.T) {
			t.Parallel()
			m, prov, st := newTestManager(t)
			caller, conv := createSession(t, m, prov)
			child, childConv := spawnOK(t, m, prov, conv, "call-1", fmt.Sprintf(`{"project":%q,"prompt":"go","name":"One"}`, namedProject(t, m, "Target")))
			failTurn(childConv, agentapi.ErrorRateLimit)
			noErr(t, m.Shutdown(context.Background()))
			if dropped {
				noErr(t, st.Update(func(cfg *store.Config) error { cfg.WebSettings.FailureRetry = new(false); return nil }))
			}
			next := startManager(t, st, agenttest.NewProvider("fake", allCaps))
			if !dropped {
				if got := told(t, next, caller.ID); got != "" || mustSummary(t, next, child.ID).Retry == nil {
					t.Fatalf("while waiting the creator was told %q", got)
				}
				_, err := next.Cancel(child.ID)
				noErr(t, err)
			}
			if got := told(t, next, caller.ID); strings.Count(got, "ended its turn: failed") != 1 {
				t.Fatalf("the creator was told %q", got)
			}
		})
	}
}

// A routine's time limit comes before a retry: none is sent past it, also
// right after a start, and the owner hears that the run failed.
func TestNoRetryPastARoutinesTimeLimit(t *testing.T) {
	t.Parallel()
	for _, restart := range []bool{false, true} {
		t.Run(fmt.Sprintf("restart=%t", restart), func(t *testing.T) {
			t.Parallel()
			m, prov, st, project := newRoutineManager(t)
			r := mustRoutine(t, m, project, hourly("Deps check"))
			run := runNow(t, m, project, r.ID)
			conv := taskConv(t, prov, run.TaskID)
			failTurn(conv, agentapi.ErrorRateLimit)
			waitUntil(t, "the retry", func() bool { return pendingRetry(m, run.TaskID) != nil })
			if restart {
				m, prov = restartWaiting(t, m, st, conv.ID(), time.Now().Add(time.Duration(r.MaxMinutes+1)*time.Minute))
			} else {
				startedLongAgo(m, r)
			}
			if w := pendingRetry(m, run.TaskID); w != nil {
				m.sendRetry(mustLookup(t, m, run.TaskID), w)
			}
			m.checkRoutines()
			if got := routine(t, m, project, r.ID).Runs[0]; got.Outcome != RunTimeLimit || mustSummary(t, m, run.TaskID).Retry != nil {
				t.Fatalf("past its limit the run is %+v", got)
			}
			if c := prov.Last(); c != nil && slices.Contains(c.Sends(), rateContinuation) {
				t.Fatalf("sends = %q", c.Sends())
			}
			if n := countOf(m, "notices_"+noticeFailed); n != 1 {
				t.Errorf("%d alerts", n)
			}
		})
	}
}

// The start that was waiting for space ends the wait of no failed turn: not
// when uam stops at that moment, as the next start goes on with it, and not one
// of a turn that failed since.
func TestTheLineOpensWithoutLosingARetry(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	failTurn(conv, agentapi.ErrorRateLimit)
	waitUntil(t, "the retry", func() bool { return pendingRetry(m, sum.ID) != nil })
	noErr(t, m.Shutdown(context.Background()))
	noErr(t, st.Update(func(cfg *store.Config) error {
		cfg.Sessions[store.Key("fake", sum.ID)].Web.Retry.At = time.Now().Add(-time.Hour)
		return nil
	}))
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(sum.ConversationID, nil)
	fillDisk(t, st)
	m = startManager(t, st, p)
	loaded := pendingRetry(m, sum.ID)
	if loaded == nil {
		t.Fatal("no retry was loaded")
	}
	stop := func(closed bool) {
		m.mu.Lock()
		defer m.mu.Unlock()
		m.closed = closed
	}
	stop(true)
	m.openLine(nil)
	stop(false)
	if got := pendingRetry(m, sum.ID); got != loaded {
		t.Fatalf("after the end of uam the retry is %+v, was %+v", got, loaded)
	}

	newer := &FailureRetry{At: time.Now().Add(-time.Minute), Attempt: 2, Of: 3}
	setSession(m, sum.ID, func(s *webSession) {
		m.retryTimerLocked(s, newer, time.Hour) // its send is on its way
		s.retry.pending = newer
	})
	m.openLine(nil)
	if got := pendingRetry(m, sum.ID); got != newer {
		t.Fatalf("the retry of the later turn is %+v, was %+v", got, newer)
	}
}
