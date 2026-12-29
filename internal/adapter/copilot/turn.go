package copilot

import (
	"cmp"
	"context"
	"maps"
	"slices"
	"time"

	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
)

// wakeGrace is how long the turn uam starts when a background subagent ends
// waits for Copilot to start it. Tests shorten it.
var wakeGrace = 15 * time.Second

// expectWakeLocked starts the turn in which Copilot hands the main agent the
// result of a background subagent that ended between turns. Copilot starts
// that turn itself a moment after the subagent's end; started here, before
// that end is reported, the Thread never reads finished with the result
// unread. A turn Copilot does not start within wakeGrace ends completed.
func (c *conversation) expectWakeLocked() {
	if c.closed || c.turnRunning || c.sending > 0 {
		return
	}
	c.startTurnLocked()
	c.awaitWakeLocked()
}

// awaitWakeLocked gives Copilot wakeGrace from now to start the turn. It starts
// none during a silent turn, whose end calls this again.
func (c *conversation) awaitWakeLocked() {
	c.stopWakeLocked()
	var wake *time.Timer
	wake = time.AfterFunc(wakeGrace, func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.wake == wake && !c.closed && !c.silentRunsLocked() {
			c.finishTurnLocked(nil, time.Now())
		}
	})
	c.wake = wake
}

// stopWakeLocked drops the wait for Copilot's start of a turn uam started:
// it started, or the turn ended.
func (c *conversation) stopWakeLocked() {
	if c.wake != nil {
		c.wake.Stop()
		c.wake = nil
	}
}

func (c *conversation) startTurnLocked() {
	c.stopWakeLocked()
	c.releaseTurnLocked()
	if !c.turnRunning {
		c.planEpoch++
		c.planStopped = false
		c.turnAt = time.Now()
		c.rateReset = time.Time{}
		c.forgetUnendedToolsLocked()
		c.stopKeepLocked()
		c.keep.usageDue = false
		if !c.modelWaitAt.IsZero() && c.stall.timer == nil {
			c.checkStallInLocked(webStallAfter) // a silent turn's request runs
		}
	}
	c.startActivityLocked()
	c.foregroundIdle, c.turnRunning = false, true
	if c.unsettled == nil {
		c.unsettled = make(chan struct{})
	}
	c.stopModeRetryLocked()
	c.idleUnresolved, c.taskCompleted, c.autopilotStopped = false, false, false
	c.completion = nil
	c.completionReady = false
	c.autopilotTurn = c.execution != nil && c.execution.Mode == "autopilot"
	// The phase now with the main agent's own call, and the subagents and
	// compaction that ran before the turn; it goes first, as the call that
	// starts a turn does.
	c.emitPhaseLocked()
	c.emitLocked(agentapi.Event{Kind: agentapi.EventTurn, Turn: &agentapi.Turn{State: agentapi.TurnWorking}})
}

// forgetUnendedToolsLocked drops, when a turn starts, the transcript's
// running calls of the main agent and of subagents no longer running. Their
// end was never reported (a call an abort interrupted), and nothing else
// would drop them. At the start and not the earlier turn's end: an end
// reported late still finds its call.
func (c *conversation) forgetUnendedToolsLocked() {
	for id, agent := range c.tr.toolAgents {
		if !c.subagentRunsLocked(agent) {
			delete(c.tr.tools, id)
			delete(c.tr.toolAgents, id)
			delete(c.tr.shells, id)
			delete(c.tr.clippedInput, id)
		}
	}
	maps.DeleteFunc(c.tr.hidden, func(_, agent string) bool { return !c.subagentRunsLocked(agent) })
}

// userMessageLocked notes a message the main agent takes: a prompt starts the
// work a receipt answers, a steer is delivered, and a continuation of an
// autopilot run has given nothing yet. fresh is false when the event came
// before.
func (c *conversation) userMessageLocked(id string, d *rpc.UserMessageData, fresh bool) {
	steering := d.Delivery != nil && *d.Delivery == rpc.UserMessageDeliverySteering
	continuation := d.IsAutopilotContinuation != nil && *d.IsAutopilotContinuation
	if !steering && !continuation && !fromUAM(d) && !autopilotNudge(d) {
		if fresh {
			c.completionReady = false
		}
		c.turnChangeUser, c.turnChangeEvent = "", ""
		user := id
		if d.MessageID != nil && *d.MessageID != "" {
			user = *d.MessageID
		}
		if len(user) <= 256 && len(id) <= 256 {
			c.turnChangeUser, c.turnChangeEvent = user, id
		}
	}
	if d.MessageID != nil {
		c.steers = slices.DeleteFunc(c.steers, func(st *steer) bool { return st.id == *d.MessageID })
		if c.steering > 0 {
			c.seen[*d.MessageID] = true
		}
	}
	// A message delivered while idle starts a turn: also a steer that
	// reached the CLI after the idle of the turn it was meant for.
	if d.Delivery != nil && *d.Delivery == rpc.UserMessageDeliveryIdle {
		c.startTurnLocked()
	}
	c.emptyContinuation = ""
	if continuation && !steering {
		c.emptyContinuation = cmp.Or(id, "continuation")
	}
}

