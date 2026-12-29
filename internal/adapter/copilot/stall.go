package copilot

import (
	"context"
	"fmt"
	"os"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// A model request the CLI sends on a pooled connection that the network
// dropped without a close (a firewall's idle timeout on the way to a
// corporate proxy) gets no answer and no error: the turn waits for good,
// and so does every later request on that connection. Aborting the request
// makes the CLI discard the connection, and the next request opens a new
// one. So a main-agent model request that has heard nothing for
// webStallAfter, with no tool running and nothing waiting on the user, is
// aborted and the turn continued once with a note; a second stall in the
// same turn ends it as stopped. The bound stays fixed: a healthy request
// can be silent for over two minutes while the model reasons, so a bound
// sized from a Thread's earlier quick answers cut real answers and sent the
// model back to the start. Tests shorten it.
var webStallAfter = 3 * time.Minute

// longStallAfter is the bound where the silence is more likely a model that
// writes than a lost connection. Some models send a tool call's argument
// only when it is complete: a big file gives no event for as long as the
// model writes it, many minutes. Three requests get this bound: one whose
// reply has begun, the one sent again after a stall, on a new connection,
// and each of a subagent, whose cancel loses all of its work.
func longStallAfter() time.Duration { return 5 * webStallAfter }

// stallAfterEnv shortens the bound for the browser regression pack
// (web/e2e/act-stall.spec.ts), which runs the built binary and would otherwise
// wait the full three minutes. It takes a Go duration; it is not a setting.
const stallAfterEnv = "UAM_E2E_STALL_AFTER"

func init() { webStallAfter = stallAfter(os.Getenv(stallAfterEnv), webStallAfter) }

// stallAfter is the bound v names, or def when v is empty or not a positive duration.
func stallAfter(v string, def time.Duration) time.Duration {
	if d, err := time.ParseDuration(v); err == nil && d > 0 {
		return d
	}
	return def
}

// stallSource marks uam's continuation of a stalled request on its user
// message, live and in the CLI's record, so it reads as a note and never as
// the turn's own message.
const stallSource = "uam-stall-retry"

// stallPrompt is what the model reads; the note is what the timeline shows.
const stallPrompt = "Your previous model request got no answer because of a network stall and was cancelled. Continue exactly where you left off."

const (
	stallRetriedNote = "No answer from the model for %s; uam retried the request."
	stallGaveUpNote  = "No answer from the model for %s, again after a retry. Send the message again to retry."
)

// stallState is the running turn's stall watch. Guarded by mu.
type stallState struct {
	timer *time.Timer
	// retries counts the stalls retried in the running turn.
	retries int
	// replying is set once the main agent's pending request got a part of
	// its reply.
	replying bool
	// aborting is set from uam's abort of a stalled request until its
	// continuation reaches the CLI: the turn runs on through the abort's idle.
	aborting, sending bool
	// note is the cancelled turn's note after a second stall; silence the
	// bound the stalls exceeded, for the notes.
	note    string
	silence time.Duration
	// subWait follows each subagent's model requests by agent ID.
	subWait map[string]subagentWait
}

// boundLocked is how long the main agent's pending request may stay silent.
func (s *stallState) boundLocked() time.Duration {
	if s.replying || s.retries > 0 {
		return longStallAfter()
	}
	return webStallAfter
}

// subagentWait is one subagent's stall watch: whether it waits on a model
// request, when it was last heard from, and whether uam cancelled it.
type subagentWait struct {
	lastAt             time.Time
	waiting, cancelled bool
}

// stallContinuation reports whether d is uam's continuation of a stalled
// request.
func stallContinuation(d *rpc.UserMessageData) bool {
	return d.Source != nil && *d.Source == stallSource
}

// noteModelWaitLocked follows whether the main agent waits on a model
// request: from its assistant.turn_start until the model's message, its
// task call, the end of that call, or an idle. A task call is the model's
// answer even with no message before it, and no running tool to the watch
// (observePhaseLocked): it must not leave the main agent waiting on the
// model while its subagent works.
func (c *conversation) noteModelWaitLocked(ev copilot.SessionEvent) {
	// Only main-agent events reach this method. A child can keep
	// streaming while its parent's request is silent.
	if _, start := ev.Data.(*rpc.AssistantTurnStartData); start || !c.modelWaitAt.IsZero() {
		c.modelWaitAt = c.lastEventAt
	}
	switch d := ev.Data.(type) {
	case *rpc.AssistantTurnStartData:
		c.stall.replying = false
		if c.stall.timer == nil {
			c.checkStallInLocked(webStallAfter)
		}
	case *rpc.AssistantTurnRetryData:
		// The CLI asks again in the same step after a failed request.
		c.stall.replying = false
	case *rpc.AssistantStreamingDeltaData, *rpc.AssistantMessageDeltaData, *rpc.AssistantReasoningDeltaData,
		*rpc.AssistantToolCallDeltaData, *rpc.AssistantFusionPhaseActivityData:
		c.stall.replying = true
	case *rpc.AssistantMessageData, *rpc.AssistantTurnEndData, *rpc.AssistantIdleData, *rpc.SessionIdleData, *rpc.AbortData:
		c.modelWaitAt = time.Time{}
	case *rpc.ToolExecutionStartData:
		if d.ToolName == taskTool {
			c.modelWaitAt = time.Time{}
		}
	case *rpc.UserMessageData:
		if stallContinuation(d) {
			c.stall.aborting, c.stall.sending = false, false
		}
	}
}

// noteSubagentWaitLocked is noteModelWaitLocked for a subagent, which the
// main agent's watch never sees: it follows the main agent's requests only.
func (c *conversation) noteSubagentWaitLocked(ev copilot.SessionEvent, agentID string) {
	w, seen := c.stall.subWait[agentID]
	switch d := ev.Data.(type) {
	case *rpc.AssistantTurnStartData:
		// A new request is watched afresh: the watch outlives the turn, and
		// a cancel that failed must not exempt the subagent for good.
		w.waiting, w.cancelled = true, false
		if c.stall.timer == nil {
			c.checkStallInLocked(longStallAfter())
		}
	case *rpc.AssistantMessageData, *rpc.AssistantTurnEndData, *rpc.AssistantIdleData, *rpc.SessionIdleData, *rpc.AbortData:
		w.waiting = false
	case *rpc.ToolExecutionStartData:
		if !seen {
			return
		}
		// Its own task call, as the main agent's: no running tool to the
		// watch, so it ends the wait while the nested subagent works.
		if d.ToolName == taskTool {
			w.waiting = false
		}
	default:
		if !seen {
			return
		}
	}
	w.lastAt = time.Now()
	if c.stall.subWait == nil {
		c.stall.subWait = map[string]subagentWait{}
	}
	c.stall.subWait[agentID] = w
}

// checkStallInLocked sets the timer of the next check, at most webStallAfter
// from now: a request that starts meanwhile uses the timer that runs, and can
// have a shorter bound than the one the timer was set for.
func (c *conversation) checkStallInLocked(wait time.Duration) {
	c.stall.timer = time.AfterFunc(min(wait, webStallAfter), c.checkStall)
}

// checkStall aborts a main-agent model request that has heard nothing for
// its bound, cancels such a subagent, and otherwise looks again when
// either could have stalled. Subagents are watched between turns too: one
// outlives the turn, or takes a follow-up while the main agent is idle.
func (c *conversation) checkStall() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.stall.timer = nil
	if c.closed {
		return
	}
	next := c.checkSubagentStallsLocked()
	if !c.turnRunning || c.modelWaitAt.IsZero() {
		if next > 0 {
			c.checkStallInLocked(next)
		}
		return
	}
	bound := c.stall.boundLocked()
	wait := bound - time.Since(c.modelWaitAt)
	// The phase's running tools, not the transcript's: a turn's end drops
	// the calls whose end was never reported (endTurnPhaseLocked), so one
	// left over from an earlier turn does not keep the watch off.
	if wait <= 0 && (len(c.phase.tools) > 0 || len(c.pending) > 0 || c.stopPendingLocked() || c.stall.aborting) {
		wait = bound
	}
	if wait > 0 {
		if next > 0 {
			wait = min(wait, next)
		}
		c.checkStallInLocked(wait)
		return
	}
	// The request can be the one of a silent turn (keep_cache.go) in which
	// this one began: its end goes to this turn now.
	c.leaveSilentLocked()
	c.stall.silence = bound
	report := []any{"conversation", c.id, "turn_ms", time.Since(c.turnAt).Milliseconds(),
		"silence_ms", time.Since(c.modelWaitAt).Milliseconds(), "bound_ms", bound.Milliseconds(), "last_event", c.lastEvent}
	if c.stall.retries > 0 {
		c.stall.note = fmt.Sprintf(stallGaveUpNote, seconds(bound))
		c.p.stalls.Add(1)
		log.Warn("copilot model request stalled again; ending the turn", report...)
	} else {
		c.stall.aborting = true
		log.Warn("copilot model request stalled; retrying", report...)
	}
	c.stall.retries++
	if next > 0 {
		c.checkStallInLocked(next)
	}
	sess := c.sess
	c.goOwned("copilot stall abort", nil, func(ctx context.Context) { c.abortStalled(ctx, sess) })
}

