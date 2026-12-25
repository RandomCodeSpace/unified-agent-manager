package web

import (
	"context"
	"errors"
	"net/http"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

func (m *Manager) closeConversation(conv agentapi.Conversation) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(m.ctx), controlTimeout)
	defer cancel()
	if err := conv.Close(ctx); err != nil && !errors.Is(err, agentapi.ErrClosed) {
		log.Warn("close web conversation failed", "error", err)
	}
}

// lockSessionOp looks up id, acquires s.op then m.mu, and rejects a removed
// session. On success, the caller holds both s.op and m.mu and must release
// m.mu and call the returned unlock function (which releases s.op).
func (m *Manager) lockSessionOp(id string) (*webSession, func(), error) {
	s, err := m.lookup(id)
	if err != nil {
		return nil, nil, err
	}
	s.op.Lock()
	m.mu.Lock()
	if s.removed {
		m.mu.Unlock()
		s.op.Unlock()
		return nil, nil, newError(http.StatusNotFound, msgSessionNotFound)
	}
	return s, s.op.Unlock, nil
}

// Close disconnects the conversation and keeps the record.
func (m *Manager) Close(id string) (SessionSummary, error) {
	s, unlockOp, err := m.lockSessionOp(id)
	if err != nil {
		return SessionSummary{}, err
	}
	defer unlockOp()
	before := m.summaryLocked(s)
	conv := m.disconnectLocked(s, "the owner closed it")
	m.changedLocked(s, before)
	m.mu.Unlock()
	if conv != nil {
		m.closeConversation(conv)
	}
	if err := m.flush(); err != nil {
		log.Warn("persist closed web session failed", "thread", id, "error", err)
	}
	return m.Summary(id)
}

// disconnectLocked detaches s from its conversation, as Close does, and
// returns the conversation for the caller to close. why is for the log.
func (m *Manager) disconnectLocked(s *webSession, why string) agentapi.Conversation {
	conv := s.conv
	if conv != nil {
		m.logThread(s.id, "conversation closed", "reason", why)
	}
	s.conv = nil
	s.gen++
	m.expirePendingLocked(s, "the session was closed")
	m.endSubagentsLocked(s)
	m.forgetBackgroundTaskStateLocked(s)
	m.steeredBackLocked(s, true)
	m.pauseQueueLocked(s)
	s.setBase(StateClosed, "")
	if s.budget.wrap != nil {
		m.finishWrapLocked(s, "", "the conversation was closed")
	}
	m.releaseClosedHistoryLocked(s)
	return conv
}

// closeIdleConversations closes every open conversation that stayed idle
// and unwatched for idleClose. The Task keeps its state; its next view or
// prompt reopens the conversation, as after a restart.
func (m *Manager) closeIdleConversations() {
	m.mu.Lock()
	now := m.now()
	var idle []*webSession
	for _, s := range m.sessions {
		switch {
		case s.conv == nil:
		case s.activeAt.IsZero() || m.keepsOpenLocked(s):
			s.activeAt = now
		case now.Sub(s.activeAt) >= idleClose:
			idle = append(idle, s)
		}
	}
	m.mu.Unlock()
	for _, s := range idle {
		m.closeIdle(s)
	}
}

// closeIdle closes s's conversation when it is still idle. A Task whose op is
// held (a prompt, open or stage change) is left for the next sweep.
func (m *Manager) closeIdle(s *webSession) {
	if !s.op.TryLock() {
		return
	}
	defer s.op.Unlock()
	m.mu.Lock()
	idle := m.now().Sub(s.activeAt)
	if m.closed || s.removed || s.conv == nil || m.keepsOpenLocked(s) || idle < idleClose {
		m.mu.Unlock()
		return
	}
	before := m.summaryLocked(s)
	conv := m.suspendLocked(s, true, "nothing runs and no page shows the thread")
	m.changedLocked(s, before)
	m.mu.Unlock()
	m.closeConversation(conv)
}

// suspendLocked detaches s from its open conversation and returns it for the
// caller to close outside mu. The Task keeps its state; its next view or
// prompt reopens the conversation, as after a restart. dropHistory drops the
// transcript when the provider keeps it, for the reopen to read it again. why is
// for the log.
func (m *Manager) suspendLocked(s *webSession, dropHistory bool, why string) agentapi.Conversation {
	conv := s.conv
	if conv != nil {
		m.logThread(s.id, "conversation closed", "reason", why)
	}
	s.conv = nil
	s.gen++
	m.endSubagentsLocked(s)
	m.forgetBackgroundTaskStateLocked(s)
	m.steeredBackLocked(s, true)
	if s.budget.wrap != nil {
		m.finishWrapLocked(s, "", "the conversation was closed")
	}
	if dropHistory && m.infos[s.provider].Capabilities.History {
		m.dropHistoryLocked(s)
	}
	return conv
}

// keepsOpenLocked reports whether s has a viewer or anything its open
// conversation still runs or waits for.
func (m *Manager) keepsOpenLocked(s *webSession) bool {
	for sub := range m.subs {
		if sub.session == s.id {
			return true
		}
	}
	return s.runsOrWaitsLocked()
}

// runsOrWaitsLocked reports whether s's open conversation still runs or
// waits for anything: a turn, an answer, queued prompts, subagents,
// background tasks, an active objective or an aside question.
func (s *webSession) runsOrWaitsLocked() bool {
	if s.asking || s.restsLocked() != nil || s.subagents.running() > 0 {
		return true
	}
	// Without an open conversation the snapshot is stale: nothing of it runs.
	if t := s.subagents.backgroundTasks; t != nil && s.conv != nil && !t.Known {
		return true
	}
	return s.conv != nil && s.execution.state != nil && s.execution.state.Objective != nil && s.execution.state.Objective.Status == "active"
}

func (s *Server) handleClose(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.Close(r.PathValue("id")))
}
