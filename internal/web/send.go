package web

import (
	"cmp"
	"context"
	"errors"
	"net/http"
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

var errTurnRunning = newError(http.StatusConflict, "a turn is already running in this session")
var errProviderBusy = newError(http.StatusConflict, "the provider is still running a turn")

// turnRunning reports whether state is a running turn: working or waiting for
// the user. Opening a conversation (starting) is not a turn.
func turnRunning(state string) bool {
	return state == StateWorking || state == StateAwaitingPermission || state == StateAwaitingAnswer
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

// turnSend is one run of send: the prompt, what the steps read for it, and what
// to put back when the agent does not take it.
type turnSend struct {
	s     *webSession
	in    turnInput
	reqID string
	// refused is why the prompt is recorded as refused, nil when it is not, and
	// refusal says so to the owner (refuse).
	refused error
	refusal string

	conv    agentapi.Conversation
	workdir string
	uploads []*upload
	files   []agentapi.File
	blobs   []agentapi.Blob
	// noAutopilot is agentapi.Prompt.NoAutopilot.
	noAutopilot bool
	// joined keeps a prompt that joins the turn in which the adapter keeps the
	// cache active (keep_cache.go) as steerTaken does; nil when none is kept.
	joined func(itemID string)

	// title is how the Thread gets its title from the prompt, nil when it does
	// not, and fallback the title it has until then, "" for none.
	title    *titlePlan
	fallback string
	was      beforeTurn
	// unsaved is why the request could not be reserved: nothing was sent.
	unsaved error
	// reopening is what makes the Thread settled again; set once the provider
	// may have the prompt.
	reopening *settledAs
}

// beforeTurn is the state of a Thread before startWorkingLocked, for putBack.
type beforeTurn struct {
	base, detail string
	failKind     agentapi.ErrorKind
	peerLed      bool
	reasked      bool
	resume       resumeMark
	provCount    uint64
	// lift is the owner's Stop that the prompt lifted, and seq the turn.seq
	// that the Thread works with: another one is another state.
	lift stopLift
	seq  uint64
}

// refuse has the prompt recorded as refused for err. After any other error of a
// step nothing is recorded, and the caller of send decides on the prompt.
func (t *turnSend) refuse(err error) error {
	t.refused = err
	_, t.refusal = errorStatus(err)
	return err
}

// send starts a turn with in. The caller holds s.op. An error means nothing
// was sent and nothing was recorded; otherwise the outcome is recorded, and a
// prompt that was not accepted pauses the queue. The log has a line for a
// recorded outcome; after an error the caller logs what becomes of the prompt.
func (m *Manager) send(s *webSession, in turnInput, reqID string) (sub Submission, failed error) {
	t := &turnSend{s: s, in: in, reqID: reqID}
	defer func() {
		if failed == nil {
			m.logMessage(s, in, reqID, false, sub, t.refused)
			m.agentHas(s, in, reqID, sub)
		}
	}()
	if sub, found, err := m.checkedPrompt(s, reqID); found || err != nil {
		return sub, err
	}
	if err := m.openForSend(t); err != nil {
		return m.notSent(t, err)
	}
	if err := m.applySettings(t); err != nil {
		return m.notSent(t, err)
	}
	release, err := m.readPrompt(t)
	defer release()
	if err != nil {
		return m.notSent(t, err)
	}
	if err := m.startWorking(t); err != nil {
		return m.notSent(t, err)
	}
	if err := m.giveToAgent(t); err != nil {
		settled := m.putBack(t, err)
		log.Warn("web prompt submission failed", "thread", s.id, "error", err)
		return m.notTaken(t, err, settled)
	}
	m.titleSent(t)
	return m.recordSubmission(s, reqID, SubmissionAccepted, "", false), nil
}

// notSent ends the send of a prompt that never reached giveToAgent, for err. A
// stopped Ship's is gone, whatever held it.
func (m *Manager) notSent(t *turnSend, err error) (Submission, error) {
	m.mu.Lock()
	stopped := t.s.shipStopped(t.reqID)
	m.mu.Unlock()
	switch {
	case stopped:
		return Submission{}, errShipStopped
	case t.refused == nil:
		return Submission{}, err
	case !t.in.reopen:
		return m.unsent(t.s, t.reqID, t.refusal)
	case m.isClosed():
		return Submission{}, errShuttingDown
	}
	return Submission{}, err
}

// openForSend opens the conversation.
func (m *Manager) openForSend(t *turnSend) error {
	m.mu.Lock()
	stopped := t.s.conv == nil && t.s.stop.ownerSeq > t.in.stopMark
	m.mu.Unlock()
	if stopped {
		return errStoppedFirst // no agent starts for it
	}
	err := m.openLocked(t.s, true)
	if err == nil || errors.Is(err, errShuttingDown) || errors.Is(err, errStoppedFirst) {
		return err
	}
	return t.refuse(err)
}

// applySettings gives the Thread the model settings the prompt was queued or
// sent with.
func (m *Manager) applySettings(t *turnSend) error {
	s, want := t.s, t.in.settings
	if want == nil {
		return nil
	}
	m.mu.Lock()
	running, current := busy(s.state()), s.promptSettings()
	err := m.validateSelectionLocked(s.provider, want.Model, want.Effort, want.ContextSize)
	m.mu.Unlock()
	if running {
		return errTurnRunning
	}
	if err != nil {
		return t.refuse(err)
	}
	// An unchanged empty model is a legacy provider-default selection.
	// It needs no switch (SetModel intentionally rejects a new empty ID).
	if current != *want {
		if _, err := m.setModelLocked(s, &want.Model, &want.Effort, &want.ContextSize); err != nil {
			return t.refuse(err)
		}
	}
	return nil
}

// readPrompt reads what the agent gets with the prompt: its files and uploads.
// release ends the hold on the uploads; it is never nil.
func (m *Manager) readPrompt(t *turnSend) (release func(), err error) {
	s := t.s
	m.mu.Lock()
	t.conv, t.workdir = s.conv, s.workdir
	t.uploads, err = m.checkUploadsLocked(s, t.in.attachments)
	release = m.holdUploadsLocked(t.uploads)
	m.mu.Unlock()
	if t.conv == nil {
		return release, t.refuse(newError(http.StatusConflict, msgConversationNotOpen))
	}
	if err == nil {
		t.files, err = checkFiles(t.workdir, t.in.files)
	}
	if err == nil {
		t.blobs, err = m.readBlobs(s.id, t.uploads)
	}
	if err != nil {
		return release, t.refuse(err)
	}
	if t.in.command != "" {
		return release, m.commandOffered(t.conv, t.in.command)
	}
	return release, nil
}

// startWorking makes the Thread work with the prompt, unless something holds it.
func (m *Manager) startWorking(t *turnSend) error {
	dir := realPath(t.workdir)
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.awaitFolderLocked(dir); err != nil {
		return err
	}
	if err := m.mayWorkLocked(t); err != nil {
		return err
	}
	m.startWorkingLocked(t)
	return nil
}

// awaitFolderLocked waits for the end of what keeps a turn in dir from starting:
// no turn starts while a backup or restore runs, nor writes in a repository
// while a commit or a pull runs there. The caller holds mu, which is released
// meanwhile.
func (m *Manager) awaitFolderLocked(dir string) error {
	for done := m.turnWaitLocked(dir); done != nil; done = m.turnWaitLocked(dir) {
		m.mu.Unlock()
		select {
		case <-done:
			m.mu.Lock()
		case <-m.ctx.Done():
			m.mu.Lock()
			return errShuttingDown
		}
	}
	return nil
}

// mayWorkLocked is why the Thread does not start to work with the prompt, or
// nil. The open and the wait for the folder gave everything here time to
// change. The setup of a new worktree is started last. The caller holds mu.
func (m *Manager) mayWorkLocked(t *turnSend) error {
	s, in := t.s, t.in
	if s.conv != t.conv {
		return t.refuse(newError(http.StatusConflict, msgConversationNotOpen))
	}
	// Stop may have reached a spawned Thread while its first conversation
	// was opening.
	if spawn := m.spawns[s.id]; spawn != nil && spawn.stopped && t.reqID == s.origin.createRequest {
		m.keepStoppedLocked(s)
		t.refused, t.refusal = errStoppedFirst, "stopped by the owner before sending"
		return errStoppedFirst
	}
	// Reopening can surface a turn or request the provider still has.
	if busy(s.state()) {
		return errTurnRunning
	}
	if r := cmp.Or(in.resume, in.resend); r != nil && !m.canResumeLocked(r) || in.retry != nil && (s.retry.pending != in.retry || !m.retryOpenLocked(s)) {
		return errStoppedFirst
	}
	// The budget may have been reached while this send waited for the open
	// or the git action; nothing was sent, and a queued prompt stays queued.
	if s.budget.limit.Reached && !in.wrap {
		return errBudgetReached
	}
	if in.peer != nil {
		// The delivery's commit point (peerBlockedLocked): it must still be
		// allowed after the open and the git wait.
		if why := m.peerBlockedLocked(s, in.peer); why != "" {
			return peerBlockedError(why)
		}
	}
	// The owner's Stop since this prompt's action holds it: the open or the
	// repository write it waited for gave the Stop time to come first.
	if s.stop.ownerSeq > in.stopMark {
		return errStoppedFirst
	}
	// The first prompt in a new worktree waits for its setup. A continuation
	// follows a turn that ran there.
	if in.resume == nil && !in.wrap && m.startSetupLocked(s) {
		return errSettingUp
	}
	return nil
}

// keepStoppedLocked leaves s, which the owner stopped as it opened, stopped as a
// Thread is that was stopped once it was open. The caller holds mu.
func (m *Manager) keepStoppedLocked(s *webSession) {
	before := m.summaryLocked(s)
	if !busy(s.state()) {
		s.setBase(StateCancelled, "")
		s.stop.code = stopOwner
	}
	s.stop.seq++
	m.holdStopLocked(s)
	m.changedLocked(s, before)
}

// startWorkingLocked makes the Thread work, and says what the turn that the
// prompt starts will be. t.was has what putBack needs. The caller holds mu.
func (m *Manager) startWorkingLocked(t *turnSend) {
	s, in := t.s, t.in
	before := m.summaryLocked(s)
	t.was = beforeTurn{base: s.base, detail: s.detail, failKind: s.failKind, peerLed: s.peers.led, reasked: s.asks.reasked,
		resume: resumeMark{s.resume.state, s.resume.stoppedWork, s.resume.interrupted}, provCount: s.turn.provCount}
	t.title = m.titlePlanLocked(s, in, t.uploads)
	if t.title != nil && t.title.afterReply {
		// Set before the send, so a turn that ends at once still finds it.
		s.titles.wait = t.title
	}
	if s.sendFallbackLocked(in, t.uploads) {
		t.fallback = s.title
	}
	owner := in.fromOwner(t.reqID)
	s.loops.endGateLocked(owner)
	s.retry.cancelLocked(owner)
	m.nameNextTurnLocked(t, owner)
	m.unmarkResumeLocked(s)
	if cut := cmp.Or(in.resume, in.resend); cut != nil {
		// Its prompt names the work that stopped: saved until the agent has it.
		s.resume.stoppedWork = t.was.resume.work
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
	if in.stopMark != 0 {
		t.was.lift = m.releaseStopLocked(s)
	}
	t.was.seq = s.turn.seq
	// Read last, so a setting turned off while this send waited counts.
	t.noAutopilot = !in.routine && !m.settings.Autopilot
	m.changedLocked(s, before)
}

// agentHas notes the owner's message once the agent surely has it. The first
// message of a new Thread is not theirs.
func (m *Manager) agentHas(s *webSession, in turnInput, reqID string, sub Submission) {
	if sub.Status != SubmissionAccepted || !in.fromOwner(reqID) || in.launch {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.ownerWroteLocked(s)
}

// ownerWroteLocked lets a routine's Thread start subagents once the agent has
// words of the owner: a message, a command, an answer or an edit of its first
// message. The routine's switch is for the runs nobody watches. The caller
// holds mu.
func (m *Manager) ownerWroteLocked(s *webSession) {
	if s.origin.noSubagents {
		s.origin.noSubagents = false
		m.persistLocked(s)
	}
}

// nameNextTurnLocked says whose turn the prompt starts, and what it is for. The
// caller holds mu.
func (m *Manager) nameNextTurnLocked(t *turnSend, owner bool) {
	s, in := t.s, t.in
	// A wake send no turn started from leaves nothing armed for this one.
	s.nextTurn.woke, s.family.wokeTook = in.woke, false
	s.nextTurn.ci = in.ci
	switch {
	case in.resume != nil:
		// A continuation after a restart keeps the interrupted turn's origin.
		s.nextTurn.origin = s.turn.lastOrigin()
	case s.ships(t.reqID):
		s.nextTurn.origin = turnShip
	case owner:
		s.nextTurn.origin = turnOwner
	default:
		s.nextTurn.origin = turnOther
	}
	switch {
	case strings.HasPrefix(t.reqID, peerRequestPrefix), strings.HasPrefix(t.reqID, replyRequestPrefix), strings.HasPrefix(t.reqID, wakeRequestPrefix):
		s.setPeerLed(m, true)
	case s.nextTurn.origin == turnOwner && owner:
		s.setPeerLed(m, false)
	}
	s.nextTurn.prompt = in.uamPrompt()
	if s.nextTurn.prompt == "" && s.shipping() && t.reqID == s.ship.current.Prompt {
		s.nextTurn.prompt = "ship"
	}
}

// giveToAgent saves the request, so that it is never sent twice, and gives the
// prompt to the provider.
func (m *Manager) giveToAgent(t *turnSend) error {
	s, in := t.s, t.in
	sent, saved := m.sentPromptOf(s, in, t.uploads, t.reqID, in.resend != nil && in.resend.sent.Steer)
	if saved {
		t.joined = func(id string) { m.steerTaken(s, t.conv, sent, id) }
	}
	err := m.reservePrompt(s, t.reqID, sent, saved, in.reopen)
	t.unsaved = err
	if err == nil {
		err = m.lastCheck(t)
	}
	if err == nil {
		err = m.callAgent(t)
	}
	if err == nil || errors.Is(err, agentapi.ErrSubmissionUncertain) {
		m.markUsed(s, t.uploads)
	}
	if t.was.resume.work != nil {
		m.mu.Lock()
		s.resume.stoppedWork = nil // putBack puts it back when nothing was sent
		m.dirty[s.id] = struct{}{}
		m.mu.Unlock()
	}
	return err
}

// lastCheck looks once more for what holds the prompt: saving the request gave a
// Stop, and a change of the mode of one of the two Threads, time too. This is
// the last check before the provider has the prompt: a Stop after it finds
// sends.withProvider set, and the turn that starts is stopped.
func (m *Manager) lastCheck(t *turnSend) error {
	s, in := t.s, t.in
	m.mu.Lock()
	defer m.mu.Unlock()
	blocked := ""
	if in.peer != nil {
		blocked = m.peerBlockedLocked(s, in.peer)
	}
	switch {
	case s.stop.ownerSeq != 0:
		return errStoppedFirst
	case blocked != "":
		return peerBlockedError(blocked)
	case s.shipStopped(t.reqID):
		return errShipStopped
	case in.reopen && s.settle.reopening == nil:
		return errShuttingDown // which settled the Thread again
	}
	// From here on the provider may have it: the Thread is active.
	t.reopening, s.settle.reopening = s.settle.reopening, nil
	// The turn's events can arrive before the send returns.
	if in.retry == nil {
		m.armPeerLocked(s, in.peer)
	}
	s.resume.note = ""
	if in.resend != nil {
		s.resume.note = in.resend.note()
	}
	s.sends.withProvider = true
	return nil
}

// callAgent is the call of the provider with the prompt or the command.
func (m *Manager) callAgent(t *turnSend) (err error) {
	ctx, cancel := context.WithTimeout(m.ctx, sendTimeout)
	prompt := agentapi.Prompt{Text: t.in.text, Files: t.files, Attachments: t.blobs, NoAutopilot: t.noAutopilot, SteerAccepted: t.joined}
	if t.in.command == "" {
		err = t.conv.Send(ctx, prompt)
	} else {
		err = t.conv.RunCommand(ctx, t.in.command, prompt)
	}
	cancel()
	m.mu.Lock()
	t.s.sends.withProvider = false
	m.mu.Unlock()
	return err
}

// titleSent starts the job that titles the Thread from the prompt the agent
// took, unless it waits for the reply.
func (m *Manager) titleSent(t *turnSend) {
	now := t.title != nil && !t.title.afterReply
	if !now && t.fallback == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	before := m.summaryLocked(t.s)
	if now {
		m.startTitleLocked(t.s, t.title, t.blobs, "")
	}
	m.changedLocked(t.s, before)
}

// putBack undoes startWorkingLocked after the agent did not take the prompt, for
// err. An uncertain send keeps its arm and reservation: a turn that starts is
// the message's; the next send, the conversation's end or a restart ends it
// otherwise. settled is set when the Thread is settled again.
func (m *Manager) putBack(t *turnSend, err error) (settled bool) {
	s, in, uncertain := t.s, t.in, errors.Is(err, agentapi.ErrSubmissionUncertain)
	m.mu.Lock()
	before := m.summaryLocked(s)
	if !uncertain {
		m.forgetNextTurnLocked(t)
	}
	if t.title != nil && s.titles.wait == t.title {
		s.titles.wait = nil
	}
	// A message the provider surely did not take leaves no title behind.
	if t.fallback != "" && !uncertain && s.titles.fallback && s.title == t.fallback {
		s.title, s.titles.fallback = "", false
	}
	if s.turn.seq == t.was.seq {
		s.base, s.detail, s.failKind = t.was.base, t.was.detail, t.was.failKind
		s.retry.pending = in.retry // sendRetry decides on it
	}
	if was := t.was.resume; was.turn != "" && s.turn.provCount == t.was.provCount && (m.closed || !uncertain) {
		// The continuation is still to be sent, by the next start when this
		// service stops.
		s.resume.state, s.resume.stoppedWork, s.resume.interrupted = was.turn, was.work, was.of
		s.asks.reasked = t.was.reasked
		m.dirty[s.id] = struct{}{}
	}
	if !uncertain {
		// Nothing was sent, so the owner's Stop stands: the one this prompt
		// lifted, or a newer one.
		m.restoreStopLocked(s, t.was.lift)
	}
	if errors.Is(err, errStoppedFirst) && s.stop.by == stopOwner && !busy(s.state()) {
		// That Stop found the prompt on its way and no turn to end.
		s.setBase(StateCancelled, "")
		s.stop.reason, s.stop.by, s.stop.code = "", "", stopOwner
	}
	if t.reopening != nil && !m.closed && !uncertain {
		// The provider surely did not take it. A stopping service cannot tell:
		// the next start does (checkSent).
		s.settle.reopening = t.reopening
	}
	settled = s.settle.reopening != nil
	var closing agentapi.Conversation
	if settled {
		closing = m.settleAgainLocked(s)
		before = m.summaryLocked(s)
	}
	// A state put back after a send that started no turn is no turn's end.
	s.sends.undone = s.turn.seq == t.was.seq
	m.changedLocked(s, before)
	s.sends.undone = false
	m.mu.Unlock()
	if closing != nil {
		m.closeConversation(closing)
	}
	return settled
}

// forgetNextTurnLocked takes back what lastCheck and nameNextTurnLocked said of
// the turn that does not start. The caller holds mu.
func (m *Manager) forgetNextTurnLocked(t *turnSend) {
	s, in := t.s, t.in
	if in.peer != nil && s.nextTurn.peer == in.peer {
		s.nextTurn.peer = nil
	}
	if in.woke != nil {
		s.nextTurn.woke = nil
	}
	if in.ci != nil {
		s.nextTurn.ci = nil
	}
	s.nextTurn.origin, s.nextTurn.prompt = turnOther, ""
	s.setPeerLed(m, t.was.peerLed)
}

// notTaken answers for a prompt that the agent did not take, for err: only an
// outcome that is recorded says that its request must not be sent again.
func (m *Manager) notTaken(t *turnSend, err error, settled bool) (Submission, error) {
	s, reqID := t.s, t.reqID
	var blocked peerBlockedError
	switch {
	case errors.Is(err, errStoppedFirst), errors.Is(err, errShipStopped), errors.Is(err, errShuttingDown), errors.As(err, &blocked):
		m.unreserve(s, reqID)
		return Submission{}, err
	case t.unsaved != nil:
		return Submission{}, errNotReserved(t.unsaved)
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
	}
	return m.recordSubmission(s, reqID, SubmissionRejected, shortError(err), true), nil
}

// steer adds in, with its files and uploads, to the running turn. The turn
// state does not change: the turn the steer joins reports its own end. The
// caller holds s.op, and logs an error, as send's does.
func (m *Manager) steer(s *webSession, conv agentapi.Conversation, in turnInput, uploads []*upload, reqID string) (sub Submission, failed error) {
	defer func() {
		if failed == nil {
			m.logMessage(s, in, reqID, true, sub, nil)
			m.agentHas(s, in, reqID, sub)
		}
	}()
	if conv == nil {
		return m.recordSubmission(s, reqID, SubmissionRejected, msgConversationNotOpen, false), nil
	}
	if sub, found, err := m.checkedPrompt(s, reqID); found || err != nil {
		return sub, err
	}
	m.mu.Lock()
	workdir, waiting := s.workdir, len(s.sends.steered)
	m.mu.Unlock()
	if waiting >= maxQueue {
		return Submission{}, newError(http.StatusConflict, "%d messages already wait for the agent's next step; send this one after that", waiting)
	}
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
	m.mu.Lock()
	stopped := s.shipStopped(reqID) // while the request was saved
	m.mu.Unlock()
	if stopped {
		m.unreserve(s, reqID)
		return Submission{}, errShipStopped
	}
	prompt := agentapi.Prompt{Text: in.text, Files: files, Attachments: blobs, NoAutopilot: !m.autopilotOn()}
	if saved {
		prompt.SteerAccepted = func(id string) { m.steerTaken(s, conv, sent, id) }
	}
	ctx, cancel := context.WithTimeout(m.ctx, sendTimeout)
	err = conv.Steer(ctx, prompt)
	cancel()
	if err == nil || errors.Is(err, agentapi.ErrSubmissionUncertain) {
		m.markUsed(s, uploads)
	}
	return m.steerOutcome(s, in, reqID, err)
}

// steerOutcome answers for a steer that the provider returned err for.
func (m *Manager) steerOutcome(s *webSession, in turnInput, reqID string, err error) (Submission, error) {
	uncertain := errors.Is(err, agentapi.ErrSubmissionUncertain)
	switch {
	case err == nil:
		return m.recordSubmission(s, reqID, SubmissionAccepted, "", false), nil
	case errors.Is(err, agentapi.ErrUnsupported):
		m.unreserve(s, reqID)
		return Submission{}, newError(http.StatusConflict, "this provider cannot steer a running turn")
	case in.queued && !uncertain && !m.isClosed():
		m.unreserve(s, reqID)
		return Submission{}, newError(http.StatusConflict, "the running turn did not take it: %s", shortError(err))
	}
	log.Warn("web steer submission failed", "thread", s.id, "error", err)
	if uncertain {
		// Never resubmit: the provider may already have folded it in.
		return m.recordSubmission(s, reqID, SubmissionUncertain,
			"the provider may or may not have received this steer, and uam did not resend it: "+shortError(err), false), nil
	}
	return m.recordSubmission(s, reqID, SubmissionRejected, shortError(err), false), nil
}
