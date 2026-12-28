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

// executeCommandLocked is executeCommand for a caller that holds s.op. It
// refuses what may not run, saves an uncertain outcome, runs the command once
// and saves what came of it.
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
	if err = m.refuseCommandLocked(s, back); err != nil {
		m.mu.Unlock()
		return Submission{}, err
	}
	defer m.markChangeLocked()()
	m.mu.Unlock()
	if sub, found, err := m.checkedPrompt(s, req.RequestID); found || err != nil {
		return sub, err
	}
	target, err := m.openForCommand(s, stopMark)
	if err != nil {
		return Submission{}, err
	}
	executor, ok := target.conv.(agentapi.CommandExecutor)
	if !ok { // Providers retaining the old prompt-only contract.
		sub, err = m.sendCommandAsPrompt(s, req, target.state, stopMark)
		logged = err == nil
		return sub, err
	}
	offered, err := m.offeredCommand(target.conv, req.Name)
	if err != nil {
		return Submission{}, err
	}
	if err = m.admitCommand(s, offered, req, target.state); err != nil {
		return Submission{}, err
	}
	req.Name = offered.Name
	files, err := checkFiles(target.workdir, req.Files)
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
	reserved, err := m.reserveCommand(s, req.RequestID)
	if err != nil {
		return Submission{}, err
	}
	var result *agentapi.CommandResult
	if isTaskCommand(req.Name) {
		result, err = m.taskCommand(s, req.Name, strings.TrimSpace(req.Arguments))
	} else {
		result, err = m.runProviderCommand(s, providerCommand{executor: executor, name: req.Name, routine: req.routine, stopMark: stopMark,
			prompt: agentapi.Prompt{Text: req.Arguments, Files: files, Attachments: blobs}})
	}
	if err == nil && req.Name == "compact" {
		m.count("manual_compactions")
	}
	sub = m.commandOutcome(req.RequestID, result, err)
	if sub.Status == SubmissionUncertain || sub.Status == SubmissionAccepted && result == nil {
		m.markUsed(s, uploads)
	}
	if saveErr := m.saveCommandSubmission(s, sub, true); saveErr != nil {
		// The durable reservation is sufficient to prevent replay, but the exact
		// result could be lost on restart. Do not claim durable acknowledgement.
		return reserved, newError(http.StatusServiceUnavailable, "command ran but its result could not be saved: %s", shortError(saveErr))
	}
	return sub, nil
}

// refuseCommandLocked says why s takes no command now, nil when it takes one.
// back is set when an earlier message went back to the queue: it goes first.
func (m *Manager) refuseCommandLocked(s *webSession, back bool) error {
	if m.closed {
		return errShuttingDown
	}
	if s.removed {
		return newError(http.StatusNotFound, msgSessionNotFound)
	}
	if err := s.readOnlyLocked(); err != nil {
		return err
	}
	if back || s.uncheckedLocked() {
		return errMessageWaits
	}
	if err := s.rewindHoldLocked(); err != nil {
		return err
	}
	return m.refuseHeldLocked()
}

// commandTarget is the open conversation a command goes to, with the Thread's
// state and folder as it was found.
type commandTarget struct {
	conv           agentapi.Conversation
	state, workdir string
}

