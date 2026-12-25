package copilot

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
)

// subagentLog keeps each subagent's record by its agent ID. Events change a
// running record, and end an idle one only as failed or cancelled. The first
// terminal event wins: Copilot reports a second, cancelled completion for an
// idle subagent when the client disconnects. Only the task list makes a
// completed record idle. The conversation separately tracks accepted follow-ups
// and provider-reported reuse, which can make a completed or idle record run again.
type subagentLog struct {
	byID   map[string]*agentapi.Subagent
	byCall map[string]string          // spawning tool call ID -> agent ID
	asked  map[string]string          // spawning tool call ID -> the call's description
	tools  map[string]map[string]bool // agent ID -> tool call IDs counted live
	// callErr holds a failed task call's error until its subagent's end,
	// which Copilot records after it.
	callErr map[string]string
	cause   map[string]string // agent ID -> why uam stopped it
	// wroteTodos holds the agents that wrote to the session's todos table:
	// they keep their own rows, so uam adds none for them (subagentTodo).
	// todoCalls holds the running calls that write to it: tool call ID ->
	// agent ID.
	wroteTodos map[string]bool
	todoCalls  map[string]string
	order      []string
}

var (
	// sqlTextRE matches what a statement only says: its strings, quoted
	// names and comments.
	sqlTextRE = regexp.MustCompile(`'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|(?s:/\*.*?\*/)`)
	// todosWriteRE matches a statement that writes to the todos table.
	todosWriteRE = regexp.MustCompile(`(?i)\b(?:(?:insert(?:\s+or\s+\w+)?|replace)\s+into|update(?:\s+or\s+\w+)?)\s+(?:main\s*\.\s*)?[\[` + "`" + `]?todos\b`)
)

// writesTodos reports whether query writes to the todos table itself, not
// only names it.
func writesTodos(query string) bool {
	return todosWriteRE.MatchString(sqlTextRE.ReplaceAllStringFunc(query, func(s string) string {
		if strings.EqualFold(s, `"todos"`) {
			return "todos"
		}
		return " "
	}))
}

// maxSubagentRecords is how many ended subagents a conversation keeps, as many
// as the web service keeps for the page, which reads older ones from the
// journal. A finished one can run again, its late events must not start a new
// record, and the todo list shows a row for each. An idle one has not ended:
// the owner can still write to it.
const maxSubagentRecords = 200

// The causes uam records for the subagents it stops.
const (
	stopCauseUser  = "Stopped by you."
	stopCauseStall = "No answer from the model for %s; uam stopped it."
)

// readAgentTool is the CLI tool the main agent reads a subagent's result with.
const readAgentTool = "read_agent"

// waitNote is what the main agent is told when uam turns its wait on a
// running subagent into a plain read.
const waitNote = "uam: this subagent runs in the background, and you are woken with its result when it finishes. Do not wait for it and do not poll it. If nothing else is left to do now, tell the owner in one line what is running and end your reply."

// backgroundArgs returns the arguments a call of the main agent leaves with
// so that the Thread stays free while its subagents work, and what the agent
// is told about it; nil for a call that stays as it is. A task call starts
// its subagent in the background: the call returns at once, the turn can
// end, and Copilot wakes the main agent with the result. A read_agent call
// that would wait on a running subagent reads without waiting: while that
// call waits the CLI delivers no steer (CLI 1.0.124), which a waiting task
// call does. A subagent's own calls stay: its wait holds only itself.
func (c *conversation) backgroundArgs(in copilot.PreToolUseHookInput) (map[string]any, string) {
	args, _ := in.ToolArgs.(map[string]any)
	if in.AgentID != "" {
		return nil, ""
	}
	switch in.ToolName {
	case taskTool:
		if mode, _ := args["mode"].(string); mode == "background" {
			return nil, ""
		}
		out := maps.Clone(args)
		if out == nil {
			out = map[string]any{}
		}
		out["mode"] = "background"
		return out, ""
	case readAgentTool:
		id, _ := args["agent_id"].(string)
		wait, _ := args["wait"].(bool)
		c.mu.Lock()
		running := c.subagentRunsLocked(id)
		c.mu.Unlock()
		if !wait || !running {
			return nil, ""
		}
		out := maps.Clone(args)
		out["wait"] = false
		delete(out, "timeout")
		return out, waitNote
	}
	return nil, ""
}

