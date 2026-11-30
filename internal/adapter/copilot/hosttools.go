package copilot

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	copilot "github.com/microsoft/copilot-sdk/go/v2"
)

// maxHostToolCalls bounds the calls a session remembers for idempotence; the
// oldest finished one makes room for a new one.
const maxHostToolCalls = 256

var hostToolName = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)

// reportToolProgress sends a host tool's progress; tests replace it, as only
// the SDK can make an invocation that reports.
var reportToolProgress = copilot.ToolInvocation.ReportProgress

type hostToolCall struct {
	name, args string
	done       chan struct{}
	result     copilot.ToolResult
}

// hostTools forwards the calls of the web service's host tools to its
// CallTool. It shares the session's gate with uam_show_file, whose guards
// it keeps: bounded arguments, a call identity from the verified session,
// one CallTool per (session, call ID), and cancellation on stop.
type hostTools struct {
	*toolGate
	call  func(context.Context, agentapi.HostToolCall) agentapi.HostToolResult
	task  string
	calls map[string]*hostToolCall
	// order holds the keys of calls oldest first.
	order []string
}

// sessionTools builds one session's uam tools behind one gate: uam_show_file
// when validate is set, then tools, whose calls go to call with task as
// their TaskID. The gate is nil when there are no tools.
func sessionTools(task string, validate func(context.Context, string) (string, error), tools []agentapi.HostTool,
	call func(context.Context, agentapi.HostToolCall) agentapi.HostToolResult) (*toolGate, []copilot.Tool, error) {
	if len(tools) > 0 && call == nil {
		return nil, nil, errors.New("copilot: host tools need a CallTool")
	}
	seen := map[string]bool{declarationToolName: true}
	parameters := make([]map[string]any, len(tools))
	for i, tool := range tools {
		if !hostToolName.MatchString(tool.Name) || seen[tool.Name] {
			return nil, nil, fmt.Errorf("copilot: host tool name %q is invalid or repeated", tool.Name)
		}
		seen[tool.Name] = true
		// A deep copy, so the caller changing its map later cannot race the
		// SDK encoding the schema.
		if tool.Parameters != nil {
			data, err := json.Marshal(tool.Parameters)
			if err != nil || json.Unmarshal(data, &parameters[i]) != nil {
				return nil, nil, fmt.Errorf("copilot: host tool %s parameters cannot be encoded as JSON", tool.Name)
			}
		}
	}
	var gate *toolGate
	var out []copilot.Tool
	if d := newDeclarationTool(validate); d != nil {
		tool := d.tool()
		tool.Handler = modelVisible(tool.Handler)
		gate, out = d.toolGate, append(out, tool)
	}
	if len(tools) == 0 {
		return gate, out, nil
	}
	if gate == nil {
		gate = newToolGate()
	}
	h := &hostTools{toolGate: gate, call: call, task: task, calls: make(map[string]*hostToolCall)}
	for i, tool := range tools {
		name := tool.Name
		if tool.MainAgentOnly {
			if gate.mainOnly == nil {
				gate.mainOnly, gate.mainCalls = map[string]bool{}, map[string]string{}
			}
			gate.mainOnly[name] = true
		}
		out = append(out, copilot.Tool{
			Name: name, Description: tool.Description, Parameters: parameters[i],
			SkipPermission: true, Defer: copilot.ToolDeferNever,
			Handler: modelVisible(func(inv copilot.ToolInvocation) (copilot.ToolResult, error) { return h.invoke(name, inv) }),
		})
	}
	return gate, out, nil
}

func (h *hostTools) invoke(name string, inv copilot.ToolInvocation) (copilot.ToolResult, error) {
	ctx := inv.TraceContext
	if ctx == nil {
		ctx = context.Background()
	}
	ctx, cancel := context.WithCancel(ctx)
	stop := context.AfterFunc(h.stopCtx, cancel)
	defer func() { stop(); cancel() }()
	args := inv.Arguments
	if args == nil {
		args = map[string]any{}
	}
	if _, ok := args.(map[string]any); !ok {
		return copilot.ToolResult{}, fmt.Errorf("%s arguments must be a JSON object", name)
	}
	encoded, err := json.Marshal(args)
	if err != nil || len(encoded) > agentapi.MaxHostToolArguments {
		return copilot.ToolResult{}, fmt.Errorf("%s arguments must be at most %d bytes of JSON", name, agentapi.MaxHostToolArguments)
	}
	if inv.ToolCallID == "" || len(inv.ToolCallID) > 256 || inv.SessionID == "" {
		return copilot.ToolResult{}, fmt.Errorf("%s call identity is unavailable", name)
	}
	key := inv.SessionID + "\x00" + inv.ToolCallID
	h.mu.Lock()
	if !h.ready || h.closed || inv.SessionID != h.session {
		h.mu.Unlock()
		return copilot.ToolResult{}, fmt.Errorf("%s is unavailable; continue without it", name)
	}
	// Before the cached results: a subagent never gets the main agent's
	// result by repeating its call ID.
	if h.mainOnly[name] && inv.AgentID != "" {
		h.mu.Unlock()
		return copilot.ToolResult{}, errors.New(subagentRefusal)
	}
	if previous := h.calls[key]; previous != nil {
		h.mu.Unlock()
		if previous.name != name || previous.args != string(encoded) {
			return copilot.ToolResult{}, fmt.Errorf("the %s call was repeated with different arguments", name)
		}
		select {
		case <-previous.done:
			return previous.result, nil
		case <-ctx.Done():
			return copilot.ToolResult{}, ctx.Err()
		}
	}
	if h.mainOnly[name] {
		main := h.mainCalls[inv.ToolCallID] == name
		delete(h.mainCalls, inv.ToolCallID)
		if !main {
			h.mu.Unlock()
			return copilot.ToolResult{}, errors.New(unattributedRefusal)
		}
	}
	if !h.makeRoomLocked() {
		h.mu.Unlock()
		return copilot.ToolResult{}, fmt.Errorf("too many uam tool calls are running; retry %s later", name)
	}
	call := &hostToolCall{name: name, args: string(encoded), done: make(chan struct{})}
	h.calls[key] = call
	h.order = append(h.order, key)
	h.mu.Unlock()
	r := h.call(ctx, agentapi.HostToolCall{Name: name, CallID: inv.ToolCallID, TaskID: h.task, AgentID: inv.AgentID, Arguments: encoded,
		Progress: func(message string) { reportToolProgress(inv, ctx, message) }})
	// The SDK would send the result's Go representation for an empty text.
	text := cmp.Or(r.Text, "The tool returned no text.")
	result := copilot.ToolResult{ResultType: "success", TextResultForLLM: text, SessionLog: text}
	if r.Failed {
		result.ResultType = "failure"
	}
	h.mu.Lock()
	call.result = result
	close(call.done)
	h.mu.Unlock()
	return result, nil
}

