package web

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/speckit"
)

// threadQueue is what waits for a Thread's agent.
type threadQueue struct {
	// prompts wait for the running turn, oldest first. The owner's are saved
	// with the Task (savedQueue) and come back paused after a restart;
	// another Thread's message is not.
	prompts []QueuedPrompt
	// saves counts the removals from the queue that are being saved: until
	// they are, each can still put its prompt back (queued, awaitQueueLocked).
	saves int
	// sending is the head removed for a send whose outcome is pending.
	sending *QueuedPrompt
	// paused keeps the queue from draining after a turn that did not
	// complete or a prompt that was not accepted, until the user resumes or
	// clears it. It is never set with an empty queue.
	paused bool
	// refused is set once the provider refused the head as busy: the end of
	// the provider's turn drains the queue.
	refused bool
	// changed tells changedLocked to publish the queue.
	changed bool
	// heldFor is the head and why it waits, as last logged (logHeldLocked).
	heldFor string
}

// snapshot is a copy of the prompts for a page.
func (queue *threadQueue) snapshot() []QueuedPrompt {
	return append([]QueuedPrompt{}, queue.prompts...)
}

// savedQueue is the part of the queue that is saved with the Task: the
// owner's prompts and what waits to start. Any other message of another
// Thread ends as interrupted when the service starts again (loadMessagesLocked),
// so it is left out. The head a drain took stays first until its request is
// in the ledger (reservePrompt), which then saves it as sent: a crash loses
// nothing on either side.
func (s *webSession) savedQueue() []QueuedPrompt {
	var out, queue []QueuedPrompt
	if h := s.takenHead(); h != nil {
		queue = append(queue, *h)
	}
	// Of the steers no record holds yet, one is saved as sent
	// (savedSentPrompt). After a crash the others wait for the owner.
	saved := s.savedSentPrompt()
	for _, p := range s.sends.steered {
		q := p.QueuedPrompt
		if saved != nil && saved.RequestID == q.RequestID {
			continue
		}
		q.Unchecked = true
		queue = append(queue, q)
	}
	kept := s.keptMessage()
	for _, q := range append(queue, s.queue.prompts...) {
		// A continuation has its own mark (queueResumeLocked), as the message
		// has that goes with one, and a reply ends with its message.
		if (q.From == nil || q.Waits && !q.From.Reply) && q.resume == nil && (kept == nil || q.RequestID != kept.RequestID) {
			out = append(out, q)
		}
	}
	return out
}

// queued reports whether prompts wait in s's queue, also while the removal of
// one is still being saved, which can put it back: nothing that waits for an
// empty queue goes until then, and removeQueued has it look again. The caller
// holds mu.
func (s *webSession) queued() bool { return len(s.queue.prompts) > 0 || s.queue.saves > 0 }

// awaitQueueLocked waits until every removal from s's queue is saved, or taken
// back: what sends from the queue, or past it, has to know its prompts and
// their order. That is short, as a send waits for the same saves. The caller
// holds mu, which is released meanwhile.
func (m *Manager) awaitQueueLocked(s *webSession) {
	for s.queue.saves > 0 {
		m.queueSaved.Wait()
	}
}

// takenHead is the owner's prompt a drain or resend took from the queue until
// its request is in the ledger, or it is back in the queue; nil for none.
func (s *webSession) takenHead() *QueuedPrompt {
	h := s.queue.sending
	if h == nil || isPeerRequest(h.RequestID) || slices.ContainsFunc(s.sends.ledger, func(sub Submission) bool { return sub.RequestID == h.RequestID }) ||
		slices.ContainsFunc(s.queue.prompts, func(q QueuedPrompt) bool { return q.RequestID == h.RequestID }) {
		return nil
	}
	return h
}

// loadedQueue is a saved queue made safe to hold: the owner's prompts, what
// waits to start, and with ship a running Ship's rounds, in order, each within
// the bounds it had to meet when it was queued. Its files, attachments and
// settings are checked again when it is sent.
func loadedQueue(saved json.RawMessage, ship bool) []QueuedPrompt {
	var stored, queue []QueuedPrompt
	if len(saved) == 0 || json.Unmarshal(saved, &stored) != nil {
		return nil
	}
	for _, q := range stored {
		known := slices.ContainsFunc(queue, func(k QueuedPrompt) bool { return k.RequestID == q.RequestID })
		own := q
		if ship {
			own.RequestID = strings.TrimPrefix(q.RequestID, ciRequestPrefix)
		}
		// It can be longer than a full one, with what came back: none is dropped.
		if known || !own.wellFormed() && !q.waitedForAgent() {
			continue
		}
		queue = append(queue, q)
	}
	return queue
}

// wellFormed reports whether a saved prompt is the owner's, within the bounds
// it had to meet when it was sent or queued.
func (q *QueuedPrompt) wellFormed() bool {
	return validRequestID(q.RequestID) && q.From == nil && q.bounded()
}