// checkSubagentStallsLocked cancels, once each, the subagents whose model
// request has heard nothing for longStallAfter while none of their tools runs,
// and reports when the next could stall, or zero.
func (c *conversation) checkSubagentStallsLocked() time.Duration {
	var next time.Duration
	busy := len(c.pending) > 0 || c.stopPendingLocked()
	for id, w := range c.stall.subWait {
		if sa := c.subs.byID[id]; c.stoppedSubagents[id] || sa != nil && sa.Status.Terminal() {
			delete(c.stall.subWait, id)
			continue
		}
		if !w.waiting || w.cancelled {
			continue
		}
		wait := longStallAfter() - time.Since(w.lastAt)
		if wait <= 0 && (busy || c.subagentToolRunningLocked(id)) {
			wait = longStallAfter()
		}
		if wait > 0 {
			if next == 0 || wait < next {
				next = wait
			}
			continue
		}
		w.cancelled = true
		c.stall.subWait[id] = w
		log.Warn("copilot subagent model request stalled; cancelling", "conversation", c.id, "agent", id,
			"silence_ms", time.Since(w.lastAt).Milliseconds())
		c.goOwned("copilot stalled subagent cancel", nil, func(ctx context.Context) { c.cancelStalledSubagent(ctx, id) })
	}
	return next
}

