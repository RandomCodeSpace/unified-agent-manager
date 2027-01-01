package web

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// threadStop is who stopped a Thread's turn, and what the stop holds back.
type threadStop struct {
	// seq counts the stops, so an action can tell a newer one.
	seq uint64
	// reason is what asked to stop the turn when not the owner: the
	// cancelled state's detail.
	reason string
	// by is the stop reason of uam's stop request (stopOwner,
	// stopTimeLimit); "" when none.
	by string
	// code is why the last turn was cancelled (SessionSummary.StopReason),
	// until the next turn starts.
	code string
	// ownerSeq is the seq of the owner's Stop that still holds the Thread, 0
	// when none does: until an owner action lifts it (a message, a command
	// that prompts, an approved request, Resume) no turn may start. An
	// action taken before a newer Stop compares its own seq against it and
	// is not sent. Saved (store.WebState.OwnerStop). lifts counts the owner
	// actions that lifted it or found none.
	ownerSeq, lifts uint64
	// turn is the last of the provider's turns (threadTurn.provCount) the
	// owner's Stop covers: a later one, while ownerSeq holds, started
	// without the owner.
	turn uint64
	// cancelOpen ends the open under way, with the reason.
	cancelOpen context.CancelCauseFunc
}

// cancelledLocked remembers that reqID left the queue unsent, so a repeated
// request reports that instead of queueing it again. It is not a submission:
// last_submission stays as it was.
func (m *Manager) cancelledLocked(s *webSession, reqID string) {
	sub := Submission{RequestID: reqID, Status: SubmissionCancelled, Time: m.now()}
	s.sends.remember(sub)
	if validRequestID(reqID) {
		s.sends.ledgerLocked(reqID, &sub)
	} else if strings.HasPrefix(reqID, wakeRequestPrefix) {
		// Keep the notes for the owner's next turn, without recreating
		// the wake the owner removed when the service starts again.
		for i := range s.family.childNotes {
			s.family.childNotes[i].Wake = false
		}
	}
}

// Cancel aborts the running turn at the owner's request. It is distinct from
// a viewer leaving and from Close: the conversation stays open.
func (m *Manager) Cancel(id string) (SessionSummary, error) {
	return m.cancelBecause(id, stopOwner, "")
}

