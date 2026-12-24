package web

import (
	"errors"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// launchRequestPrefix marks the request ID of the command a launch runs to
// turn autopilot on. That command is no message: the Thread's first message
// after it is still titled (untitledFirstLocked).
const launchRequestPrefix = "uam-launch-"

// startAutopilot turns autopilot on in a run's new Task before its first
// message, as /autopilot on does: the Task then keeps working until the agent
// calls task_complete, or the run's time limit stops it. It is the routine's
// own choice, so Settings → Autopilot does not gate it. An error means
// autopilot is not on, and the run must not start as an ordinary turn. A
// provider without typed commands would take the command as a prompt: it is
// refused. stopMark is the launch's: the owner's Stop since refuses it too.
func (m *Manager) startAutopilot(s *webSession, stopMark uint64) error {
	s.op.Lock()
	defer s.op.Unlock()
	return m.startAutopilotLocked(s, stopMark)
}

// startAutopilotLocked is startAutopilot for a caller that holds s.op.
func (m *Manager) startAutopilotLocked(s *webSession, stopMark uint64) error {
	m.mu.Lock()
	_, typed := s.conv.(agentapi.CommandExecutor)
	m.mu.Unlock()
	if !typed {
		return errors.New("the provider has no autopilot command")
	}
	reqID, err := newUUID()
	if err != nil {
		return err
	}
	sub, err := m.executeCommandLocked(s, CommandRequest{RequestID: launchRequestPrefix + reqID, Name: agentapi.AutopilotCommand, Arguments: "on", routine: true}, stopMark)
	if err == nil && sub.Status != SubmissionAccepted {
		err = errors.New(sub.Error)
	}
	if err == nil {
		m.mu.Lock()
		s.execution.autopilotGen = s.gen
		m.mu.Unlock()
	}
	return err
}