// subagentToolRunningLocked reports whether a tool call of the agent runs:
// the phase's, as for the main agent, which end with the subagent. The
// transcript keeps a call whose end was never reported.
func (c *conversation) subagentToolRunningLocked(agentID string) bool {
	for _, tool := range c.phase.tools {
		if tool.agentID == agentID {
			return true
		}
	}
	return false
}

// cancelStalledSubagent cancels the stalled subagent. The parent of a nested
// one hears it from its task call. The main agent's runs in the background,
// and the CLI says nothing of its stop: the host tells the main agent.
func (c *conversation) cancelStalledSubagent(ctx context.Context, agentID string) {
	ctx, cancel := context.WithTimeout(ctx, webStopRPCWait)
	defer cancel()
	stopped, err := c.cancelSubagent(ctx, agentID, fmt.Sprintf(stopCauseStall, seconds(longStallAfter())))
	if err != nil {
		log.Warn("copilot stalled subagent not cancelled", "conversation", c.id, "agent", agentID, "error", errText(err))
	}
	if stopped && c.hooks.SubagentStalled != nil {
		c.hooks.SubagentStalled(agentID)
	}
}

// emptyContinuationNote ends a run uam stopped after an automatic
// continuation that gave nothing.
const emptyContinuationNote = "Autopilot stopped: its last automatic continuation gave no reply and made no tool call."

// abortEmptyContinuation aborts the autopilot request whose continuation
// gave nothing. A failed abort leaves the CLI to continue, as it would have.
func (c *conversation) abortEmptyContinuation(ctx context.Context, sess sdkSession) {
	ctx, cancel := context.WithTimeout(ctx, webStopRPCWait)
	defer cancel()
	err := sess.Abort(ctx)
	if err == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	log.Warn("copilot empty autopilot continuation not aborted", "conversation", c.id, "error", errText(err))
	c.emptyStop = ""
}

