package web

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// cancelledLocked remembers that reqID left the queue unsent, so a repeated
// request reports that instead of queueing it again. It is not a submission:
// last_submission stays as it was.
func (m *Manager) cancelledLocked(s *webSession, reqID string) {
	sub := Submission{RequestID: reqID, Status: SubmissionCancelled, Time: m.now()}
	s.remember(sub)
	if validRequestID(reqID) {
		s.ledgerLocked(reqID, &sub)
	} else if strings.HasPrefix(reqID, wakeRequestPrefix) {
		// Keep the notes for the owner's next turn, without recreating
		// the wake the owner removed when the service starts again.
		for i := range s.childNotes {
			s.childNotes[i].Wake = false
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
// the owner's Stop.
//
// Stop waits at most stopOpWait for another operation on the Thread, then
// goes on without it, so an operation stuck in the provider (a send, a
// steer, an answer) cannot hold it. That is safe: what Stop changes is
// guarded by m.mu, and those operations check the state again under m.mu
// once their provider call returns.
func (m *Manager) cancelBecause(id, by, reason string) (SessionSummary, error) {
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
	if by == stopOwner {
		tree = m.ownerStopTreeLocked(root)
	}
	m.mu.Unlock()
	stopped, err := m.stopBranch(tree, by, reason)
	if err != nil {
		return SessionSummary{}, err
	}
	if !stopped {
		return SessionSummary{}, newError(http.StatusConflict, "no turn is running")
	}
	return m.Summary(id)
}

// stopBranch holds the work found at the time of the owner's Stop.
type stopBranch struct {
	session  *webSession
	opening  bool
	children []*stopBranch
}

func (m *Manager) ownerStopTreeLocked(root *webSession) *stopBranch {
	children := make(map[string][]*webSession)
	for _, s := range m.sessions {
		if s.spawnedBy != "" {
			children[s.spawnedBy] = append(children[s.spawnedBy], s)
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
			spawn.stopped = true
			branch.opening = true
		}
		for _, child := range children[s.id] {
			if sub := visit(child); sub != nil {
				branch.children = append(branch.children, sub)
			}
		}
		if s != root && s.stage == StageActive && s.state() == StateStarting {
			// A send reopening this child checks the sequence before dispatch.
			s.stopSeq++
			branch.opening = true
		}
		if s == root || branch.opening || len(branch.children) > 0 || s.stage == StageActive && s.conv != nil &&
			(turnRunning(s.state()) || s.runningSubagents() > 0 || s.runningBackgroundTasks() > 0 || s.execution != nil && s.execution.Mode == "autopilot") {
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

func (m *Manager) stopThread(s *webSession, by, reason string, stopCreator bool) (bool, error) {
	locked := lockWithin(&s.op, stopOpWait)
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
	if w := s.wrap; w != nil && by == stopOwner && !w.done {
		// The owner's Stop ends the wrap-up: no prompt, uam's facts only.
		w.stop, w.stopWhy = true, "you stopped the wrap-up"
		if !busy(state) {
			before := m.summaryLocked(s)
			stopCreator = true
			m.finishWrapLocked(s, "", w.stopWhy)
			m.changedLocked(s, before)
		}
	}
	foreground := conv != nil && state != StateStarting && (busy(state) || s.execution != nil && s.execution.Mode == "autopilot")
	var agents, shells []string
	// A live owner stop delegates the turn and its attached work to the
	// provider. Detached work from earlier turns belongs to the Thread.
	if conv != nil && (by != stopOwner || !turnRunning(state)) {
		for _, sa := range s.subagents {
			if sa.Status == agentapi.SubagentRunning {
				agents = append(agents, sa.ID)
			}
		}
		if t := s.backgroundTasks; t != nil {
			for _, task := range t.Tasks {
				if task.Running() {
					shells = append(shells, task.ID)
				}
			}
		}
	}
	if !foreground && len(agents)+len(shells) == 0 && !stopCreator {
		m.mu.Unlock()
		return false, nil
	}
	s.stopSeq++
	s.stopReason, s.stopBy = reason, by
	before := m.summaryLocked(s)
	if !foreground && !busy(state) {
		s.setBase(StateCancelled, reason)
		s.stopCode = by
	}
	if !foreground {
		s.stopReason, s.stopBy = "", ""
	}
	m.expireOwnLocked(s, "the turn was stopped")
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
		return newError(http.StatusConflict, "another operation on the Thread is in progress; try Stop again")
	default:
		return newError(http.StatusBadGateway, "cancel failed: %s", shortError(err))
	}
	return nil
}
