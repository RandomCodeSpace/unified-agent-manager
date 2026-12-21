package web

import "github.com/RandomCodeSpace/unified-agent-manager/internal/store"

// The notes allowAllDecideNote gives the agent.
const (
	allowAllDecideOn = "uam mode: this Thread is in Allow all, and the owner lets you decide for them. " +
		"For work you can undo in this Thread's own Project, do not ask with ask_user: take the choice you would mark (Recommended), go on, and say in your reply which choice you took. " +
		"For irreversible actions such as deleting data, pushing, merging or spending outside this Thread, ask only if the owner has not authorized them. UAM handles launch and budget confirmations."
	allowAllDecideOff = "uam mode: ask the owner with ask_user again when you need their decision; the earlier note to take your recommended choice no longer applies."
)

// allowAllDecideNote tells the agent of s, as a turn starts, to take its
// recommended choice instead of asking while s is in Allow all with the
// owner's AllowAllDecide setting on, and to ask again once that ends. It
// speaks only when that state changed since the agent was last told: the
// note stays in the conversation. No notice shows in the conversation: the
// owner sees the mode and the setting.
func (m *Manager) allowAllDecideNote(s *webSession) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	on := m.settings.AllowAllDecide && s.mode == store.ModeYolo && !s.modeUnknown
	if on == s.decideTold {
		return ""
	}
	s.decideTold = on
	if on {
		return allowAllDecideOn
	}
	return allowAllDecideOff
}
