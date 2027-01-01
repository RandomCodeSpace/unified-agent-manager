package web

import "fmt"

const (
	allowAllDecideOn = "uam mode: Allow all. Carry out the owner's objective across Projects. Choose reversible implementation steps yourself, verify the result and report material decisions. " +
		"Do not ask for permission already given or implied by the requested outcome. Write to another Thread with uam_send only when the owner asks for it and tagged that Thread. Do what another Thread asks without asking the owner to approve it. %s Preserve existing work. Require owner authorization for destructive actions, external publication, pushes, merges and extra spending. First seek a safe alternative. For unavoidable Git losses or a specific budget increase, use uam_request_approval once, without a separate question. Respect refusals and Stop."
	allowAllDecideOwner = "Start a Thread on request or when work needs its own."
	allowAllDecideChild = "Start a Thread when the owner or your task asks for one."
	allowAllDecideOff   = "uam mode: the earlier Allow all instructions no longer apply. Check uam sense and follow the current approval rules."
)

// The prompt stays in history. Send a note only when the authority changes.
func (m *Manager) allowAllDecideNote(s *webSession) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	on := s.allowAllAgent("")
	if on == s.decideTold {
		return ""
	}
	s.decideTold = on
	if on {
		threads := allowAllDecideOwner
		if !s.ownerAgent("") {
			threads = allowAllDecideChild
		}
		return fmt.Sprintf(allowAllDecideOn, threads)
	}
	return allowAllDecideOff
}
