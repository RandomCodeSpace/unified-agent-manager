package copilot

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"
)

// Runtime state is provider-owned. Optional here so older/test transports can
// retain the existing conversation interface without pretending to support it.
type executionSession interface {
	// Execution can return a state beside an error: then only its Mode was read.
	Execution(context.Context) (*agentapi.ExecutionState, error)
	SetExecutionMode(context.Context, rpc.SessionMode) error
}

func (a sdkSessionAdapter) Execution(ctx context.Context) (*agentapi.ExecutionState, error) {
	mode, err := a.s.RPC.Mode.Get(ctx)
	if err != nil {
		return nil, err
	}
	if mode == nil {
		return nil, errors.New("missing execution mode")
	}
	out := &agentapi.ExecutionState{Mode: string(*mode)}
	objective, err := a.s.RPC.AutopilotObjective.GetState(ctx)
	if err != nil {
		return out, err
	}
	if objective == nil {
		return out, errors.New("missing execution state")
	}
	out.Known = true
	if st := objective.State; st != nil {
		out.Objective = &agentapi.AutopilotObjective{ID: st.ID, Objective: displaytext.Sanitize(st.Objective), Status: string(st.Status), TurnCount: st.TurnCount, PauseReason: cleanPointer(st.PauseReason), CompletionSummary: cleanPointer(st.CompletionSummary)}
		if st.CreditLimit != nil {
			out.Objective.CreditLimit = st.CreditLimit.Credits
			used := st.CreditLimit.CreditsUsed
			out.Objective.CreditsUsed = &used
		}
	}
	return out, nil
}

func (a sdkSessionAdapter) SetExecutionMode(ctx context.Context, mode rpc.SessionMode) error {
	res, err := a.s.RPC.Mode.Set(ctx, &rpc.ModeSetRequest{Mode: mode})
	if err != nil {
		return err
	}
	if res == nil || res.Confirmation != nil || res.DeferImplementation != nil && *res.DeferImplementation || res.ModelChanged {
		return errors.New("mode change needs unsupported confirmation or model synchronization")
	}
	current, err := a.s.RPC.Mode.Get(ctx)
	if err != nil {
		return err
	}
	if current == nil || *current != mode {
		return errors.New("provider did not apply the requested execution mode")
	}
	return nil
}

func cleanPointer(value *string) string {
	if value == nil {
		return ""
	}
	return displaytext.Sanitize(*value)
}

// Caller holds control. Event revisions prevent a read started before a newer
// mode/objective event from overwriting it. The event schedules another read.
func (c *conversation) refreshExecution(ctx context.Context) {
	runtime, ok := c.sess.(executionSession)
	if !ok {
		return
	}
	c.mu.Lock()
	revision := c.executionRevision
	c.mu.Unlock()
	state, err := runtime.Execution(ctx)
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed || revision != c.executionRevision {
		return
	}
	modeRead := state != nil && (state.Known || err != nil && state.Mode != "")
	changed := true
	if err != nil {
		last := agentapi.ExecutionState{}
		if c.execution != nil {
			last = *c.execution
			last.Known = false
		}
		if modeRead {
			last.Mode = state.Mode
		}
		state = &last
		changed = c.execution == nil || !reflect.DeepEqual(state, c.execution)
	}
	c.execution = state
	if modeRead {
		c.stopModeRetryLocked()
	}
	if modeRead && state.Mode != "autopilot" {
		c.autopilotTurn = false
		if c.idleUnresolved {
			c.assistantIdleSeen = true
			c.finishTurnLocked(nil, time.Now())
		}
	}
	if err != nil && state.Mode == "" && c.idleUnresolved {
		c.retryModeLocked()
	}
	if changed {
		c.emitLocked(agentapi.Event{Kind: agentapi.EventExecution, Execution: state})
	}
}

// retryModeLocked reads the mode again after a while: only the mode says
// whether the turn is over, and no CLI event has to come while a subagent runs.
// Each failed read makes the wait twice as long, up to modeRetryMax times the
// first one.
func (c *conversation) retryModeLocked() {
	if c.retryMode != nil {
		return
	}
	c.modeWait = min(max(2*c.modeWait, webTasksRetry), modeRetryMax*webTasksRetry)
	var timer *time.Timer
	timer = time.AfterFunc(c.modeWait, func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.retryMode == timer { // else the turn ended as it fired
			c.retryMode = nil
			c.checkExecutionLocked()
		}
	})
	c.retryMode = timer
}

// stopModeRetryLocked ends the reads of retryModeLocked: the mode was read, or
// the turn ended.
func (c *conversation) stopModeRetryLocked() {
	if c.retryMode != nil {
		c.retryMode.Stop()
	}
	c.retryMode, c.modeWait = nil, 0
}

