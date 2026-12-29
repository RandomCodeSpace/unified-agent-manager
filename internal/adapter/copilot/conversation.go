package copilot

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// conversation is one open Copilot session. Every Emit happens under mu and
// only while the conversation is open, so nothing is delivered after Close.
type conversation struct {
	p      *webProvider
	client sdkClient
	sess   sdkSession
	id     string
	sink   agentapi.EventSink
	hooks  agentapi.ToolHooks
	// notesWait is set while the turn the CLI's own note started has yet to
	// give the main agent uam's notes (userPromptSubmitted).
	notesWait atomic.Bool
	// skillDirs are uam's built-in skill folders; reading a file in them
	// needs no approval (preToolUse).
	skillDirs []string
	// bareSentBack is set while the agent re-asks a question uam sent back
	// for not saying why it asks (sendBareQuestionBack).
	bareSentBack atomic.Bool

	// ctx ends with the conversation (endLocked calls end): what uam does to
	// the session by itself, and not for a caller, runs under it (goOwned).
	// acting counts those calls in flight, which the detach waits for (begin).
	ctx    context.Context
	end    context.CancelFunc
	acting sync.WaitGroup

	mu          sync.Mutex
	closed      bool
	shutdownErr error // the CLI's reason if the session ended during Open
	withdrawErr error // last failed background permission withdrawal, reported by Close
	pending     map[string]*interaction
	tokenSeen   map[string]bool
	// tokenOrder holds tokenSeen's IDs oldest first, so only the last
	// maxTokenSeen usage events stay remembered for the conversation.
	tokenOrder []string
	// callModels is the model of each model call in flight, by agent and
	// turn (model_calls.go).
	callModels map[string]callModel
	// links pairs user_input.requested and elicitation.requested events
	// with their callbacks by request ID.
	links            requestLinks
	stoppedSubagents map[string]bool
	// shellDirs has the folder a shell call starts in, by the call (noteShellDir).
	shellDirs     map[string]string
	assistedRules string // OpenRequest.AssistedInstructions
	assistedModel string // the reviewer of the assisted mode last applied, "" in manual
	tr            *transcript
	subs          *subagentLog
	turnErr       string
	turnFailure   agentapi.TurnFailure // what came with turnErr; read only while it is set
	rateReset     time.Time            // the reset a Fusion offer of this turn reported; zero for none
	idles         int
	// Once the provider reports foreground idle, session.idle is only its
	// broader background-work boundary and must not end another turn.
	assistantIdleSeen bool
	autopilotTurn     bool
	// taskCompleted marks a main-agent session.task_complete in the current
	// turn: the session.idle that follows ends an autopilot run even though
	// it still reports the autopilot mode.
	taskCompleted bool
	// autopilotStopped marks a main-agent session.autopilot_stopped in the
	// current turn (CLI 1.0.103+): the run is over, so its assistant.idle
	// ends the turn without waiting for a session.idle that an attached
	// shell withholds.
	autopilotStopped bool
	// emptyContinuation is the ID of the main agent's latest automatic
	// continuation while it has given neither text nor a tool call.
	// emptyStop is the one uam aborted for that at its assistant.idle: the
	// run ends there, completed, instead of being continued to the CLI's
	// limit with nothing to show.
	emptyContinuation, emptyStop string
	completion                   *agentapi.TaskCompletion
	completionReady              bool
	foregroundIdle               bool
	// turnRunning is set from a foreground turn's start until its end. Send
	// refuses a prompt while it is: the CLI holds any prompt sent during a
	// turn until session.idle, which never comes while a background shell runs.
	turnRunning bool
	// turnBegun is set once Copilot began a model call of the running turn: one
	// that uam started for a message or a result can still wait for that.
	turnBegun bool
	// unsettled is open from a turn's start until the main agent's
	// session.idle or conversation shutdown. Between assistant.idle and
	// session.idle the CLI refuses rewind and workspace-diff as busy.
	unsettled chan struct{}
	// compaction is the main conversation's compaction in progress.
	compaction compactionState
	// cacheBreaks counts the prompt cache breaks since the last turn ended,
	// by primary reason; cacheBreakTokens totals their prior cached tokens.
	cacheBreaks      map[string]int
	cacheBreakTokens int
	// reconnects counts the CLI's confirmed model WebSocket reconnects since
	// the last turn ended (session.info transport_reconnect, CLI 1.0.122).
	reconnects int
	// modelRetries counts the CLI's own retries of a model call since the
	// last turn ended, by reason (assistant.turn_retry).
	modelRetries map[string]int
	// streamed is what each agent's current model call has given so far.
	streamed map[string]*streamedText
	// turnAt is when the running turn started. sending counts prompts on
	// their way to the CLI, which Stop treats as a running turn.
	turnAt  time.Time
	sending int
	// lastEvent and lastEventAt are the latest session event's kind and
	// arrival, for the report of a stop the CLI did not confirm.
	lastEvent   string
	lastEventAt time.Time
	// stopping is the running turn's pending stop check, and stopNote the
	// cancelled turn's note when uam ends the turn itself (stop.go).
	stopping *stopWatch
	stopNote string
	// modelWaitAt is the last main-agent event during a pending model
	// request, zero otherwise. stall watches the running turn (stall.go).
	modelWaitAt time.Time
	stall       stallState
	// modeOps counts execution mode choices (ensureExecutionMode), so a
	// mode reset Stop deferred does not override a later one.
	modeOps uint64
	// The latest ordinary main-agent user item and its exact native boundary.
	turnChangeUser, turnChangeEvent string
	// idleUnresolved marks a main-agent assistant.idle seen while the mode
	// was autopilot or unknown. The CLI withholds session.idle, and with it
	// the autopilot continuation, while background work runs, so a read
	// showing a non-autopilot mode or a running attached shell ends the turn
	// instead.
	idleUnresolved         bool
	backgroundTasks        *agentapi.BackgroundTasks
	schedules              scheduleReads
	execution              *agentapi.ExecutionState
	executionRevision      uint64
	plans                  planVersions
	planStopped            bool   // Stop/end refuses late callbacks from the same foreground turn
	planEpoch              uint64 // expiry/new foreground turn invalidates outside-lock plan reads
	planPath               string
	planVersion            uint64
	lastPlanChange         string
	planReading, planAgain bool
	mcpStatus              agentapi.MCPStatusSnapshot
	mcpRevision            uint64
	sandbox                sandboxSeen
	control                sync.Mutex
	// agent is the selected custom agent's ID, "" for the default agent;
	// written under control and mu.
	agent            string
	reportEmptyTasks bool
	// stopRefused holds the shells the CLI refused to stop while listing
	// them as running. shortcut: kept in memory, so a reopened conversation
	// lists such a shell as running until a stop is refused again.
	stopRefused map[string]bool
	// turnModel is the model of the turn's latest main-agent model call.
	turnModel string
	// act is the running turn's live activity (activity.go).
	act activity
	// fusion is the route of the turn Copilot Fusion runs (fusion_events.go);
	// it comes before the turn starts, so the activity's reset keeps it.
	fusion *agentapi.Fusion
	// standardPick is the model Fusion Standard picked for the conversation:
	// it picks once and reports no route per turn, so each turn shows it. A
	// resumed conversation reads it back from the journal (fusion_events.go).
	standardPick *agentapi.Fusion
	// standardPickLive is set once a live event decided standardPick, so
	// the journal's older answer no longer applies.
	standardPickLive bool
	// phase is the running turn's model calls and tools in flight (phase.go).
	phase phaseState
	// todos is the todo list and its reads (todos.go).
	todos todoReads
	// byom is what the session has of the custom models.
	byom registered
	// limiting serializes limitModels; it is taken before mu. allowed is the
	// list the session got last, nil for none; limited is set while it can
	// have one, limitFailed after an update that failed. reviewer is the
	// model that can review requests: assistedModel, or the one a change not
	// confirmed yet asked for. All guarded by mu.
	limiting             sync.Mutex
	allowed              []string
	limited, limitFailed bool
	reviewer             string
	// selected is the model this client last selected: at create or by
	// SetModel; "" until then on a resumed session.
	selected string
	// selection is the Task's complete model selection, which agent changes
	// keep (agent.go); nil while unknown. Guarded by mu.
	selection *modelSelection
	// tools gates the session's uam tools, uamTools; nil when it has none.
	tools    *toolGate
	uamTools []copilot.Tool
	// usage is the latest main-agent context report, kept so a model call's
	// cache report can be sent with it.
	usage agentapi.Context
	// nanoAIU is the conversation's cost so far in nano-AI units: the
	// session total the CLI last recorded plus each model call reported
	// since. usageSent is what was last emitted.
	nanoAIU, usageSent float64
	// totalKnown and modelsKnown are set once nanoAIU and models start from a
	// total of the CLI, and firstCall is the time of the first model call
	// counted here (joinRecordLocked).
	totalKnown, modelsKnown bool
	firstCall               time.Time
	// models is the conversation's use by model, a subagent's included;
	// modelsChanged is set while a change is not yet emitted.
	models        map[string]modelUse
	modelsChanged bool
	// steers includes sends in flight so idle can record their outcome before
	// the CLI returns the message ID. Accepted, unused steers remain here.
	steers []*steer
	// steering counts Steer calls in flight. While one is, seen records the
	// main-agent user messages the CLI used, because a steer can be used
	// before the Send that carried it returns its message ID.
	steering int
	seen     map[string]bool
	// watch holds the agents only session.tasks.list can settle: a finished
	// one that may take follow-ups, and one running a follow-up, keyed to the
	// time the follow-up was sent. listing is set while a read runs; relist
	// asks it for one more.
	watch           map[string]time.Time
	listing, relist bool
	// retryTasks reads the list again webTasksRetry after a failed read.
	retryTasks *time.Timer
	// retryMode reads the mode again modeWait after a failed read, while the
	// end of the turn waits for it (retryModeLocked).
	retryMode *time.Timer
	modeWait  time.Duration
	// wake ends the turn uam started for a background subagent's result if
	// Copilot does not start it (expectWakeLocked).
	wake *time.Timer
	// keep keeps the prompt cache active while subagents work (keep_cache.go).
	keep keepState
	// taskRPC orders task-list reads and follow-up sends, so a list read from
	// before a send never overwrites the follow-up it started.
	taskRPC sync.Mutex
	// aside cancels the wait of the aside question in flight (aside.go).
	aside context.CancelFunc
}

