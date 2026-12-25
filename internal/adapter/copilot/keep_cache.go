package copilot

import (
	"context"
	"errors"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// While the main agent waits for its subagents, its prompt cache expires, and
// its next model call pays for the whole context again. One very small message
// shortly before that time reads the cache, which starts its life again. The
// message runs in a silent turn: the host hears nothing of it but the usage
// of its model call and one note. The turn becomes a real one, reported as any
// turn that Copilot starts by itself, as soon as something real happens in it.
//
// uam never aborts a silent turn: an abort also ends the subagents the main
// agent waits for.
const (
	// keepSource marks the message on its user message, live and in the CLI's
	// record. The session statistics know it too (stats.keepCacheSource).
	keepSource = "uam-keep-cache"
	keepPrompt = "[uam] Your subagents still work. uam sent this only to keep your prompt cache active. Do nothing, call no tool, and reply only with: ok"
	keptNote   = "UAM kept the cache active"

	// keepLead is how long before the expiry the message goes, at most a
	// quarter of the cache's life. While something holds it, uam looks again
	// every keepAgain until the expiry.
	keepLead  = 45 * time.Second
	keepAgain = 5 * time.Second
	// keepLimit is the most messages in one wait.
	keepLimit = 10
	// keepContext is the smallest context, in tokens, worth a message. The
	// browser regression pack's mock model has a smaller one (cacheTTLEnv).
	keepContext = 40_000

	// silentPatience is how long the owner's message waits for the end of a
	// silent turn before it joins that turn. silentLimit is how long all else
	// waits, and how long a silent turn may take before it ends the wait.
	silentPatience = 15 * time.Second
	silentLimit    = time.Minute
)

// keepState is what keeps the main agent's cache active. Guarded by mu.
type keepState struct {
	timer *time.Timer
	// sent counts the messages since the end of the main agent's last real
	// turn; over ends them until the next one.
	sent int
	over bool
	// life is how long the cache of the main agent's last model call lives.
	life time.Duration
	// turn is the silent turn, from before its message is sent until its end;
	// nil when none runs.
	turn *silentTurn
}

// silentTurn is the turn of one message. done is closed at its end, or when it
// becomes a real turn, and late when it runs longer than silentLimit.
type silentTurn struct {
	step       silentStep
	done, late chan struct{}
	limit      *time.Timer
}

type silentStep uint8

const (
	silentSent     silentStep = iota // the message is on its way, or Copilot holds it
	silentTaken                      // Copilot took the message
	silentAsked                      // the model call that answers it runs
	silentAnswered                   // its answer is there
)

// keepsCache reports whether d is uam's message that keeps the cache active.
func keepsCache(d *rpc.UserMessageData) bool {
	return d.Source != nil && *d.Source == keepSource
}

// fromUAM reports whether uam sent d by itself for the conversation's sake: it
// is no prompt, and no turn begins with it.
func fromUAM(d *rpc.UserMessageData) bool { return stallContinuation(d) || keepsCache(d) }

// steers reports whether d joined a running turn.
func steers(d *rpc.UserMessageData) bool {
	return d.Delivery != nil && *d.Delivery == rpc.UserMessageDeliverySteering
}

// armKeepLocked sets the time of the next message, if there is to be one.
func (c *conversation) armKeepLocked() {
	c.stopKeepLocked()
	if c.closed || c.turnRunning || c.keep.over || c.hooks.KeepCache == nil || c.usage.CacheExpiresAt.IsZero() {
		return
	}
	if wait := time.Until(c.usage.CacheExpiresAt) - min(keepLead, c.keep.life/4); wait > 0 {
		c.keep.timer = time.AfterFunc(wait, c.keepCache)
	}
}

func (c *conversation) stopKeepLocked() {
	if c.keep.timer != nil {
		c.keep.timer.Stop()
		c.keep.timer = nil
	}
}

// keepCache sends the message, unless the cache has expired: the machine
// slept, or something held the message for too long.
func (c *conversation) keepCache() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.keep.timer = nil
	if c.closed || c.turnRunning || c.keep.over || !time.Now().Before(c.usage.CacheExpiresAt) {
		return
	}
	if !c.mayKeepLocked() || !c.hooks.KeepCache() {
		c.keep.timer = time.AfterFunc(keepAgain, c.keepCache)
		return
	}
	if c.keep.sent == keepLimit {
		c.keep.over = true
		c.countLocked("keep_cache_gave_up")
		return
	}
	c.keep.sent++
	t, first := c.startSilentLocked(), c.keep.sent == 1
	sess := c.sess
	c.goOwned("copilot keep cache", nil, func(ctx context.Context) { c.sendKeep(ctx, sess, t, first) })
}