// waitedForAgent reports whether a saved prompt is one uam or another Thread
// sent that waited to start.
func (q *QueuedPrompt) waitedForAgent() bool {
	return q.Waits && isPeerRequest(q.RequestID) && !strings.HasPrefix(q.RequestID, replyRequestPrefix) && q.bounded()
}

func (q *QueuedPrompt) bounded() bool {
	empty := strings.TrimSpace(q.Text) == "" && len(q.Files) == 0 && len(q.Attachments) == 0
	return !empty && len(q.Text) <= maxPromptBytes && len(q.Files) <= maxFileRefs && len(q.Attachments) <= maxAttachments
}

// enqueueLocked adds a prompt to the queue. Nothing reaches the provider
// before the running turn completes. saveQueued then makes it durable. waits
// puts the prompt in the line of turns that wait to start: a paused queue
// does not hold it, so it goes before what the pause holds.
func (m *Manager) enqueueLocked(s *webSession, in turnInput, uploads []*upload, reqID string, waits bool) (Submission, error) {
	if len(s.queue.prompts) >= maxQueue {
		return Submission{}, newError(http.StatusConflict, "the queue is full (%d prompts)", maxQueue)
	}
	before := m.summaryLocked(s)
	// The owner's new message replaces a pending continuation.
	s.retry.cancelLocked(in.fromOwner(reqID))
	q := QueuedPrompt{RequestID: reqID, Text: in.text, QueuedAt: m.now(), Files: in.files, Attachments: uploadInfos(uploads), Settings: *in.settings, CompactFirst: in.compactFirst, SpecKit: in.specKit, stopMark: in.stopMark, Waits: waits, Launch: in.launch, Routine: in.routine}
	at := len(s.queue.prompts)
	if waits {
		m.lineUsed = true
		// It takes over from a continuation, as it does once it is sent.
		m.dropResumeLocked(s)
		at = len(s.queue.prompts)
		if i := slices.IndexFunc(s.queue.prompts, func(q QueuedPrompt) bool { return !q.Waits }); i >= 0 && s.queue.paused {
			at = i
		}
		if at == 0 {
			s.sendFallbackLocked(in, uploads) // its title until a model gives one
		}
	}
	if in.specKit != "" && len(s.queue.prompts) == 0 {
		s.sendFallbackLocked(in, uploads)
	}
	s.queue.prompts = slices.Insert(s.queue.prompts, at, q)
	s.queue.changed = true
	m.changedLocked(s, before)
	return Submission{RequestID: reqID, Status: SubmissionQueued, Time: q.QueuedAt}, nil
}

// saveQueued saves the queue with reqID in it before the prompt is reported
// queued: the browser drops its draft on that answer. When the save fails the
// prompt leaves the queue again, so the browser keeps it and a retry with the
// same request ID queues it once. The caller holds s.op, so no drain has
// taken it meanwhile.
func (m *Manager) saveQueued(s *webSession, reqID string) error {
	err := m.saveState()
	m.mu.Lock()
	defer m.mu.Unlock()
	if err != nil {
		if i := slices.IndexFunc(s.queue.prompts, func(q QueuedPrompt) bool { return q.RequestID == reqID }); i >= 0 {
			before := m.summaryLocked(s)
			s.queue.prompts = slices.Delete(s.queue.prompts, i, i+1)
			if len(s.queue.prompts) == 0 {
				s.queue.paused = false
			}
			s.queue.changed = true
			m.changedLocked(s, before)
		}
		return newError(http.StatusServiceUnavailable, "the prompt was not queued: uam could not save it: %s", shortError(err))
	}
	if !busy(s.state()) {
		m.kickDrainLocked(s)
	}
	return nil
}