// cancelBecause is Cancel by uam itself: by is the stop reason it reports,
// and reason says why, as the cancelled Task's detail. An empty reason is
// the owner's Stop. That Stop and the one of another Thread's agent reach the
// Threads that the Thread started, too. Only the owner's holds them after it.
//
// Stop waits at most stopOpWait for another operation on the Thread, then
// goes on without it, so an operation stuck in the provider (a send, a
// steer, an answer) cannot hold it. That is safe: what Stop changes is
// guarded by m.mu, and those operations check the state again under m.mu
// once their provider call returns. It does not wait for an agent that starts
// for the Thread, or for a prompt with no turn yet: it ends that start, and
// the prompt is held (stopStartLocked).
func (m *Manager) cancelBecause(id, by, reason string) (_ SessionSummary, err error) {
	defer func() {
		if err != nil {
			m.logThread(id, "stop failed", "by", by, "reason", feature.Reason(err))
		}
	}()
	m.mu.Lock()
	root := m.sessions[id]
	if root == nil {
		m.mu.Unlock()
		return SessionSummary{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	if err := root.readOnlyLocked(); err != nil {
		m.mu.Unlock()
		return SessionSummary{}, err
	}
	tree := &stopBranch{session: root}
	stoppedRetry := false
	if by == stopOwner || by == stopThread {
		tree = m.stopTreeLocked(root, by)
		if root.retry.pending != nil {
			before := m.summaryLocked(root)
			root.retry.cancelLocked(false)
			m.endPeerTurnLocked(root, peerStopped, whyStopped(by))
			m.changedLocked(root, before)
			stoppedRetry = true
		}
	}
	m.mu.Unlock()
	stopped, err := m.stopBranch(tree, by, reason)
	if err != nil {
		return SessionSummary{}, err
	}
	if !stopped && !stoppedRetry {
		return SessionSummary{}, newError(http.StatusConflict, "no turn is running")
	}
	return m.Summary(id)
}

// stopBranch holds the work found at the time of a Stop.
type stopBranch struct {
	session  *webSession
	opening  bool
	children []*stopBranch
}

// stopTreeLocked is root with the started Threads that the Stop by by reaches.
// The caller holds mu.
func (m *Manager) stopTreeLocked(root *webSession, by string) *stopBranch {
	children := make(map[string][]*webSession)
	for _, s := range m.sessions {
		if s.origin.spawnedBy != "" {
			children[s.origin.spawnedBy] = append(children[s.origin.spawnedBy], s)
		}
	}
	// A spawn can still be opening its provider, before it has a session.
	pending := make(map[string][]*pendingSpawn)
	for _, spawn := range m.spawns {
		pending[spawn.creator] = append(pending[spawn.creator], spawn)
	}
	seen := make(map[string]bool)
	var visit func(*webSession) *stopBranch
	visit = func(s *webSession) *stopBranch {
		if seen[s.id] {
			return nil
		}
		seen[s.id] = true
		branch := &stopBranch{session: s}
		for _, spawn := range pending[s.id] {
			if spawn.stoppedBy == "" || by == stopOwner {
				spawn.stoppedBy = by
			}
			branch.opening = true
		}
		for _, child := range children[s.id] {
			if sub := visit(child); sub != nil {
				branch.children = append(branch.children, sub)
			}
		}
		if s != root && s.stage == StageActive && s.state() == StateStarting {
			branch.opening = true
		}
		if s == root || branch.opening || len(branch.children) > 0 || m.waitsLocked(s) || s.retry.pending != nil || s.stage == StageActive && s.onWay() || s.stage == StageActive && s.conv != nil &&
			(turnRunning(s.state()) || s.subagents.running() > 0 || s.runningBackgroundTasks() > 0 || s.execution.state != nil && s.execution.state.Mode == "autopilot") {
			return branch
		}
		return nil
	}
	return visit(root)
}

// Stop a creator before its children can wake it. Siblings can stop independently.
func (m *Manager) stopBranch(branch *stopBranch, by, reason string) (bool, error) {
	did, err := m.stopThread(branch.session, by, reason, branch.opening || len(branch.children) != 0)
	type result struct {
		stopped bool
		err     error
	}
	if len(branch.children) == 0 {
		return did, err
	}
	done := make(chan result, len(branch.children))
	for _, child := range branch.children {
		go func() {
			r := result{err: errors.New("stopping a started thread failed")}
			defer func() { done <- r }() // after the recover, so the join never waits forever
			defer log.Recover("owner stop child", &m.mu)
			r.stopped, r.err = m.stopBranch(child, by, reason)
		}()
	}
	failures := []error{err}
	for range branch.children {
		r := <-done
		did = did || r.stopped
		failures = append(failures, r.err)
	}
	return did, errors.Join(failures...)
}

// onWay reports whether a prompt is on its way to s's agent and no turn runs
// from it yet: one the owner sent, the queue's head, or what continues s after
// a restart. The caller holds mu.
func (s *webSession) onWay() bool {
	return !turnRunning(s.state()) && (s.limit.starting || s.queue.sending != nil || s.resume.interrupted != nil)
}

// stopStartLocked ends the start of the agent for s, when one is under way:
// the open returns errStoppedFirst. The caller holds mu.
func (s *webSession) stopStartLocked() {
	if s.stop.cancelOpen != nil {
		s.stop.cancelOpen(errStoppedFirst)
	}
}

// stopThread stops s alone, and reports whether there was work to stop. With
// stopCreator, s or a Thread it started still starts or works: then s is
// stopped though nothing of its own runs.
func (m *Manager) stopThread(s *webSession, by, reason string, stopCreator bool) (bool, error) {
	m.mu.Lock()
	early := s.onWay() || s.opening != nil
	m.mu.Unlock()
	// What sends or opens holds op until it ends, and this Stop ends it.
	locked := !early && lockWithin(&s.op, stopOpWait)
	m.mu.Lock()
	if locked {
		s.op.Unlock()
	}
	if s.removed || s.stage != StageActive {
		m.mu.Unlock()
		return false, nil
	}
	conv, state, caps := s.conv, s.state(), m.infos[s.provider].Capabilities
	if !caps.Cancel {
		m.mu.Unlock()
		return false, newError(http.StatusConflict, "this provider does not support cancelling a turn")
	}
	setup := s.folder.setup != nil
	if setup {
		m.stopSetupLocked(s)
		state = s.state()
	}
	if by == stopOwner && m.stopWrapLocked(s) {
		stopCreator = true
	}
	foreground := conv != nil && state != StateStarting && (busy(state) || s.execution.state != nil && s.execution.state.Mode == "autopilot")
	var agents, shells []string
	// A live owner stop leaves the turn's work to the provider's abort, which
	// also kills the shells the agent holds attached, whichever turn started
	// them. What the abort leaves running is stopped by a Stop between turns.
	if conv != nil && (by != stopOwner || !turnRunning(state)) {
		agents, shells = s.subagents.runningIDs()
	}
	// A prompt that waits for its compaction, or to start, is work to stop:
	// the queue it waits in is paused below, and it keeps its words. So is a
	// failed turn that uam would try again.
	waits := len(s.queue.prompts) > 0 && s.queue.prompts[0].CompactFirst && !s.queue.paused || m.waitsLocked(s) || s.retry.pending != nil
	onWay, opening := s.onWay(), s.opening != nil
	if !foreground && len(agents)+len(shells) == 0 && !stopCreator && !waits && !setup && !onWay && !opening {
		m.mu.Unlock()
		return false, nil
	}
	m.logThread(s.id, "stop asked", "by", by, "state", state)
	s.stop.seq++
	s.stop.reason, s.stop.by = reason, by
	if by == stopOwner {
		m.holdStopLocked(s)
	}
	before := m.summaryLocked(s)
	s.retry.cancelLocked(false)
	s.stopStartLocked()
	m.unmarkResumeLocked(s) // no continuation goes
	if !foreground && (!busy(state) || opening && onWay) {
		s.setBase(StateCancelled, reason)
		s.stop.code = by
	}
	if !foreground {
		s.stop.reason, s.stop.by = "", ""
	}
	m.endTurnCallsLocked(s.id) // before the withdrawal of their questions, so that they give the Stop as the reason
	m.expireOwnLocked(s, "the turn was stopped")
	if s.asks.secretRun != nil {
		s.asks.secretRun(errTurnStopped)
	}
	m.pauseQueueLocked(s)
	m.changedLocked(s, before)
	m.mu.Unlock()
	var failures []error
	if foreground {
		if err := m.stopForeground(conv); err != nil {
			failures = append(failures, err)
		}
	}
	for _, id := range agents {
		if _, err := m.cancelSubagent(s, id, conv); err != nil {
			failures = append(failures, err)
		}
	}
	for _, id := range shells {
		if _, err := m.cancelBackgroundTask(s, id, conv); err != nil {
			failures = append(failures, err)
		}
	}
	return true, errors.Join(failures...)
}

// stopWrapLocked is the owner's Stop of s's wrap-up: no prompt of it goes, and
// the handoff has uam's facts only. It reports whether that ended the wrap-up
// now, as no turn runs. The caller holds mu.
func (m *Manager) stopWrapLocked(s *webSession) bool {
	w := s.budget.wrap
	if w == nil || w.done {
		return false
	}
	w.stop, w.stopWhy = true, "you stopped the wrap-up"
	if busy(s.state()) {
		return false
	}
	before := m.summaryLocked(s)
	m.finishWrapLocked(s, "", w.stopWhy)
	m.changedLocked(s, before)
	return true
}

// runningIDs are the subagents and the background shells that run.
func (subagents *threadSubagents) runningIDs() (agents, shells []string) {
	for _, sa := range subagents.all {
		if sa.Status == agentapi.SubagentRunning {
			agents = append(agents, sa.ID)
		}
	}
	if t := subagents.backgroundTasks; t != nil {
		for _, task := range t.Tasks {
			if task.Running() {
				shells = append(shells, task.ID)
			}
		}
	}
	return agents, shells
}

// holdStopLocked makes the stop just counted in s.stop.seq the owner's Stop
// that holds s. It covers the turns the provider reported so far. The caller
// holds mu.
func (m *Manager) holdStopLocked(s *webSession) {
	s.stop.ownerSeq, s.stop.turn = s.stop.seq, s.turn.provCount
	m.persistLocked(s)
}

// stopLift is the Stop an owner action lifted, and which lift it was.
type stopLift struct{ held, n uint64 }

// releaseStopLocked lifts the owner's Stop for an owner action and returns
// what it lifted, for restoreStopLocked. Nothing uam does by itself calls
// it. The caller holds mu.
func (m *Manager) releaseStopLocked(s *webSession) stopLift {
	s.stop.lifts++
	lift := stopLift{s.stop.ownerSeq, s.stop.lifts}
	if lift.held != 0 {
		s.stop.ownerSeq = 0
		m.persistLocked(s)
	}
	return lift
}

// restoreStopLocked puts back the Stop an owner action lifted when that
// action did not go through. A newer Stop stands, and so does another owner
// action's lift since. The caller holds mu.
func (m *Manager) restoreStopLocked(s *webSession, lift stopLift) {
	if lift.held > s.stop.ownerSeq && lift.n == s.stop.lifts {
		s.stop.ownerSeq = lift.held
		m.persistLocked(s)
	}
}

// errStoppedFirst refuses a prompt the owner's Stop overtook: nothing was
// sent.
var errStoppedFirst = newError(http.StatusConflict, "you stopped this thread before the message was sent, so it was not sent")

// uninvitedStopDetail is the cancelled state's detail of a turn the provider
// started by itself in a Thread the owner had stopped; uninvitedEndedNote
// replaces its notice when that turn ended before uam could stop it.
const (
	uninvitedStopDetail = "Copilot started a turn by itself after you stopped this thread, so UAM stopped it. Send a message to continue."
	uninvitedEndedNote  = "Copilot started a turn by itself after you stopped this thread. It ended before UAM could stop it."
)

// stopUninvitedLocked has the provider's turn s.turn.provCount stopped: it started
// while the owner's Stop holds s, by the provider itself (a background shell
// or subagent it tracks ended, a schedule fired) or, with own, from a prompt
// the Stop overtook on its way. Only that turn is stopped, on a goroutine
// that takes s.op: after an open still installing the conversation, and
// before the owner's next prompt. The caller holds mu.
func (m *Manager) stopUninvitedLocked(s *webSession, own bool) {
	if m.closed {
		return
	}
	turn, noticeID := s.turn.provCount, fmt.Sprintf("uninvited-turn-%d", s.stop.seq+1)
	s.stop.turn = turn
	if !own {
		s.stop.seq++
		s.stop.by, s.stop.reason = stopOwner, uninvitedStopDetail
		m.upsertItemLocked(s, agentapi.Item{ID: noticeID, Kind: agentapi.ItemNotice, Text: uninvitedStopDetail, Time: m.now()}, true)
	}
	m.wg.Add(1)
	go func() {
		defer m.wg.Done()
		defer log.Recover("stop uninvited turn", &m.mu)
		if !own {
			m.count("uninvited_turns_stopped")
			log.Warn("web stops a turn the provider started in an owner-stopped thread", "thread", s.id)
		}
		s.op.Lock()
		defer s.op.Unlock()
		m.mu.Lock()
		conv := s.conv
		ended := s.turn.provCount != turn || !s.turn.provRunning
		gone := m.closed || s.removed || conv == nil
		if ended && !own && !gone {
			before := m.summaryLocked(s)
			m.upsertItemLocked(s, agentapi.Item{ID: noticeID, Kind: agentapi.ItemNotice, Text: uninvitedEndedNote, Time: m.now()}, true)
			m.changedLocked(s, before)
		}
		m.mu.Unlock()
		if ended || gone {
			return
		}
		if err := m.stopForeground(conv); err != nil {
			log.Warn("web could not stop a turn that started in an owner-stopped thread", "thread", s.id, "error", err)
		}
	}()
}

func (m *Manager) stopForeground(conv agentapi.Conversation) error {
	ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
	err := conv.Cancel(ctx)
	cancel()
	switch {
	case err == nil:
	case errors.Is(err, agentapi.ErrUnsupported):
		return newError(http.StatusConflict, "this provider does not support cancelling a turn")
	case errors.Is(err, agentapi.ErrClosed):
		return newError(http.StatusConflict, msgConversationClosed)
	case errors.Is(err, agentapi.ErrBusy):
		return newError(http.StatusConflict, "another operation on the thread is in progress; try Stop again")
	default:
		return newError(http.StatusBadGateway, "cancel failed: %s", shortError(err))
	}
	return nil
}

func (s *Server) handleCancel(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusAccepted)(s.m.Cancel(r.PathValue("id")))
}