// mayKeepLocked reports whether the conversation lets the message go now: a
// subagent works, and nothing else does or is about to. A turn of Fusion can
// be calls of several models, so it gets none.
func (c *conversation) mayKeepLocked() bool {
	fusion := c.selected == fusionModel || c.selection != nil && c.selection.model == fusionModel
	interactive := c.execution != nil && c.execution.Known && c.execution.Mode != string(rpc.SessionModeAutopilot)
	if c.keep.turn != nil || c.sending > 0 || c.steering > 0 || c.compaction != compactionNone || c.stopPendingLocked() || fusion || !interactive {
		return false
	}
	if c.usage.Used < keepContext && e2eCacheTTL == 0 {
		return false
	}
	for id := range c.subs.byID {
		if c.subagentRunsLocked(id) {
			return true
		}
	}
	return false
}

func (c *conversation) countLocked(name string) {
	if c.hooks.Count != nil {
		c.hooks.Count(name)
	}
}

// sendKeep sends the message of the silent turn t. A refused one ends the
// wait: the next would be refused too.
func (c *conversation) sendKeep(ctx context.Context, sess sdkSession, t *silentTurn, first bool) {
	ctx, cancel := context.WithTimeout(ctx, webStopRPCWait)
	defer cancel()
	_, err := sess.Send(ctx, copilot.MessageOptions{Prompt: keepPrompt, DisplayPrompt: keptNote, Source: keepSource})
	c.mu.Lock()
	defer c.mu.Unlock()
	if err == nil {
		c.countLocked("keep_cache_sent")
		if first {
			c.countLocked("keep_cache_waits")
		}
		return
	}
	if !c.closed {
		log.Warn("copilot cache not kept active", "conversation", c.id, "error", errText(err))
	}
	if c.keep.turn == t && t.step == silentSent {
		c.endSilentLocked(false, time.Now())
	}
}

func (c *conversation) startSilentLocked() *silentTurn {
	t := &silentTurn{done: make(chan struct{}), late: make(chan struct{})}
	t.limit = time.AfterFunc(silentLimit, func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		switch {
		case c.keep.turn != t:
		case t.step == silentSent: // Copilot never took the message
			c.endSilentLocked(false, time.Now())
		default:
			c.keep.over = true
			close(t.late)
		}
	})
	c.keep.turn = t
	return t
}

// leaveSilentLocked ends the silent turn, if one runs, for the turn that takes
// its place or for the end of the conversation.
func (c *conversation) leaveSilentLocked() {
	if t := c.keep.turn; t != nil {
		c.keep.turn = nil
		t.limit.Stop()
		close(t.done)
	}
}

// endSilentLocked ends the silent turn, and with one that failed the wait. A
// turn uam started meanwhile, for a subagent's result (expectWakeLocked) or
// the owner's message (join), still waits for Copilot; any other that shows
// came to its end before the message, and Copilot went on from it with no idle.
func (c *conversation) endSilentLocked(answered bool, at time.Time) {
	c.leaveSilentLocked()
	c.tr.kept = nil
	c.assistantIdleSeen = true // the session.idle that follows ends no turn
	if c.wake != nil {
		c.awaitWakeLocked()
	} else if c.turnRunning && len(c.steers) == 0 {
		c.finishTurnLocked(nil, at)
	}
	c.keep.over = c.keep.over || !answered
	c.armKeepLocked()
}