// pauseQueueLocked keeps a non-empty queue from draining until the user
// resumes or clears it, also what waits to start. A stopping service pauses
// none: what its stop cuts is for the next start to decide
// (interruptedTurn.queueOpen). The caller publishes the change.
func (m *Manager) pauseQueueLocked(s *webSession) {
	if m.closed {
		return
	}
	s.limit.placed = false
	m.dropResumeLocked(s)
	if len(s.queue.prompts) == 0 || s.queue.paused && !s.queue.prompts[0].Waits {
		return
	}
	for i := range s.queue.prompts {
		s.queue.prompts[i].Waits = false
	}
	s.queue.paused, s.queue.changed = true, true
	m.logThread(s.id, "queue paused", "request", s.queue.prompts[0].RequestID, "state", s.state())
}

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
	if s.heldForAnswer(&s.queue.prompts[0]) {
		// The owner's message goes at once all the same, past what waits.
		i := slices.IndexFunc(s.queue.prompts, func(q QueuedPrompt) bool { return !s.heldForAnswer(&q) && (q.Waits || !s.queue.paused) })
		if i < 0 {
			m.logHeldLocked(s, s.queue.prompts[0].RequestID, "the answer to another thread goes first")
			m.mu.Unlock()
			return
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
		m.mu.Unlock()
		return
	}
	if m.mayStartLocked(s, &s.queue.prompts[0]) && m.joinSetupLocked(s) {
		// Its end drains the queue.
		m.logHeldLocked(s, reqID, "the worktree is set up first")
		m.mu.Unlock()
		return
	}
	if s.queue.prompts[0].wakes() && !hasWakeNote(s) {
		// An earlier turn delivered the notes this wake turn was for.
		m.logDroppedLocked(s, reqID, "an earlier turn had its notes")
		s.queue.prompts = slices.Delete(s.queue.prompts, 0, 1)
		s.queue.changed = true
		m.changedLocked(s, before)
		m.childEndOwedLocked(s)
		m.kickDrainLocked(s)
		m.mu.Unlock()
		return
	}
	if m.dropStaleResumeLocked(s) {
		m.logDroppedLocked(s, reqID, "the interrupted turn is not continued any more")
		m.kickDrainLocked(s)
		m.mu.Unlock()
		return
	}
	if !m.mayStartLocked(s, &s.queue.prompts[0]) {
		m.holdHeadLocked(s)
		m.logHeldLocked(s, reqID, "waits to start, "+m.waitingLocked(s).Reason)
		m.mu.Unlock()
		return
	}
	head := s.queue.prompts[0]
	if head.SpecKit != "" {
		m.logHeldLocked(s, head.RequestID, "Spec Kit is prepared first")
		m.startSpecKitLocked(s)
		m.mu.Unlock()
		return
	}
	turnAutopilotOn := (head.Routine || head.autopilot && m.settings.Autopilot) && (s.conv == nil || s.execution.autopilotGen != s.gen)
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
	var woke []store.TurnWoke
	if head.wakes() {
		woke = m.wokeLocked(s)
	}
	s.queue.sending = &head
	s.limit.startAfter, s.limit.placed = nil, false
	s.queue.prompts = slices.Delete(s.queue.prompts, 0, 1)
	s.queue.changed = true
	m.changedLocked(s, before)
	m.mu.Unlock()
	// Not held now. A Stop from here on holds it: send checks again.
	in := turnInput{text: head.Text, files: head.Files, settings: &head.Settings, stopMark: head.stopMark, woke: woke, ci: head.CI, launch: head.Launch, routine: head.Routine}
	for _, a := range head.Attachments {
		in.attachments = append(in.attachments, a.ID)
	}
	if head.From != nil {
		// Another Thread's message runs on this Thread's current settings.
		in.settings, in.peer = nil, head.From
		m.mu.Lock()
		why := m.peerBlockedLocked(s, head.From)
		if why != "" {
			before := m.summaryLocked(s)
			m.peerEndLocked(head.From, peerFailure(head.From), why)
			m.logDroppedLocked(s, head.RequestID, "its sender may not send it now")
			s.queue.sending = nil
			m.changedLocked(s, before)
			m.kickDrainLocked(s)
			m.startWaitingLocked()
		}
		m.mu.Unlock()
		if why != "" {
			return
		}
	}
	var sub Submission
	var err error
	refused := false
	if turnAutopilotOn {
		// The autopilot its launch turned on ended with its conversation, also
		// when a page has opened that again since.
		failed := m.openLocked(s, true)
		if failed == nil {
			failed = m.startAutopilotLocked(s, head.stopMark)
		}
		if failed != nil {
			m.mu.Lock()
			stopped := s.stop.ownerSeq > head.stopMark || errors.Is(failed, errStoppedFirst)
			m.mu.Unlock()
			if refused = !stopped && head.Routine; stopped {
				err = errStoppedFirst
			} else if !refused { // the owner's message stays in the queue
				err = failed
			} else {
				sub, err = m.unsent(s, head.RequestID, "autopilot could not be turned on, so the run did not start: "+shortError(failed))
			}
		}
	}
	if err == nil && !refused {
		sub, err = m.send(s, in, head.RequestID)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	onWay := m.summaryLocked(s)
	s.queue.sending = nil
	// The place is free again unless the turn started.
	defer m.startWaitingLocked()
	// Published last: a head that comes back is in the queue again by then.
	defer func() { m.changedLocked(s, onWay) }()
	if head.From != nil && err == nil && sub.Status != SubmissionAccepted && sub.Status != SubmissionUncertain {
		m.peerEndLocked(head.From, peerFailure(head.From), sub.Error)
	}
	var blocked peerBlockedError
	if errors.As(err, &blocked) {
		// Refused at its commit point: it is dropped, and the queue goes on.
		before := m.summaryLocked(s)
		m.peerEndLocked(head.From, peerFailure(head.From), string(blocked))
		m.changedLocked(s, before)
		m.logDroppedLocked(s, head.RequestID, "its sender may not send it now")
		m.kickDrainLocked(s)
		return
	}
	if errors.Is(err, errShipStopped) {
		// The owner stopped the Ship it is from: it is gone.
		m.logDroppedLocked(s, head.RequestID, "the owner stopped its Ship")
		m.kickDrainLocked(s)
		return
	}
	if err != nil {
		// Nothing was sent. Keep the head unless its message ended.
		if head.From != nil && !m.peerOpenLocked(head.From) {
			m.logDroppedLocked(s, head.RequestID, "its sender does not wait for it any more")
			m.kickDrainLocked(s)
			return
		}
		if !s.removed {
			before := m.summaryLocked(s)
			s.queue.prompts = slices.Insert(s.queue.prompts, 0, head)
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
	}
}

// steerablePeerLocked is the request ID of the first peer prompt in s's
// queue that the drain steers into the running turn, or "". The caller
// holds mu.
func (m *Manager) steerablePeerLocked(s *webSession) string {
	if m.closed || s.removed || s.queue.sending != nil || !m.steersPeersLocked(s) {
		return ""
	}
	for _, q := range s.queue.prompts {
		if isSteerablePeer(q.RequestID) && q.From != nil && (q.From.Reply || q.body != "") && m.peerBlockedLocked(s, q.From) == "" {
			return q.RequestID
		}
	}
	return ""
}

// isSteerablePeer reports a request ID of another Thread's message or reply.
func isSteerablePeer(reqID string) bool {
	return strings.HasPrefix(reqID, peerRequestPrefix) || strings.HasPrefix(reqID, replyRequestPrefix)
}

// SteerQueued starts the queued prompt reqID when s waits to start with it
// (Start now), or steers it, the owner's or a peer's, into s's running turn
// (Send now).
func (m *Manager) SteerQueued(id, reqID string) (err error) {
	s, err := m.lookup(id)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			m.logThread(id, "message not sent now", "request", reqID, "by", "owner", "reason", feature.Reason(err))
		}
	}()
	if started, err := m.startNow(s, reqID); started || err != nil {
		return err
	}
	s.op.Lock()
	defer s.op.Unlock()
	if isSteerablePeer(reqID) {
		return m.steerQueued(s, reqID, false)
	}
	return m.sendNow(s, reqID)
}