func newSubagentLog() *subagentLog {
	return &subagentLog{byID: map[string]*agentapi.Subagent{}, byCall: map[string]string{}, asked: map[string]string{}, tools: map[string]map[string]bool{}, callErr: map[string]string{}, cause: map[string]string{}, wroteTodos: map[string]bool{}, todoCalls: map[string]string{}}
}

// noteCall keeps what a task call asked its subagent to do, in the call's own
// words: a predefined agent's description says only what that agent is for,
// the same on every spawn. It also notes a subagent's (agentID) call that
// writes to the todos table, which counts once it succeeded (wroteOwnTodos).
func (l *subagentLog) noteCall(agentID string, d *rpc.ToolExecutionStartData) {
	args, _ := d.Arguments.(map[string]any)
	if query, _ := args["query"].(string); agentID != "" && d.ToolName == "sql" && writesTodos(query) {
		l.todoCalls[d.ToolCallID] = agentID
	}
	if d.ToolName != taskTool {
		return
	}
	if text, _ := args["description"].(string); strings.TrimSpace(text) != "" {
		l.asked[d.ToolCallID] = displaytext.Sanitize(strings.TrimSpace(text))
	}
}

// apply folds a subagent.* event into the log and returns the changed record,
// or false when nothing changed.
func (l *subagentLog) apply(ev copilot.SessionEvent) (agentapi.Subagent, bool) {
	agentID := agentOf(ev)
	var callID, name, errMsg string
	var status agentapi.SubagentStatus
	var tokens, toolCalls *int64
	switch d := ev.Data.(type) {
	case *rpc.SubagentStartedData:
		if agentID == "" {
			return agentapi.Subagent{}, false
		}
		asked := l.asked[d.ToolCallID]
		delete(l.asked, d.ToolCallID)
		sa := l.get(agentID)
		if sa.Status.Terminal() || sa.Status == agentapi.SubagentIdle {
			return agentapi.Subagent{}, false
		}
		if len(sa.Runs) == 0 {
			sa.StartRun(ev.Timestamp, agentapi.SubagentTriggerSpawn)
		}
		sa.ParentToolCallID, sa.Name, sa.Description = d.ToolCallID, subagentName(d.AgentDisplayName, d.AgentName), cmp.Or(asked, d.AgentDescription)
		sa.Type = cmp.Or(d.AgentName, deref(d.AgentType))
		if d.ParentID != nil {
			sa.ParentAgentID = *d.ParentID
		}
		sa.Background = d.ExecutionMode != nil && *d.ExecutionMode == "background"
		sa.Status, sa.StartedAt = agentapi.SubagentRunning, ev.Timestamp
		if d.Model != nil && sa.Model == "" {
			sa.Model = *d.Model
		}
		l.byCall[d.ToolCallID] = agentID
		return sa.Snapshot(), true
	case *rpc.SubagentConfiguredData:
		if agentID == "" {
			return agentapi.Subagent{}, false
		}
		sa := l.get(agentID)
		if sa.Status.Terminal() || sa.Status == agentapi.SubagentIdle {
			return agentapi.Subagent{}, false
		}
		sa.Model = d.Model
		sa.Effort = ""
		if d.ReasoningEffort != nil {
			sa.Effort = *d.ReasoningEffort
		}
		return sa.Snapshot(), true
	case *rpc.SubagentCompletedData:
		callID, name, status = d.ToolCallID, subagentName(d.AgentDisplayName, d.AgentName), agentapi.SubagentCompleted
		if d.Cancelled != nil && *d.Cancelled {
			status = agentapi.SubagentCancelled
		}
		tokens, toolCalls = d.TotalTokens, d.TotalToolCalls
	case *rpc.SubagentFailedData:
		callID, name, status = d.ToolCallID, subagentName(d.AgentDisplayName, d.AgentName), agentapi.SubagentFailed
		errMsg = clip(displaytext.Sanitize(d.Error), maxErrorText)
		tokens, toolCalls = d.TotalTokens, d.TotalToolCalls
	case *rpc.ToolExecutionStartData:
		l.noteCall(agentID, d)
		return agentapi.Subagent{}, false
	case *rpc.ToolExecutionCompleteData:
		if !d.Success {
			delete(l.asked, d.ToolCallID) // it started none
		}
		if sa := l.wroteOwnTodos(d); sa != nil {
			return sa.Snapshot(), true
		}
		return l.callFailed(d)
	default:
		return agentapi.Subagent{}, false
	}
	if agentID == "" {
		agentID = l.byCall[callID]
	}
	if agentID == "" {
		return agentapi.Subagent{}, false
	}
	sa := l.get(agentID)
	if sa.Status.Terminal() || sa.Status == agentapi.SubagentIdle && status == agentapi.SubagentCompleted {
		// A later end, such as the cancelled one on disconnect, still
		// reports the totals of every run, reuses included.
		if tokens != nil && *tokens > sa.Tokens || toolCalls != nil && *toolCalls > sa.ToolCalls {
			sa.Tokens, sa.ToolCalls = max(sa.Tokens, orZero(tokens)), max(sa.ToolCalls, orZero(toolCalls))
			return sa.Snapshot(), true
		}
		return agentapi.Subagent{}, false
	}
	if sa.ParentToolCallID == "" {
		sa.ParentToolCallID = callID
	}
	if sa.Name == "" {
		sa.Name = name
	}
	switch status {
	case agentapi.SubagentCancelled:
		// uam's own cause when it stopped it, else what its task call said.
		errMsg = cmp.Or(l.cause[agentID], l.callErr[callID])
	case agentapi.SubagentFailed:
		errMsg = cmp.Or(errMsg, l.callErr[callID])
	}
	delete(l.callErr, callID)
	sa.Status, sa.Error, sa.EndedAt = status, errMsg, ev.Timestamp
	// The provider's totals replace the live counts.
	if tokens != nil {
		sa.Tokens = *tokens
	}
	if toolCalls != nil {
		sa.ToolCalls = *toolCalls
	}
	delete(l.tools, agentID)
	return sa.Snapshot(), true
}

