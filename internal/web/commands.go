package web

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
)

const retainedCommandRequests = 64

// executeCommand serializes command side effects with sends, settings and Stop.
// A durable uncertain reservation prevents a retry after a lost RPC response
// from invoking the same mutating command again.
func (m *Manager) executeCommand(s *webSession, req CommandRequest) (Submission, error) {
	stopMark := m.stopMarkOf(s)
	s.op.Lock()
	defer s.op.Unlock()
	return m.executeCommandLocked(s, req, stopMark)
}

// executeCommandLocked is executeCommand for a caller that holds s.op.
func (m *Manager) executeCommandLocked(s *webSession, req CommandRequest, stopMark uint64) (sub Submission, err error) {
	back := m.awaitConfirmed(s)
	m.mu.Lock()
	if sub, ok := s.findRequest(req.RequestID); ok {
		m.logThread(s.id, "command came again", "request", req.RequestID, "status", sub.Status)
		m.mu.Unlock()
		return sub, nil
	}
	logged := false // send logs what it is given
	defer func() {
		if !logged {
			m.logCommand(s.id, req.RequestID, sub, err)
		}
	}()
	err = s.readOnlyLocked()
	if err == nil && (back || s.uncheckedLocked()) {
		err = errMessageWaits
	}
	if err == nil {
		err = s.rewindHoldLocked()
	}
	if s.removed {
		err = newError(http.StatusNotFound, msgSessionNotFound)
	}
	if m.closed {
		err = errShuttingDown
	}
	if err == nil {
		err = m.refuseHeldLocked()
	}
	if err != nil {
		m.mu.Unlock()
		return Submission{}, err
	}
	defer m.markChangeLocked()()
	m.mu.Unlock()
	if sub, found, err := m.checkedPrompt(s, req.RequestID); found || err != nil {
		return sub, err
	}
	m.mu.Lock()
	reopens := s.conv == nil
	m.mu.Unlock()
	if err = m.openLocked(s, true); err != nil {
		return Submission{}, err
	}
	m.mu.Lock()
	conv, state, workdir := s.conv, s.state(), s.workdir
	stopped := reopens && s.ownerStop > stopMark
	m.mu.Unlock()
	if stopped {
		return Submission{}, errStoppedFirst
	}
	if conv == nil {
		return Submission{}, newError(http.StatusConflict, msgConversationNotOpen)
	}
	executor, ok := conv.(agentapi.CommandExecutor)
	if !ok { // Providers retaining the old prompt-only contract.
		if busy(state) {
			return Submission{}, errTurnRunning
		}
		if err := m.commandBudget(s, nil); err != nil {
			return Submission{}, err
		}
		sub, err = m.send(s, turnInput{text: req.Arguments, command: req.Name, files: req.Files, attachments: req.Attachments, stopMark: stopMark}, req.RequestID)
		logged = err == nil
		return sub, err
	}
	commands, err := m.listCommands(conv)
	if err != nil {
		return Submission{}, err
	}
	var offered *agentapi.Command
	for i := range commands {
		c := &commands[i]
		if c.Name == req.Name || slices.Contains(c.Aliases, req.Name) {
			offered = c
			break
		}
	}
	if offered == nil {
		return Submission{}, newError(http.StatusNotFound, "/%s is not one of this thread's commands", req.Name)
	}
	if offered.DisabledReason != "" {
		return Submission{}, newError(http.StatusConflict, "%s", offered.DisabledReason)
	}
	noAutopilot := !req.routine && !m.autopilotOn()
	if noAutopilot && offered.Name == agentapi.AutopilotCommand && agentapi.EntersAutopilot(req.Arguments) {
		return Submission{}, errAutopilotOff
	}
	if err := m.commandBudget(s, offered); err != nil {
		return Submission{}, err
	}
	if busy(state) && !offered.AllowDuringTurn {
		return Submission{}, errTurnRunning
	}
	if offered.InputRequired && strings.TrimSpace(req.Arguments) == "" {
		return Submission{}, newError(http.StatusBadRequest, "this command requires arguments")
	}
	if err := m.setupBeforeCommand(s, offered); err != nil {
		return Submission{}, err
	}
	req.Name = offered.Name
	local := isTaskCommand(req.Name)
	if local && (len(req.Files) > 0 || len(req.Attachments) > 0) {
		return Submission{}, newError(http.StatusBadRequest, "this command does not accept attachments")
	}
	files, err := checkFiles(workdir, req.Files)
	if err != nil {
		return Submission{}, err
	}
	m.mu.Lock()
	uploads, err := m.checkUploadsLocked(s, req.Attachments)
	defer m.holdUploadsLocked(uploads)()
	m.mu.Unlock()
	if err != nil {
		return Submission{}, err
	}
	blobs, err := m.readBlobs(s.id, uploads)
	if err != nil {
		return Submission{}, err
	}
	// Reserve before either native invocation or local settings mutation.
	reserved := Submission{RequestID: req.RequestID, Status: SubmissionUncertain, Error: "command outcome has not been confirmed; it will not be repeated", Time: m.now()}
	m.mu.Lock()
	last := s.last
	m.mu.Unlock()
	if err = m.saveCommandSubmission(s, reserved, false); err != nil {
		// Nothing ran: a retry with the same request ID may run it.
		m.mu.Lock()
		before := m.summaryLocked(s)
		s.ledgerLocked(req.RequestID, nil)
		s.submissions = slices.DeleteFunc(s.submissions, func(sub Submission) bool { return sub.RequestID == req.RequestID })
		s.last = last
		m.persistLocked(s)
		m.changedLocked(s, before)
		m.mu.Unlock()
		return Submission{}, newError(http.StatusServiceUnavailable, "could not reserve the command request: %s", shortError(err))
	}
	var result *agentapi.CommandResult
	if local {
		result, err = m.taskCommand(s, req.Name, strings.TrimSpace(req.Arguments))
	} else {
		var lift stopLift
		lifted := false
		// The owner's command that starts a turn lifts the owner's Stop, as
		// a message does, unless a newer Stop overtook it: then it starts
		// none.
		startTurn := func() error {
			m.mu.Lock()
			defer m.mu.Unlock()
			if s.ownerStop > stopMark {
				return errStoppedFirst
			}
			if !lifted {
				lift, lifted = m.releaseStopLocked(s), true
			}
			return nil
		}
		if offered.Name == agentapi.AutopilotCommand && strings.TrimSpace(req.Arguments) != "" && agentapi.EntersAutopilot(req.Arguments) {
			// In autopilot the provider starts turns by itself, with no
			// prompt of the command's to tell by. Bare /autopilot shows a
			// menu.
			err = startTurn()
		}
		if err == nil {
			ctx, cancel := context.WithTimeout(m.ctx, sendTimeout)
			// Read again, so a setting turned off since the check above counts.
			noAutopilot = !req.routine && !m.autopilotOn()
			// Any other command starts a turn only with the prompt it
			// resolves to: one that reads, shows a menu or changes a setting
			// leaves the owner's Stop standing, whatever it is called.
			result, err = executor.ExecuteCommand(ctx, req.Name, agentapi.Prompt{Text: req.Arguments, Files: files, Attachments: blobs, NoAutopilot: noAutopilot, BeforeTurn: startTurn})
			cancel()
		}
		if err != nil && !errors.Is(err, agentapi.ErrSubmissionUncertain) {
			// The command was refused, so the owner's Stop still stands.
			m.mu.Lock()
			m.restoreStopLocked(s, lift)
			m.mu.Unlock()
		}
	}
	if err == nil && req.Name == "compact" {
		m.count("manual_compactions")
	}
	if result != nil {
		// The reply carries the same cleaned result as the saved and broadcast one.
		result = cleanCommandResult(*result)
	}
	sub = Submission{RequestID: req.RequestID, Status: SubmissionAccepted, Time: m.now(), CommandResult: result}
	if err != nil {
		sub.Status, sub.Error = SubmissionRejected, shortError(err)
		if errors.Is(err, agentapi.ErrSubmissionUncertain) {
			sub.Status = SubmissionUncertain
		}
	} else if result == nil {
		m.markUsed(s, uploads)
	}
	if errors.Is(err, agentapi.ErrSubmissionUncertain) {
		m.markUsed(s, uploads)
	}
	if saveErr := m.saveCommandSubmission(s, sub, true); saveErr != nil {
		// The durable reservation is sufficient to prevent replay, but the exact
		// result could be lost on restart. Do not claim durable acknowledgement.
		return reserved, newError(http.StatusServiceUnavailable, "command ran but its result could not be saved: %s", shortError(saveErr))
	}
	return sub, nil
}