// openForCommand opens s's conversation for a command. The owner's Stop that
// came after the command, while the conversation was closed, keeps it from
// running. The caller holds s.op.
func (m *Manager) openForCommand(s *webSession, stopMark uint64) (commandTarget, error) {
	m.mu.Lock()
	reopens := s.conv == nil
	m.mu.Unlock()
	if err := m.openLocked(s, true); err != nil {
		return commandTarget{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if reopens && s.stop.ownerSeq > stopMark {
		return commandTarget{}, errStoppedFirst
	}
	if s.conv == nil {
		return commandTarget{}, newError(http.StatusConflict, msgConversationNotOpen)
	}
	return commandTarget{conv: s.conv, state: s.state(), workdir: s.workdir}, nil
}

// sendCommandAsPrompt sends a command to a provider that runs none: its
// commands are prompts. state is the Thread's. The caller holds s.op.
func (m *Manager) sendCommandAsPrompt(s *webSession, req CommandRequest, state string, stopMark uint64) (Submission, error) {
	if busy(state) {
		return Submission{}, errTurnRunning
	}
	if err := m.commandBudget(s, nil); err != nil {
		return Submission{}, err
	}
	return m.send(s, turnInput{text: req.Arguments, command: req.Name, files: req.Files, attachments: req.Attachments, stopMark: stopMark}, req.RequestID)
}

// offeredCommand is the command that conv lists under name or one of its
// aliases.
func (m *Manager) offeredCommand(conv agentapi.Conversation, name string) (*agentapi.Command, error) {
	commands, err := m.listCommands(conv)
	if err != nil {
		return nil, err
	}
	for i := range commands {
		if c := &commands[i]; c.Name == name || slices.Contains(c.Aliases, name) {
			if c.DisabledReason != "" {
				return nil, newError(http.StatusConflict, "%s", c.DisabledReason)
			}
			return c, nil
		}
	}
	return nil, newError(http.StatusNotFound, "/%s is not one of this thread's commands", name)
}

// admitCommand refuses offered while the settings, the budget, the turn, the
// arguments or the worktree's setup, which it starts when due, keep it from
// running. state is the Thread's.
func (m *Manager) admitCommand(s *webSession, offered *agentapi.Command, req CommandRequest, state string) error {
	noAutopilot := !req.routine && !m.autopilotOn()
	if noAutopilot && offered.Name == agentapi.AutopilotCommand && agentapi.EntersAutopilot(req.Arguments) {
		return errAutopilotOff
	}
	if err := m.commandBudget(s, offered); err != nil {
		return err
	}
	if busy(state) && !offered.AllowDuringTurn {
		return errTurnRunning
	}
	if offered.InputRequired && strings.TrimSpace(req.Arguments) == "" {
		return newError(http.StatusBadRequest, "this command requires arguments")
	}
	if err := m.setupBeforeCommand(s, offered); err != nil {
		return err
	}
	if isTaskCommand(offered.Name) && (len(req.Files) > 0 || len(req.Attachments) > 0) {
		return newError(http.StatusBadRequest, "this command does not accept attachments")
	}
	return nil
}

// reserveCommand saves, before the command runs, that its outcome is not
// known: a request that comes again then runs nothing. When that cannot be
// saved, nothing ran, and the same request may come again.
func (m *Manager) reserveCommand(s *webSession, reqID string) (Submission, error) {
	reserved := Submission{RequestID: reqID, Status: SubmissionUncertain, Error: "command outcome has not been confirmed; it will not be repeated", Time: m.now()}
	m.mu.Lock()
	last := s.sends.last
	m.mu.Unlock()
	err := m.saveCommandSubmission(s, reserved, false)
	if err == nil {
		return reserved, nil
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	before := m.summaryLocked(s)
	s.sends.ledgerLocked(reqID, nil)
	s.sends.submissions = slices.DeleteFunc(s.sends.submissions, func(sub Submission) bool { return sub.RequestID == reqID })
	s.sends.last = last
	m.persistLocked(s)
	m.changedLocked(s, before)
	return Submission{}, newError(http.StatusServiceUnavailable, "could not reserve the command request: %s", shortError(err))
}

// providerCommand is one run of a command by the provider.
type providerCommand struct {
	executor agentapi.CommandExecutor
	name     string
	prompt   agentapi.Prompt // the arguments, files and uploads
	routine  bool            // CommandRequest.routine
	stopMark uint64          // the Thread's stops as the command was given
}

// runProviderCommand has the provider run a command. The owner's command that
// starts a turn lifts the owner's Stop, as a message does, unless a newer Stop
// overtook it: then it starts none.
func (m *Manager) runProviderCommand(s *webSession, c providerCommand) (*agentapi.CommandResult, error) {
	var lift stopLift
	lifted := false
	startTurn := func() error {
		m.mu.Lock()
		defer m.mu.Unlock()
		if s.stop.ownerSeq > c.stopMark {
			return errStoppedFirst
		}
		if !lifted {
			lift, lifted = m.releaseStopLocked(s), true
		}
		return nil
	}
	autopilot := c.name == agentapi.AutopilotCommand && strings.TrimSpace(c.prompt.Text) != "" && agentapi.EntersAutopilot(c.prompt.Text)
	if autopilot {
		// In autopilot the provider starts turns by itself, with no prompt of
		// the command's to tell by. Bare /autopilot shows a menu.
		if err := startTurn(); err != nil {
			return nil, err
		}
	}
	ctx, cancel := context.WithTimeout(m.ctx, sendTimeout)
	// Read again, so a setting turned off since admitCommand counts.
	c.prompt.NoAutopilot = !c.routine && !m.autopilotOn()
	// Any other command starts a turn only with the prompt it resolves to: one
	// that reads, shows a menu or changes a setting leaves the owner's Stop
	// standing, whatever it is called.
	c.prompt.BeforeTurn = startTurn
	result, err := c.executor.ExecuteCommand(ctx, c.name, c.prompt)
	cancel()
	if err == nil && autopilot {
		m.count("autopilot_started")
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	switch {
	case err == nil:
		if lifted && !c.routine {
			m.ownerWroteLocked(s)
		}
	case !errors.Is(err, agentapi.ErrSubmissionUncertain):
		// The command was refused, so the owner's Stop still stands.
		m.restoreStopLocked(s, lift)
	}
	return result, err
}

// commandOutcome is what came of a command that ran: accepted, refused by the
// provider, or not known.
func (m *Manager) commandOutcome(reqID string, result *agentapi.CommandResult, err error) Submission {
	if result != nil {
		// The reply carries the same cleaned result as the saved and broadcast one.
		result = cleanCommandResult(*result)
	}
	sub := Submission{RequestID: reqID, Status: SubmissionAccepted, Time: m.now(), CommandResult: result}
	switch {
	case errors.Is(err, agentapi.ErrSubmissionUncertain):
		sub.Status, sub.Error = SubmissionUncertain, shortError(err)
	case err != nil:
		sub.Status, sub.Error = SubmissionRejected, shortError(err)
	}
	return sub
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
	if s.budget.limit.Reached {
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
	s.sends.ledgerLocked(sub.RequestID, &sub)
	s.sends.remember(sub)
	last := sub
	s.sends.last = &last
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
func (sends *threadSends) ledgerLocked(reqID string, sub *Submission) {
	sends.ledger = slices.DeleteFunc(sends.ledger, func(old Submission) bool { return old.RequestID == reqID })
	if sub != nil {
		sends.ledger = append(sends.ledger, *sub)
	}
	if len(sends.ledger) > retainedCommandRequests {
		sends.ledger = sends.ledger[len(sends.ledger)-retainedCommandRequests:]
	}
	encoded, _ := json.Marshal(sends.ledger)
	sends.savedLedger = string(encoded)
}

func cleanCommandResult(value agentapi.CommandResult) *agentapi.CommandResult {
	// Output and a prefilled prompt keep their lines; a title is one line.
	value.Text = clipRunes(displaytext.SanitizeText(value.Text), maxPromptBytes)
	value.Title = clipRunes(displaytext.Sanitize(value.Title), maxDetailRunes)
	value.PrefillInput = clipRunes(displaytext.SanitizeText(value.PrefillInput), maxPromptBytes)
	return &value
}