// wroteOwnTodos returns the subagent whose call wrote its first row to the
// todos table: uam's own row for it goes. nil for any other call.
func (l *subagentLog) wroteOwnTodos(d *rpc.ToolExecutionCompleteData) *agentapi.Subagent {
	id := l.todoCalls[d.ToolCallID]
	delete(l.todoCalls, d.ToolCallID)
	if id == "" || !d.Success || l.wroteTodos[id] {
		return nil
	}
	l.wroteTodos[id] = true
	return l.byID[id]
}

// callFailed keeps a failed task call's error for its subagent's end, or
// gives it to a stopped or failed subagent that has none.
func (l *subagentLog) callFailed(d *rpc.ToolExecutionCompleteData) (agentapi.Subagent, bool) {
	sa := l.byID[l.byCall[d.ToolCallID]]
	if sa == nil || d.Success || d.Error == nil || d.Error.Message == "" {
		return agentapi.Subagent{}, false
	}
	text := clip(displaytext.Sanitize(d.Error.Message), maxErrorText)
	switch {
	case (sa.Status == agentapi.SubagentCancelled || sa.Status == agentapi.SubagentFailed) && sa.Error == "":
		sa.Error = text
		return sa.Snapshot(), true
	case !sa.Status.Terminal():
		l.callErr[d.ToolCallID] = text
	}
	return agentapi.Subagent{}, false
}

// count adds a running subagent's model call usage or tool call start to
// its live counts and returns the changed record, or false when nothing
// changed. Usage events are not recorded, so only live events count; the
// end event's totals replace the sums.
func (l *subagentLog) count(ev copilot.SessionEvent) (agentapi.Subagent, bool) {
	agentID := agentOf(ev)
	sa := l.byID[agentID]
	if agentID == "" || sa == nil || sa.Status != agentapi.SubagentRunning {
		return agentapi.Subagent{}, false
	}
	switch d := ev.Data.(type) {
	case *rpc.AssistantUsageData:
		n := max(orZero(d.InputTokens), 0) + max(orZero(d.OutputTokens), 0)
		if n == 0 {
			return agentapi.Subagent{}, false
		}
		sa.Tokens += n
	case *rpc.ToolExecutionStartData:
		if l.tools[agentID][d.ToolCallID] {
			return agentapi.Subagent{}, false
		}
		if l.tools[agentID] == nil {
			l.tools[agentID] = map[string]bool{}
		}
		l.tools[agentID][d.ToolCallID] = true
		sa.ToolCalls++
	default:
		return agentapi.Subagent{}, false
	}
	return sa.Snapshot(), true
}

