package web

// mayKeepCache is whether the adapter may now send the agent of s the message
// that keeps its prompt cache active (agentapi.ToolHooks.KeepCache): the owner
// wants it, nothing else is about to start in s, and uam may start a turn there
// (idleBlockedLocked). An operation on s holds op, and may need an idle
// conversation.
func (m *Manager) mayKeepCache(s *webSession) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || !m.settings.KeepCache || s.limit.starting || s.loops.gate != nil || s.retry.pending != nil || m.backups.hold != nil ||
		!m.runsLocked(s.provider, s.model) || m.idleBlockedLocked(s) != "" || !s.op.TryLock() {
		return false
	}
	s.op.Unlock()
	return true
}