// stepStartedLocked notes the start of an agent's model call. The main
// agent's starts a turn or goes on with one; a subagent's can be a follow-up
// that makes it run again. fresh is false when the event came before.
func (c *conversation) stepStartedLocked(agentID string, at time.Time, completionCtx completionContext, fresh bool) {
	delete(c.streamed, agentID)
	if agentID == "" {
		c.refreshActiveSchedulesLocked()
		c.tr.callBegins()
	}
	c.tr.stepStart[agentID] = at
	if agentID != "" {
		if c.resumeSubagentLocked(agentID, at) {
			c.checkTasksLocked()
		}
		return
	}
	if c.fusion == nil && c.standardPick != nil {
		f := *c.standardPick
		c.fusion = &f
		c.emitActivityLocked()
	}
	if !fresh {
		return
	}
	c.startTurnLocked()
	c.turnBegun = true
	c.completionReady = completionCtx.userID != "" && completionCtx.userID == c.tr.completions.users[""]
}

// assistantIdleLocked ends the turn when the main agent has nothing left to
// do. In an autopilot run, or while the mode is not known, the CLI may
// continue it: the turn then waits for the mode, the task list or
// session.idle (idleUnresolved).
func (c *conversation) assistantIdleLocked(d *rpc.AssistantIdleData, at time.Time) {
	if !c.autopilotStopped && (c.autopilotTurn || c.execution != nil && (c.execution.Mode == "autopilot" || c.execution.Mode == "")) && (d.Aborted == nil || !*d.Aborted) {
		if c.emptyContinuation != "" && c.emptyStop == "" && c.turnRunning && c.sess != nil && !c.stopPendingLocked() {
			// The continuation gave nothing: the next would too, up to
			// the CLI's limit. Its aborted idle ends the run.
			c.emptyStop = c.emptyContinuation
			sess := c.sess
			c.goOwned("copilot empty continuation abort", nil, func(ctx context.Context) { c.abortEmptyContinuation(ctx, sess) })
		}
		c.idleUnresolved = true
		if c.execution != nil && c.execution.Mode == "" {
			c.checkExecutionLocked()
		}
		c.checkTasksLocked()
		c.autopilotTurn = true
		return
	}
	c.assistantIdleSeen = true
	c.finishTurnLocked(d.Aborted, at)
}

// sessionIdleLocked notes that nothing of the session runs any more, its
// background work included. It ends a turn that no assistant.idle ended.
func (c *conversation) sessionIdleLocked(d *rpc.SessionIdleData, at time.Time) {
	c.releaseIdleWaitersLocked()
	c.refreshActiveSchedulesLocked()
	c.fusion = nil // a turn cut off before Fusion said it completed
	// Copilot CLI 1.0.89 reports the autopilot mode on the idle that ends
	// a run after task_complete too; only a task_complete tells them apart.
	if d.Mode != nil && *d.Mode == rpc.SessionModeAutopilot && (d.Aborted == nil || !*d.Aborted) && !c.taskCompleted {
		c.autopilotTurn = true
		next := agentapi.ExecutionState{Mode: "autopilot"}
		if c.execution != nil {
			next = *c.execution
			next.Mode = "autopilot"
			next.Known = false
		}
		c.execution = &next
		c.executionRevision++
		c.emitLocked(agentapi.Event{Kind: agentapi.EventExecution, Execution: &next})
		c.checkExecutionLocked()
		return
	}
	// An assistant.idle that ended nothing (idleUnresolved) leaves the end
	// of the turn to this one.
	if (!c.assistantIdleSeen || c.autopilotTurn || c.idleUnresolved) && (c.taskCompleted || d.Mode == nil || *d.Mode != rpc.SessionModeAutopilot || d.Aborted != nil && *d.Aborted) {
		c.finishTurnLocked(d.Aborted, at)
		c.autopilotTurn = false
	}
}

// requestTooLarge is the session error code for a turn whose request does
// not fit the model endpoint's size limit (CLI 1.0.121).
const requestTooLarge = "request_too_large"

// turnErrorText is a failed turn's error text: the provider's message, with
// what the owner can do about a request too large for the model.
func turnErrorText(d *rpc.SessionErrorData) string {
	text := clip(displaytext.Sanitize(d.Message), maxErrorText)
	if deref(d.ErrorCode) != requestTooLarge {
		return text
	}
	hint := "The request is too large for the model. Compact the conversation, remove large attachments or pasted text, or start a new thread."
	if text == "" {
		return hint
	}
	return clip(text+" "+hint, maxErrorText+len(hint)+1)
}

