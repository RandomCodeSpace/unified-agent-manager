package web

import (
	"cmp"
	"errors"
	"net/http"
	"slices"
	"strings"
)

// Submit sends one prompt in mode: ModeSend ("" too), ModeQueue or
// ModeSteer. A prompt needs text, a file or an attachment. A repeated request
// ID returns the recorded outcome, or "queued" while the prompt waits in the
// queue, without contacting the provider.
func (m *Manager) Submit(id string, req PromptRequest) (Submission, error) {
	s, err := m.checkPromptRequest(id, &req)
	if err != nil {
		m.logRefusedEarly(id, req.RequestID, err)
		return Submission{}, err
	}
	return m.submit(s, turnInput{text: req.Text, files: req.Files, attachments: req.Attachments, settings: req.Settings, owner: true, compactFirst: req.CompactFirst, specKit: req.SpecKit, reopen: req.Reopen}, req.RequestID, req.Mode)
}

// checkPromptRequest checks req for the Thread id, before its queue and its
// agent matter, and fills in its mode.
func (m *Manager) checkPromptRequest(id string, req *PromptRequest) (*webSession, error) {
	if !validRequestID(req.RequestID) {
		return nil, newError(http.StatusBadRequest, msgRequestIDNotUUID)
	}
	switch req.Mode {
	case "":
		req.Mode = ModeSend
	case ModeSend, ModeQueue, ModeSteer:
	default:
		return nil, newError(http.StatusBadRequest, "mode must be send, queue or steer")
	}
	if strings.TrimSpace(req.Text) == "" {
		if len(req.Files) == 0 && len(req.Attachments) == 0 {
			return nil, newError(http.StatusBadRequest, "prompt text, a file or an attachment is required")
		}
		// A message of only files or uploads goes with no text, not blanks.
		req.Text = ""
	}
	if err := m.checkSpecKit(req.SpecKit); err != nil {
		return nil, err
	}
	if specKitTooLong(req.Text, req.SpecKit) {
		return nil, newError(http.StatusRequestEntityTooLarge, msgPromptTooLarge)
	}
	s, err := m.lookup(id)
	if err != nil {
		return nil, err
	}
	return s, m.refuseSignedOut(s, req.Settings)
}

// incoming is a prompt on its way through submit, with what the steps found out
// about it.
type incoming struct {
	s     *webSession
	in    turnInput
	reqID string
	mode  string
	// logged is set once the log has a line for the prompt.
	logged bool
	// behind is set when the queue holds a message from before the last stop.
	behind bool

	// It waits in the queue, or else joins the running turn (steers), or else
	// starts a turn, unless the Thread is occupied.
	queues, steers, occupied bool
	// settingUp is set while the worktree is set up, and waits when the prompt
	// is in the line of turns that wait to start (enqueueLocked).
	settingUp, waits bool

	// current are the Thread's model settings, and selection the prompt's.
	current, selection PromptSettings
	uploads            []*upload
	// reopening is what makes the Thread settled again when the queue that
	// holds the prompt cannot be saved.
	reopening *settledAs
}

// submit takes in, sent as reqID in mode: it refuses it, or has it wait in the
// queue, join the running turn or start one.
func (m *Manager) submit(s *webSession, in turnInput, reqID, mode string) (sub Submission, err error) {
	if !in.launch {
		in.stopMark = m.stopMarkOf(s)
	}
	s.op.Lock()
	defer s.op.Unlock()
	p := &incoming{s: s, in: in, reqID: reqID, mode: mode}
	defer func() {
		if !p.logged { // send and steer log what they return no error for
			m.logMessage(s, p.in, reqID, false, sub, err)
		}
	}()
	back := m.awaitConfirmed(s)
	m.mu.Lock()
	m.awaitQueueLocked(s)
	if sub, ok := s.findRequest(reqID); ok {
		p.logged = true
		m.logThread(s.id, "message came again", "request", reqID, "status", sub.Status)
		m.mu.Unlock()
		return sub, nil
	}
	err = m.admitLocked(p, back)
	workdir := s.workdir
	m.mu.Unlock()
	if err != nil {
		return Submission{}, err
	}
	if p.in.reopen {
		// Its files are there once its worktree is.
		release, err := m.reopenWorktree(s)
		if err != nil {
			return Submission{}, err
		}
		defer release()
	}
	// Checked before anything is queued or sent; a queued prompt's files are
	// checked again when it is sent.
	if _, err := checkFiles(workdir, p.in.files); err != nil {
		return Submission{}, err
	}
	return m.route(p)
}