// callsEnded drops what the log keeps for agentID's calls that run: it ended.
func (l *subagentLog) callsEnded(agentID string) {
	delete(l.tools, agentID)
	maps.DeleteFunc(l.todoCalls, func(_, agent string) bool { return agent == agentID })
}

// trim forgets the oldest ended subagents past maxSubagentRecords and returns
// their IDs.
func (l *subagentLog) trim() []string {
	excess := -maxSubagentRecords
	for _, sa := range l.byID {
		if sa.Status.Terminal() {
			excess++
		}
	}
	if excess <= 0 {
		return nil
	}
	var gone []string
	l.order = slices.DeleteFunc(l.order, func(id string) bool {
		sa := l.byID[id]
		if len(gone) == excess || !sa.Status.Terminal() {
			return false
		}
		gone = append(gone, id)
		l.callsEnded(id)
		delete(l.byID, id)
		delete(l.byCall, sa.ParentToolCallID)
		delete(l.callErr, sa.ParentToolCallID)
		delete(l.cause, id)
		delete(l.wroteTodos, id)
		return true
	})
	return gone
}

// subagentChangedLocked reports the start, the configuration or the end of a
// subagent, and does what its end asks for.
func (c *conversation) subagentChangedLocked(ev copilot.SessionEvent) {
	sa, ok := c.subs.apply(ev)
	if !ok {
		return
	}
	if sa.Status == agentapi.SubagentCancelled {
		c.expireSubagentLocked(sa.ID)
	}
	// Copilot tells the main agent of a failed one too, at once unless a silent
	// turn runs (keep_cache.go).
	if sa.Background && (sa.Status == agentapi.SubagentCompleted || sa.Status == agentapi.SubagentFailed && c.keep.turn != nil) {
		c.expectWakeLocked()
	}
	if sa.Status.Terminal() {
		c.subagentEndedLocked(sa.ID)
	}
	c.emitLocked(agentapi.Event{Kind: agentapi.EventSubagent, Subagent: &sa})
	if sa.Status == agentapi.SubagentCompleted {
		c.watch[sa.ID] = time.Time{}
		c.checkTasksLocked()
	}
}

// toolStartedLocked notes what a tool call's start says beside its item: the
// main agent works, or a subagent has one more call.
func (c *conversation) toolStartedLocked(ev copilot.SessionEvent, d *rpc.ToolExecutionStartData, agentID string) {
	if agentID == "" {
		c.emptyContinuation = ""
	}
	c.subs.noteCall(agentID, d)
	if sa, ok := c.subs.count(ev); ok {
		c.emitLocked(agentapi.Event{Kind: agentapi.EventSubagent, Subagent: &sa})
	}
}

// toolEndedLocked notes what a tool call's end says beside its item: a failed
// task call may say why its subagent ended.
func (c *conversation) toolEndedLocked(ev copilot.SessionEvent, d *rpc.ToolExecutionCompleteData, agentID string) {
	if agentID == "" {
		delete(c.shellDirs, d.ToolCallID)
	}
	if sa, ok := c.subs.apply(ev); ok {
		c.emitLocked(agentapi.Event{Kind: agentapi.EventSubagent, Subagent: &sa})
	}
}

// subagentEndedLocked drops what the conversation keeps for agentID while it
// works, and the records of the oldest ended subagents.
func (c *conversation) subagentEndedLocked(agentID string) {
	c.subs.callsEnded(agentID)
	c.callsEndedLocked(agentID)
	delete(c.stall.subWait, agentID)
	for _, id := range c.subs.trim() {
		c.callsEndedLocked(id)
		delete(c.stoppedSubagents, id)
		delete(c.watch, id)
	}
}