// awaitIdle waits for the end of the silent turn, if one runs: what needs an
// idle conversation never hears of it. One that takes too long is a running
// turn as any other.
func (c *conversation) awaitIdle(ctx context.Context) error { return c.awaitSilent(ctx, nil) }

// awaitSilent is awaitIdle that also gives up when patience does.
func (c *conversation) awaitSilent(ctx context.Context, patience <-chan time.Time) error {
	c.mu.Lock()
	t, running := c.keep.turn, c.turnRunning
	c.mu.Unlock()
	if t == nil || running {
		return nil
	}
	select {
	case <-t.done:
		return nil
	case <-t.late:
	case <-patience:
	case <-ctx.Done():
		if !errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return ctx.Err()
		}
	}
	return agentapi.ErrBusy
}

// join sends the owner's message msg, which waited for the end of a silent
// turn, into the turn that runs now. A silent one shows from then on: Copilot
// goes on in it with msg once it answered uam's message, or starts a turn for
// msg when that answer was the end.
func (c *conversation) join(ctx context.Context, msg copilot.MessageOptions) error {
	c.mu.Lock()
	idles := c.idles
	c.mu.Unlock()
	if err := c.steer(ctx, msg, nil); err != nil {
		return err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.closed && !c.turnRunning && c.idles == idles {
		c.startTurnLocked()
	}
	c.abortStartedLocked()
	return nil
}

// silentEventLocked follows a silent turn through the main agent's events, and
// reports whether ev is only that turn's: the host hears nothing of it. fresh
// is false when the event came before.
func (c *conversation) silentEventLocked(ev copilot.SessionEvent, fresh bool) bool {
	if d, ok := ev.Data.(*rpc.UserMessageData); ok && keepsCache(d) {
		if fresh {
			c.silentTakenLocked(ev, d)
		}
		return true
	}
	t := c.keep.turn
	if t == nil {
		return false
	}
	if t.step == silentSent {
		switch ev.Data.(type) {
		case *rpc.AssistantTurnStartData:
			// Copilot started a turn by itself first. It holds the message
			// until that turn ends, and then takes it (silentTakenLocked).
			c.leaveSilentLocked()
		case *rpc.SessionErrorData:
			return !c.turnRunning
		}
		return false
	}
	switch d := ev.Data.(type) {
	case *rpc.AssistantTurnStartData:
		if t.step == silentTaken {
			t.step = silentAsked
			c.emitItemsLocked(ev)
			return true
		}
		// Another model call: the news of a subagent, or a steer.
		c.leaveSilentLocked()
		c.tr.kept = nil
		return false
	case *rpc.SystemNotificationData:
		c.joinSilentLocked(t)
		return false
	case *rpc.UserMessageData:
		if steers(d) {
			c.joinSilentLocked(t)
		} else {
			c.leaveSilentLocked() // the message starts its own turn
		}
		return false
	case *rpc.ToolExecutionStartData:
		c.realTurnLocked()
		return false
	case *rpc.AssistantMessageData:
		if len(d.ToolRequests) > 0 || t.step == silentAnswered {
			c.realTurnLocked()
			return false
		}
		t.step = silentAnswered
		c.emitItemsLocked(ev)
		return true
	case *rpc.AbortData:
		return !c.stopPendingLocked()
	case *rpc.AssistantIdleData:
		aborted := d.Aborted != nil && *d.Aborted
		if aborted && c.stopPendingLocked() {
			// The owner's Stop of the turn that shows ended both.
			c.leaveSilentLocked()
			return false
		}
		c.endSilentLocked(t.step == silentAnswered && !aborted, ev.Timestamp)
		return true
	case *rpc.SessionIdleData:
		if t.step == silentAnswered {
			c.endSilentLocked(true, ev.Timestamp)
		}
		return false
	case *rpc.SessionErrorData, *rpc.ModelCallFailureData, *rpc.AssistantTurnRetryData, *rpc.AssistantTurnEndData,
		*rpc.AssistantIntentData, *rpc.AssistantReasoningData, *rpc.AssistantReasoningDeltaData, *rpc.AssistantMessageStartData,
		*rpc.AssistantMessageDeltaData, *rpc.AssistantStreamingDeltaData, *rpc.AssistantToolCallDeltaData:
		return true
	}
	return false
}

// silentTakenLocked notes that Copilot took the message. It can come late,
// after a turn that Copilot started by itself. A message that joins a turn, or
// that one model call answers together with a subagent's news, is no silent one.
func (c *conversation) silentTakenLocked(ev copilot.SessionEvent, d *rpc.UserMessageData) {
	news := c.tr.news
	c.emitItemsLocked(ev)
	switch {
	case steers(d):
		c.leaveSilentLocked()
	case news:
		c.realTurnLocked()
	default:
		if c.keep.turn == nil {
			c.startSilentLocked()
		}
		c.keep.turn.step = silentTaken
	}
}

// joinSilentLocked makes the silent turn t a real one for a message that came
// before its model call, which then answers that message. One that comes later
// gets a model call of its own.
func (c *conversation) joinSilentLocked(t *silentTurn) {
	if t.step == silentTaken {
		c.realTurnLocked()
	}
}

// realTurnLocked starts the turn that shows in the silent one's place.
func (c *conversation) realTurnLocked() {
	c.leaveSilentLocked()
	c.startTurnLocked()
}

// silentRunsLocked reports whether Copilot works on the message now.
func (c *conversation) silentRunsLocked() bool {
	return c.keep.turn != nil && c.keep.turn.step != silentSent
}

// keepUsageLocked takes over the cache that the main agent's model call d, made
// at at, left. A silent turn whose call did not read its context from the cache
// ends the wait: the cache lives shorter than uam assumed for a model that
// reports no expiry, and each message would pay the full price.
func (c *conversation) keepUsageLocked(d *rpc.AssistantUsageData, at time.Time) {
	c.keep.life = c.usage.CacheExpiresAt.Sub(at)
	if c.silentRunsLocked() && e2eCacheTTL == 0 && d.CacheReadTokens != nil && c.usage.Cached*2 < c.usage.Prompt {
		c.keep.over = true
	}
	if !c.turnRunning && c.keep.turn == nil {
		c.armKeepLocked() // the usage came after the turn's end
	}
}

// keptMessage is a message that keeps the cache active, until its answer: the
// note shows with it, so a message that got none leaves nothing. asked is set
// once its model call runs, and real once that call answers something else too.
type keptMessage struct {
	note        agentapi.Item
	asked, real bool
}

// keptItems follows such a message through a main-agent event. It returns the
// message's note when ev is its answer, and whether ev gives no other item: the
// answer to nothing but the message is none.
func (t *transcript) keptItems(ev copilot.SessionEvent) (out []agentapi.Item, done bool) {
	k := t.kept
	switch d := ev.Data.(type) {
	case *rpc.UserMessageData:
		steer := steers(d)
		if keepsCache(d) {
			note := agentapi.Item{Time: ev.Timestamp}
			userItem(ev.ID, d, &note)
			if steer {
				return []agentapi.Item{note}, true
			}
			t.kept = &keptMessage{note: note, real: t.news}
			return nil, true
		}
		if k != nil && steer {
			k.real = k.real || !k.asked
		} else {
			t.kept = nil
		}
	case *rpc.SystemNotificationData:
		t.news = true
		if k != nil {
			k.real = k.real || !k.asked
		}
	case *rpc.AssistantTurnStartData:
		t.news = false
		if k != nil && k.asked {
			t.kept = nil
		} else if k != nil {
			k.asked = true
		}
	case *rpc.AssistantMessageData:
		if k != nil {
			t.kept = nil
			return []agentapi.Item{k.note}, !k.real && len(d.ToolRequests) == 0
		}
	case *rpc.SessionErrorData:
		return nil, k != nil && !k.real
	case *rpc.AbortData:
		t.kept = nil
	}
	return nil, false
}