// sendNow gives the owner's queued message reqID to s's running turn, past
// what waits before it. It leaves the queue as the drain's head does and goes
// the way of a steer, so it arrives once: one the turn does not take is back at
// its place, one a stop or a failure drops is back at the front (steerSeen),
// and one uam's end cuts off is decided by the next start (checkSent). When the
// turn ended first, the message starts the next one. A paused queue stays
// paused for the rest. The caller holds s.op.
func (m *Manager) sendNow(s *webSession, reqID string) error {
	m.awaitConfirmed(s)
	m.mu.Lock()
	m.awaitQueueLocked(s)
	i := slices.IndexFunc(s.queue.prompts, func(q QueuedPrompt) bool { return q.RequestID == reqID })
	if m.closed || s.removed || s.stage != StageActive || i < 0 {
		defer m.mu.Unlock()
		sub, known := s.findRequest(reqID)
		switch {
		case m.closed:
			return errShuttingDown
		case s.removed:
			return newError(http.StatusNotFound, msgSessionNotFound)
		case s.stage != StageActive:
			return s.readOnlyLocked()
		case known && sub.Status != SubmissionCancelled:
			return nil // the turn ended, and the drain was first
		}
		return newError(http.StatusNotFound, "queued prompt not found")
	}
	joins := turnRunning(s.state()) && s.conv != nil
	if err := m.sendNowRefusedLocked(s, &s.queue.prompts[i], joins); err != nil {
		m.mu.Unlock()
		return err
	}
	if !joins {
		defer m.mu.Unlock()
		return m.sendNextLocked(s, i)
	}
	q := s.queue.prompts[i]
	in := turnInput{text: q.Text, files: q.Files, owner: true, queued: true}
	for _, a := range q.Attachments {
		in.attachments = append(in.attachments, a.ID)
	}
	uploads, err := m.checkUploadsLocked(s, in.attachments)
	if err != nil {
		m.mu.Unlock()
		return err
	}
	defer m.holdUploadsLocked(uploads)()
	defer m.markChangeLocked()()
	conv, before := s.conv, m.summaryLocked(s)
	s.queue.sending = &q
	s.queue.prompts = slices.Delete(s.queue.prompts, i, i+1)
	s.queue.changed = true
	m.changedLocked(s, before)
	m.mu.Unlock()
	m.count("prompt_steered")

	_, err = m.steer(s, conv, in, uploads, reqID)

	m.mu.Lock()
	defer m.mu.Unlock()
	before = m.summaryLocked(s)
	s.queue.sending = nil
	defer m.startWaitingLocked()
	defer m.changedLocked(s, before)
	// A stop or the provider's end can have put it back before the steer ended.
	back := slices.ContainsFunc(s.queue.prompts, func(k QueuedPrompt) bool { return k.RequestID == reqID })
	if err != nil && !back && !s.removed {
		s.queue.prompts = slices.Insert(s.queue.prompts, min(i, len(s.queue.prompts)), q)
		s.queue.changed = true
	}
	if len(s.queue.prompts) == 0 {
		s.queue.paused = false
	}
	// The turn may have ended meanwhile, with no drain or pause for what is
	// left: only a completed one lets the queue go on.
	if s.letsQueueGoOn() {
		m.kickDrainLocked(s)
	} else if !busy(s.state()) {
		m.pauseQueueLocked(s)
	}
	return err
}

