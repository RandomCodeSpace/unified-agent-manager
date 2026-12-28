package web

import (
	"cmp"
	"net/http"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/speckit"
)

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
	s, was, text, err := m.setQueuedText(id, reqID, text)
	if err != nil {
		return err
	}
	err = m.saveState()
	m.mu.Lock()
	defer m.mu.Unlock()
	if err == nil {
		if was.Launch && was.Text != text {
			// The first message is the owner's from here on.
			m.ownerWroteLocked(s)
		}
		return nil
	}
	i := slices.IndexFunc(s.queue.prompts, func(q QueuedPrompt) bool { return q.RequestID == reqID })
	if i < 0 {
		// Sent meanwhile, with the edit.
		return nil
	}
	if s.queue.prompts[i].Text == text {
		before := m.summaryLocked(s)
		s.queue.prompts[i].Text = was.Text
		s.queue.changed = true
		m.changedLocked(s, before)
	}
	return newError(http.StatusServiceUnavailable, "the message was not changed: uam could not save it: %s", shortError(err))
}

// setQueuedText is EditQueued's change in memory. It returns the Thread, the
// prompt as it was and the text it has now.
func (m *Manager) setQueuedText(id, reqID, text string) (s *webSession, was QueuedPrompt, now string, err error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s = m.sessions[id]
	switch {
	case s == nil:
		return nil, QueuedPrompt{}, "", newError(http.StatusNotFound, msgSessionNotFound)
	case m.closed:
		return nil, QueuedPrompt{}, "", errShuttingDown
	case s.stage != StageActive:
		return nil, QueuedPrompt{}, "", s.readOnlyLocked()
	}
	i := slices.IndexFunc(s.queue.prompts, func(q QueuedPrompt) bool { return q.RequestID == reqID })
	if i < 0 {
		if _, ok := s.findRequest(reqID); ok || (s.queue.sending != nil && s.queue.sending.RequestID == reqID) {
			return nil, QueuedPrompt{}, "", newError(http.StatusConflict, "the prompt is no longer waiting")
		}
		return nil, QueuedPrompt{}, "", newError(http.StatusNotFound, "queued prompt not found")
	}
	q := &s.queue.prompts[i]
	if q.From != nil || isPeerRequest(reqID) || q.resume != nil || q.Text == speckit.Constitution {
		return nil, QueuedPrompt{}, "", newError(http.StatusConflict, "only your own waiting messages can be edited")
	}
	if text == "" && len(q.Files) == 0 && len(q.Attachments) == 0 {
		return nil, QueuedPrompt{}, "", newError(http.StatusBadRequest, "prompt text, a file or an attachment is required")
	}
	_, choice := speckit.Split(q.Text)
	if choice != "" {
		text = speckit.Message(text, choice)
	}
	if specKitTooLong(text, q.SpecKit) {
		return nil, QueuedPrompt{}, "", newError(http.StatusRequestEntityTooLarge, msgPromptTooLarge)
	}
	before := m.summaryLocked(s)
	was = *q
	q.Text = text
	s.queue.changed = true
	m.changedLocked(s, before)
	return s, was, text, nil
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
