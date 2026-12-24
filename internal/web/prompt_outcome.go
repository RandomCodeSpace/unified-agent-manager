package web

import (
	"net/http"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// find is the latest prompt outcome kept for reqID.
func (sends *threadSends) find(reqID string) (Submission, bool) {
	for i := len(sends.submissions) - 1; i >= 0; i-- {
		if sends.submissions[i].RequestID == reqID {
			return sends.submissions[i], true
		}
	}
	return Submission{}, false
}

// findRequest returns the recorded outcome of reqID, or "queued" while it
// waits in the queue.
func (s *webSession) findRequest(reqID string) (Submission, bool) {
	for i := len(s.sends.ledger) - 1; i >= 0; i-- {
		if s.sends.ledger[i].RequestID == reqID {
			return s.sends.ledger[i], true
		}
	}
	if sub, ok := s.sends.find(reqID); ok {
		return sub, true
	}
	for _, q := range s.queue.prompts {
		if q.RequestID == reqID {
			return Submission{RequestID: reqID, Status: SubmissionQueued, Time: q.QueuedAt}, true
		}
	}
	return Submission{}, false
}

func (s *webSession) hasSubmission(reqID string) bool {
	_, ok := s.findRequest(reqID)
	return ok
}

// remember keeps sub for repeated request IDs, within maxSubmissions.
func (sends *threadSends) remember(sub Submission) {
	sends.submissions = append(sends.submissions, sub)
	if len(sends.submissions) > maxSubmissions {
		sends.submissions = append([]Submission(nil), sends.submissions[len(sends.submissions)-maxSubmissions:]...)
	}
}

// recordSubmission records a prompt's outcome. pauseQueue pauses a non-empty
// queue when the outcome is not accepted: queued work never follows a prompt
// that did not start its turn.
func (m *Manager) recordSubmission(s *webSession, reqID, status, msg string, pauseQueue bool) Submission {
	sub := Submission{RequestID: reqID, Status: status, Error: msg, Time: m.now()}
	m.mu.Lock()
	if slices.ContainsFunc(s.queue.prompts, func(q QueuedPrompt) bool { return q.RequestID == reqID }) {
		// The turn ended before the provider's call did, and the message is back
		// (backInQueueLocked): its next send is no repeat.
		m.mu.Unlock()
		sub.Status, sub.Error = SubmissionQueued, ""
		return sub
	}
	before := m.summaryLocked(s)
	if status == SubmissionUncertain && s.arrived(reqID) {
		status = SubmissionAccepted
		sub.Status, sub.Error = status, ""
	}
	m.noteSubmissionLocked(s, sub)
	if s.sends.message != nil && s.sends.message.RequestID == reqID && (status == SubmissionAccepted || !m.closed) {
		// What a stopping service cut off is decided at the next start.
		s.sends.message = nil
	}
	if pauseQueue && status != SubmissionAccepted {
		m.pauseQueueLocked(s)
	}
	m.changedLocked(s, before)
	m.mu.Unlock()
	// The request ID must be durable before the browser hears the outcome,
	// so a restarted service still recognizes a retry.
	if err := m.flush(); err != nil {
		log.Warn("persist web submission failed", "thread", s.id, "error", err)
	}
	return sub
}

// noteSubmissionLocked keeps sub as its request's outcome and, unless it is
// another Thread's message, as the owner's last one: the composer never shows
// another Thread's. The caller holds mu.
func (m *Manager) noteSubmissionLocked(s *webSession, sub Submission) {
	s.sends.remember(sub)
	if isPeerRequest(sub.RequestID) {
		return
	}
	s.sends.ledgerLocked(sub.RequestID, &sub)
	last := sub
	s.sends.last = &last
	m.broadcastSubmissionLocked(s, sub)
}

func (m *Manager) broadcastSubmissionLocked(s *webSession, sub Submission) {
	m.broadcastLocked("submission", s.id, func(seq uint64) any {
		return submissionEvent{Seq: seq, SessionID: s.id, Submission: sub}
	})
}

// reservePrompt saves reqID as uncertain before the provider is contacted, as
// executeCommand does for commands: a retry after a crash is answered from the
// record instead of being sent again. With saved, sent, the message itself, is
// saved with it, for the next start to decide on (sent_prompt.go).
// An error means nothing is reserved and nothing may be sent. A peer message
// is not reserved: it is never retried by its request ID, and a restart ends it
// as interrupted (loadMessagesLocked). reopen is set for a prompt that reopens a
// settled Thread: it is refused when a stop settled the Thread again.
func (m *Manager) reservePrompt(s *webSession, reqID string, sent *sentPrompt, saved, reopen bool) error {
	if strings.HasPrefix(reqID, retryRequestPrefix) {
		// The end of a failed turn's wait is saved before the send: a restart
		// does not continue the turn again.
		return m.saveState()
	}
	if isPeerRequest(reqID) {
		m.mu.Lock()
		waited := s.queue.sending != nil && s.queue.sending.Waits
		m.mu.Unlock()
		if waited {
			// It is saved while it waits to start (savedQueue): not after this.
			return m.saveState()
		}
		return nil
	}
	reserved := Submission{RequestID: reqID, Status: SubmissionUncertain, Error: "prompt outcome has not been confirmed; it will not be repeated", Time: m.now()}
	m.mu.Lock()
	if s.settle.reopening != nil {
		s.settle.reopening.reserved = reqID
	} else if reopen {
		m.mu.Unlock()
		return errShuttingDown
	}
	s.sends.ledgerLocked(reqID, &reserved)
	s.sends.message, s.sends.handed = nil, sent
	if saved {
		s.sends.message = sent
	}
	// Only saved: viewers hear the outcome, not the reservation.
	m.dirty[s.id] = struct{}{}
	m.mu.Unlock()
	err := m.saveState()
	if err != nil {
		m.unreserve(s, reqID)
	}
	return err
}

// unreserve drops reqID's reservation when the provider surely did not get the
// prompt, so a retry with the same request ID may send it.
func (m *Manager) unreserve(s *webSession, reqID string) {
	if isPeerRequest(reqID) {
		return
	}
	m.mu.Lock()
	s.sends.ledgerLocked(reqID, nil)
	s.sends.message = nil
	m.persistLocked(s)
	m.mu.Unlock()
}

func errNotReserved(err error) error {
	return newError(http.StatusServiceUnavailable, "the prompt was not sent: uam could not save its request: %s", shortError(err))
}
