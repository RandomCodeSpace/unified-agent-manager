package web

import (
	"cmp"
	"context"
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

func validRequestID(id string) bool { return feature.ValidUUID(id) }

// turnInput is what a submission sends: a prompt, or, when command is set,
// that command with text as its arguments. Files are relative project
// paths; attachments are upload IDs of the Task.
type turnInput struct {
	text, command      string
	files, attachments []string
	settings           *PromptSettings
	// peer is the peer message the prompt delivers (messages.go).
	peer *store.TurnPeer
	// queued marks a steer taken from the queue (sendNow), which goes back
	// there when the turn does not take it.
	queued bool
	// resume identifies a startup continuation, which an intervening turn cancels.
	resume *interruptedTurn
	// resend is resume for the owner's message a stop kept from the agent,
	// which continues that turn in uam's place (Manager.resend).
	resend *interruptedTurn
	// retry is the wait a failed turn's continuation ends (failure_retry.go);
	// a wait that ended meanwhile cancels it.
	retry *FailureRetry
	// woke names the started Threads whose notes a wake turn delivers.
	woke []store.TurnWoke
	// ci names the failed pipeline a ci turn sends back (ci_loop.go).
	ci *store.TurnCI
	// wrap marks the wrap-up prompt, the one send a reached budget takes.
	wrap bool
	// routine marks a routine run's first message, which keeps the
	// autopilot its routine turned on (autopilot.go).
	routine bool
	// stopMark is the Thread's stop.seq when the owner's action was taken
	// (stopMarkOf): an owner's Stop after it is newer, and holds the prompt.
	// Zero for what uam sends by itself, which no owner's Stop lets through.
	stopMark uint64
	// launch marks a new Thread's first prompt, whose stopMark its launch
	// took before any setup: the owner's Stop during the setup holds it.
	launch bool
	// owner marks a message Submit takes: the card of the Thread that
	// started this one logs it (childMessageLocked).
	owner bool
	// compactFirst has the conversation compacted before the prompt is
	// sent (compact_first.go).
	compactFirst bool
	// specKit is PromptRequest.SpecKit.
	specKit string
	// reopen has the prompt make a settled Thread active again
	// (PromptRequest.Reopen). Past submit's checks it is set only when the
	// Thread was settled: a prompt that is not taken then leaves no record.
	reopen bool
}

// fromOwner reports whether the prompt, sent as reqID, is the owner's: their
// message, also one a stop kept from the agent and uam sends again, or their
// Ship's. It alone starts again what uam counts since the owner's last message
// (pipeline and check rounds, retries). A continuation after a restart and the
// wrap-up at a budget have plain request IDs, and are uam's.
func (in turnInput) fromOwner(reqID string) bool {
	return in.resume == nil && !in.wrap && !isPeerRequest(reqID)
}

// uamPrompt names the prompt uam sends on its own, for its turn's timing
// (TurnTiming.UAMPrompt): "" for any other prompt.
func (in turnInput) uamPrompt() string {
	switch {
	case in.wrap:
		return "wrap"
	case in.resume != nil:
		return in.resume.kind()
	case in.text == speckit.Constitution:
		return "constitution"
	}
	return ""
}

// stopMarkOf reads s's stop sequence for an owner action, before the action
// waits for s.op: a Stop that comes while it waits is newer.
func (m *Manager) stopMarkOf(s *webSession) uint64 {
	m.mu.Lock()
	defer m.mu.Unlock()
	return s.stop.seq
}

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

var errTurnRunning = newError(http.StatusConflict, "a turn is already running in this session")
var errProviderBusy = newError(http.StatusConflict, "the provider is still running a turn")

// turnRunning reports whether state is a running turn: working or waiting for
// the user. Opening a conversation (starting) is not a turn.
func turnRunning(state string) bool {
	return state == StateWorking || state == StateAwaitingPermission || state == StateAwaitingAnswer
}

func (m *Manager) submit(s *webSession, in turnInput, reqID, mode string) (sub Submission, err error) {
	if !in.launch {
		in.stopMark = m.stopMarkOf(s)
	}
	s.op.Lock()
	defer s.op.Unlock()
	logged := false // send and steer log what they return no error for
	defer func() {
		if !logged {
			m.logMessage(s, in, reqID, false, sub, err)
		}
	}()
	back := m.awaitConfirmed(s)
	m.mu.Lock()
	m.awaitQueueLocked(s)
	if sub, ok := s.findRequest(reqID); ok {
		logged = true
		m.logThread(s.id, "message came again", "request", reqID, "status", sub.Status)
		m.mu.Unlock()
		return sub, nil
	}
	if s.removed {
		m.mu.Unlock()
		return Submission{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	if m.closed {
		m.mu.Unlock()
		return Submission{}, errShuttingDown
	}
	in.reopen = in.reopen && s.stage == StageSettled
	if err := s.readOnlyLocked(); err != nil && !in.reopen {
		m.mu.Unlock()
		return Submission{}, err
	}
	if err := s.rewindHoldLocked(); err != nil {
		m.mu.Unlock()
		return Submission{}, err
	}
	if s.budget.limit.Reached {
		m.mu.Unlock()
		return Submission{}, errBudgetReached
	}
	if reqID == s.ship.dropped {
		m.mu.Unlock()
		return Submission{}, errShipStopped
	}
	// Behind a message that is back in the queue, or may have arrived, a new
	// one waits too, until the owner resumes the queue.
	behind := back || s.uncheckedLocked()
	if behind && in.command != "" {
		m.mu.Unlock()
		return Submission{}, errMessageWaits
	}
	workdir := s.workdir
	m.mu.Unlock()
	if in.reopen {
		// Its files are there once its worktree is.
		release, err := m.reopenWorktree(s)
		if err != nil {
			return Submission{}, err
		}
		defer release()
	}
	// Checked before anything is queued or sent; a queued prompt's files are
	// checked again when it is sent.
	if _, err := checkFiles(workdir, in.files); err != nil {
		return Submission{}, err
	}
	m.mu.Lock()
	m.awaitQueueLocked(s)
	held, err := m.holdPromptLocked(in.command)
	if err != nil {
		m.mu.Unlock()
		return Submission{}, err
	}
	if !held {
		defer m.markChangeLocked()()
	}
	state, conv := s.state(), s.conv
	if from := s.compactFirstFrom(); in.owner && !from.IsZero() && !m.now().Before(from) {
		m.count("compact_first_offered")
	}
	// A prompt that joins a running turn or a compaction, or waits behind
	// another, cannot compact first: only one a quiet Thread would send at
	// once does. It waits in the queue, saved, while the drain compacts.
	in.compactFirst = in.compactFirst && !busy(state) && (!s.compaction.running || s.conv == nil) && s.queue.sending == nil && len(s.queue.prompts) == 0
	settingUp := s.folder.setup != nil && in.command == ""
	waits := in.command == "" && !held && !behind && !busy(state) && s.queue.sending == nil && m.newWaitsLocked(s, in, reqID)
	willQueue := held || in.specKit != "" || in.compactFirst || behind || settingUp || waits || mode == ModeQueue && (turnRunning(state) || s.queue.sending != nil || (len(s.queue.prompts) > 0 && !s.queue.paused))
	current := PromptSettings{Model: s.model, Effort: s.effort, ContextSize: cmp.Or(s.contextSize, "default")}
	selection := current
	if in.command == "" {
		if in.settings != nil {
			selection = *in.settings
			selection.ContextSize = cmp.Or(selection.ContextSize, "default")
		}
		// An immediate continuation keeps the persisted provider selection.
		// New selections and queued snapshots must use the current catalog.
		if selection != current || willQueue {
			if err := m.validateSelectionLocked(s.provider, selection.Model, selection.Effort, selection.ContextSize); err != nil {
				m.mu.Unlock()
				return Submission{}, err
			}
		}
		if selection.Model == "" && s.model != "" {
			m.mu.Unlock()
			return Submission{}, newError(http.StatusBadRequest, "model must be an offered model ID")
		}
		in.settings = &selection
	}
	if mode == ModeSteer && turnRunning(state) && selection != current {
		m.mu.Unlock()
		return Submission{}, newError(http.StatusConflict, "a running steer uses the current model settings; queue a next turn to change them")
	}
	uploads, err := m.checkUploadsForModelLocked(s, in.attachments, selection.Model)
	if err != nil {
		m.mu.Unlock()
		return Submission{}, err
	}
	defer m.holdUploadsLocked(uploads)()
	if in.reopen {
		// Nothing stands against the prompt now. s.op has kept the stage since.
		err := m.reopenForPromptLocked(s)
		if m.closed {
			_, err = m.settleAgainLocked(s), errShuttingDown
		}
		if err != nil {
			m.mu.Unlock()
			return Submission{}, err
		}
		defer m.settleAgain(s) // unless the prompt is taken
	}
	if in.owner && (willQueue || mode == ModeSteer && turnRunning(state) || !busy(state) && s.queue.sending == nil) {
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
	// Behind queued prompts that are about to be sent, a queued prompt waits
	// its turn even when no turn is running.
	case willQueue:
		if in.compactFirst {
			m.count("compact_first_used")
		} else {
			m.count("prompt_queued")
		}
		m.countLargeText(in.text, uploads)
		return m.queuePromptLocked(s, in, uploads, reqID, settingUp, waits)
	case mode == ModeSteer && turnRunning(state):
		m.mu.Unlock()
		m.count("prompt_steered")
		m.countLargeText(in.text, uploads)
		sub, err = m.steer(s, conv, in, uploads, reqID)
		logged = err == nil
		return sub, err
	case busy(state) || s.queue.sending != nil:
		m.mu.Unlock()
		return Submission{}, errTurnRunning
	}
	s.limit.starting = true
	m.mu.Unlock()
	defer m.releasePlace(s)
	defer m.settleAgain(s) // before the place is free
	if selection == current {
		// Let checkedPrompt/openLocked retain their saved-model and holder
		// checks. A queued snapshot keeps settings for dispatch validation.
		in.settings = nil
	}
	m.countLargeText(in.text, uploads)
	sub, err = m.send(s, in, reqID)
	logged = err == nil
	settingUp = errors.Is(err, errSettingUp) && in.command == ""
	if settingUp || errors.Is(err, errStoppedFirst) && in.launch {
		// The first prompt in a new worktree waits in the queue for its setup.
		// One the owner's Stop held waits there for the owner (drain): the
		// browser dropped its draft with the new Thread.
		in.settings = &selection
		m.mu.Lock()
		return m.queuePromptLocked(s, in, uploads, reqID, settingUp, false)
	}
	return sub, err
}

// queuePromptLocked queues in and saves the queue. resume ends a pause of the
// queue: in would have been sent at once but for its worktree's setup, and must
// not wait behind a prompt a restart left paused. waits is enqueueLocked's. The
// caller holds s.op and mu, which it releases.
func (m *Manager) queuePromptLocked(s *webSession, in turnInput, uploads []*upload, reqID string, resume, waits bool) (Submission, error) {
	sub, err := m.enqueueLocked(s, in, uploads, reqID, waits)
	reopening := s.settle.reopening
	if err == nil {
		s.settle.reopening = nil // the queue has it
		if resume {
			m.resumeQueueLocked(s)
		}
	}
	m.mu.Unlock()
	if err == nil {
		err = m.saveQueued(s, reqID)
	}
	if err != nil {
		m.mu.Lock()
		s.settle.reopening = reopening // submit settles it again
		m.mu.Unlock()
		return Submission{}, err
	}
	return sub, nil
}

// unsent refuses the prompt reqID for msg before the provider had any of it. A
// stopping service has closed what the prompt needed: it is not refused, and
// a queued one goes back to its queue for the next start (drain).
func (m *Manager) unsent(s *webSession, reqID, msg string) (Submission, error) {
	if m.isClosed() {
		return Submission{}, errShuttingDown
	}
	return m.recordSubmission(s, reqID, SubmissionRejected, msg, true), nil
}

// send starts a turn with in. The caller holds s.op. An error means nothing
// was sent and nothing was recorded; otherwise the outcome is recorded, and a
// prompt that was not accepted pauses the queue. The log has a line for a
// recorded outcome; after an error the caller logs what becomes of the prompt.
func (m *Manager) send(s *webSession, in turnInput, reqID string) (sub Submission, failed error) {
	var refused error
	defer func() {
		if failed == nil {
			m.logMessage(s, in, reqID, false, sub, refused)
		}
	}()
	// refuse ends a prompt the provider had nothing of for err.
	refuse := func(err error) (Submission, error) {
		refused = err
		if in.reopen {
			if m.isClosed() {
				err = errShuttingDown
			}
			return Submission{}, err
		}
		_, msg := errorStatus(err)
		return m.unsent(s, reqID, msg)
	}
	if sub, found, err := m.checkedPrompt(s, reqID); found || err != nil {
		return sub, err
	}
	m.mu.Lock()
	stopped := s.conv == nil && s.stop.ownerSeq > in.stopMark
	m.mu.Unlock()
	if stopped {
		return Submission{}, errStoppedFirst // no agent starts for it
	}
	if err := m.openLocked(s, true); err != nil {
		if errors.Is(err, errShuttingDown) || errors.Is(err, errStoppedFirst) {
			return Submission{}, err
		}
		return refuse(err)
	}
	if in.settings != nil {
		m.mu.Lock()
		running := busy(s.state())
		current := PromptSettings{Model: s.model, Effort: s.effort, ContextSize: cmp.Or(s.contextSize, "default")}
		selectionErr := m.validateSelectionLocked(s.provider, in.settings.Model, in.settings.Effort, in.settings.ContextSize)
		m.mu.Unlock()
		if running {
			return Submission{}, errTurnRunning
		}
		if selectionErr != nil {
			return refuse(selectionErr)
		}
		// An unchanged empty model is a legacy provider-default selection.
		// It needs no switch (SetModel intentionally rejects a new empty ID).
		if current != *in.settings {
			if _, err := m.setModelLocked(s, &in.settings.Model, &in.settings.Effort, &in.settings.ContextSize); err != nil {
				return refuse(err)
			}
		}
	}

	m.mu.Lock()
	conv, workdir := s.conv, s.workdir
	uploads, err := m.checkUploadsLocked(s, in.attachments)
	defer m.holdUploadsLocked(uploads)()
	m.mu.Unlock()
	realWorkdir := realPath(workdir)
	if conv == nil {
		return refuse(newError(http.StatusConflict, msgConversationNotOpen))
	}
	var files []agentapi.File
	var blobs []agentapi.Blob
	if err == nil {
		files, err = checkFiles(workdir, in.files)
	}
	if err == nil {
		blobs, err = m.readBlobs(s.id, uploads)
	}
	if err != nil {
		return refuse(err)
	}
	if in.command != "" {
		if err := m.commandOffered(conv, in.command); err != nil {
			return Submission{}, err
		}
	}

	m.mu.Lock()
	// No turn starts while a backup or restore runs, nor writes in a
	// repository while a commit or a pull runs there: it waits for the end.
	for done := m.turnWaitLocked(realWorkdir); done != nil; done = m.turnWaitLocked(realWorkdir) {
		m.mu.Unlock()
		select {
		case <-done:
		case <-m.ctx.Done():
			return Submission{}, errShuttingDown
		}
		m.mu.Lock()
	}
	if s.conv != conv {
		m.mu.Unlock()
		return refuse(newError(http.StatusConflict, msgConversationNotOpen))
	}
	// Stop may have reached a spawned Thread while its first conversation
	// was opening.
	if spawn := m.spawns[s.id]; spawn != nil && spawn.stopped && reqID == s.origin.createRequest {
		before := m.summaryLocked(s)
		if !busy(s.state()) {
			s.setBase(StateCancelled, "")
			s.stop.code = stopOwner
		}
		// It stays stopped, as a Thread stopped once it was open does.
		s.stop.seq++
		m.holdStopLocked(s)
		m.changedLocked(s, before)
		m.mu.Unlock()
		refused = errStoppedFirst
		return m.unsent(s, reqID, "stopped by the owner before sending")
	}
	// Reopening can surface a turn or request the provider still has.
	if busy(s.state()) {
		m.mu.Unlock()
		return Submission{}, errTurnRunning
	}
	if r := cmp.Or(in.resume, in.resend); r != nil && !m.canResumeLocked(r) || in.retry != nil && (s.retry.pending != in.retry || !m.retryOpenLocked(s)) {
		m.mu.Unlock()
		return Submission{}, errStoppedFirst
	}
	// The budget may have been reached while this send waited for the open
	// or the git action; nothing was sent, and a queued prompt stays queued.
	if s.budget.limit.Reached && !in.wrap {
		m.mu.Unlock()
		return Submission{}, errBudgetReached
	}
	if in.peer != nil {
		// The delivery's commit point (peerBlockedLocked): it must still be
		// allowed after the open and the git wait.
		if why := m.peerBlockedLocked(s, in.peer); why != "" {
			m.mu.Unlock()
			return Submission{}, peerBlockedError(why)
		}
	}
	// The owner's Stop since this prompt's action holds it: the open or the
	// repository write it waited for gave the Stop time to come first.
	if s.stop.ownerSeq > in.stopMark {
		m.mu.Unlock()
		return Submission{}, errStoppedFirst
	}
	// The first prompt in a new worktree waits for its setup. A continuation
	// follows a turn that ran there.
	if in.resume == nil && !in.wrap && m.startSetupLocked(s) {
		m.mu.Unlock()
		return Submission{}, errSettingUp
	}
	before := m.summaryLocked(s)
	prevBase, prevDetail, prevKind := s.base, s.detail, s.failKind
	plan := m.titlePlanLocked(s, in, uploads)
	if plan != nil && plan.afterReply {
		// Set before the send, so a turn that ends at once still finds it.
		s.titles.wait = plan
	}
	fallback := ""
	if s.sendFallbackLocked(in, uploads) {
		fallback = s.title
	}
	// A wake send no turn started from leaves nothing armed for this one.
	s.nextTurn.woke, s.family.wokeTook = in.woke, false
	owner := in.fromOwner(reqID)
	s.loops.endGateLocked(owner)
	s.retry.cancelLocked(owner)
	s.nextTurn.ci = in.ci
	switch {
	case in.resume != nil:
		// A continuation after a restart keeps the interrupted turn's origin.
		s.nextTurn.origin = s.turn.lastOrigin()
	case s.ships(reqID):
		s.nextTurn.origin = turnShip
	case owner:
		s.nextTurn.origin = turnOwner
	default:
		s.nextTurn.origin = turnOther
	}
	wasPeerLed := s.peers.led
	switch {
	case strings.HasPrefix(reqID, peerRequestPrefix), strings.HasPrefix(reqID, replyRequestPrefix), strings.HasPrefix(reqID, wakeRequestPrefix):
		s.setPeerLed(m, true)
	case s.nextTurn.origin == turnOwner && owner:
		s.setPeerLed(m, false)
	}
	s.nextTurn.prompt = in.uamPrompt()
	if s.nextTurn.prompt == "" && s.shipping() && reqID == s.ship.current.Prompt {
		s.nextTurn.prompt = "ship"
	}
	prevReasked, prevResume, prevProvTurn := s.asks.reasked, resumeMark{s.resume.state, s.resume.stoppedWork, s.resume.interrupted}, s.turn.provCount
	m.unmarkResumeLocked(s)
	if cut := cmp.Or(in.resume, in.resend); cut != nil {
		// Its prompt names the work that stopped: saved until the agent has it.
		s.resume.stoppedWork = prevResume.work
	}
	if reask := in.resume != nil && in.resume.state == StateAwaitingAnswer; reask != s.asks.reasked {
		s.asks.reasked = reask
		m.dirty[s.id] = struct{}{}
	}
	if owner && s.loops.ci != nil {
		// It starts the failed-pipeline rounds again.
		s.loops.ci.Rounds = 0
	}
	s.setBase(StateWorking, "")
	s.limit.starting = false // it works from here
	// Only an owner's action newer than the Stop gets here while it holds,
	// and lifts it. What uam sends by itself lifts nothing.
	var lift stopLift
	if in.stopMark != 0 {
		lift = m.releaseStopLocked(s)
	}
	mark := s.turn.seq
	// Read last, so a setting turned off while this send waited counts.
	noAutopilot := !in.routine && !m.settings.Autopilot
	m.changedLocked(s, before)
	m.mu.Unlock()

	sent, saved := m.sentPromptOf(s, in, uploads, reqID, in.resend != nil && in.resend.sent.Steer)
	reserveErr := m.reservePrompt(s, reqID, sent, saved, in.reopen)
	err = reserveErr
	var reopening *settledAs
	if err == nil {
		// Saving the reservation gave a Stop time too. This is the last
		// check before the provider has the prompt: a Stop after it finds
		// sending set, and the turn that starts is stopped.
		m.mu.Lock()
		blocked := ""
		if in.peer != nil {
			// So did it a change of the mode of one of the two Threads.
			blocked = m.peerBlockedLocked(s, in.peer)
		}
		if s.stop.ownerSeq != 0 {
			err = errStoppedFirst
		} else if blocked != "" {
			err = peerBlockedError(blocked)
		} else if reqID == s.ship.dropped {
			err = errShipStopped
		} else if in.reopen && s.settle.reopening == nil {
			err = errShuttingDown // which settled the Thread again
		} else {
			// From here on the provider may have it: the Thread is active.
			reopening, s.settle.reopening = s.settle.reopening, nil
			// The turn's events can arrive before the send returns.
			if in.retry == nil {
				m.armPeerLocked(s, in.peer)
			}
			s.resume.note = ""
			if in.resend != nil {
				s.resume.note = in.resend.note()
			}
		}
		s.sends.withProvider = err == nil
		m.mu.Unlock()
	}
	if err == nil {
		ctx, cancel := context.WithTimeout(m.ctx, sendTimeout)
		prompt := agentapi.Prompt{Text: in.text, Files: files, Attachments: blobs, NoAutopilot: noAutopilot}
		if in.command == "" {
			err = conv.Send(ctx, prompt)
		} else {
			err = conv.RunCommand(ctx, in.command, prompt)
		}
		cancel()
		m.mu.Lock()
		s.sends.withProvider = false
		m.mu.Unlock()
	}
	if err == nil || errors.Is(err, agentapi.ErrSubmissionUncertain) {
		m.markUsed(s, uploads)
	}
	if prevResume.work != nil {
		m.mu.Lock()
		s.resume.stoppedWork = nil // prevResume puts it back when nothing was sent
		m.dirty[s.id] = struct{}{}
		m.mu.Unlock()
	}
	if err == nil {
		if plan != nil && !plan.afterReply || fallback != "" {
			m.mu.Lock()
			before := m.summaryLocked(s)
			if plan != nil && !plan.afterReply {
				m.startTitleLocked(s, plan, blobs, "")
			}
			m.changedLocked(s, before)
			m.mu.Unlock()
		}
		return m.recordSubmission(s, reqID, SubmissionAccepted, "", false), nil
	}
	m.mu.Lock()
	before = m.summaryLocked(s)
	// An uncertain send keeps its arm and reservation: a turn that starts
	// is the message's; the next send, the conversation's end or a restart
	// ends it otherwise.
	if in.peer != nil && s.nextTurn.peer == in.peer && !errors.Is(err, agentapi.ErrSubmissionUncertain) {
		s.nextTurn.peer = nil
	}
	if in.woke != nil && !errors.Is(err, agentapi.ErrSubmissionUncertain) {
		s.nextTurn.woke = nil
	}
	if in.ci != nil && !errors.Is(err, agentapi.ErrSubmissionUncertain) {
		s.nextTurn.ci = nil
	}
	if !errors.Is(err, agentapi.ErrSubmissionUncertain) {
		s.nextTurn.origin = turnOther
		s.setPeerLed(m, wasPeerLed)
	}
	if s.nextTurn.prompt != "" && !errors.Is(err, agentapi.ErrSubmissionUncertain) {
		s.nextTurn.prompt = ""
	}
	if plan != nil && s.titles.wait == plan {
		s.titles.wait = nil
	}
	// A message the provider surely did not take leaves no title behind.
	if fallback != "" && !errors.Is(err, agentapi.ErrSubmissionUncertain) && s.titles.fallback && s.title == fallback {
		s.title, s.titles.fallback = "", false
	}
	if s.turn.seq == mark {
		s.base, s.detail, s.failKind = prevBase, prevDetail, prevKind
		s.retry.pending = in.retry // sendRetry decides on it
	}
	if prevResume.turn != "" && s.turn.provCount == prevProvTurn && (m.closed || !errors.Is(err, agentapi.ErrSubmissionUncertain)) {
		// The continuation is still to be sent, by the next start when this
		// service stops.
		s.resume.state, s.resume.stoppedWork, s.resume.interrupted = prevResume.turn, prevResume.work, prevResume.of
		s.asks.reasked = prevReasked
		m.dirty[s.id] = struct{}{}
	}
	if !errors.Is(err, agentapi.ErrSubmissionUncertain) {
		// Nothing was sent, so the owner's Stop stands: the one this prompt
		// lifted, or a newer one.
		m.restoreStopLocked(s, lift)
	}
	if errors.Is(err, errStoppedFirst) && s.stop.by == stopOwner && !busy(s.state()) {
		// That Stop found the prompt on its way and no turn to end.
		s.setBase(StateCancelled, "")
		s.stop.reason, s.stop.by, s.stop.code = "", "", stopOwner
	}
	if reopening != nil && !m.closed && !errors.Is(err, agentapi.ErrSubmissionUncertain) {
		// The provider surely did not take it. A stopping service cannot tell:
		// the next start does (checkSent).
		s.settle.reopening = reopening
	}
	settled := s.settle.reopening != nil
	var closing agentapi.Conversation
	if settled {
		closing = m.settleAgainLocked(s)
		before = m.summaryLocked(s)
	}
	// A state put back after a send that started no turn is no turn's end.
	s.sends.undone = s.turn.seq == mark
	m.changedLocked(s, before)
	s.sends.undone = false
	m.mu.Unlock()
	if closing != nil {
		m.closeConversation(closing)
	}
	log.Warn("web prompt submission failed", "thread", s.id, "error", err)
	var blocked peerBlockedError
	switch {
	case errors.Is(err, errStoppedFirst), errors.Is(err, errShuttingDown), errors.As(err, &blocked):
		m.unreserve(s, reqID)
		return Submission{}, err
	case reserveErr != nil:
		return Submission{}, errNotReserved(reserveErr)
	case errors.Is(err, agentapi.ErrBusy):
		m.unreserve(s, reqID)
		return Submission{}, errProviderBusy
	case errors.Is(err, agentapi.ErrUnsupported):
		m.unreserve(s, reqID)
		return Submission{}, newError(http.StatusConflict, "this provider has no commands")
	case settled:
		m.unreserve(s, reqID)
		return Submission{}, newError(http.StatusBadGateway, "the agent did not take the message: %s", shortError(err))
	case errors.Is(err, agentapi.ErrSubmissionUncertain):
		// Never resubmit: the provider may already be working on it.
		return m.recordSubmission(s, reqID, SubmissionUncertain,
			"the provider may or may not have received this prompt, and uam did not resend it: "+shortError(err), true), nil
	default:
		return m.recordSubmission(s, reqID, SubmissionRejected, shortError(err), true), nil
	}
}

// steer adds in, with its files and uploads, to the running turn. The turn
// state does not change: the turn the steer joins reports its own end. The
// caller holds s.op, and logs an error, as send's does.
func (m *Manager) steer(s *webSession, conv agentapi.Conversation, in turnInput, uploads []*upload, reqID string) (sub Submission, failed error) {
	defer func() {
		if failed == nil {
			m.logMessage(s, in, reqID, true, sub, nil)
		}
	}()
	if conv == nil {
		return m.recordSubmission(s, reqID, SubmissionRejected, msgConversationNotOpen, false), nil
	}
	if sub, found, err := m.checkedPrompt(s, reqID); found || err != nil {
		return sub, err
	}
	m.mu.Lock()
	workdir := s.workdir
	m.mu.Unlock()
	files, err := checkFiles(workdir, in.files)
	var blobs []agentapi.Blob
	if err == nil {
		blobs, err = m.readBlobs(s.id, uploads)
	}
	if err != nil {
		return Submission{}, err
	}
	sent, saved := m.sentPromptOf(s, in, uploads, reqID, true)
	if err := m.reservePrompt(s, reqID, sent, saved, false); err != nil {
		return Submission{}, errNotReserved(err)
	}
	prompt := agentapi.Prompt{Text: in.text, Files: files, Attachments: blobs, NoAutopilot: !m.autopilotOn()}
	if in.queued && saved {
		prompt.SteerAccepted = func(id string) { m.steerTaken(s, conv, sent, id) }
	}
	ctx, cancel := context.WithTimeout(m.ctx, sendTimeout)
	err = conv.Steer(ctx, prompt)
	cancel()
	if err == nil || errors.Is(err, agentapi.ErrSubmissionUncertain) {
		m.markUsed(s, uploads)
	}
	switch {
	case err == nil:
		return m.recordSubmission(s, reqID, SubmissionAccepted, "", false), nil
	case errors.Is(err, agentapi.ErrUnsupported):
		m.unreserve(s, reqID)
		return Submission{}, newError(http.StatusConflict, "this provider cannot steer a running turn")
	}
	if in.queued && !errors.Is(err, agentapi.ErrSubmissionUncertain) && !m.isClosed() {
		m.unreserve(s, reqID)
		return Submission{}, newError(http.StatusConflict, "the running turn did not take it: %s", shortError(err))
	}
	log.Warn("web steer submission failed", "thread", s.id, "error", err)
	if errors.Is(err, agentapi.ErrSubmissionUncertain) {
		// Never resubmit: the provider may already have folded it in.
		return m.recordSubmission(s, reqID, SubmissionUncertain,
			"the provider may or may not have received this steer, and uam did not resend it: "+shortError(err), false), nil
	}
	return m.recordSubmission(s, reqID, SubmissionRejected, shortError(err), false), nil
}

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

func (s *Server) handlePrompt(w http.ResponseWriter, r *http.Request) {
	var body PromptRequest
	if !decodeBody(w, r, &body) {
		return
	}
	respond(w, http.StatusAccepted)(s.m.Submit(r.PathValue("id"), body))
}