// admitLocked is why the Thread takes no new prompt now, or nil. back is set
// when the message UAM was sending as it stopped is in the queue again. The
// caller holds mu.
func (m *Manager) admitLocked(p *incoming, back bool) error {
	s := p.s
	switch {
	case s.removed:
		return newError(http.StatusNotFound, msgSessionNotFound)
	case m.closed:
		return errShuttingDown
	}
	p.in.reopen = p.in.reopen && s.stage == StageSettled
	if err := s.readOnlyLocked(); err != nil && !p.in.reopen {
		return err
	}
	if err := s.rewindHoldLocked(); err != nil {
		return err
	}
	if s.budget.limit.Reached {
		return errBudgetReached
	}
	if s.shipStopped(p.reqID) {
		return errShipStopped
	}
	// Behind a message that is back in the queue, or may have arrived, a new
	// one waits too, until the owner resumes the queue.
	p.behind = back || s.uncheckedLocked()
	if p.behind && p.in.command != "" {
		return errMessageWaits
	}
	if p.in.owner {
		s.ownerAt = m.now()
	}
	return nil
}

// route brings p to where it goes: the queue, the running turn or a turn of its
// own. The caller holds s.op.
func (m *Manager) route(p *incoming) (sub Submission, err error) {
	s := p.s
	m.mu.Lock()
	m.awaitQueueLocked(s)
	held, err := m.holdPromptLocked(p.in.command)
	if err != nil {
		m.mu.Unlock()
		return Submission{}, err
	}
	if !held {
		defer m.markChangeLocked()()
	}
	conv := s.conv
	m.chooseWayLocked(p, held)
	if err = m.chooseSettingsLocked(p); err == nil {
		p.uploads, err = m.checkUploadsForModelLocked(s, p.in.attachments, p.selection.Model)
	}
	if err != nil {
		m.mu.Unlock()
		return Submission{}, err
	}
	defer m.holdUploadsLocked(p.uploads)()
	if p.in.reopen {
		// Nothing stands against the prompt now. s.op has kept the stage since.
		err = m.reopenForPromptLocked(s)
		if m.closed {
			_, err = m.settleAgainLocked(s), errShuttingDown
		}
		if err != nil {
			m.mu.Unlock()
			return Submission{}, err
		}
		defer m.settleAgain(s) // unless the prompt is taken
	}
	if p.in.owner || p.in.command != "" || p.in.launch && m.ownerStartedLocked(s) {
		m.tagLocked(s, p.in.text)
	}
	if p.in.owner && (p.queues || p.steers || !p.occupied) {
		// Here the request is new (s.op is held, and no outcome of it was
		// found) and nothing of it has reached the provider. A message that
		// was not taken leaves no event.
		undo := m.childMessageLocked(s)
		defer func() {
			if err != nil || sub.Status != SubmissionAccepted && sub.Status != SubmissionQueued && sub.Status != SubmissionUncertain {
				undo()
			}
		}()
	}
	switch {
	case p.queues:
		if p.in.specKit != "" {
			m.count("spec_kit_messages")
		}
		if p.in.compactFirst {
			m.count("compact_first_used")
		} else {
			m.count("prompt_queued")
		}
		m.countLargeText(p.in.text, p.uploads)
		sub, err = m.queuePromptLocked(p, p.settingUp, p.waits)
		m.mu.Unlock()
		return m.saveIncoming(p, sub, err)
	case p.steers:
		m.mu.Unlock()
		m.count("prompt_steered")
		m.countLargeText(p.in.text, p.uploads)
		sub, err = m.steer(s, conv, p.in, p.uploads, p.reqID)
		p.logged = err == nil
		return sub, err
	case p.occupied:
		m.mu.Unlock()
		return Submission{}, errTurnRunning
	}
	s.limit.starting = true
	m.mu.Unlock()
	return m.startTurn(p)
}

// chooseWayLocked decides if p waits in the queue, joins the running turn or
// starts one. held is set while a backup keeps new turns from starting. The
// caller holds mu.
func (m *Manager) chooseWayLocked(p *incoming, held bool) {
	s, state := p.s, p.s.state()
	if from := s.compactFirstFrom(); p.in.owner && !from.IsZero() && !m.now().Before(from) {
		m.count("compact_first_offered")
	}
	if given := s.assist.suggestions; p.in.owner && given != nil && slices.Contains(given.Replies, strings.TrimSpace(p.in.text)) {
		m.count("suggested_replies_used")
	}
	p.steers = p.mode == ModeSteer && turnRunning(state)
	p.occupied = busy(state) || s.queue.sending != nil
	// A prompt that joins a running turn or a compaction, or waits behind
	// another, cannot compact first: only one a quiet Thread would send at
	// once does. It waits in the queue, saved, while the drain compacts.
	p.in.compactFirst = p.in.compactFirst && !p.occupied && (!s.compaction.running || s.conv == nil) && len(s.queue.prompts) == 0
	p.settingUp = s.folder.setup != nil && p.in.command == ""
	p.waits = p.in.command == "" && !held && !p.behind && !p.occupied && m.newWaitsLocked(s, p.in, p.reqID)
	// Behind queued prompts that are about to be sent, a queued prompt waits
	// its turn even when no turn is running.
	somethingFirst := turnRunning(state) || s.queue.sending != nil || len(s.queue.prompts) > 0 && !s.queue.paused
	p.queues = held || p.in.specKit != "" || p.in.compactFirst || p.behind || p.settingUp || p.waits || p.mode == ModeQueue && somethingFirst
}

