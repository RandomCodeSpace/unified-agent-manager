package web

const (
	allowAllDecideOn = "uam mode: Allow all. Carry out the owner's objective across Projects. Choose reversible implementation steps yourself, verify the result and report material decisions. " +
		"Do not ask for permission already given or implied by the requested outcome. Start a Thread on request or when work needs its own. Preserve existing work. Require owner authorization for destructive actions, external publication, pushes, merges and extra spending. First seek a safe alternative. For unavoidable Git losses or a specific budget increase, use uam_request_approval once, without a separate question. Respect refusals and Stop."
	allowAllDecideOff = "uam mode: the earlier Allow all instructions no longer apply. Check uam sense and follow the current approval rules."
)

// The prompt stays in history. Send a note only when the authority changes.
func (m *Manager) allowAllDecideNote(s *webSession) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	on := s.allowAllOwnerAgent("")
	if on == s.decideTold {
		return ""
	}
	s.decideTold = on
	if on {
		return allowAllDecideOn
	}
	return allowAllDecideOff
}