// sendNextLocked moves s's queued message i, which was to join a turn that
// ended meanwhile, to the front: it starts the next one. It is refused when
// nothing would come of that now. The caller holds mu.
func (m *Manager) sendNextLocked(s *webSession, i int) error {
	switch {
	case s.queue.prompts[0].Waits:
		return newError(http.StatusConflict, "the thread still waits to start; this message is sent after that")
	case s.queue.paused:
		return newError(http.StatusConflict, "no turn is running, and the queue is paused; resume it to send this message")
	case busy(s.state()):
		return newError(http.StatusConflict, "the agent is still starting; send this message once it works")
	}
	if i > 0 && s.queue.prompts[0].resume == nil {
		before := m.summaryLocked(s)
		q := s.queue.prompts[i]
		s.queue.prompts = slices.Insert(slices.Delete(s.queue.prompts, i, i+1), 0, q)
		s.queue.changed = true
		m.changedLocked(s, before)
	}
	m.kickDrainLocked(s)
	return nil
}

// sendNowRefusedLocked is why the queued prompt q cannot be sent now, or nil:
// into s's running turn when it joins, else as the next one. The caller holds
// mu.
func (m *Manager) sendNowRefusedLocked(s *webSession, q *QueuedPrompt, joins bool) error {
	current := PromptSettings{Model: s.model, Effort: s.effort, ContextSize: cmp.Or(s.contextSize, "default")}
	wants := q.Settings
	wants.ContextSize = cmp.Or(wants.ContextSize, "default")
	_, choice := speckit.Split(q.Text)
	switch {
	case !q.wellFormed():
		return newError(http.StatusBadRequest, "only your own message, or one from another thread, can be sent now")
	case joins && (q.CompactFirst || q.resume != nil || q.SpecKit != "" || q.Text == speckit.Constitution || choice != ""):
		return newError(http.StatusConflict, "this message starts a turn of its own")
	case joins && wants != current:
		return newError(http.StatusConflict, "this message has another model, effort or context size than the running turn; it is sent after it")
	case joins && s.stopping():
		return newError(http.StatusConflict, "the turn is being stopped")
	case s.budget.limit.Reached:
		return errBudgetReached
	}
	return cmp.Or(m.refuseHeldLocked(), s.rewindHoldLocked())
}