// turnFailure is what a session error says beside its message: its category
// as an ErrorKind, and the provider's code, HTTP status and remediation
// action when it sent them.
func turnFailure(d *rpc.SessionErrorData) agentapi.TurnFailure {
	f := agentapi.TurnFailure{Kind: agentapi.ErrorKindOf(d.ErrorType), Code: clip(displaytext.Sanitize(deref(d.ErrorCode)), maxErrorCode)}
	if d.StatusCode != nil {
		f.Status = int(*d.StatusCode)
	}
	if d.Remediation != nil {
		f.Remediation = clip(displaytext.Sanitize(string(*d.Remediation)), maxErrorCode)
	}
	f.ResetAt = resetAt(d.RetryAfterSeconds)
	return f
}

// resetAt is the time the provider's seconds until a reset name; zero for
// none and for a value no reset has.
func resetAt(seconds *float64) time.Time {
	if seconds == nil || !(*seconds >= 0 && *seconds <= (366*24*time.Hour).Seconds()) { // NaN fails both
		return time.Time{}
	}
	return time.Now().Add(time.Duration(*seconds * float64(time.Second)))
}

func (c *conversation) finishTurnLocked(aborted *bool, at time.Time) {
	if c.foregroundIdle {
		// An error and the idle that ends its turn can both arrive before the
		// prompt's send returns, which is what starts the turn: start it
		// here. Otherwise the send starts it afterwards, with no idle left
		// to end it.
		if c.sending == 0 || c.turnErr == "" {
			return
		}
		c.startTurnLocked()
	}
	if aborted != nil && *aborted && c.continueStalledLocked() {
		return
	}
	emptyStop := c.emptyStop != "" && aborted != nil && *aborted && !c.stopPendingLocked()
	if emptyStop {
		// uam's abort of an automatic continuation that gave nothing: the
		// run is over, not stopped.
		aborted = nil
		it := agentapi.Item{ID: "autopilot-empty:" + c.emptyStop, Kind: agentapi.ItemNotice, Time: at, Text: emptyContinuationNote}
		c.emitLocked(agentapi.Event{Kind: agentapi.EventItem, Item: &it})
	}
	c.emptyStop, c.emptyContinuation = "", ""
	c.stopWakeLocked()
	// Keep Stop pending through its ping: an aborted idle that comes then
	// must still end a stalled turn without sending a continuation.
	if c.stopping != nil {
		c.stopping.timer.Stop()
		c.stopping = nil
	}
	c.foregroundIdle, c.turnRunning, c.turnBegun = true, false, false
	c.planStopped = true
	c.expirePlansLocked()
	c.stopModeRetryLocked()
	c.idleUnresolved = false
	c.idles++
	turn := agentapi.Turn{State: agentapi.TurnCompleted, Model: c.turnModel, Completion: c.completion}
	switch {
	case aborted != nil && *aborted:
		turn.State, turn.Reason, turn.Error = agentapi.TurnCancelled, c.act.abortReason, c.stopNote
		if turn.Error == "" {
			turn.Error = c.stall.note
		}
		c.expireAbortedLocked()
		for _, it := range c.tr.stopOpen(at) {
			c.emitLocked(agentapi.Event{Kind: agentapi.EventItem, Item: &it})
		}
	case c.turnErr != "":
		failure := c.turnFailure
		if failure.Kind == agentapi.ErrorRateLimit && failure.ResetAt.IsZero() {
			failure.ResetAt = c.rateReset
		}
		turn.State, turn.Error, turn.Failure = agentapi.TurnFailed, c.turnErr, &failure
	}
	c.turnErr, c.turnModel = "", ""
	c.callsEndedLocked("")
	clear(c.tr.live) // drafts Copilot Fusion never recorded
	c.act = activity{}
	c.endCompactionLocked()
	turn.StallGaveUp, turn.Stalled = c.stall.retries > 1, c.stall.retries > 0
	turn.Reconnects, c.reconnects = c.reconnects, 0
	turn.ModelRetries, c.modelRetries = c.modelRetries, nil
	turn.CacheBreaks, turn.CacheBreakTokens = c.cacheBreaks, c.cacheBreakTokens
	c.cacheBreaks, c.cacheBreakTokens = nil, 0
	// Subagents still running go on between turns: their phase follows the
	// turn's end (emitTurnEndLocked).
	c.endTurnPhaseLocked()
	c.act.now.Phase = c.phase.snapshot(false)
	c.endStallLocked()
	c.undeliveredLocked(turn.State, at)
	c.emitTurnEndLocked(turn)
	c.completion = nil
	c.tr.kept = nil
	c.armKeepLocked()
}