func (c *conversation) checkExecutionLocked() {
	if c.sess == nil {
		return
	}
	go func() {
		defer log.Recover("copilot commands", &c.mu, &c.p.mu)
		c.control.Lock()
		defer c.control.Unlock()
		if c.isClosed() {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		c.refreshExecution(ctx)
	}()
}

// allowAllCommand is the native command the Task's permission policy handles.
const allowAllCommand = "allow-all"

func commandDisabled(name string) string {
	switch name {
	case allowAllCommand, "permissions", "model", "rename", "context", "usage", "list-dirs", "env", "skills", "compact", "autopilot", "plan", "init", "review", "blame", "fleet", "research", "security-review":
		return ""
	case "every", "after":
		return "Scheduled commands are not supported by the web client"
	case "cwd", "add-dir":
		return "This command changes directories outside the thread's project settings"
	case "share", "remote":
		return "Publishing and remote sessions are not supported by the web client"
	default:
		return "This native command has no supported web handler yet"
	}
}

func (c *conversation) Commands(ctx context.Context) ([]agentapi.Command, error) {
	if c.isClosed() {
		return nil, agentapi.ErrClosed
	}
	listed, err := c.sess.ListCommands(ctx)
	if err != nil {
		return nil, fmt.Errorf("copilot commands: %s", errText(err))
	}
	out := make([]agentapi.Command, 0, len(listed))
	for _, cmd := range listed {
		kind := agentapi.CommandPrompt
		disabled := commandDisabled(cmd.Name)
		if cmd.Kind == rpc.SlashCommandKindSkill {
			kind = agentapi.CommandSkill
			disabled = ""
		}
		if cmd.Kind != rpc.SlashCommandKindBuiltin && cmd.Kind != rpc.SlashCommandKindSkill {
			disabled = "This client command has no web handler"
		}
		item := agentapi.Command{Name: cmd.Name, Description: cmd.Description, Kind: kind, Aliases: cmd.Aliases, AllowDuringTurn: cmd.AllowDuringAgentExecution, DisabledReason: disabled}
		if cmd.Input != nil {
			item.InputHint = cmd.Input.Hint
			item.InputRequired = cmd.Input.Required != nil && *cmd.Input.Required
			for _, choice := range cmd.Input.Choices {
				item.InputChoices = append(item.InputChoices, agentapi.CommandOption{Name: choice.Name, Description: choice.Description})
			}
		}
		switch cmd.Name {
		case "env", "skills":
			item.Description = "Show current " + cmd.Name + " (read-only)"
			item.InputHint = ""
			item.InputChoices = nil
			item.InputRequired = false
		case "model":
			item.Description = "Choose the model for this thread"
			item.InputHint = "model ID (omit to open settings)"
			item.InputChoices = nil
			item.InputRequired = false
		case "rename":
			item.Description = "Rename this web thread"
			item.InputHint = "Thread name (omit to open rename)"
			item.InputChoices = nil
			item.InputRequired = false
		case allowAllCommand:
			item.Description = "Set this thread's permission policy: on (Allow all), off (Safe), show; omit to toggle"
		case "permissions":
			item.Description = "Manage this thread's Safe/Allow all permission policy"
		}
		out = append(out, item)
	}
	return out, nil
}

func (c *conversation) RunCommand(ctx context.Context, name string, args agentapi.Prompt) error {
	_, err := c.ExecuteCommand(ctx, name, args)
	return err
}

// ExecuteCommand validates the live catalog before invoking a potentially
// mutating RPC. Only explicitly supported result paths reach this call.
func (c *conversation) ExecuteCommand(ctx context.Context, name string, args agentapi.Prompt) (*agentapi.CommandResult, error) {
	c.control.Lock()
	defer c.control.Unlock()
	if c.isClosed() {
		return nil, agentapi.ErrClosed
	}
	listed, err := c.Commands(ctx)
	if err != nil {
		return nil, err
	}
	var offered *agentapi.Command
	for i := range listed {
		cmd := &listed[i]
		if cmd.Name == name {
			offered = cmd
			break
		}
		for _, alias := range cmd.Aliases {
			if alias == name {
				offered = cmd
				break
			}
		}
	}
	if offered == nil {
		return nil, fmt.Errorf("unknown command /%s", name)
	}
	if offered.DisabledReason != "" {
		return nil, errors.New(offered.DisabledReason)
	}
	name = offered.Name
	switch name {
	case "model", "rename", allowAllCommand, "permissions":
		return nil, errors.New("this command is handled by the web thread settings")
	}
	if offered.InputRequired && strings.TrimSpace(args.Text) == "" {
		return nil, errors.New("this command requires arguments")
	}
	promptCommand := offered.Kind == agentapi.CommandSkill || name == "init" || name == "review" || name == "blame" || name == "fleet" || name == "research" || name == "security-review"
	if !promptCommand && (len(args.Files) > 0 || len(args.Attachments) > 0) {
		return nil, errors.New("this command does not accept attachments")
	}
	// Its prompt could not start a turn: refuse before the invocation.
	c.mu.Lock()
	running := c.turnRunning
	c.mu.Unlock()
	if promptCommand && running {
		return nil, agentapi.ErrBusy
	}
	if (name == "context" || name == "usage" || name == "list-dirs" || name == "env" || name == "skills") && strings.TrimSpace(args.Text) != "" {
		return nil, errors.New("this read-only command takes no arguments")
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	wasIn := false
	if args.NoAutopilot {
		if name == agentapi.AutopilotCommand && agentapi.EntersAutopilot(args.Text) {
			return nil, errAutopilotOff
		}
		// A prompt command starts a turn: it leaves autopilot first, as a prompt does.
		if promptCommand {
			if err := c.leaveAutopilot(ctx); err != nil {
				return nil, err
			}
		}
		// What the command finds, to tell what it changes: a run already in
		// autopilot is left to finish, and so is a running turn whose mode
		// could not be read.
		if in, out := c.autopilotReading(); !in && !out {
			c.refreshExecution(ctx)
		}
		c.mu.Lock()
		running := c.turnRunning
		c.mu.Unlock()
		in, out := c.autopilotReading()
		wasIn = in || running && !out
	}
	res, err := c.sess.InvokeCommand(ctx, name, args.Text)
	// Invocation can mutate settings before returning an error. Never describe
	// a transport failure as a safe rejection or automatically retry it.
	c.refreshExecution(ctx)
	if args.NoAutopilot {
		if refused := c.undoAutopilot(ctx, wasIn, res); refused != nil && err == nil {
			return nil, refused
		}
	}
	if err != nil {
		return nil, fmt.Errorf("%w: command outcome unknown: %s", agentapi.ErrSubmissionUncertain, errText(err))
	}
	result := &agentapi.CommandResult{}
	switch value := res.(type) {
	case *rpc.SlashCommandAgentPromptResult:
		if strings.TrimSpace(value.Prompt) == "" {
			return nil, fmt.Errorf("%w: command returned an empty prompt", agentapi.ErrSubmissionUncertain)
		}
		if value.Mode != nil {
			if err := c.ensureExecutionMode(ctx, *value.Mode); err != nil {
				return nil, err
			}
		}
		// Any command's prompt starts a turn, whatever mode its result names.
		if args.NoAutopilot {
			if err := c.leaveAutopilot(ctx); err != nil {
				return nil, err
			}
		}
		if args.BeforeTurn != nil {
			if err := args.BeforeTurn(); err != nil {
				return nil, err
			}
		}
		display := strings.TrimSpace("/" + name + " " + args.Text)
		if err := c.send(ctx, copilot.MessageOptions{Prompt: value.Prompt, DisplayPrompt: display, Attachments: attachments(args)}); err != nil {
			return nil, fmt.Errorf("%w: command resolved but prompt submission failed: %s", agentapi.ErrSubmissionUncertain, errText(err))
		}
		return nil, nil
	case *rpc.SlashCommandTextResult:
		if value.SandboxSessionChange != nil {
			return nil, fmt.Errorf("%w: unexpected sandbox change", agentapi.ErrSubmissionUncertain)
		}
		// A failed compaction is an error. The transcript notice reports a
		// finished one from its event; Copilot's text can name negative tokens.
		if name == "compact" {
			result.Kind = "completed"
			break
		}
		result.Kind, result.Text = "text", displaytext.SanitizeText(value.Text)
		result.Markdown = value.Markdown != nil && *value.Markdown
	case *rpc.SlashCommandCompletedResult:
		if value.Mode != nil {
			if err := c.ensureExecutionMode(ctx, *value.Mode); err != nil {
				return nil, err
			}
		}
		result.Kind = "completed"
		if value.Message != nil {
			result.Text = displaytext.SanitizeText(*value.Message)
		}
	case *rpc.SlashCommandSelectSubcommandResult:
		result.Kind, result.Title, result.Command = "select", displaytext.Sanitize(value.Title), name
		for _, option := range value.Options {
			result.Options = append(result.Options, agentapi.CommandOption{Name: displaytext.Sanitize(option.Name), Description: displaytext.Sanitize(option.Description), Group: cleanPointer(option.Group)})
		}
	case *rpc.SlashCommandAddTimelineEntryResult:
		result.Kind, result.Text = "text", displaytext.SanitizeText(value.Entry.Text)
		if value.PrefillInput != nil {
			result.PrefillInput = displaytext.SanitizeText(*value.PrefillInput)
		}
	default:
		return nil, fmt.Errorf("%w: command returned an unsupported result", agentapi.ErrSubmissionUncertain)
	}
	return result, nil
}

// errAutopilotOff refuses a command that would turn autopilot on for a
// prompt marked NoAutopilot.
var errAutopilotOff = errors.New("autopilot is off in Settings")

// autopilotReading is the last mode reading: in when it names autopilot, out
// when it is current and names another mode, neither when there is nothing
// current to go by.
func (c *conversation) autopilotReading() (in, out bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.execution == nil {
		return false, false
	}
	in = c.execution.Mode == string(rpc.SessionModeAutopilot)
	return in, c.execution.Known && !in
}

// mayStartInAutopilot reports whether a turn started now could run in
// autopilot: none is running, and the last reading does not rule it out. A
// closed conversation starts none.
func (c *conversation) mayStartInAutopilot() bool {
	c.mu.Lock()
	idle := !c.turnRunning && !c.closed
	c.mu.Unlock()
	_, out := c.autopilotReading()
	return idle && !out
}

// leaveAutopilot makes sure the turn about to start does not run in
// autopilot. A mode that is autopilot, stale or never read is read again,
// and one still not known to be another mode is set to interactive. Nothing
// is sent when that fails. The caller holds control.
func (c *conversation) leaveAutopilot(ctx context.Context) error {
	if !c.mayStartInAutopilot() {
		return nil
	}
	c.refreshExecution(ctx)
	if !c.mayStartInAutopilot() {
		return nil
	}
	return c.setInteractive(ctx)
}

func (c *conversation) setInteractive(ctx context.Context) error {
	runtime, ok := c.sess.(executionSession)
	if !ok {
		return nil
	}
	err := runtime.SetExecutionMode(ctx, rpc.SessionModeInteractive)
	c.refreshExecution(ctx)
	if err != nil {
		return fmt.Errorf("%w, and this thread could not leave it: %s", errAutopilotOff, errText(err))
	}
	return nil
}

// leaveAutopilotOnOpen sets a conversation the runtime resumed in autopilot,
// or in a mode it could not read, to interactive (OpenRequest.LeaveAutopilot).
// The caller holds control.
func (c *conversation) leaveAutopilotOnOpen(ctx context.Context) error {
	runtime, ok := c.sess.(executionSession)
	if _, out := c.autopilotReading(); !ok || out {
		return nil
	}
	err := runtime.SetExecutionMode(ctx, rpc.SessionModeInteractive)
	c.refreshExecution(ctx)
	if err != nil {
		return fmt.Errorf("could not leave autopilot on reopen: %s", errText(err))
	}
	return nil
}

// undoAutopilot refuses, for a command marked NoAutopilot, a result that
// asks for autopilot and a command that left the conversation in it: a mode
// the CLI may already have switched is switched back first. wasIn says the
// conversation was in autopilot before the command, which it then keeps.
// The caller holds control and has read the mode after the command.
func (c *conversation) undoAutopilot(ctx context.Context, wasIn bool, res rpc.SlashCommandInvocationResult) error {
	var mode *rpc.SessionMode
	switch value := res.(type) {
	case *rpc.SlashCommandAgentPromptResult:
		mode = value.Mode
	case *rpc.SlashCommandCompletedResult:
		mode = value.Mode
	}
	asked := mode != nil && *mode == rpc.SessionModeAutopilot
	in, out := c.autopilotReading()
	if !asked && (wasIn || !in) {
		return nil
	}
	if !wasIn && !out {
		if err := c.setInteractive(ctx); err != nil {
			return err
		}
	}
	return errAutopilotOff
}

func (c *conversation) ensureExecutionMode(ctx context.Context, mode rpc.SessionMode) error {
	if mode != rpc.SessionModeInteractive && mode != rpc.SessionModeAutopilot && mode != rpc.SessionModePlan {
		return fmt.Errorf("%w: unsupported execution mode %s", agentapi.ErrSubmissionUncertain, mode)
	}
	runtime, ok := c.sess.(executionSession)
	if !ok {
		return fmt.Errorf("%w: runtime mode control unavailable", agentapi.ErrSubmissionUncertain)
	}
	c.mu.Lock()
	current := c.execution
	c.modeOps++
	c.mu.Unlock()
	if current != nil && current.Known && current.Mode == string(mode) {
		return nil
	}
	err := runtime.SetExecutionMode(ctx, mode)
	c.refreshExecution(ctx)
	if err != nil {
		return fmt.Errorf("%w: %s", agentapi.ErrSubmissionUncertain, errText(err))
	}
	return nil
}
