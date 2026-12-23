package copilot

import (
	"maps"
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
	var wake *time.Timer
	wake = time.AfterFunc(wakeGrace, func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.wake == wake && !c.closed {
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
	c.foregroundIdle, c.turnRunning = true, false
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
}