func (c *conversation) ID() string { return c.id }

func (c *conversation) isClosed() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed
}

// begin reports whether the conversation is still open, for a goroutine about
// to act on the session by itself. The session is not detached before that one
// calls c.acting.Done, so nothing it does comes after Close.
func (c *conversation) begin() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if !c.closed {
		c.acting.Add(1)
	}
	return !c.closed
}

// goOwned runs f, named what in the log, on a goroutine of its own that ends
// with the conversation: f does not start once the conversation has ended, its
// ctx ends with it, and the detach waits for it (begin). order, unless nil, is
// a lock that f runs under. A caller's call that hangs can hold it, so Close
// does not wait for an f that has not got it yet.
func (c *conversation) goOwned(what string, order *sync.Mutex, f func(ctx context.Context)) {
	go func() {
		defer log.Recover(what, &c.mu, &c.p.mu)
		if order != nil {
			order.Lock()
			defer order.Unlock()
		}
		if !c.begin() {
			return
		}
		defer c.acting.Done()
		f(c.ctx)
	}()
}

func (c *conversation) emitLocked(e agentapi.Event) {
	if e.Kind == agentapi.EventSubagent {
		c.emitTodosLocked() // uam's row for it (subagentTodo)
	}
	if !c.closed {
		c.sink.Emit(e)
	}
}

