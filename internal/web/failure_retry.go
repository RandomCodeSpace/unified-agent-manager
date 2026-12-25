package web

import (
	"cmp"
	"errors"
	"fmt"
	"math/rand/v2"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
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

// threadRetry is the next try of a Thread's failed turn.
type threadRetry struct {
	// pending is the continuation of the failed turn that waits, timer sends
	// it, and count is how many were sent in a row.
	pending *FailureRetry
	timer   *time.Timer
	count   int
	// due is set while pending is due and waits for a place
	// (thread_limit.go).
	due bool
	// gaveUp is set while uam reports that it ended the wait itself
	// (giveUpRetryLocked).
	gaveUp bool
}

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
	if !m.settings.retriesFailures() || s.retry.count >= of || !m.retryOpenLocked(s) {
		return
	}
	now := m.now()
	at := now.Add(retryWaits[s.retry.count])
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
	held := s.queue.paused && s.queue.pausedIn != s.turn.provCount
	m.armRetryLocked(s, &FailureRetry{At: at.Round(0), Attempt: s.retry.count + 1, Of: of, Held: held})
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
	s.retry.pending = r
	m.retryTimerLocked(s, r, min(r.At.Sub(m.now()), time.Minute))
}

// retryTimerLocked has r looked at after wait. The caller holds mu.
func (m *Manager) retryTimerLocked(s *webSession, r *FailureRetry, wait time.Duration) {
	if s.retry.timer != nil {
		s.retry.timer.Stop()
	}
	s.retry.timer = time.AfterFunc(wait, func() {
		defer log.Recover("failure retry", &m.mu)
		m.mu.Lock()
		early := s.retry.pending == r && !m.closed && m.now().Before(r.At)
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

// restoreRetryLocked goes on with the wait s loaded with, not with one of a
// turn that failed since. One that fell due while uam was down is sent shortly
// after the start. A message still to be checked goes first (checkSent). The
// caller holds mu.
func (m *Manager) restoreRetryLocked(s *webSession) {
	r := s.retry.pending
	if r == nil || s.retry.timer != nil || s.retry.due || s.sends.unconfirmed != nil {
		return
	}
	if !m.settings.retriesFailures() || !m.retryOpenLocked(s) || m.uamSendGuardLocked(s) != nil {
		m.giveUpRetryLocked(s)
		return
	}
	if now := m.now(); r.At.Before(now) {
		if m.settings.ThreadLimit > 0 {
			// The line spreads them, and this one keeps its place there.
			s.retry.due = true
			return
		}
		r = &FailureRetry{At: afterReset(now, now), Attempt: r.Attempt, Of: r.Of, Held: r.Held}
	}
	m.armRetryLocked(s, r)
}

// endRetriesLocked drops every waiting continuation: the setting went off.
// The caller holds mu.
func (m *Manager) endRetriesLocked() {
	for _, s := range m.sessions {
		if s.retry.pending != nil {
			before := m.summaryLocked(s)
			s.retry.cancelLocked(false)
			m.changedLocked(s, before)
		}
	}
}

// retryOpenLocked reports whether a continuation may be sent to s: the
// Thread is active and failed, with no Stop of the owner's held and no
// budget reached. The caller holds mu.
func (m *Manager) retryOpenLocked(s *webSession) bool {
	return !m.closed && !s.removed && s.stage == StageActive && s.state() == StateFailed && s.stop.ownerSeq == 0 && !s.budget.limit.Reached && s.budget.wrap == nil
}

// sendRetry sends the continuation r stands for and lets the queue go on
// after it, so what the owner queued follows it as it would have followed the
// failed turn. A queue that was paused before that turn, or holds a message that
// may have arrived, waits for the owner. The continuation never enters the queue, and s.retry.pending stays until the send is
// committed (send): until then the failed turn has not ended, for the Thread's
// row, its notices and its creator. While the limit of working Threads leaves
// no place, r waits in its line (webSession.retry.due).
func (m *Manager) sendRetry(s *webSession, r *FailureRetry) {
	m.mu.Lock()
	if m.closed || s.retry.pending != r {
		m.mu.Unlock() // a stopping service keeps r for the next start
		return
	}
	m.wg.Add(1)
	m.mu.Unlock()
	defer m.wg.Done()
	s.op.Lock()
	defer s.op.Unlock()
	over := m.routineOverLimit(s)
	m.mu.Lock()
	switch {
	case m.closed || s.retry.pending != r:
		m.mu.Unlock()
		return
	case over:
		// The run ends at its limit, and this wait with it (RunProgress).
		m.retryTimerLocked(s, r, time.Minute)
		m.mu.Unlock()
		m.kickRoutines()
		return
	case !m.retryOpenLocked(s):
		m.giveUpRetryLocked(s)
		m.mu.Unlock()
		return
	case !m.mayStartLocked(s, s.retryPrompt()):
		if !s.retry.due {
			before := m.summaryLocked(s)
			s.retry.due, m.lineUsed = true, true
			m.changedLocked(s, before)
		}
		m.mu.Unlock()
		return
	}
	defer m.releasePlace(s)
	before := m.summaryLocked(s)
	detail, kind := s.detail, s.failKind
	s.limit.starting, s.retry.due = true, false
	s.retry.count++
	if s.queue.paused && !r.Held && !s.uncheckedLocked() {
		s.queue.paused, s.queue.changed = false, true // before the send: a turn that fails at once pauses it again
	}
	m.changedLocked(s, before)
	m.mu.Unlock()
	m.count("failure_retries")

	var sub Submission
	signedOut := m.refuseSignedOut(s, nil)
	err := signedOut
	if err == nil && kind == agentapi.ErrorContextLimit {
		err = m.compactForRetry(s)
	}
	if err == nil {
		var id string
		if id, err = newUUID(); err == nil {
			sub, err = m.send(s, turnInput{text: fmt.Sprintf(retryPrompt, retryCause(kind)), retry: r}, retryRequestPrefix+id)
		}
	}
	if err == nil && sub.Status == SubmissionAccepted {
		return
	}
	log.Warn("could not continue a failed turn", "thread", s.id, "status", sub.Status, "reason", feature.Reason(err), "error", cmp.Or(err, errors.New(sub.Error)))
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return
	}
	before = m.summaryLocked(s)
	m.pauseQueueLocked(s)
	switch {
	case s.retry.pending != r: // the owner ended it, or a turn runs
		m.changedLocked(s, before)
	case signedOut != nil || sub.Status == SubmissionUncertain || s.retry.count >= r.Of || !m.retryOpenLocked(s):
		m.giveUpRetryLocked(s)
	default:
		// Another try. The Thread still failed for the reason it waits for.
		s.setBase(StateFailed, detail)
		s.failKind = kind
		m.armRetryLocked(s, &FailureRetry{At: m.now().Add(retryWaits[s.retry.count]).Round(0), Attempt: s.retry.count + 1, Of: r.Of, Held: r.Held})
		m.changedLocked(s, before)
	}
}

// compactForRetry compacts s's full context before its continuation, which
// would fail again without it. The caller holds s.op.
func (m *Manager) compactForRetry(s *webSession) error {
	id, err := newUUID()
	if err != nil {
		return err
	}
	sub, err := m.executeCommandLocked(s, CommandRequest{RequestID: id, Name: "compact"}, 0)
	if err == nil && sub.Status != SubmissionAccepted {
		err = errors.New(sub.Error)
	}
	return err
}

// giveUpRetryLocked ends s's wait because uam cannot go on with it: the turn
// has failed for good, which the owner and the Thread's creator hear now. The
// caller holds mu.
func (m *Manager) giveUpRetryLocked(s *webSession) {
	before := m.summaryLocked(s)
	s.retry.cancelLocked(false)
	s.retry.gaveUp = true
	m.changedLocked(s, before)
	s.retry.gaveUp = false
}

// cancelLocked drops the pending continuation for the owner's action or
// for the turn that takes its place; giveUpRetryLocked is for uam's own
// decision. The owner's message starts the retries in a row again. The caller
// holds mu.
func (retry *threadRetry) cancelLocked(owner bool) {
	if retry.timer != nil {
		retry.timer.Stop()
	}
	retry.pending, retry.timer, retry.due = nil, nil, false
	if owner {
		retry.count = 0
	}
}