// callsEndedLocked drops what is kept of agentID's current model call ("" for
// the main agent's): the agent, or its turn, ended.
func (c *conversation) callsEndedLocked(agentID string) {
	delete(c.streamed, agentID)
	delete(c.tr.stepStart, agentID)
	delete(c.tr.reasoned, agentID)
}

func orZero(n *int64) int64 {
	if n == nil {
		return 0
	}
	return *n
}

func (l *subagentLog) get(agentID string) *agentapi.Subagent {
	sa := l.byID[agentID]
	if sa == nil {
		sa = &agentapi.Subagent{ID: agentID}
		l.byID[agentID] = sa
		l.order = append(l.order, agentID)
	}
	return sa
}

func (l *subagentLog) list() []agentapi.Subagent {
	out := make([]agentapi.Subagent, 0, len(l.order))
	for _, id := range l.order {
		out = append(out, l.byID[id].Snapshot())
	}
	return out
}

func subagentName(display, name string) string {
	if display != "" {
		return display
	}
	return name
}

func (c *conversation) CancelSubagent(ctx context.Context, agentID string) error {
	_, err := c.cancelSubagent(ctx, agentID, stopCauseUser)
	return err
}

// cancelSubagent stops agentID and records cause as its error: the end
// event can arrive before the stop returns. It reports whether this stop
// ended the subagent: one that ended or was stopped before is no error.
func (c *conversation) cancelSubagent(ctx context.Context, agentID, cause string) (stopped bool, err error) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return false, agentapi.ErrClosed
	}
	if sa := c.subs.byID[agentID]; c.stoppedSubagents[agentID] || sa != nil && sa.Status.Terminal() {
		c.mu.Unlock()
		return false, nil
	}
	c.subs.cause[agentID] = cause
	c.mu.Unlock()
	cancelled, err := c.sess.CancelSubagent(ctx, agentID)
	c.mu.Lock()
	defer c.mu.Unlock()
	if err != nil || !cancelled {
		delete(c.subs.cause, agentID)
	}
	if err != nil {
		c.p.poke()
		return false, fmt.Errorf("copilot cancel subagent: %s", errText(err))
	}
	if !cancelled {
		if sa := c.subs.byID[agentID]; sa != nil && sa.Status.Terminal() {
			return false, nil
		}
		return false, errors.New("copilot did not cancel the subagent")
	}
	if c.stoppedSubagents == nil {
		c.stoppedSubagents = map[string]bool{}
	}
	c.stoppedSubagents[agentID] = true
	c.expireSubagentLocked(agentID)
	// The CLI may report no end for it, nor for its model call. An end that
	// comes after all only adds its totals (subagentLog.apply).
	sa := c.subs.byID[agentID]
	ended := sa != nil && !sa.Status.Terminal()
	if ended {
		sa.Status, sa.Error, sa.EndedAt = agentapi.SubagentCancelled, cause, time.Now()
	}
	c.endAgentPhaseLocked(agentID)
	c.subagentEndedLocked(agentID)
	if ended {
		v := sa.Snapshot()
		c.emitLocked(agentapi.Event{Kind: agentapi.EventSubagent, Subagent: &v})
	}
	c.checkTasksLocked()
	return true, nil
}

// resumeSubagentLocked records a follow-up the main agent started. A later
// start distinguishes reuse from stale events.
func (c *conversation) resumeSubagentLocked(agentID string, started time.Time) bool {
	sa := c.subs.byID[agentID]
	if sa == nil || c.stoppedSubagents[agentID] ||
		(sa.Status != agentapi.SubagentCompleted && sa.Status != agentapi.SubagentIdle) || !started.After(sa.EndedAt) {
		return false
	}
	sa.StartRun(started, agentapi.SubagentTriggerAgent)
	sa.Status, sa.StartedAt, sa.EndedAt = agentapi.SubagentRunning, started, time.Time{}
	c.watch[agentID] = started
	v := sa.Snapshot()
	c.emitLocked(agentapi.Event{Kind: agentapi.EventSubagent, Subagent: &v})
	return true
}
