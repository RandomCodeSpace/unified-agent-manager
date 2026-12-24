package web

import (
	"net/http"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// Autopilot is a setting, off until the owner turns it on (Settings →
// Features → Autopilot). While it is off, no route turns autopilot on in
// a Thread: the autopilot command under any alias (commands.go), a command
// whose result asks for it (the provider refuses, agentapi.Prompt.NoAutopilot)
// and a plan approved with an autopilot action (answer.go) are refused. A
// Thread still in autopilot then finishes the run it is in and leaves
// autopilot before its next message (send.go).
//
// A routine does not depend on the setting: each one has its own choice, and
// its run turns autopilot on itself (startAutopilot).
var errAutopilotOff = newError(http.StatusForbidden, "Autopilot is off. Turn it on in Settings → Features → Autopilot.")

// threadExecution is how a Thread's agent works on: interactive, in a plan
// or on autopilot.
type threadExecution struct {
	// state is what the open conversation reports; nil while none does.
	state *agentapi.ExecutionState
	// lastMode is the mode the conversation last reported as known;
	// persisted, and shown while no conversation is open (shownExecution).
	lastMode string
	// leaveAutopilot is set by Reopen and Unarchive and cleared by the next
	// open, which starts the conversation interactive (R-052); persisted.
	leaveAutopilot bool
	// autopilotGen is the gen of the conversation in which a launch turned
	// autopilot on (startAutopilotLocked).
	autopilotGen uint64
}

// autopilotOn reports whether the owner turned the setting on.
func (m *Manager) autopilotOn() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.settings.Autopilot
}