// chooseSettingsLocked finds the model settings that p is sent with, and
// refuses those the Thread cannot use. The caller holds mu.
func (m *Manager) chooseSettingsLocked(p *incoming) error {
	s := p.s
	p.current = s.promptSettings()
	p.selection = p.current
	if p.in.command == "" {
		if p.in.settings != nil {
			p.selection = *p.in.settings
			p.selection.ContextSize = cmp.Or(p.selection.ContextSize, "default")
		}
		// An immediate continuation keeps the persisted provider selection.
		// New selections and queued snapshots must use the current catalog.
		if p.selection != p.current || p.queues {
			if err := m.validateSelectionLocked(s.provider, p.selection.Model, p.selection.Effort, p.selection.ContextSize); err != nil {
				return err
			}
		}
		if p.selection.Model == "" && s.model != "" {
			return newError(http.StatusBadRequest, "model must be an offered model ID")
		}
		p.in.settings = &p.selection
	}
	if p.steers && p.selection != p.current {
		return newError(http.StatusConflict, "a running steer uses the current model settings; queue a next turn to change them")
	}
	return nil
}

// promptSettings are the model settings of s, as a prompt has them. The caller
// holds mu.
func (s *webSession) promptSettings() PromptSettings {
	return PromptSettings{Model: s.model, Effort: s.effort, ContextSize: cmp.Or(s.contextSize, "default")}
}

// startTurn sends p as the first message of a turn. route marked the Thread as
// starting; from the end of startTurn on, its state says if it takes a place.
// The caller holds s.op.
func (m *Manager) startTurn(p *incoming) (Submission, error) {
	s := p.s
	defer m.releasePlace(s)
	defer m.settleAgain(s) // before the place is free
	if p.selection == p.current {
		// Let checkedPrompt/openLocked retain their saved-model and holder
		// checks. A queued snapshot keeps settings for dispatch validation.
		p.in.settings = nil
	}
	m.countLargeText(p.in.text, p.uploads)
	sub, err := m.send(s, p.in, p.reqID)
	p.logged = err == nil
	settingUp := errors.Is(err, errSettingUp) && p.in.command == ""
	if !settingUp && (!p.in.launch || !errors.Is(err, errStoppedFirst)) {
		return sub, err
	}
	// The first prompt in a new worktree waits in the queue for its setup.
	// One the owner's Stop held waits there for the owner (drain): the
	// browser dropped its draft with the new Thread.
	p.in.settings = &p.selection
	m.mu.Lock()
	sub, err = m.queuePromptLocked(p, settingUp, false)
	m.mu.Unlock()
	return m.saveIncoming(p, sub, err)
}

// queuePromptLocked adds p to the queue; saveIncoming then saves it. resume ends
// a pause of the queue: p would have been sent at once but for its worktree's
// setup, and must not wait behind a prompt a restart left paused. waits is
// enqueueLocked's. The caller holds s.op and mu.
func (m *Manager) queuePromptLocked(p *incoming, resume, waits bool) (Submission, error) {
	s := p.s
	sub, err := m.enqueueLocked(s, p.in, p.uploads, p.reqID, waits)
	p.reopening = s.settle.reopening
	if err == nil {
		s.settle.reopening = nil // the queue has it
		if resume {
			m.resumeQueueLocked(s)
		}
	}
	return sub, err
}

// saveIncoming saves the queue that took p as sub, or did not for err. The
// caller holds s.op.
func (m *Manager) saveIncoming(p *incoming, sub Submission, err error) (Submission, error) {
	if err == nil {
		err = m.saveQueued(p.s, p.reqID)
	}
	if err != nil {
		m.mu.Lock()
		p.s.settle.reopening = p.reopening // settleAgain settles it again
		m.mu.Unlock()
		return Submission{}, err
	}
	return sub, nil
}

func (s *Server) handlePrompt(w http.ResponseWriter, r *http.Request) {
	var body PromptRequest
	if !decodeBody(w, r, &body) {
		return
	}
	respond(w, http.StatusAccepted)(s.m.Submit(r.PathValue("id"), body))
}
