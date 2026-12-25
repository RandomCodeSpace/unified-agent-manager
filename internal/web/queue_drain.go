package web

import (
	"errors"
	"slices"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// queueHeldLocked is why nothing of s's queue can be sent now, "" when its head
// may go. The caller holds mu.
func (m *Manager) queueHeldLocked(s *webSession) string {
	switch {
	case len(s.queue.prompts) == 0:
		return "nothing to send"
	case m.closed:
		return "UAM stops"
	case s.removed:
		return "the thread is deleted"
	case s.retry.due:
		return "a retry goes first"
	case m.backups.hold != nil:
		return "a backup runs"
	case s.queue.paused && !s.queue.prompts[0].Waits:
		return "the queue is paused"
	case s.queue.sending != nil:
		return "another message is on its way"
	case busy(s.state()):
		return "the thread is busy"
	case s.budget.limit.Reached:
		return "the budget is reached"
	case s.compaction.running && s.conv != nil:
		return "a compaction runs"
	}
	return ""
}

// kickDrainLocked has the queue's head sent once nothing else holds s.op.
// The drain checks everything again first, so a spare kick is harmless. Before
// the start is saved nothing goes: openLine kicks every queue then.
func (m *Manager) kickDrainLocked(s *webSession) {
	if m.closed || !m.lineOpen || s.removed || len(s.queue.prompts) == 0 || s.queue.paused && !s.queue.prompts[0].Waits {
		return
	}
	m.wg.Add(1)
	go func() {
		defer log.Recover("queue drain", &m.mu)
		defer m.wg.Done()
		m.drain(s)
	}()
}

// drain sends the queue's head through the normal submit path, with its own
// request ID, when no turn is running. The head leaves the queue before it is
// sent: from then on it cannot be cancelled, and it is never resent. A peer
// message or reply may join a working turn while the owner has nothing queued.
func (m *Manager) drain(s *webSession) {
	s.op.Lock()
	defer s.op.Unlock()
	m.awaitConfirmed(s) // that message may come back before the head
	m.mu.Lock()
	m.awaitQueueLocked(s)
	if reqID := m.steerablePeerLocked(s); reqID != "" {
		m.mu.Unlock()
		if err := m.steerQueued(s, reqID, true); err != nil {
			// It stays queued for the next turn.
			log.Debug("peer prompt not steered", "thread", s.id, "request", reqID, "error", err)
		}
		return
	}
	// A compaction that holds the conversation holds the queue, and so does a
	// backup: its end kicks the drain again. A due retry goes first.
	if why := m.queueHeldLocked(s); why != "" {
		if len(s.queue.prompts) > 0 {
			m.logHeldLocked(s, s.queue.prompts[0].RequestID, why)
		}
		m.mu.Unlock()
		return
	}
	before := m.summaryLocked(s)
	if !m.headMayGoLocked(s, before) {
		m.mu.Unlock()
		return
	}
	head := s.queue.prompts[0]
	autopilot := (head.Routine || head.autopilot && m.settings.Autopilot) && (s.conv == nil || s.execution.autopilotGen != s.gen)
	s.queue.refused = false
	if head.CompactFirst {
		m.logHeldLocked(s, head.RequestID, "the conversation is compacted first")
		s.limit.starting = true
		m.changedLocked(s, before)
		m.mu.Unlock()
		defer m.releasePlace(s)
		m.compactFirst(s, head)
		return
	}
	if r := head.resume; r != nil {
		// Sent once or dropped, as at a start without a limit.
		s.limit.starting = true
		s.limit.startAfter, s.limit.placed = nil, false
		s.queue.takeResumeLocked()
		s.resume.interrupted = r
		m.changedLocked(s, before)
		m.mu.Unlock()
		defer m.releasePlace(s)
		m.sendContinuation(*r)
		m.mu.Lock()
		defer m.mu.Unlock()
		m.kickDrainLocked(s)
		return
	}
	in := head.input()
	if head.wakes() {
		in.woke = m.wokeLocked(s)
	}
	s.queue.sending = &head
	s.limit.startAfter, s.limit.placed = nil, false
	s.queue.prompts = slices.Delete(s.queue.prompts, 0, 1)
	s.queue.changed = true
	m.changedLocked(s, before)
	m.mu.Unlock()
	// Not held now. A Stop from here on holds it: send checks again.
	if head.From != nil && m.dropBlockedHead(s, &head) {
		return
	}
	sub, err := m.sendHead(s, &head, in, autopilot)
	m.headSent(s, &head, sub, err)
}

// headMayGoLocked reports whether the head of s's queue is sent now: a turn of
// it starts, or its compaction. If not, the log says why the head waits, or it
// is no longer needed and left the queue. before is the Thread as the drain
// found it. The caller holds s.op and mu.
func (m *Manager) headMayGoLocked(s *webSession, before SessionSummary) bool {
	if s.heldForAnswer(&s.queue.prompts[0]) {
		// The owner's message goes at once all the same, past what waits.
		i := slices.IndexFunc(s.queue.prompts, func(q QueuedPrompt) bool { return !s.heldForAnswer(&q) && (q.Waits || !s.queue.paused) })
		if i < 0 {
			m.logHeldLocked(s, s.queue.prompts[0].RequestID, "the answer to another thread goes first")
			return false
		}
		q := s.queue.prompts[i]
		s.queue.prompts = slices.Insert(slices.Delete(s.queue.prompts, i, i+1), 0, q)
		s.queue.changed = true
		m.changedLocked(s, before)
	}
	reqID := s.queue.prompts[0].RequestID
	if s.stop.ownerSeq > s.queue.prompts[0].stopMark {
		// The owner stopped the Thread: what was queued before that, and
		// whatever uam or another Thread queued, waits, paused, until the
		// owner resumes the queue.
		m.logHeldLocked(s, reqID, "the owner stopped the thread")
		m.pauseQueueLocked(s)
		m.changedLocked(s, before)
		return false
	}
	if s.mayBeUsed(&s.queue.prompts[0]) {
		m.logHeldLocked(s, reqID, "a turn gave it back, and the agent may have used it since")
		m.pauseQueueLocked(s)
		m.changedLocked(s, before)
		return false
	}
	if m.mayStartLocked(s, &s.queue.prompts[0]) && m.joinSetupLocked(s) {
		// Its end drains the queue.
		m.logHeldLocked(s, reqID, "the worktree is set up first")
		return false
	}
	if s.queue.prompts[0].wakes() && !hasWakeNote(s) {
		// An earlier turn delivered the notes this wake turn was for.
		m.logDroppedLocked(s, reqID, "an earlier turn had its notes")
		s.queue.prompts = slices.Delete(s.queue.prompts, 0, 1)
		s.queue.changed = true
		m.changedLocked(s, before)
		m.childEndOwedLocked(s)
		m.kickDrainLocked(s)
		return false
	}
	if m.dropStaleResumeLocked(s) {
		m.logDroppedLocked(s, reqID, "the interrupted turn is not continued any more")
		m.kickDrainLocked(s)
		return false
	}
	if !m.mayStartLocked(s, &s.queue.prompts[0]) {
		m.holdHeadLocked(s)
		m.logHeldLocked(s, reqID, "waits to start, "+m.waitingLocked(s).Reason)
		return false
	}
	if s.queue.prompts[0].SpecKit != "" {
		m.logHeldLocked(s, reqID, "Spec Kit is prepared first")
		m.startSpecKitLocked(s)
		return false
	}
	return true
}

// input is what send gets of the queued q.
func (q *QueuedPrompt) input() turnInput {
	in := turnInput{text: q.Text, files: q.Files, settings: &q.Settings, stopMark: q.stopMark, ci: q.CI, launch: q.Launch, routine: q.Routine}
	for _, a := range q.Attachments {
		in.attachments = append(in.attachments, a.ID)
	}
	if q.From != nil {
		// Another Thread's message runs on this Thread's current settings.
		in.settings, in.peer = nil, q.From
	}
	return in
}

// dropBlockedHead drops head, another Thread's message, when that Thread may
// not send it now, and reports whether it did. The caller holds s.op.
func (m *Manager) dropBlockedHead(s *webSession, head *QueuedPrompt) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	why := m.peerBlockedLocked(s, head.From)
	if why == "" {
		return false
	}
	before := m.summaryLocked(s)
	m.peerEndLocked(head.From, peerFailure(head.From), why)
	m.logDroppedLocked(s, head.RequestID, "its sender may not send it now")
	s.queue.sending = nil
	m.changedLocked(s, before)
	m.kickDrainLocked(s)
	m.startWaitingLocked()
	return true
}

