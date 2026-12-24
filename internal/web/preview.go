package web

import (
	"reflect"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

const previewInterval = 250 * time.Millisecond

type subagentPreviewState struct {
	sent  compactSubagent
	at    time.Time
	timer *time.Timer
}

func (m *Manager) itemPreviewLocked(s *webSession, it agentapi.Item) {
	if it.AgentID != "" {
		m.queueSubagentPreviewLocked(s, it.AgentID, false)
		return
	}
	// A parent task result may arrive after the subagent's terminal status.
	for _, sa := range s.subagents.all {
		if sa.ParentToolCallID == it.ID {
			m.queueSubagentPreviewLocked(s, sa.ID, true)
		}
	}
}
func (m *Manager) queueSubagentPreviewLocked(s *webSession, id string, force bool) {
	sa := s.subagents.index[id]
	if sa == nil {
		return
	}
	if s.items.previews == nil {
		s.items.previews = map[string]*subagentPreviewState{}
	}
	state := s.items.previews[id]
	if state == nil {
		state = &subagentPreviewState{}
		s.items.previews[id] = state
	}
	if force || state.at.IsZero() || m.now().Sub(state.at) >= previewInterval {
		next := s.compactSubagent(*sa)
		if reflect.DeepEqual(next, state.sent) {
			return
		}
		if state.timer != nil {
			state.timer.Stop()
			state.timer = nil
		}
		m.sendSubagentPreviewLocked(s, state, next)
		return
	}
	if state.timer != nil {
		return
	}
	var timer *time.Timer
	timer = time.AfterFunc(previewInterval-m.now().Sub(state.at), func() {
		m.mu.Lock()
		defer m.mu.Unlock()
		if m.closed || m.sessions[s.id] != s || s.items.previews[id] != state || state.timer != timer {
			return
		}
		state.timer = nil
		if sa := s.subagents.index[id]; sa != nil {
			next := s.compactSubagent(*sa)
			if !reflect.DeepEqual(next, state.sent) {
				m.sendSubagentPreviewLocked(s, state, next)
			}
		}
	})
	state.timer = timer
}
func (m *Manager) sendSubagentPreviewLocked(s *webSession, state *subagentPreviewState, next compactSubagent) {
	state.sent = next
	state.at = m.now()
	m.broadcastFilteredLocked("subagent", s.id, compactMain, func(seq uint64) any {
		return struct {
			detailBarrier
			Subagent compactSubagent `json:"subagent"`
		}{detailBarrier{seq, m.epoch, s.id}, next}
	})
}

// stopPreviews ends the previews and the outputs that a timer still publishes.
func (items *threadItems) stopPreviews() {
	for _, state := range items.previews {
		if state.timer != nil {
			state.timer.Stop()
		}
	}
	items.previews = nil
	for _, state := range items.outputs {
		if state.timer != nil {
			state.timer.Stop()
		}
	}
	items.outputs = nil
}
