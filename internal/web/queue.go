package web

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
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
	// pausedIn is the turn (webSession.turn.provCount) that paused it.
	pausedIn uint64
	// refused is set once the provider refused the head as busy: the end of
	// the provider's turn drains the queue.
	refused bool
	// changed tells changedLocked to publish the queue.
	changed bool
	// heldFor is the head and why it waits, as last logged (logHeldLocked).
	heldFor string
}

// pauseLocked pauses the queue in the turn that provCount counts. The caller
// holds mu and publishes the change.
func (queue *threadQueue) pauseLocked(provCount uint64) {
	if !queue.paused {
		queue.pausedIn = provCount
	}
	queue.paused, queue.changed = true, true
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
		if s.sends.cameBack(q) {
			if saved != nil && saved.RequestID == q.RequestID {
				continue
			}
			q.Unchecked = true
		}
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
	s.queue.pauseLocked(s.turn.provCount)
	m.logThread(s.id, "queue paused", "request", s.queue.prompts[0].RequestID, "state", s.state())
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