// SetTitle names the session with session.name.set. The CLI records the name
// as set by the user, so neither it nor the terminal CLI renames it later.
func (c *conversation) SetTitle(ctx context.Context, title string) error {
	if c.isClosed() {
		return agentapi.ErrClosed
	}
	if err := c.sess.SetName(ctx, title); err != nil {
		c.p.poke()
		return fmt.Errorf("copilot rename: %s", errText(err))
	}
	return nil
}

func (c *conversation) Diff(ctx context.Context) ([]agentapi.FileDiff, error) {
	return c.nativeDiff(ctx)
}

func (c *conversation) Close(ctx context.Context) error {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil
	}
	// The detach is due before anything can reopen the conversation.
	detached := c.p.detachStarted(c.id)
	perms := c.endLocked(nil)
	c.mu.Unlock()
	return c.release(ctx, perms, detached)
}

// release lets go of a conversation that has ended locally (endLocked): it is
// no longer tracked, the permission requests perms are answered as
// unavailable, and its SDK session detaches once what uam does to it has ended
// (begin), all within webStopTimeout. detached, from detachStarted before the
// conversation ended, is called once the detach returns.
func (c *conversation) release(ctx context.Context, perms []string, detached func()) error {
	c.p.forget(c)
	ctx, cancel := context.WithTimeout(ctx, webStopTimeout)
	defer cancel()
	withdrawErr := answerNobody(ctx, c.sess, perms)
	done := make(chan error, 1)
	go func() {
		defer log.Recover("copilot conversation release", &c.mu, &c.p.mu)
		defer detached()
		c.acting.Wait()
		err := c.sess.Disconnect()
		if err == nil {
			if releaseErr := c.p.recordUsageSession(c.client, c.id, false); releaseErr != nil {
				log.Warn("release copilot usage ownership failed", "conversation", c.id, "error", releaseErr)
				err = fmt.Errorf("release usage ownership: %w", releaseErr)
			}
		}
		// No background withdrawal can write withdrawErr after acting.Wait.
		done <- errors.Join(withdrawErr, c.withdrawErr, err)
	}()
	select {
	case err := <-done:
		if err != nil {
			c.p.poke()
			return fmt.Errorf("close copilot conversation: %s", errText(err))
		}
		return nil
	case <-ctx.Done():
		c.p.poke()
		return errors.Join(withdrawErr, fmt.Errorf("close copilot conversation: %w", ctx.Err()))
	}
}

