package web

import (
	"context"
	"errors"
	"net/http"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// threadSubagents is what works beside a Thread's main agent.
type threadSubagents struct {
	all   []*agentapi.Subagent
	index map[string]*agentapi.Subagent // by agent ID
	// older is set once held subagent records were forgotten. Every subagent
	// recorded after all[head] is held; the ones before it that are not are
	// paged from the record.
	older bool
	head  int
	// archived marks a record read without its subagents' items, which pages
	// read when a subagent is opened; tails keeps what their list entries
	// show.
	archived bool
	tails    map[string]subagentTail
	stopped  map[string]bool // accepted stops awaiting the provider event
	// labels are the names an earlier uam saved, by agent ID
	// (subagent_labels.go).
	labels map[string]string
	// backgroundTasks are the shell commands that the provider runs in the
	// background.
	backgroundTasks *agentapi.BackgroundTasks
}

// Subagent returns one subagent of a session with its retained transcript.
func (m *Manager) Subagent(id, agentID string) (SubagentDetail, error) {
	return m.subagent(m.ctx, id, agentID)
}

// subagent is Subagent for a caller that may leave: ctx ends its wait for an
// evicted transcript.
func (m *Manager) subagent(ctx context.Context, id, agentID string) (SubagentDetail, error) {
	s, err := m.lookup(id)
	if err != nil {
		return SubagentDetail{}, err
	}
	if err := m.waitReleasedHistory(ctx, s); err != nil {
		return SubagentDetail{}, err
	}
	var fresh *archiveWindow
	for {
		m.mu.Lock()
		if s.removed {
			m.mu.Unlock()
			return SubagentDetail{}, newError(http.StatusNotFound, msgSessionNotFound)
		}
		m.viewHistoryLocked(s)
		sa := s.subagents.index[agentID]
		if sa == nil {
			m.mu.Unlock()
			return SubagentDetail{}, newError(http.StatusNotFound, msgSubagentNotFound)
		}
		v := m.viewLocked(s, agentID, fresh)
		if v.missing && fresh == nil {
			read := m.windowReadLocked(s, agentID, "", archiveWindowItems, 0)
			m.mu.Unlock()
			if fresh, err = m.readArchive(read); err != nil {
				return SubagentDetail{}, err
			}
			continue
		}
		// Items are trimmed oldest first, so a subagent whose call is held
		// has lost none.
		_, spawn := s.items.index[itemKey(sa.ParentAgentID, sa.ParentToolCallID)]
		d := SubagentDetail{Seq: m.seq, Subagent: *sa, Items: append([]agentapi.Item(nil), v.items...),
			whole: v.head == "" && !v.truncated(s) || spawn && !v.archived && !s.subagents.archived}
		m.mu.Unlock()
		return d, nil
	}
}

// CancelSubagent stops only the selected agent. Successful repeats never
// resend, and final status is supplied by the provider's subagent event.
func (m *Manager) CancelSubagent(id, agentID string) (agentapi.Subagent, error) {
	s, err := m.lookup(id)
	if err != nil {
		return agentapi.Subagent{}, err
	}
	s.op.Lock()
	defer s.op.Unlock()
	return m.cancelSubagent(s, agentID, nil)
}

func (m *Manager) cancelSubagent(s *webSession, agentID string, expected agentapi.Conversation) (agentapi.Subagent, error) {
	m.mu.Lock()
	if expected != nil && s.conv != expected {
		m.mu.Unlock()
		return agentapi.Subagent{}, nil
	}
	sa := s.subagents.index[agentID]
	switch {
	case s.removed:
		m.mu.Unlock()
		return agentapi.Subagent{}, newError(http.StatusNotFound, msgSessionNotFound)
	case expected != nil && sa == nil:
		m.mu.Unlock()
		return agentapi.Subagent{}, nil
	case sa == nil:
		m.mu.Unlock()
		return agentapi.Subagent{}, newError(http.StatusNotFound, msgSubagentNotFound)
	case sa.Status.Terminal(), s.subagents.stopped[agentID]:
		result := *sa
		m.mu.Unlock()
		return result, nil
	case m.closed || s.stage != StageActive || s.conv == nil || s.state() == StateStarting || sa.Status != agentapi.SubagentRunning:
		m.mu.Unlock()
		return agentapi.Subagent{}, newError(http.StatusConflict, "the subagent has no active conversation")
	}
	conv := s.conv
	m.mu.Unlock()
	ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
	err := conv.CancelSubagent(ctx, agentID)
	cancel()
	m.mu.Lock()
	defer m.mu.Unlock()
	// Completion can race a provider rejection because the agent already
	// finished. An accepted stop still expires its abandoned interactions.
	if expected != nil && (s.conv != conv || s.subagents.index[agentID] == nil) {
		return agentapi.Subagent{}, nil
	}
	if current := s.subagents.index[agentID]; err != nil && current != nil && current.Status.Terminal() {
		return *current, nil
	}
	switch {
	case err == nil:
		before := m.summaryLocked(s)
		if s.subagents.stopped == nil {
			s.subagents.stopped = map[string]bool{}
		}
		s.subagents.stopped[agentID] = true
		m.expireSubagentLocked(s, agentID)
		m.changedLocked(s, before)
		return *sa, nil
	case errors.Is(err, agentapi.ErrUnsupported):
		return agentapi.Subagent{}, newError(http.StatusConflict, "this provider cannot stop a subagent")
	case errors.Is(err, agentapi.ErrClosed):
		return agentapi.Subagent{}, newError(http.StatusConflict, msgConversationClosed)
	default:
		return agentapi.Subagent{}, newError(http.StatusBadGateway, "could not stop subagent: %s", shortError(err))
	}
}

func (s *Server) handleSubagent(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.m.View(r.Context(), id); err != nil {
		writeFailure(w, err)
		return
	}
	if r.URL.Query().Get("view") == compactRepresentation {
		respond(w, http.StatusOK)(s.m.CompactSubagent(id, r.PathValue("agent_id")))
		return
	}
	respond(w, http.StatusOK)(s.m.subagent(r.Context(), id, r.PathValue("agent_id")))
}

func (s *Server) handleCancelSubagent(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.CancelSubagent(r.PathValue("id"), r.PathValue("agent_id")))
}
