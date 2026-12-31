package web

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/speckit"
)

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
	m.mu.Lock()
	s.ownerAt = m.now()
	m.mu.Unlock()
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
	s.queue.prompts[i].ownerSends()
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
	if err != nil && s.sends.usedNow == reqID {
		// The provider had begun to use it by itself.
		m.noteSubmissionLocked(s, Submission{RequestID: reqID, Status: SubmissionAccepted, Time: m.now()})
		m.persistLocked(s)
		err = nil
	}
	if err != nil && !back && !s.removed && !s.shipStopped(reqID) {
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
	current := s.promptSettings()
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

// peerSteer is one run of steerQueued: the message q, taken from place at of the
// queue of s for the turn that runs in conv.
type peerSteer struct {
	s    *webSession
	q    QueuedPrompt
	at   int
	conv agentapi.Conversation
	// wasPeerLed is s.peers.led before the steer.
	wasPeerLed bool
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
	err := m.peerSteerRefusedLocked(s, i)
	if err != nil || automatic && m.steerablePeerLocked(s) != reqID {
		m.mu.Unlock()
		return err
	}
	t := &peerSteer{s: s, q: s.queue.prompts[i], at: i, conv: s.conv, wasPeerLed: s.peers.led}
	if !t.q.From.Reply && t.q.body == "" {
		// Queued before a restart: only the queued envelope survived, and it
		// asks for a final reply, so it waits for its own turn.
		m.mu.Unlock()
		return newError(http.StatusConflict, "this message was queued before uam restarted; it is sent next")
	}
	if why := m.peerBlockedLocked(s, t.q.From); why != "" {
		m.mu.Unlock()
		return newError(http.StatusConflict, "%s", why)
	}
	text := t.q.Text
	if !t.q.From.Reply {
		text = m.steeredEnvelopeLocked(m.sessions[t.q.From.From], t.q.From.Message, t.q.body)
	}
	before := m.summaryLocked(s)
	noAutopilot := !m.settings.Autopilot
	s.setPeerLed(m, true)
	s.queue.sending = &t.q
	s.queue.prompts = slices.Delete(s.queue.prompts, i, i+1)
	s.queue.changed = true
	m.changedLocked(s, before)
	m.mu.Unlock()

	ctx, cancel := context.WithTimeout(m.ctx, sendTimeout)
	err = t.conv.Steer(ctx, agentapi.Prompt{Text: text, NoAutopilot: noAutopilot, SteerAccepted: func(id string) { m.peerSteerTaken(t, id) }})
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
	if became == SubmissionRejected {
		return m.peerSteerBackLocked(t, err)
	}
	m.peerSteerJoinedLocked(t)
	return nil
}

// peerSteerRefusedLocked is why nothing is steered from place i of s's queue
// now, or nil. The caller holds mu.
func (m *Manager) peerSteerRefusedLocked(s *webSession, i int) error {
	switch {
	case m.closed:
		return errShuttingDown
	case s.removed:
		return newError(http.StatusNotFound, msgSessionNotFound)
	case s.stage != StageActive:
		return s.readOnlyLocked()
	case i < 0 || s.queue.prompts[i].From == nil:
		return newError(http.StatusNotFound, "queued prompt not found")
	case !turnRunning(s.state()) || s.conv == nil:
		return newError(http.StatusConflict, "no turn is running; it is sent next")
	case s.budget.limit.Reached:
		return errBudgetReached
	case s.shipTurn():
		return newError(http.StatusConflict, "this thread's Ship is working; the message is sent next")
	}
	return nil
}

// peerSteerTaken notes which item of the transcript the message became, so that
// the page names its sender there.
func (m *Manager) peerSteerTaken(t *peerSteer, id string) {
	s := t.s
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.removed || s.conv != t.conv {
		return
	}
	peer := store.SteeredPeer{ID: id, Peer: *t.q.From}
	var evicted string
	if len(s.peers.steeredItems) >= maxItems {
		evicted = s.peers.steeredItems[0].ID
		s.peers.steeredItems = s.peers.steeredItems[1:]
	}
	s.peers.steeredItems = append(s.peers.steeredItems, peer)
	m.persistLocked(s)
	m.broadcastLocked("steered_peer", s.id, func(seq uint64) any { return steeredPeerEvent{Seq: seq, SessionID: s.id, Peer: peer, Evicted: evicted} })
}

// peerSteerBackLocked puts the message, which the running turn did not take for
// err, back at its place in the queue, and returns what its owner reads. The
// caller holds mu and publishes the change.
func (m *Manager) peerSteerBackLocked(t *peerSteer, err error) error {
	s := t.s
	s.setPeerLed(m, t.wasPeerLed)
	if !s.removed && m.peerOpenLocked(t.q.From) {
		s.queue.prompts = slices.Insert(s.queue.prompts, min(t.at, len(s.queue.prompts)), t.q)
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

// peerSteerJoinedLocked has the message wait for its answer, or ends it, once
// the running turn took it, or may have. The caller holds mu and publishes the
// change.
func (m *Manager) peerSteerJoinedLocked(t *peerSteer) {
	s, from := t.s, t.q.From
	switch {
	case from.Reply:
		m.peerStatusLocked(from, peerReplied, "")
	case !turnRunning(s.state()):
		// The turn ended during the steer, before a reply could come.
		m.peerEndLocked(from, peerStopped, "its turn ended without an answer")
	default:
		m.peerStatusLocked(from, peerWorking, "steered into a running turn; waiting for a uam_send reply")
		s.peers.steered = append(s.peers.steered, from)
	}
	// The next peer prompt, if any, follows.
	m.kickDrainLocked(s)
}

func (s *Server) handleQueueSteer(w http.ResponseWriter, r *http.Request) {
	writeNoContent(w, s.m.SteerQueued(r.PathValue("id"), r.PathValue("request_id")))
}