// steerQueued steers the queued peer prompt reqID into s's running turn. It
// leaves the queue under mu, as the drain's head does, and mu is not held
// across the provider call. A message gets the steered envelope and awaits a
// uam_send reply_to reply; a reply is answered once steered. A rejected
// steer puts it back at its place; an uncertain one counts as delivered. The
// caller holds s.op.
func (m *Manager) steerQueued(s *webSession, reqID string, automatic bool) error {
	m.mu.Lock()
	m.awaitQueueLocked(s)
	i := slices.IndexFunc(s.queue.prompts, func(q QueuedPrompt) bool { return q.RequestID == reqID })
	switch {
	case m.closed:
		m.mu.Unlock()
		return errShuttingDown
	case s.removed:
		m.mu.Unlock()
		return newError(http.StatusNotFound, msgSessionNotFound)
	case s.stage != StageActive:
		m.mu.Unlock()
		return s.readOnlyLocked()
	case i < 0 || s.queue.prompts[i].From == nil:
		m.mu.Unlock()
		return newError(http.StatusNotFound, "queued prompt not found")
	case !turnRunning(s.state()) || s.conv == nil:
		m.mu.Unlock()
		return newError(http.StatusConflict, "no turn is running; it is sent next")
	case s.budget.limit.Reached:
		m.mu.Unlock()
		return errBudgetReached
	case s.shipTurn():
		m.mu.Unlock()
		return newError(http.StatusConflict, "this thread's Ship is working; the message is sent next")
	}
	if automatic && m.steerablePeerLocked(s) != reqID {
		m.mu.Unlock()
		return nil
	}
	q := s.queue.prompts[i]
	if !q.From.Reply && q.body == "" {
		// Queued before a restart: only the queued envelope survived, and it
		// asks for a final reply, so it waits for its own turn.
		m.mu.Unlock()
		return newError(http.StatusConflict, "this message was queued before uam restarted; it is sent next")
	}
	if why := m.peerBlockedLocked(s, q.From); why != "" {
		m.mu.Unlock()
		return newError(http.StatusConflict, "%s", why)
	}
	text := q.Text
	if !q.From.Reply {
		text = m.steeredEnvelopeLocked(m.sessions[q.From.From], q.From.Message, q.body)
	}
	conv, before := s.conv, m.summaryLocked(s)
	noAutopilot := !m.settings.Autopilot
	wasPeerLed := s.peers.led
	s.setPeerLed(m, true)
	s.queue.sending = &q
	s.queue.prompts = slices.Delete(s.queue.prompts, i, i+1)
	s.queue.changed = true
	m.changedLocked(s, before)
	m.mu.Unlock()

	ctx, cancel := context.WithTimeout(m.ctx, sendTimeout)
	err := conv.Steer(ctx, agentapi.Prompt{Text: text, NoAutopilot: noAutopilot, SteerAccepted: func(id string) {
		m.mu.Lock()
		defer m.mu.Unlock()
		if s.removed || s.conv != conv {
			return
		}
		peer := store.SteeredPeer{ID: id, Peer: *q.From}
		var evicted string
		if len(s.peers.steeredItems) >= maxItems {
			evicted = s.peers.steeredItems[0].ID
			s.peers.steeredItems = s.peers.steeredItems[1:]
		}
		s.peers.steeredItems = append(s.peers.steeredItems, peer)
		m.persistLocked(s)
		m.broadcastLocked("steered_peer", s.id, func(seq uint64) any { return steeredPeerEvent{Seq: seq, SessionID: s.id, Peer: peer, Evicted: evicted} })
	}})
	cancel()
	became := SubmissionAccepted
	if errors.Is(err, agentapi.ErrSubmissionUncertain) {
		became = SubmissionUncertain
	} else if err != nil {
		became = SubmissionRejected
	}
	if automatic || became != SubmissionRejected { // else SteerQueued logs it
		m.logMessage(s, turnInput{}, reqID, true, Submission{Status: became}, nil)
	}

	m.mu.Lock()
	defer m.mu.Unlock()
	before = m.summaryLocked(s)
	s.queue.sending = nil
	defer m.startWaitingLocked()
	defer m.changedLocked(s, before)
	if err != nil && !errors.Is(err, agentapi.ErrSubmissionUncertain) {
		s.setPeerLed(m, wasPeerLed)
		if !s.removed && m.peerOpenLocked(q.From) {
			s.queue.prompts = slices.Insert(s.queue.prompts, min(i, len(s.queue.prompts)), q)
			s.queue.changed = true
			// The turn may have ended while the queue was empty. Never
			// retry a refused steer into the same running turn.
			if s.letsQueueGoOn() {
				m.kickDrainLocked(s)
			} else if !busy(s.state()) {
				m.pauseQueueLocked(s)
			}
			if s.budget.limit.Reached {
				m.dropAtBudgetLocked(s)
			}
		}
		if errors.Is(err, agentapi.ErrUnsupported) {
			return newError(http.StatusConflict, "this provider cannot steer a running turn")
		}
		return newError(http.StatusConflict, "the running turn did not take it: %s", shortError(err))
	}
	switch {
	case q.From.Reply:
		m.peerStatusLocked(q.From, peerReplied, "")
	case !turnRunning(s.state()):
		// The turn ended during the steer, before a reply could come.
		m.peerEndLocked(q.From, peerStopped, "its turn ended without an answer")
	default:
		m.peerStatusLocked(q.From, peerWorking, "steered into a running turn; waiting for a uam_send reply")
		s.peers.steered = append(s.peers.steered, q.From)
	}
	// The next peer prompt, if any, follows.
	m.kickDrainLocked(s)
	return nil
}

// CancelQueued removes one prompt from the queue before it is sent. It never
// contacts the provider. Cancelling it again succeeds; a prompt already sent
// is refused with 409.
func (m *Manager) CancelQueued(id, reqID string) error {
	return m.removeQueued(id, func() error { return m.cancelQueuedLocked(id, reqID) })
}

// removeQueued runs remove, which takes prompts out of the Task's queue under
// mu, and saves the queue before it is reported. When the save fails they are
// back in it: a restart would bring them back too. Nothing is taken from the
// queue meanwhile (awaitQueueLocked), so they are back before what was behind
// them, and nothing takes the queue for empty (queued). No lock is held for the
// save: not mu, and not s.op, which a start of the agent can hold for long.
func (m *Manager) removeQueued(id string, remove func() error) error {
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil {
		defer m.mu.Unlock()
		return remove()
	}
	s.queue.saves++ // before remove: its change has what waits look at the queue
	restore, err := m.takeQueuedLocked(s, remove)
	if err != nil {
		s.queue.saves--
		m.mu.Unlock()
		return err
	}
	m.mu.Unlock()
	err = m.saveState()
	m.mu.Lock()
	defer m.mu.Unlock()
	s.queue.saves--
	m.queueSaved.Broadcast()
	if err != nil {
		restore()
		m.logThread(s.id, "queue not changed", "reason", "UAM could not save it")
	}
	m.childEndOwedLocked(s) // the wake it waited for may be gone
	m.startWaitingLocked()
	m.askShipLocked(s)
	if err != nil {
		return newError(http.StatusServiceUnavailable, "the queue is as it was: uam could not save the change: %s", shortError(err))
	}
	return nil
}