// modelCommands are the built-in commands that start a prompt turn or
// otherwise call the model (compact); a skill command does too.
var modelCommands = map[string]bool{"init": true, "review": true, "blame": true, "fleet": true, "research": true, "security-review": true, "compact": true}

// commandBudget refuses, at the Thread's budget, a command that would
// spend AI credits: offered is nil for a provider whose commands are all
// prompts. Read-only and settings commands still run.
func (m *Manager) commandBudget(s *webSession, offered *agentapi.Command) error {
	if offered != nil && offered.Kind != agentapi.CommandSkill && !modelCommands[offered.Name] {
		return nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.budget.Reached {
		return errBudgetReached
	}
	return nil
}

func isTaskCommand(name string) bool {
	switch name {
	case "allow-all", "permissions", "model", "rename":
		return true
	}
	return false
}

// Native permission/model commands mutate a different settings owner. Handle
// their web equivalents here so Safe/Yolo and Task model settings stay exact.
func (m *Manager) taskCommand(s *webSession, name, args string) (*agentapi.CommandResult, error) {
	completed := &agentapi.CommandResult{Kind: "completed"}
	switch name {
	case "allow-all", "permissions":
		m.mu.Lock()
		mode := string(s.mode)
		m.mu.Unlock()
		if name == "permissions" && args == "" {
			return &agentapi.CommandResult{Kind: "action", Action: "permissions"}, nil
		}
		switch args {
		case "show":
			return &agentapi.CommandResult{Kind: "text", Text: "Permission mode: " + mode}, nil
		case "":
			if mode == "yolo" {
				mode = "safe"
			} else {
				mode = "yolo"
			}
		case "on", "allow-all":
			mode = "yolo"
		case "off", "default":
			mode = "safe"
		case "assisted":
			mode = "assisted"
		default:
			return nil, errors.New("supported permission arguments: on, allow-all, off, default, assisted, show")
		}
		_, err := m.setMode(s.id, mode, true) // executeCommand holds s.op
		completed.Text = "Permission mode: " + mode
		return completed, err
	case "model":
		if args == "" {
			return &agentapi.CommandResult{Kind: "action", Action: "model"}, nil
		}
		if strings.ContainsAny(args, " \t\r\n") {
			return nil, errors.New("use /model with one offered model ID or the model settings control")
		}
		_, err := m.setModelLocked(s, &args, nil, nil)
		completed.Text = "Model: " + args
		return completed, err
	case "rename":
		if args == "" {
			return &agentapi.CommandResult{Kind: "action", Action: "rename"}, nil
		}
		_, err := m.Rename(s.id, args)
		completed.Text = "Thread renamed"
		return completed, err
	}
	return nil, agentapi.ErrUnsupported
}

func (m *Manager) saveCommandSubmission(s *webSession, sub Submission, publish bool) error {
	if sub.CommandResult != nil {
		sub.CommandResult = cleanCommandResult(*sub.CommandResult)
	}
	m.mu.Lock()
	before := m.summaryLocked(s)
	s.ledgerLocked(sub.RequestID, &sub)
	s.remember(sub)
	last := sub
	s.last = &last
	if publish && (sub.Status == SubmissionUncertain || sub.Status == SubmissionRejected) {
		m.pauseQueueLocked(s)
	}
	if publish {
		m.broadcastLocked("submission", s.id, func(seq uint64) any { return submissionEvent{Seq: seq, SessionID: s.id, Submission: sub} })
	}
	m.changedLocked(s, before)
	m.mu.Unlock()
	return m.flush()
}

// ledgerLocked keeps sub as reqID's saved outcome, or with a nil sub drops
// it. The ledger holds the last retainedCommandRequests command and prompt
// outcomes, so a retry after a restart is answered from it. The caller holds mu.
func (s *webSession) ledgerLocked(reqID string, sub *Submission) {
	s.commandSubmissions = slices.DeleteFunc(s.commandSubmissions, func(old Submission) bool { return old.RequestID == reqID })
	if sub != nil {
		s.commandSubmissions = append(s.commandSubmissions, *sub)
	}
	if len(s.commandSubmissions) > retainedCommandRequests {
		s.commandSubmissions = s.commandSubmissions[len(s.commandSubmissions)-retainedCommandRequests:]
	}
	encoded, _ := json.Marshal(s.commandSubmissions)
	s.commandLedger = string(encoded)
}

func cleanCommandResult(value agentapi.CommandResult) *agentapi.CommandResult {
	// Output and a prefilled prompt keep their lines; a title is one line.
	value.Text = clipRunes(displaytext.SanitizeText(value.Text), maxPromptBytes)
	value.Title = clipRunes(displaytext.Sanitize(value.Title), maxDetailRunes)
	value.PrefillInput = clipRunes(displaytext.SanitizeText(value.PrefillInput), maxPromptBytes)
	return &value
}
