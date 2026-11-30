package web

import "net/http"

// Autopilot is a setting, off until the owner turns it on (Settings →
// Conversation → Autopilot). While it is off, no route turns autopilot on in
// a Thread: the autopilot command under any alias (commands.go), a command
// whose result asks for it (the provider refuses, agentapi.Prompt.NoAutopilot)
// and a plan approved with an autopilot action (answer.go) are refused. A
// Thread still in autopilot then finishes the run it is in and leaves
// autopilot before its next message (send.go).
//
// A routine does not depend on the setting: each one has its own choice, and
// its run turns autopilot on itself (startAutopilot).
var errAutopilotOff = newError(http.StatusForbidden, "Autopilot is off. Turn it on in Settings → Conversation → Autopilot.")

// autopilotOn reports whether the owner turned the setting on.
func (m *Manager) autopilotOn() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.settings.Autopilot
}