// takeQueuedLocked runs remove, which takes prompts out of s's queue. restore
// puts them back, each at its place, with what their removal ended. The caller
// holds mu, also for restore.
func (m *Manager) takeQueuedLocked(s *webSession, remove func() error) (restore func(), err error) {
	queue, paused, placed, after := slices.Clone(s.queue.prompts), s.queue.paused, s.limit.placed, s.limit.startAfter
	resume, notes := resumeMark{s.resume.state, s.resume.stoppedWork, s.resume.interrupted}, slices.Clone(s.family.childNotes)
	if err := remove(); err != nil {
		return nil, err
	}
	gone := make([]bool, len(queue))
	for i, q := range queue {
		gone[i] = !slices.ContainsFunc(s.queue.prompts, func(k QueuedPrompt) bool { return k.RequestID == q.RequestID })
	}
	return func() {
		if m.closed || s.removed || s.stage != StageActive || !slices.Contains(gone, true) {
			return
		}
		before := m.summaryLocked(s)
		for i, q := range queue {
			if !gone[i] {
				continue
			}
			s.sends.submissions = slices.DeleteFunc(s.sends.submissions, func(sub Submission) bool { return sub.RequestID == q.RequestID })
			s.sends.ledgerLocked(q.RequestID, nil)
			s.queue.prompts = slices.Insert(s.queue.prompts, min(i, len(s.queue.prompts)), q)
			switch {
			case q.resume != nil:
				s.resume.state, s.resume.stoppedWork, s.resume.interrupted = resume.turn, resume.work, resume.of
			case q.From != nil:
				m.peerWaitsAgainLocked(q.From)
			case q.wakes():
				for n := range s.family.childNotes {
					note := &s.family.childNotes[n]
					note.Wake = note.Wake || slices.ContainsFunc(notes, func(k store.WebChildNote) bool { return k.Wake && k.Key == note.Key })
				}
			}
		}
		s.queue.paused = s.queue.paused || paused
		if gone[0] {
			s.limit.placed, s.limit.startAfter = placed, cmp.Or(s.limit.startAfter, after)
		}
		m.lineUsed, s.queue.changed = true, true
		if s.budget.limit.Reached {
			m.dropAtBudgetLocked(s) // it was reached meanwhile
		}
		m.persistLocked(s)
		m.changedLocked(s, before)
		if !busy(s.state()) {
			m.kickDrainLocked(s)
		}
	}, nil
}

func (m *Manager) cancelQueuedLocked(id, reqID string) error {
	s := m.sessions[id]
	switch {
	case s == nil:
		return newError(http.StatusNotFound, msgSessionNotFound)
	case m.closed:
		return errShuttingDown
	case s.stage != StageActive:
		return s.readOnlyLocked()
	}
	i := slices.IndexFunc(s.queue.prompts, func(q QueuedPrompt) bool { return q.RequestID == reqID })
	if i < 0 {
		if s.queue.sending != nil && s.queue.sending.RequestID == reqID {
			return newError(http.StatusConflict, "the prompt was already sent")
		}
		sub, ok := s.findRequest(reqID)
		switch {
		case !ok:
			return newError(http.StatusNotFound, "queued prompt not found")
		case sub.Status == SubmissionCancelled:
			return nil
		default:
			return newError(http.StatusConflict, "the prompt was already sent")
		}
	}
	before := m.summaryLocked(s)
	if from := s.queue.prompts[i].From; from != nil {
		m.peerEndLocked(from, peerCancelled, "the owner removed it from the queue")
	}
	if s.queue.prompts[i].resume != nil {
		m.dropResumeLocked(s)
	} else {
		s.queue.prompts = slices.Delete(s.queue.prompts, i, i+1)
	}
	if i == 0 {
		m.forgetStartLocked(s)
	}
	m.cancelledLocked(s, reqID)
	m.logDroppedLocked(s, reqID, "the owner removed it from the queue")
	if len(s.queue.prompts) == 0 {
		s.queue.paused = false
	}
	s.queue.changed = true
	m.changedLocked(s, before)
	return nil
}

