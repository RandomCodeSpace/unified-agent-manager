package web

import (
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// Older active Threads have no saved counters. Read their last checkpoint
// one at a time outside the manager lock. The result is for the list only.
func (m *Manager) startListUsage(loaded []*webSession) {
	m.wg.Go(func() {
		defer log.Recover("read thread list counters")
		for _, s := range loaded {
			if m.ctx.Err() != nil {
				return
			}
			m.fillListUsage(s)
		}
	})
}

func (m *Manager) fillListUsage(s *webSession) {
	m.mu.Lock()
	reader, ok := m.providers[s.provider].(agentapi.ListUsageReader)
	id, gen := s.convID, s.gen
	wants := func() bool {
		return !m.closed && !s.removed && m.sessions[s.id] == s && s.stage == StageActive && s.conv == nil &&
			s.convID == id && s.gen == gen && (s.usage.total == nil && s.listCache.usage == nil || s.usage.models == nil && s.listCache.models == nil)
	}
	read := ok && id != "" && m.infos[s.provider].Capabilities.Usage && wants()
	m.mu.Unlock()
	if !read {
		return
	}
	usage, models := reader.ReadListUsage(id)
	used := summaryModels(models)
	if !validUsage(usage) && used == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if !wants() {
		return
	}
	before := m.summaryLocked(s)
	if before.Usage == nil && validUsage(usage) {
		s.listCache.usage = usage
	}
	if before.ModelsUsed == nil && used != nil {
		s.listCache.models = &used
	}
	m.changedLocked(s, before)
}
