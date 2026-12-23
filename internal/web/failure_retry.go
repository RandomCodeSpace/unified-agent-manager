package web

import (
	"cmp"
	"fmt"
	"math/rand/v2"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Failure recovery (docs/guide/conversation.md "Failure recovery"): unless
// the owner turned it off, a turn that failed on a rate limit is continued
// after a wait, up to len(retryWaits) times in a row; one that failed on a
// full context is compacted, then continued once. The wait lasts until the
// reset the provider reported, else retryWaits. The continuation never
// repeats the failed prompt: the conversation still holds it.
var retryWaits = []time.Duration{30 * time.Second, 2 * time.Minute, 5 * time.Minute}

const (
	// retryRequestPrefix marks the continuation uam sends; no owner
	// request ID (a UUID) has it.
	retryRequestPrefix = "uam-retry-"
	retryPrompt        = "Continue where you stopped; the last turn hit %s."
	// maxRetryWait is the longest wait for a reported reset.
	maxRetryWait = 24 * time.Hour
	// retrySpread is the random part of a wait for a reset, so Threads that
	// share the limit do not come back together.
	retrySpread = 30 * time.Second
)

// retryCause is a failure kind that gets a continuation, in plain words.
func retryCause(kind agentapi.ErrorKind) string {
	if kind == agentapi.ErrorContextLimit {
		return "the context limit"
	}
	return "a rate limit"
}

// FailureRetry is a failed turn's continuation uam will send.
type FailureRetry = store.WebRetry

// retriesFailures reports whether failed turns are continued.
func (s Settings) retriesFailures() bool { return s.FailureRetry == nil || *s.FailureRetry }

// retriesFor is how many continuations in a row a failure of kind gets; 0
// for a failure that waiting does not fix.
func retriesFor(kind agentapi.ErrorKind) int {
	switch kind {
	case agentapi.ErrorRateLimit:
		return len(retryWaits)
	case agentapi.ErrorContextLimit:
		return 1
	}
	return 0
}

// scheduleRetryLocked arms the continuation of s's turn that just failed as
// f says, unless the setting is off or its retries in a row are used up.
// Past them the Thread stays failed with its queue paused, as with the
// setting off. The caller holds mu.
func (m *Manager) scheduleRetryLocked(s *webSession, f agentapi.TurnFailure) {
	of := retriesFor(s.failKind)
	if !m.settings.retriesFailures() || s.retries >= of || !m.retryOpenLocked(s) {
		return
	}
	now := m.now()
	at := now.Add(retryWaits[s.retries])
	switch {
	case s.failKind == agentapi.ErrorContextLimit:
		at = now // the compaction is what it waits for
	case f.ResetAt.Sub(now) > maxRetryWait:
		return
	case !f.ResetAt.IsZero():
		at = afterReset(f.ResetAt, now)
	case strings.Contains(f.Code, "weekly"):
		return // it does not lift within retryWaits
	}
	m.armRetryLocked(s, &FailureRetry{At: at.Round(0), Attempt: s.retries + 1, Of: of})
}

// afterReset is when to go on after a limit that lifts at reset, or lifted
// before now.
func afterReset(reset, now time.Time) time.Time {
	if reset.Before(now) {
		reset = now
	}
	return reset.Add(rand.N(retrySpread)) // #nosec G404 -- spreads load, no secret.
}

// armRetryLocked has r sent when it is due. It looks at the clock each
// minute: a timer stands still while the machine sleeps. The caller holds
// mu.
func (m *Manager) armRetryLocked(s *webSession, r *FailureRetry) {
	s.retry = r
	s.retryTimer = time.AfterFunc(min(r.At.Sub(m.now()), time.Minute), func() {
		defer log.Recover("failure retry", &m.mu)
		m.mu.Lock()
		early := s.retry == r && !m.closed && m.now().Before(r.At)
		if early {
			m.armRetryLocked(s, r)
		}
		m.mu.Unlock()
		if !early {
			m.sendRetry(s, r)
		}
	})
}

// loadedRetry checks the saved wait of a Thread that loads in state after a
// failure of kind; nil for none.
func loadedRetry(r *store.WebRetry, state string, kind agentapi.ErrorKind) *FailureRetry {
	if r == nil || state != StateFailed || r.At.IsZero() || r.Attempt < 1 || r.Attempt > retriesFor(kind) {
		return nil
	}
	c := *r
	return &c
}

// restoreRetryLocked goes on with the wait s loaded with. One that fell due
// while uam was down is sent shortly after the start. The caller holds mu.
func (m *Manager) restoreRetryLocked(s *webSession) {
	r := s.retry
	if r == nil {
		return
	}
	if !m.settings.retriesFailures() || !m.retryOpenLocked(s) || m.uamSendGuardLocked(s) != nil {
		m.cancelRetryLocked(s, "")
		m.persistLocked(s)
		return
	}
	if now := m.now(); r.At.Before(now) {
		r = &FailureRetry{At: afterReset(now, now), Attempt: r.Attempt, Of: r.Of}
	}
	m.armRetryLocked(s, r)
}

// endRetriesLocked drops every waiting continuation: the setting went off.
// The caller holds mu.
func (m *Manager) endRetriesLocked() {
	for _, s := range m.sessions {
		if s.retry != nil {
			before := m.summaryLocked(s)
			m.cancelRetryLocked(s, "")
			m.changedLocked(s, before)
		}
	}
}

// retryOpenLocked reports whether a continuation may be sent to s: the
// Thread is active and failed, with no Stop of the owner's held and no
// budget reached. The caller holds mu.
func (m *Manager) retryOpenLocked(s *webSession) bool {
	return !m.closed && !s.removed && s.stage == StageActive && s.state() == StateFailed && s.ownerStop == 0 && !s.budget.Reached && s.wrap == nil
}

// sendRetry puts the continuation r stands for at the head of s's queue and
// lets the queue go on, so what the owner queued follows it as it would
// have followed the failed turn.
func (m *Manager) sendRetry(s *webSession, r *FailureRetry) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.retry != r {
		return
	}
	before := m.summaryLocked(s)
	s.retry, s.retryTimer = nil, nil
	defer m.changedLocked(s, before)
	id, err := newUUID()
	if err != nil || !m.settings.retriesFailures() || !m.retryOpenLocked(s) || len(s.queue) >= maxQueue {
		return
	}
	s.retries++
	s.queue = slices.Insert(s.queue, 0, QueuedPrompt{RequestID: retryRequestPrefix + id, Text: fmt.Sprintf(retryPrompt, retryCause(s.failKind)), QueuedAt: m.now(),
		Settings: PromptSettings{Model: s.model, Effort: s.effort, ContextSize: cmp.Or(s.contextSize, "default")}, CompactFirst: s.failKind == agentapi.ErrorContextLimit})
	s.queuePaused, s.queueChanged = false, true
	m.count("failure_retries")
	m.kickDrainLocked(s)
}

// cancelRetryLocked drops s's pending continuation. reqID is the prompt
// that takes its place, if any: one not from uam starts the retries in a
// row again. The caller holds mu.
func (m *Manager) cancelRetryLocked(s *webSession, reqID string) {
	if s.retryTimer != nil {
		s.retryTimer.Stop()
	}
	s.retry, s.retryTimer = nil, nil
	if reqID != "" && !isPeerRequest(reqID) {
		s.retries = 0
	}
}