// EditQueued replaces the text of one of the owner's queued prompts where it
// waits: its place, files, attachments and settings stay. It never contacts
// the provider. A prompt already sent, or one another Thread or uam queued,
// is refused with 409. Of a message with Spec Kit's steps text is the owner's
// part. As a queued prompt is, the edit is saved before it is
// reported, so a service that stops right after never sends the old words;
// when the save fails the prompt keeps its words and the answer is 503.
func (m *Manager) EditQueued(id, reqID, text string) error {
	if strings.TrimSpace(text) == "" {
		// As in Submit: a message of only files or uploads goes with no text.
		text = ""
	}
	s, old, text, err := m.setQueuedText(id, reqID, text)
	if err != nil {
		return err
	}
	if err = m.saveState(); err == nil {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	i := slices.IndexFunc(s.queue.prompts, func(q QueuedPrompt) bool { return q.RequestID == reqID })
	if i < 0 {
		// Sent meanwhile, with the edit.
		return nil
	}
	if s.queue.prompts[i].Text == text {
		before := m.summaryLocked(s)
		s.queue.prompts[i].Text = old
		s.queue.changed = true
		m.changedLocked(s, before)
	}
	return newError(http.StatusServiceUnavailable, "the message was not changed: uam could not save it: %s", shortError(err))
}

// setQueuedText is EditQueued's change in memory. It returns the Thread, the
// text it replaced and the one it has now.
func (m *Manager) setQueuedText(id, reqID, text string) (s *webSession, old, now string, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s = m.sessions[id]
	switch {
	case s == nil:
		return nil, "", "", newError(http.StatusNotFound, msgSessionNotFound)
	case m.closed:
		return nil, "", "", errShuttingDown
	case s.stage != StageActive:
		return nil, "", "", s.readOnlyLocked()
	}
	i := slices.IndexFunc(s.queue.prompts, func(q QueuedPrompt) bool { return q.RequestID == reqID })
	if i < 0 {
		if _, ok := s.findRequest(reqID); ok || (s.queue.sending != nil && s.queue.sending.RequestID == reqID) {
			return nil, "", "", newError(http.StatusConflict, "the prompt is no longer waiting")
		}
		return nil, "", "", newError(http.StatusNotFound, "queued prompt not found")
	}
	q := &s.queue.prompts[i]
	if q.From != nil || isPeerRequest(reqID) || q.resume != nil || q.Text == speckit.Constitution {
		return nil, "", "", newError(http.StatusConflict, "only your own waiting messages can be edited")
	}
	if text == "" && len(q.Files) == 0 && len(q.Attachments) == 0 {
		return nil, "", "", newError(http.StatusBadRequest, "prompt text, a file or an attachment is required")
	}
	_, choice := speckit.Split(q.Text)
	if choice != "" {
		text = speckit.Message(text, choice)
	}
	if specKitTooLong(text, q.SpecKit) {
		return nil, "", "", newError(http.StatusRequestEntityTooLarge, msgPromptTooLarge)
	}
	before := m.summaryLocked(s)
	old = q.Text
	q.Text = text
	s.queue.changed = true
	m.changedLocked(s, before)
	return s, old, text, nil
}

// ClearQueue removes every queued prompt, as CancelQueued does one.
func (m *Manager) ClearQueue(id string) error {
	return m.removeQueued(id, func() error { return m.clearQueueLocked(id) })
}

func (m *Manager) clearQueueLocked(id string) error {
	s := m.sessions[id]
	switch {
	case s == nil:
		return newError(http.StatusNotFound, msgSessionNotFound)
	case m.closed:
		return errShuttingDown
	case s.stage != StageActive:
		return s.readOnlyLocked()
	case len(s.queue.prompts) == 0:
		return nil
	}
	before := m.summaryLocked(s)
	m.dropResumeLocked(s)
	for _, q := range s.queue.prompts {
		m.cancelledLocked(s, q.RequestID)
		m.logDroppedLocked(s, q.RequestID, "the owner cleared the queue")
		if q.From != nil {
			m.peerEndLocked(q.From, peerCancelled, "the owner cleared the queue")
		}
	}
	s.queue.prompts, s.queue.paused = nil, false
	m.forgetStartLocked(s)
	s.queue.changed = true
	m.changedLocked(s, before)
	return nil
}

// ResumeQueue lets a paused queue drain again: at once when no turn is
// running, otherwise after the running turn completes.
func (m *Manager) ResumeQueue(id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	switch {
	case s == nil:
		return newError(http.StatusNotFound, msgSessionNotFound)
	case m.closed:
		return errShuttingDown
	case s.stage != StageActive:
		return s.readOnlyLocked()
	}
	m.resumeQueueLocked(s)
	if !busy(s.state()) {
		m.kickDrainLocked(s)
	}
	return nil
}

// resumeQueueLocked ends the pause of s's queue for the owner. The caller has
// it drained.
func (m *Manager) resumeQueueLocked(s *webSession) {
	if s.queue.paused {
		if s.stop.ownerSeq != 0 && !s.stopping() {
			// The owner lets the queue's messages through: each is the
			// owner's now, and lifts the Stop when it is sent. One that is
			// refused leaves it standing, and so does a newer Stop. While a
			// turn is still being stopped, the Stop stands.
			for i := range s.queue.prompts {
				s.queue.prompts[i].stopMark = s.stop.seq
			}
		}
		before := m.summaryLocked(s)
		s.queue.paused = false
		s.queue.changed = true
		m.logThread(s.id, "queue resumed", "by", "owner")
		m.changedLocked(s, before)
	}
}

func (s *Server) handleQueueResume(w http.ResponseWriter, r *http.Request) {
	writeNoContent(w, s.m.ResumeQueue(r.PathValue("id")))
}

func (s *Server) handleQueueClear(w http.ResponseWriter, r *http.Request) {
	writeNoContent(w, s.m.ClearQueue(r.PathValue("id")))
}

func (s *Server) handleQueueCancel(w http.ResponseWriter, r *http.Request) {
	writeNoContent(w, s.m.CancelQueued(r.PathValue("id"), r.PathValue("request_id")))
}

func (s *Server) handleQueueEdit(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Text string `json:"text"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	writeNoContent(w, s.m.EditQueued(r.PathValue("id"), r.PathValue("request_id"), req.Text))
}

func (s *Server) handleQueueSteer(w http.ResponseWriter, r *http.Request) {
	writeNoContent(w, s.m.SteerQueued(r.PathValue("id"), r.PathValue("request_id")))
}