// sessionShutDownLocked takes over the totals of a session the CLI ended, and
// ends the conversation when an error ended it.
func (c *conversation) sessionShutDownLocked(d *rpc.SessionShutdownData) {
	c.usageTotalLocked(d.TotalNanoAiu, shutdownModels(d))
	if d.ShutdownType != rpc.ShutdownTypeError {
		return
	}
	reason := "Copilot session shut down"
	if d.ErrorReason != nil {
		reason += ": " + clip(displaytext.Sanitize(*d.ErrorReason), maxErrorText)
	}
	c.shutdownErr = fmt.Errorf("%w: %s", agentapi.ErrClosed, reason)
	if c.sess == nil {
		// Open still owns the session. It will detach once it has the
		// handle and return the failure to the caller.
		c.endLocked(nil)
		return
	}
	// Released as detach does it, off the event goroutine: the detach
	// is due before the exit lets anything reopen the session. The CLI
	// ended the session, so no permission request waits on an answer.
	detached := c.p.detachStarted(c.id)
	c.exitLocked(reason)
	c.p.forget(c)
	go func() {
		defer log.Recover("copilot shut down session release", &c.mu, &c.p.mu)
		if err := c.release(context.Background(), nil, detached); err != nil {
			log.Warn("copilot session shut down: detaching it failed", "conversation", c.id, "error", err)
		}
	}()
}

func (c *conversation) exit(reason string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.exitLocked(reason)
}

func (c *conversation) exitLocked(reason string) {
	c.endLocked(&agentapi.Event{Kind: agentapi.EventExit, Error: reason})
}

// endLocked closes the conversation here, whatever ends it, and reports exit,
// an EventExit, unless it is nil. Nothing it started runs on: its timers, its
// tools' calls, its reads and an aside question stop, and what waits for the
// owner is withdrawn. It returns the permission request ids the CLI may still
// be waiting on.
func (c *conversation) endLocked(exit *agentapi.Event) []string {
	if c.closed {
		return nil
	}
	c.releaseTurnLocked()
	perms := c.expireLocked()
	c.plans = planVersions{}
	c.endIdleLocked()
	if exit != nil {
		c.emitLocked(*exit)
	}
	c.stopSchedulesLocked()
	c.releaseIdleWaitersLocked()
	c.stopWakeLocked()
	c.stopKeepLocked()
	c.leaveSilentLocked()
	for _, timer := range []*time.Timer{c.stall.timer, c.retryTasks, c.retryMode, c.todos.timer} {
		if timer != nil {
			timer.Stop()
		}
	}
	c.stall.timer, c.retryTasks, c.retryMode, c.todos.timer = nil, nil, nil, nil
	if c.stopping != nil {
		c.stopping.timer.Stop()
	}
	if c.tools != nil {
		c.tools.stop()
	}
	if c.aside != nil {
		c.aside()
	}
	if c.end != nil {
		c.end()
	}
	c.p.journals.closed(c.id)
	c.closed = true
	return perms
}

// endIdleLocked reports idle subagents as completed when the conversation
// ends: without a live task list nothing says they still take follow-ups.
func (c *conversation) endIdleLocked() {
	for _, id := range c.subs.order {
		if sa := c.subs.byID[id]; sa.Status == agentapi.SubagentIdle {
			sa.Status = agentapi.SubagentCompleted
			v := sa.Snapshot()
			c.emitLocked(agentapi.Event{Kind: agentapi.EventSubagent, Subagent: &v})
		}
	}
	clear(c.watch)
}