// The refusals of a main-agent-only tool's call: a subagent made it, or
// nothing said the main agent did (a runtime that attributes no calls).
const (
	subagentRefusal     = "uam: a subagent cannot start or message threads; do the work yourself, or say in your result what the main agent should do"
	unattributedRefusal = "uam: refused, because uam could not tell that the main agent made this call; only the main agent may start or message threads"
)

// mainAgentRefusal is the preToolUse refusal of a main-agent-only tool's
// call a subagent made, or one without an ID; "" otherwise.
//
// Every Copilot CLI release uam drives (minCLIVersion 1.0.113 on) attributes
// a subagent's calls, so an empty agent ID is the main agent's: 1.0.113,
// 1.0.114 and 1.0.117 ship the same subagent bridge, which re-emits a
// subagent's external_tool.requested on the parent session with its agentId
// (cli-main.js wireSubagentEventBridge), and their bundled SDK reads that
// agentId into the ToolInvocation and documents hook inputs' agentId as
// "absent for root hooks and older runtimes". The preToolUse hook has fired
// for subagent calls since 1.0.49 (CLI changelog). act-thread-launch.spec.ts
// checks it on 1.0.117; run against 1.0.113 and 1.0.114 (2026-11-30), both
// sent preToolUse a toolCallId and no agentId for the main agent's calls,
// which reached the handler with the same toolCallId, and a toolCallId with
// an agentId and agentType for a subagent's call. A release that dropped it
// would let a subagent's call pass as the main agent's.
func (g *toolGate) mainAgentRefusal(tool, callID, agentID string) string {
	if g == nil {
		return ""
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	switch {
	case !g.mainOnly[tool]:
		return ""
	case agentID != "":
		return subagentRefusal
	case callID == "":
		return unattributedRefusal
	}
	return ""
}

// noteMainAgentCall keeps a main-agent-only tool's call ID, bound to the
// tool, once preToolUse allowed it, for the handler, which refuses a call
// the hook did not allow; a denied call ID loses its record.
func (g *toolGate) noteMainAgentCall(tool, callID string, allowed bool) {
	if g == nil {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if !allowed {
		delete(g.mainCalls, callID)
		return
	}
	if !g.mainOnly[tool] {
		return
	}
	// shortcut: only allowed calls that never ran stay here; at the bound they
	// are all dropped, refusing a call caught between its hook and its run.
	if len(g.mainCalls) >= maxHostToolCalls {
		clear(g.mainCalls)
	}
	g.mainCalls[callID] = tool
}

// modelVisible returns a handler's refusal as a failed result: the CLI keeps
// a handler error's text from the model. A cancelled call stays an error, as
// nothing reads its result.
func modelVisible(handler copilot.ToolHandler) copilot.ToolHandler {
	return func(inv copilot.ToolInvocation) (copilot.ToolResult, error) {
		result, err := handler(inv)
		if err == nil || errors.Is(err, context.Canceled) {
			return result, err
		}
		text := err.Error()
		return copilot.ToolResult{ResultType: "failure", TextResultForLLM: text, Error: text, SessionLog: text}, nil
	}
}

// makeRoomLocked forgets the oldest finished call when the session remembers
// as many as it may, and reports whether a new one fits.
func (h *hostTools) makeRoomLocked() bool {
	if len(h.order) < maxHostToolCalls {
		return true
	}
	for i, key := range h.order {
		select {
		case <-h.calls[key].done:
			delete(h.calls, key)
			h.order = slices.Delete(h.order, i, i+1)
			return true
		default:
		}
	}
	return false
}