// abortStalled aborts the stalled request. A failed abort leaves the turn
// to Stop, and the watch looks again later.
func (c *conversation) abortStalled(ctx context.Context, sess sdkSession) {
	ctx, cancel := context.WithTimeout(ctx, webStopRPCWait)
	defer cancel()
	err := sess.Abort(ctx)
	if err == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	log.Warn("copilot stalled request abort failed", "conversation", c.id, "error", errText(err))
	c.stall.aborting, c.stall.note = false, ""
	c.stall.retries = max(0, c.stall.retries-1)
	if !c.closed && c.turnRunning && c.stall.timer == nil {
		c.checkStallInLocked(webStallAfter)
	}
}

// continueStalledLocked keeps the turn running through the idle that ends
// the stalled request uam aborted, and sends the continuation once. It
// reports whether the idle is that one; a Stop since the abort ends the
// turn as usual.
func (c *conversation) continueStalledLocked() bool {
	if !c.stall.aborting {
		return false
	}
	if c.stopPendingLocked() {
		c.stall.aborting = false
		return false
	}
	if !c.stall.sending {
		c.stall.sending = true
		// The CLI drops a steer it had not used when the request is aborted.
		c.undeliveredLocked(agentapi.TurnCancelled, time.Now())
		sess, silence := c.sess, c.stall.silence
		c.goOwned("copilot stall continuation", nil, func(ctx context.Context) { c.sendContinuation(ctx, sess, silence) })
	}
	return true
}

// sendContinuation continues the turn after the stalled request, whose
// silence exceeded bound. A refused continuation ends the turn as stopped,
// with the reason.
func (c *conversation) sendContinuation(ctx context.Context, sess sdkSession, bound time.Duration) {
	// If Stop came after the idle scheduled this send, that idle ends the
	// turn. There will be no second idle for a message we do not send.
	c.mu.Lock()
	if c.closed || !c.stall.sending {
		c.mu.Unlock()
		return
	}
	if c.stopPendingLocked() {
		c.finishTurnLocked(copilot.Bool(true), time.Now())
		c.mu.Unlock()
		return
	}
	c.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, webStopRPCWait)
	_, err := sess.Send(ctx, copilot.MessageOptions{Prompt: stallPrompt, DisplayPrompt: fmt.Sprintf(stallRetriedNote, seconds(bound)), Source: stallSource})
	cancel()
	if err == nil {
		c.mu.Lock()
		stopped := c.stopPendingLocked()
		c.mu.Unlock()
		if !stopped {
			return
		}
		// A Stop came while the continuation was on its way, and its abort
		// reached the CLI first: abort what the continuation started, with
		// time of its own, also when the conversation ends meanwhile.
		ctx, cancel := context.WithTimeout(context.Background(), webStopRPCWait)
		defer cancel()
		if err := sess.Abort(ctx); err != nil {
			log.Warn("copilot stop: aborting the stalled turn's continuation failed", "conversation", c.id, "error", errText(err))
		}
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return
	}
	log.Warn("copilot stalled turn not continued", "conversation", c.id, "error", errText(err))
	if !c.stall.sending {
		return // the continuation arrived after all
	}
	c.stall.aborting, c.stall.sending = false, false
	c.stall.note = "uam could not retry the request: " + errText(err)
	c.finishTurnLocked(copilot.Bool(true), time.Now())
}

// stopPendingLocked reports whether a Stop for the running turn is pending.
func (c *conversation) stopPendingLocked() bool {
	return c.stopping != nil && c.stopping.idles == c.idles
}

// endStallLocked clears the main agent's stall watch of a turn that ended.
// The subagents' watch stays, with a timer of its own when one of them still
// waits: the turn's timer would hold the next turn's first check back.
func (c *conversation) endStallLocked() {
	if c.stall.timer != nil {
		c.stall.timer.Stop()
	}
	c.stall = stallState{subWait: c.stall.subWait}
	c.modelWaitAt = time.Time{}
	if next := c.checkSubagentStallsLocked(); next > 0 {
		c.checkStallInLocked(next)
	}
}