// sendHead sends head as in. autopilot has Autopilot turned on first: the one
// its launch turned on ended with its conversation, also when a page has opened
// that again since. The caller holds s.op.
func (m *Manager) sendHead(s *webSession, head *QueuedPrompt, in turnInput, autopilot bool) (Submission, error) {
	if autopilot {
		failed := m.openLocked(s, true)
		if failed == nil {
			failed = m.startAutopilotLocked(s, head.stopMark)
		}
		if failed != nil {
			m.mu.Lock()
			stopped := s.stop.ownerSeq > head.stopMark || errors.Is(failed, errStoppedFirst)
			m.mu.Unlock()
			switch {
			case stopped:
				return Submission{}, errStoppedFirst
			case !head.Routine: // the owner's message stays in the queue
				return Submission{}, failed
			}
			return m.unsent(s, head.RequestID, "autopilot could not be turned on, so the run did not start: "+shortError(failed))
		}
	}
	return m.send(s, in, head.RequestID)
}

// headSent ends the drain's send of head, which sub and err tell the outcome
// of: with an error nothing was sent, and head is dropped or back in the queue.
// The caller holds s.op.
func (m *Manager) headSent(s *webSession, head *QueuedPrompt, sub Submission, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	onWay := m.summaryLocked(s)
	s.queue.sending = nil
	// The place is free again unless the turn started.
	defer m.startWaitingLocked()
	// Published last: a head that comes back is in the queue again by then.
	defer m.changedLocked(s, onWay)
	var blocked peerBlockedError
	switch {
	case err == nil:
		if head.From != nil && sub.Status != SubmissionAccepted && sub.Status != SubmissionUncertain {
			m.peerEndLocked(head.From, peerFailure(head.From), sub.Error)
		}
	case errors.As(err, &blocked):
		// Refused at its commit point: it is dropped, and the queue goes on.
		before := m.summaryLocked(s)
		m.peerEndLocked(head.From, peerFailure(head.From), string(blocked))
		m.changedLocked(s, before)
		m.logDroppedLocked(s, head.RequestID, "its sender may not send it now")
		m.kickDrainLocked(s)
	case errors.Is(err, errShipStopped):
		// The owner stopped the Ship it is from: it is gone.
		m.logDroppedLocked(s, head.RequestID, "the owner stopped its Ship")
		m.kickDrainLocked(s)
	case head.From != nil && !m.peerOpenLocked(head.From):
		m.logDroppedLocked(s, head.RequestID, "its sender does not wait for it any more")
		m.kickDrainLocked(s)
	case s.sends.usedNow == head.RequestID:
		// The provider began a turn with it by itself, which is why it refused.
		m.noteSubmissionLocked(s, Submission{RequestID: head.RequestID, Status: SubmissionAccepted, Time: m.now()})
		m.persistLocked(s)
	case !s.removed:
		m.headBackLocked(s, head, err)
	}
}

// headBackLocked puts head, which was not sent for err, back at the front of the
// queue. The caller holds mu.
func (m *Manager) headBackLocked(s *webSession, head *QueuedPrompt, err error) {
	before := m.summaryLocked(s)
	s.queue.prompts = slices.Insert(s.queue.prompts, 0, *head)
	s.queue.changed = true
	m.logThread(s.id, "message back in the queue", "request", head.RequestID, "by", s.senderLocked(turnInput{}, head.RequestID), "reason", feature.Reason(err))
	s.queue.refused = errors.Is(err, errProviderBusy)
	// A running turn, budget or worktree setup has its own drain
	// trigger. Other failures need an explicit Resume, not an
	// immediate retry.
	wait := errors.Is(err, errTurnRunning) || errors.Is(err, errProviderBusy) || errors.Is(err, errBudgetReached) || errors.Is(err, errSettingUp)
	if s.base == StateClosed || !wait {
		m.pauseQueueLocked(s)
	}
	if s.budget.limit.Reached {
		m.dropAtBudgetLocked(s)
	}
	m.changedLocked(s, before)
	if errors.Is(err, errSettingUp) {
		// The setup may have ended while the queue was empty.
		m.kickDrainLocked(s)
	}
}
