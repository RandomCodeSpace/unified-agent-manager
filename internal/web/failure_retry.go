package web

import (
	"cmp"
	"fmt"
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// Failure recovery (docs/guide/conversation.md "Failure recovery"): with the
// setting on, a turn that failed on a rate limit is continued after a wait,
// up to len(retryWaits) times in a row; one that failed on a full context is
// compacted, then continued once. The continuation never repeats the failed
// prompt: the conversation still holds it.
var retryWaits = []time.Duration{30 * time.Second, 2 * time.Minute, 5 * time.Minute}

const (
	// retryRequestPrefix marks the continuation uam sends; no owner
	// request ID (a UUID) has it.
	retryRequestPrefix = "uam-retry-"
	retryPrompt        = "Continue where you stopped; the last turn hit %s."
)

// retryCause is a failure kind that gets a continuation, in plain words.
func retryCause(kind agentapi.ErrorKind) string {
	if kind == agentapi.ErrorContextLimit {
		return "the context limit"
	}
	return "a rate limit"
}

// FailureRetry is a failed turn's continuation uam will send: at At, the
// Attempt-th of Of in a row.
type FailureRetry struct {
	At      time.Time `json:"at"`
	Attempt int       `json:"attempt"`
	Of      int       `json:"of"`
}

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

// scheduleRetryLocked arms the continuation of s's turn that just failed,
// while the setting is on and its retries in a row are not used up. Past
// them the Thread stays failed with its queue paused, as with the setting
// off. The caller holds mu.
func (m *Manager) scheduleRetryLocked(s *webSession) {
	of := retriesFor(s.failKind)
	if !m.settings.FailureRetry || s.retries >= of || !m.retryOpenLocked(s) {
		return
	}
	wait := retryWaits[s.retries]
	if s.failKind == agentapi.ErrorContextLimit {
		wait = 0 // the compaction is what it waits for
	}
	r := &FailureRetry{At: m.now().Add(wait), Attempt: s.retries + 1, Of: of}
	s.retry = r
	s.retryTimer = time.AfterFunc(wait, func() {
		defer log.Recover("failure retry", &m.mu)
		m.sendRetry(s, r)
	})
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
	if err != nil || !m.settings.FailureRetry || !m.retryOpenLocked(s) || len(s.queue) >= maxQueue {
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
