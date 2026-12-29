package copilot

import (
	"context"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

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
// uam does not abort a silent turn while work goes on that the abort would end
// too: the subagents and the background shells. Once a turn shows in its place,
// that turn is as any other, also for the stall watch.
const (
	// keepSource marks the message on its user message, live and in the CLI's
	// record. The session statistics know it too (stats.keepCacheSource).
	keepSource = "uam-keep-cache"
	keepPrompt = "[uam] Your subagents still work. uam sent this only to keep your prompt cache active. Do nothing, call no tool, and reply only with: ok"
	keptNote   = "UAM kept the cache active"

	// keepLead is how long before the expiry the message goes, at most a
	// quarter of the cache's life. While something holds it, uam looks again
	// every keepAgain, until half of the lead is left: a later message could
	// come too late.
	keepLead  = 45 * time.Second
	keepAgain = 5 * time.Second
	// keepLimit is the most messages in one wait. About 19 cost as much as
	// one rebuild of the cache (measured with Opus 5.5 and Sonnet 5.6 and a
	// context of 78,000 tokens): more would cost more than they can save.
	keepLimit = 20
	// keepContext is the smallest context, in tokens, worth a message. The
	// browser regression pack's mock model has a smaller one (cacheTTLEnv).
	keepContext = 40_000

	// silentPatience is how old a silent turn gets before nothing waits for its
	// end any more; the owner's message does not wait at all (join). silentLimit
	// is how long one may take before no message follows it.
	silentPatience = 15 * time.Second
	silentLimit    = time.Minute
	// silentAnswer is the longest answer, in characters, that shows nowhere.
	silentAnswer = 40
	// steerNotDelivered is the type of Copilot's warning that a session ended
	// before it took a steer.
	steerNotDelivered = "steering_not_delivered"
)

// keepState is what keeps the main agent's cache active. Guarded by mu.
type keepState struct {
	timer *time.Timer
	// sent counts the messages of this wait, and over ends them. A new wait
	// begins only with news for the main agent: a message, or the end of a
	// subagent or shell (newWaitLocked).
	sent int
	over bool
	// expires is when the cache of the main agent's last model call expires,
	// zero when Copilot reported no time, and life how long it lives in all.
	expires time.Time
	life    time.Duration
	// usageDue is set from a silent turn's model call to its usage, which can
	// come after the turn's end.
	usageDue bool
	// turn is the silent turn, from before its message is sent until its end;
	// nil when none runs.
	turn *silentTurn
}

// silentTurn is the turn of one message. done is closed at its end, or when it
// becomes a real turn.
type silentTurn struct {
	step  silentStep
	began time.Time
	done  chan struct{}
	limit *time.Timer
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
	if c.closed || c.turnRunning || c.keep.over || c.hooks.KeepCache == nil || c.keep.expires.IsZero() {
		return
	}
	if wait := time.Until(c.keep.expires) - c.keep.lead(); wait > 0 {
		c.keep.timer = time.AfterFunc(wait, c.keepCache)
	}
}

// lead is how long before the expiry the message goes.
func (k *keepState) lead() time.Duration { return min(keepLead, k.life/4) }

// newWaitLocked starts the count of the messages again.
func (c *conversation) newWaitLocked() { c.keep.sent, c.keep.over = 0, false }

// dropCacheLocked forgets the cache of the main agent's last model call: the
// next call does not read it.
func (c *conversation) dropCacheLocked() {
	c.stopKeepLocked()
	c.keep.expires = time.Time{}
}

func (c *conversation) stopKeepLocked() {
	if c.keep.timer != nil {
		c.keep.timer.Stop()
		c.keep.timer = nil
	}
}

// keepCache sends the message, unless the time for it is over: the machine
// slept, or something held the message for too long.
func (c *conversation) keepCache() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.keep.timer = nil
	if c.closed || c.turnRunning || c.keep.over || time.Until(c.keep.expires) < c.keep.lead()/2 {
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
	return c.subagentWorksLocked()
}

func (c *conversation) subagentWorksLocked() bool {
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
	t := &silentTurn{began: time.Now(), done: make(chan struct{})}
	t.limit = time.AfterFunc(silentLimit, func() { c.checkSilent(t) })
	c.keep.turn = t
	return t
}

// checkSilent ends the wait when the silent turn t takes longer than
// silentLimit. It looks again until t ends: one that hangs is aborted once
// nothing else runs that the abort would end too.
func (c *conversation) checkSilent(t *silentTurn) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.keep.turn != t {
		return
	}
	// Until a call starts there is no stall watch. Give a message that
	// joined the full wait of its own, then report that it did not arrive.
	if t.step <= silentTaken && c.showsLocked() && !c.turnBegun && !c.stopPendingLocked() {
		if !c.turnRunning { // the send is still on its way
			t.limit.Reset(silentLimit)
			return
		}
		if left := silentLimit - time.Since(c.turnAt); left > 0 {
			t.limit.Reset(left)
			return
		}
		c.endSilentLocked(false, time.Now())
		if c.turnErr == "" {
			c.turnErr = "Copilot did not start the model call for your message."
			c.turnFailure = agentapi.TurnFailure{Kind: agentapi.ErrorOther}
		}
		c.finishTurnLocked(nil, time.Now())
		return
	}
	// A wake-up waits for this turn to end. If Copilot took the message but
	// never began the call, no stall watch will end it. Give the result its
	// usual wait without aborting the work that Copilot may still report.
	if t.step == silentSent || t.step == silentAnswered || t.step == silentTaken && c.wake != nil {
		c.endSilentLocked(t.step == silentAnswered, time.Now())
		return
	}
	c.keep.over = true
	t.limit.Reset(silentLimit)
	if c.turnRunning || c.subagentWorksLocked() || c.backgroundTasks != nil && slices.ContainsFunc(c.backgroundTasks.Tasks, agentapi.BackgroundTask.Running) {
		return
	}
	log.Warn("copilot turn that keeps the cache active hangs; ending it", "conversation", c.id)
	sess := c.sess
	c.goOwned("copilot silent turn abort", nil, func(ctx context.Context) {
		ctx, cancel := context.WithTimeout(ctx, webStopRPCWait)
		defer cancel()
		if err := sess.Abort(ctx); err != nil {
			log.Warn("copilot silent turn abort failed", "conversation", c.id, "error", errText(err))
		}
	})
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
// turn that shows but that Copilot has not begun, for a subagent's result
// (expectWakeLocked) or the owner's message, still waits for Copilot. One it
// had begun came to its end before the message, and Copilot went on from it with
// no idle.
func (c *conversation) endSilentLocked(answered bool, at time.Time) {
	called := c.silentRunsLocked()
	c.leaveSilentLocked()
	c.tr.kept = nil
	c.assistantIdleSeen = true // the session.idle that follows ends no turn
	if c.wake != nil {
		if called && !answered {
			c.undeliveredLocked(agentapi.TurnFailed, at) // Copilot drops the steers with the call
		}
		c.awaitWakeLocked()
	} else if c.turnBegun {
		c.finishTurnLocked(nil, at)
	}
	c.keep.over = c.keep.over || !answered
	c.armKeepLocked()
}

// awaitIdle waits for the end of the silent turn, if one runs: what needs an
// idle conversation never hears of it. One that takes longer than
// silentPatience, or becomes a real one, is a running turn as any other.
func (c *conversation) awaitIdle(ctx context.Context) error {
	c.mu.Lock()
	t, running := c.keep.turn, c.turnRunning
	c.mu.Unlock()
	if t == nil || running {
		return nil
	}
	select {
	case <-t.done:
		c.mu.Lock()
		defer c.mu.Unlock()
		if !c.turnRunning || c.closed {
			return nil
		}
	case <-time.After(time.Until(t.began.Add(silentPatience))):
	case <-ctx.Done():
		return ctx.Err()
	}
	return agentapi.ErrBusy
}

// join sends the owner's message msg, which came during a silent turn, into that
// turn: Copilot has it at once, as in any running turn. The turn shows from then
// on. Copilot answers msg in it, or in a turn of its own after it. idles is
// the count of the turns that ended before msg came.
func (c *conversation) join(ctx context.Context, msg copilot.MessageOptions, idles int, accepted func(id string)) error {
	if err := c.steer(ctx, msg, accepted); err != nil {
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
	switch d := ev.Data.(type) {
	case *rpc.UserMessageData:
		if keepsCache(d) {
			if fresh {
				c.silentTakenLocked(ev, d)
			}
			return true
		}
		if fresh && deref(d.Source) == "" && (d.IsAutopilotContinuation == nil || !*d.IsAutopilotContinuation) {
			c.newWaitLocked()
		}
	case *rpc.SystemNotificationData:
		if fresh && workEnded(d.Kind) {
			c.newWaitLocked()
		}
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
			if !c.showsLocked() {
				return !c.turnRunning
			}
			c.leaveSilentLocked() // the owner's message reached Copilot first
		}
		return false
	}
	switch d := ev.Data.(type) {
	case *rpc.AssistantTurnStartData:
		if t.step == silentTaken {
			t.step, c.keep.usageDue = silentAsked, true
			c.emitItemsLocked(ev)
			return true
		}
		// Another model call: the news of a subagent, or a steer.
		c.leaveSilentLocked()
		c.tr.kept = nil
		return false
	case *rpc.SystemNotificationData:
		if workEnded(d.Kind) {
			c.joinSilentLocked(t)
		}
		return false
	case *rpc.UserMessageData:
		if steers(d) {
			c.joinSilentLocked(t)
		} else {
			c.leaveSilentLocked() // the message starts its own turn
		}
		return false
	case *rpc.ToolExecutionStartData:
		c.strayLocked()
		return false
	case *rpc.AssistantMessageData:
		if !c.tr.kept.silent(d) {
			c.strayLocked()
			return false
		}
		c.emitItemsLocked(ev)
		if c.tr.kept.answered {
			t.step = silentAnswered
		}
		return true
	case *rpc.AssistantTurnEndData:
		c.emitItemsLocked(ev)
		return true
	case *rpc.AbortData:
		return !c.stopPendingLocked()
	case *rpc.AssistantIdleData:
		aborted := d.Aborted != nil && *d.Aborted
		answered := t.step == silentAnswered && !aborted
		if aborted && c.stopPendingLocked() || !answered && c.showsLocked() {
			// The owner's Stop, or the failure, ends the turn that shows too.
			c.leaveSilentLocked()
			c.keep.over = true
			return false
		}
		c.endSilentLocked(answered, ev.Timestamp)
		return true
	case *rpc.SessionIdleData:
		if t.step == silentAnswered {
			c.endSilentLocked(true, ev.Timestamp)
		}
		return false
	case *rpc.SessionErrorData:
		if t.step == silentAnswered || c.showsLocked() {
			return false
		}
		c.emitItemsLocked(ev)
		return true
	case *rpc.ModelCallFailureData, *rpc.AssistantTurnRetryData,
		*rpc.AssistantIntentData, *rpc.AssistantReasoningData, *rpc.AssistantReasoningDeltaData, *rpc.AssistantMessageStartData,
		*rpc.AssistantMessageDeltaData, *rpc.AssistantStreamingDeltaData, *rpc.AssistantToolCallDeltaData:
		return true
	}
	return false
}

// showsLocked reports whether the owner's message joined the silent turn, so
// that a failure is that of the turn that shows. The steer is on the list
// before Send returns: its error and idle can arrive that early too. The
// wake-up and a prompt sent before Copilot took uam's message are separate.
func (c *conversation) showsLocked() bool {
	return (c.turnRunning || c.sending > 0) && c.wake == nil && len(c.steers) > 0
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

// joinSilentLocked makes the silent turn t a real one for a steer or the news
// of a subagent or shell: Copilot reports what a model call takes just after
// the call's start, and that call answers it.
func (c *conversation) joinSilentLocked(t *silentTurn) {
	if t.step != silentAnswered {
		c.realTurnLocked()
	}
}

// strayLocked makes the silent turn a real one because the agent did more than
// it was asked. That ends the wait: the next message could start work again.
// Work for the news of a subagent or shell is no such thing.
func (c *conversation) strayLocked() {
	c.keep.over = c.keep.over || !c.tr.news
	c.realTurnLocked()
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

// workEnded reports whether kind tells the main agent of a subagent or shell
// that ended.
func workEnded(kind rpc.SystemNotification) bool {
	switch kind.(type) {
	case *rpc.SystemNotificationAgentCompleted, *rpc.SystemNotificationAgentIdle, *rpc.SystemNotificationShellCompleted, *rpc.SystemNotificationShellDetachedCompleted:
		return true
	}
	return false
}

// keepUsageLocked takes over the cache that the main agent's model call d, made
// at at, left. Only a time that Copilot reports counts: a wrong guess would pay
// for the whole context with each message. So would a cache that is lost: a
// silent call ends the wait when it read less than four fifths of what it has in
// common with the call before, which had before tokens. A part always comes from
// the cache: other conversations begin with it too.
func (c *conversation) keepUsageLocked(d *rpc.AssistantUsageData, at time.Time, before int64) {
	k := &c.keep
	k.expires = time.Time{}
	if e2eCacheTTL > 0 || d.CacheExpiresAt != nil && (d.IsByok == nil || !*d.IsByok) {
		k.expires = c.usage.CacheExpiresAt
		k.life = k.expires.Sub(at)
	}
	if k.usageDue && e2eCacheTTL == 0 {
		k.over = k.over || d.CacheReadTokens == nil || *d.CacheReadTokens*5 < min(orZero(d.InputTokens), before)*4
	}
	k.usageDue = false
	if !c.turnRunning && k.turn == nil {
		c.armKeepLocked() // the usage came after the turn's end
	}
}

// keptMessage is a message that keeps the cache active, until the end of its
// answer: the note shows with it, so a message that got none leaves nothing.
type keptMessage struct {
	note agentapi.Item
	// asked is set once its model call runs, and ended once that call is over
	// with no answer. real is set when the call answers something else too,
	// answered once a part of the answer is there, and failed by an error
	// before that.
	asked, ended, real, answered, failed bool
	// text and parts are the answer so far: Copilot can report the answer of
	// one model call in several messages.
	text  string
	parts []copilot.SessionEvent
}

// silent reports whether d, the next part of the answer, leaves it one that
// says nothing: no tool, and no more than the ok that uam asked for.
func (k *keptMessage) silent(d *rpc.AssistantMessageData) bool {
	if k == nil || k.ended || k.real || len(d.ToolRequests) > 0 {
		return false
	}
	text := strings.TrimSpace(k.text + d.Content)
	return text == "" || strings.EqualFold(text[:min(len(text), 2)], "ok") && utf8.RuneCountInString(text) <= silentAnswer
}

// callBegins notes that a model call of the main agent begins: the one that
// answers the message, or a later one.
func (t *transcript) callBegins() {
	t.news = false
	if k := t.kept; k != nil && (k.asked || k.failed) {
		t.kept = nil
	} else if k != nil {
		k.asked = true
	}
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
			k.real = k.real || !k.answered
		} else {
			t.kept = nil
		}
	case *rpc.SystemNotificationData:
		if workEnded(d.Kind) {
			t.news = true
			if k != nil {
				k.real = k.real || !k.answered
			}
		}
	case *rpc.AssistantTurnStartData:
		t.callBegins()
	case *rpc.AssistantMessageData:
		if k == nil || !k.asked || k.ended {
			// Copilot's own message that reads the result of a subagent comes
			// before the call that it is for.
			return nil, false
		}
		silent := k.silent(d)
		if !k.answered && (!silent || strings.TrimSpace(d.Content) != "") {
			k.answered = true
			out = append(out, k.note)
		}
		if silent {
			k.text += d.Content
			k.parts = append(k.parts, ev)
			return out, true
		}
		t.kept = nil
		for _, part := range k.parts { // the answer shows as a whole
			out = append(out, t.items(part)...)
		}
	case *rpc.AssistantTurnEndData:
		t.news = false
		if k != nil && k.answered {
			t.kept = nil
		} else if k != nil {
			k.ended = k.asked
		}
	case *rpc.SessionWarningData:
		// One about a message of the owner's shows, whatever the turn.
		return nil, k != nil && !k.real && !k.answered && d.WarningType != steerNotDelivered
	case *rpc.SessionErrorData:
		if k == nil || k.real || k.answered {
			return nil, false
		}
		if k.failed { // the next one is not the message's
			t.kept = nil
			return nil, false
		}
		k.failed = true
		return nil, true
	case *rpc.AbortData:
		t.kept = nil
	}
	return out, false
}
