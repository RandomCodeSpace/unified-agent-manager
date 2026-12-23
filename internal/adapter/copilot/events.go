package copilot

import (
	"cmp"
	"context"
	"maps"
	"slices"
	"strings"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// onEvent runs on the SDK's event goroutine, which stalls the whole CLI
// connection while it runs; it only updates state and emits. Subagent events
// arrive on the same stream with the envelope agentId; they are tagged with
// it so they never enter the main transcript or end the main turn.
func (c *conversation) onEvent(ev copilot.SessionEvent) {
	var after func()
	c.mu.Lock()
	defer func() {
		c.mu.Unlock()
		if after != nil {
			after()
		}
	}()
	if c.closed {
		return
	}
	// Before the open knows the ID, nothing can have read the journal.
	if c.id != "" && (ev.Ephemeral == nil || !*ev.Ephemeral) {
		c.p.journals.changed(c.id)
	}
	c.lastEvent, c.lastEventAt = string(ev.Type()), time.Now()
	if c.tools != nil {
		c.tools.observe(ev)
	}
	agentID := agentOf(ev)
	if agentID == "" {
		c.noteModelWaitLocked(ev)
	} else {
		c.noteSubagentWaitLocked(ev, agentID)
	}
	completionCtx, newCompletionEvent := c.tr.completions.observe(ev)
	c.observeCompactionLocked(ev, agentID)
	// The main agent went on after an error, so the error did not end the
	// turn and must not fail it. An autopilot stop has already ended the run.
	if agentID == "" && newCompletionEvent && c.turnErr != "" && !c.autopilotStopped {
		switch ev.Data.(type) {
		case *rpc.AssistantTurnStartData, *rpc.AssistantMessageData, *rpc.ToolExecutionStartData:
			c.turnErr = ""
		}
	}
	c.observePhaseLocked(ev, agentID)
	c.observeModelCallLocked(ev, agentID)
	if c.observeFusionLocked(ev) || c.observeActivityLocked(ev, agentID) {
		return
	}
	if c.observeTodosLocked(ev, agentID) {
		return
	}
	if c.observeMCPStatusLocked(ev, agentID) {
		return
	}
	if d, ok := ev.Data.(*rpc.SessionAutopilotStoppedData); ok && agentID == "" {
		c.autopilotStoppedLocked(d, ev.Timestamp)
	}
	switch d := ev.Data.(type) {
	case *rpc.SessionSandboxStateChangedData:
		c.publishSandboxLocked(d.Incarnation, d.Revision, sandboxState(d.Config, d.ConfigSource, d.DisabledForSession, d.SessionOverride))
		return
	case *rpc.SessionModelChangeData:
		if agentID == "" {
			c.standardPick, c.standardPickLive = nil, true
			c.autoModelSelectionLocked(d)
		}
		// The notices an agent's model change held show unless this change
		// restored the model before it (agentModelNotices).
		for _, it := range c.tr.items(ev) {
			c.emitLocked(agentapi.Event{Kind: agentapi.EventItem, Item: &it})
		}
		return
	case *rpc.AutoModeSwitchRequestedData, *rpc.AutoModeSwitchCompletedData:
		// The callback lacks RequestID: these notifications cannot identify
		// which private question to settle and must never dismiss another.
		return
	case *rpc.SessionPlanChangedData:
		if agentID != "" || ev.ID != "" && ev.ID == c.lastPlanChange {
			return
		}
		c.lastPlanChange = ev.ID
		c.planVersion++
		c.emitLocked(agentapi.Event{Kind: agentapi.EventPlanPath, PlanVersion: c.planVersion})
		c.checkPlanLocked()
	case *rpc.SessionScheduleCreatedData, *rpc.SessionScheduleCancelledData, *rpc.SessionScheduleRearmedData:
		c.checkSchedulesLocked()
		return
	case *rpc.AssistantMessageDeltaData:
		c.streamedLocked(agentID, d.MessageID)
		c.emitLocked(deltaEvent(agentID, d.MessageID, agentapi.ItemAssistant, d.DeltaContent))
		return
	case *rpc.AssistantReasoningDeltaData:
		c.tr.streamedReasoning(agentID)
		c.streamedLocked(agentID, reasoningItemID(d.ReasoningID))
		c.emitLocked(deltaEvent(agentID, reasoningItemID(d.ReasoningID), agentapi.ItemReasoning, d.DeltaContent))
		return
	case *rpc.AssistantUsageData:
		if ev.ID != "" {
			if c.tokenSeen[ev.ID] {
				return
			}
			if c.tokenSeen == nil {
				c.tokenSeen = map[string]bool{}
			}
			c.tokenSeen[ev.ID] = true
			c.tokenOrder = append(c.tokenOrder, ev.ID)
			if len(c.tokenOrder) > maxTokenSeen {
				delete(c.tokenSeen, c.tokenOrder[0])
				c.tokenOrder = c.tokenOrder[1:]
			}
		}
		if tokens := modelTokens(ev, d); tokens != nil {
			if d.IsByok != nil && *d.IsByok {
				tokens.Model = c.p.customSelection(d.Model, c.selected)
			}
			c.emitLocked(agentapi.Event{Kind: agentapi.EventTokens, Tokens: tokens})
		}
		// The account's quotas as of this call, a subagent's included.
		c.p.noteQuota(d.QuotaSnapshots)
		if agentID == "" {
			// Reported with the next context report.
			c.usage.CacheExpiresAt = cacheExpiry(ev.Timestamp, d)
		}
		if agentID == "" && d.Model != "" {
			c.turnModel = d.Model
			if d.IsByok != nil && *d.IsByok {
				c.turnModel = c.p.customSelection(d.Model, c.selected)
			}
		}
		if agentID == "" && d.InputTokens != nil && *d.InputTokens >= 0 {
			// Input tokens include those read from and written to the cache.
			c.usage.Prompt, c.usage.Cached = *d.InputTokens, 0
			if d.CacheReadTokens != nil {
				c.usage.Cached = min(max(*d.CacheReadTokens, 0), *d.InputTokens)
			}
			c.emitContextLocked()
		}
		if c.firstCall.IsZero() {
			// One without a time can be in any record: it was before them all.
			c.firstCall = cmp.Or(ev.Timestamp, time.Unix(0, 0))
		}
		// Every call costs, a subagent's included.
		if d.CopilotUsage != nil && d.CopilotUsage.TotalNanoAiu > 0 {
			c.nanoAIU += d.CopilotUsage.TotalNanoAiu
			c.emitUsageLocked()
		}
		c.countModelCallLocked(d)
		c.emitModelsLocked()
		if sa, ok := c.subs.count(ev); ok {
			c.emitLocked(agentapi.Event{Kind: agentapi.EventSubagent, Subagent: &sa})
		}
		return
	case *rpc.PromptCacheBreakData:
		// Counted only, a subagent's too: the prefix is billed again.
		if c.cacheBreaks == nil {
			c.cacheBreaks = map[string]int{}
		}
		c.cacheBreaks[cacheBreakReason(d.PrimaryReason, c.cacheBreaks)]++
		c.cacheBreakTokens += int(max(d.FrontierTokens, 0))
		return
	case *rpc.SessionUsageCheckpointData:
		// The CLI's session-wide total, which the next reopen reads back.
		if d.TotalNanoAiu >= 0 {
			c.nanoAIU, c.totalKnown = d.TotalNanoAiu, true
			c.emitUsageLocked()
		}
		c.setModelsLocked(providerModels(d.ProviderModelMetrics))
		c.emitModelsLocked()
		return
	case *rpc.SessionUsageInfoData:
		if agentID == "" && d.CurrentTokens >= 0 && d.TokenLimit > 0 {
			c.usage.Used, c.usage.Limit = d.CurrentTokens, d.TokenLimit
			c.emitContextLocked()
		}
		return
	case *rpc.SessionTitleChangedData:
		c.emitLocked(agentapi.Event{Kind: agentapi.EventTitle, Title: d.Title})
		return
	case *rpc.SkillInvokedData, *rpc.SkillInvokedRefData:
		if load, ok := skillLoad(ev); ok {
			c.emitLocked(agentapi.Event{Kind: agentapi.EventSkill, Skill: &load})
		}
		return
	case *rpc.SubagentStartedData, *rpc.SubagentConfiguredData, *rpc.SubagentCompletedData, *rpc.SubagentFailedData:
		if sa, ok := c.subs.apply(ev); ok {
			if sa.Status == agentapi.SubagentCancelled {
				c.expireSubagentLocked(sa.ID)
			}
			if sa.Status == agentapi.SubagentCompleted && sa.Background {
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
		return
	case *rpc.SessionBackgroundTasksChangedData:
		// Shell changes and follow-up completion both invalidate the task list.
		c.checkTasksLocked()
		return
	case *rpc.UserInputRequestedData:
		// A question event without a tool call adds nothing to its question.
		if call := strings.TrimSpace(deref(d.ToolCallID)); call != "" {
			c.requestedLocked(requestEvent{requestID: d.RequestID, toolCallID: call, agentID: agentID, at: time.Now()})
		}
		return
	case *rpc.ElicitationRequestedData:
		c.requestedLocked(requestEvent{requestID: d.RequestID, toolCallID: strings.TrimSpace(deref(d.ToolCallID)), agentID: agentID, title: elicitTitle(d), at: time.Now()})
		return
	case *rpc.ElicitationCompletedData:
		c.elicitCompletedLocked(d)
		return
	case *rpc.AssistantTurnStartData:
		delete(c.streamed, agentID)
		if agentID == "" {
			c.refreshActiveSchedulesLocked()
		}
		c.tr.stepStart[agentID] = ev.Timestamp
		if agentID == "" && c.fusion == nil && c.standardPick != nil {
			f := *c.standardPick
			c.fusion = &f
			c.emitActivityLocked()
		}
		if agentID == "" {
			if !newCompletionEvent {
				return
			}
			c.startTurnLocked()
			c.completionReady = completionCtx.userID != "" && completionCtx.userID == c.tr.completions.users[""]
		} else if c.resumeSubagentLocked(agentID, ev.Timestamp) {
			c.checkTasksLocked()
		}
		return
	case *rpc.SessionErrorData:
		// Between turns it ends no turn and stays the notice below. One that
		// arrives while a prompt is on its way belongs to that prompt's turn.
		if agentID == "" && (c.turnRunning || c.sending > 0) {
			c.turnErr = turnErrorText(d)
			c.turnFailure = turnFailure(d)
		}
	case *rpc.SessionCompactionStartData:
		// Manual (/compact) and automatic compaction both report here.
		if agentID == "" {
			c.compaction = compactionBlocking
			c.emitLocked(agentapi.Event{Kind: agentapi.EventCompaction, Compacting: true})
		}
		return
	case *rpc.SessionCompactionCompleteData:
		// Its notice item follows.
		if agentID == "" {
			c.compaction = compactionNone
			// The context reading follows the compaction at once when its
			// size is reported, not at the next usage report.
			if d.Success && d.PostCompactionTokens != nil && *d.PostCompactionTokens >= 0 {
				c.usage.Used = *d.PostCompactionTokens
				c.emitContextLocked()
			}
			c.emitLocked(agentapi.Event{Kind: agentapi.EventCompaction, Compacted: d.Success, CompactionSummary: deref(d.SummaryContent)})
		}
	case *rpc.UserMessageData:
		if agentID == "" && newCompletionEvent && (d.Delivery == nil || *d.Delivery != rpc.UserMessageDeliverySteering) && (d.IsAutopilotContinuation == nil || !*d.IsAutopilotContinuation) && !stallContinuation(d) && !autopilotNudge(d) {
			c.completionReady = false
		}
		if agentID == "" && (d.Delivery == nil || *d.Delivery != rpc.UserMessageDeliverySteering) && (d.IsAutopilotContinuation == nil || !*d.IsAutopilotContinuation) && !stallContinuation(d) && !autopilotNudge(d) {
			c.turnChangeUser, c.turnChangeEvent = "", ""
			user := ev.ID
			if d.MessageID != nil && *d.MessageID != "" {
				user = *d.MessageID
			}
			if len(user) <= 256 && len(ev.ID) <= 256 {
				c.turnChangeUser, c.turnChangeEvent = user, ev.ID
			}
		}
		if agentID == "" && d.MessageID != nil {
			c.steers = slices.DeleteFunc(c.steers, func(st *steer) bool { return st.id == *d.MessageID })
			if c.steering > 0 {
				c.seen[*d.MessageID] = true
			}
		}
		// A message delivered while idle starts a turn: also a steer that
		// reached the CLI after the idle of the turn it was meant for.
		if agentID == "" && d.Delivery != nil && *d.Delivery == rpc.UserMessageDeliveryIdle {
			c.startTurnLocked()
		}
		if agentID == "" {
			c.emptyContinuation = ""
			if d.IsAutopilotContinuation != nil && *d.IsAutopilotContinuation && (d.Delivery == nil || *d.Delivery != rpc.UserMessageDeliverySteering) {
				c.emptyContinuation = cmp.Or(ev.ID, "continuation")
			}
		}
	case *rpc.AssistantReasoningData:
		if !c.reasonedLocked(agentID, d) {
			return
		}
	case *rpc.AssistantMessageData:
		c.answeredLocked(agentID, d)
		if agentID == "" && (d.Content != "" || len(d.ToolRequests) > 0) {
			c.emptyContinuation = ""
		}
	case *rpc.SessionModeChangedData:
		if agentID == "" {
			c.executionRevision++
			if c.execution == nil {
				c.execution = &agentapi.ExecutionState{}
			}
			next := *c.execution
			next.Mode, next.Known = string(d.NewMode), false
			c.execution = &next
			c.emitLocked(agentapi.Event{Kind: agentapi.EventExecution, Execution: &next})
			if d.NewMode != rpc.SessionModeAutopilot {
				c.autopilotTurn = false
				if c.idleUnresolved {
					// Nothing continues the turn. The read below can fail, and
					// the CLI withholds session.idle while a shell runs.
					c.assistantIdleSeen = true
					c.finishTurnLocked(nil, ev.Timestamp)
				}
			}
			c.checkExecutionLocked()
		}
		return
	case *rpc.SessionAutopilotObjectiveChangedData:
		if agentID == "" {
			c.executionRevision++
			c.checkExecutionLocked()
		}
		return
	case *rpc.AssistantIdleData:
		if agentID != "" {
			return
		}
		if !c.autopilotStopped && (c.autopilotTurn || c.execution != nil && (c.execution.Mode == "autopilot" || c.execution.Mode == "")) && (d.Aborted == nil || !*d.Aborted) {
			if c.emptyContinuation != "" && c.emptyStop == "" && c.turnRunning && c.sess != nil && !c.stopPendingLocked() {
				// The continuation gave nothing: the next would too, up to
				// the CLI's limit. Its aborted idle ends the run.
				c.emptyStop = c.emptyContinuation
				go c.abortEmptyContinuation(c.sess)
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
		c.finishTurnLocked(d.Aborted, ev.Timestamp)
		return
	case *rpc.SessionTaskCompleteData:
		if agentID == "" {
			// The lifecycle signal follows the receipt itself, matched to a
			// turn or not: only an explicit request to continue keeps an
			// autopilot run going. Matching gates the completion facts only.
			c.taskCompleted = completionDecision(d) != agentapi.CompletionRejected
			if newCompletionEvent && c.completionReady && c.turnRunning && completionCtx.generation != 0 && completionCtx.generation == c.tr.completions.generation {
				c.completion = c.tr.completion(ev, d)
			}
		}
	case *rpc.ToolExecutionStartData:
		// Its item follows.
		if agentID == "" {
			c.emptyContinuation = ""
		}
		c.subs.noteCall(agentID, d)
		if sa, ok := c.subs.count(ev); ok {
			c.emitLocked(agentapi.Event{Kind: agentapi.EventSubagent, Subagent: &sa})
		}
	case *rpc.ToolExecutionCompleteData:
		// Its item follows. A failed task call may say why its subagent ended.
		if sa, ok := c.subs.apply(ev); ok {
			c.emitLocked(agentapi.Event{Kind: agentapi.EventSubagent, Subagent: &sa})
		}
	case *rpc.SessionIdleData:
		if agentID == "" {
			c.releaseIdleWaitersLocked()
			c.refreshActiveSchedulesLocked()
			c.fusion = nil // a turn cut off before Fusion said it completed
		}
		// Copilot CLI 1.0.89 reports the autopilot mode on the idle that ends
		// a run after task_complete too; only a task_complete tells them apart.
		if agentID == "" && d.Mode != nil && *d.Mode == rpc.SessionModeAutopilot && (d.Aborted == nil || !*d.Aborted) && !c.taskCompleted {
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
		if agentID == "" && (!c.assistantIdleSeen || c.autopilotTurn || c.idleUnresolved) && (c.taskCompleted || d.Mode == nil || *d.Mode != rpc.SessionModeAutopilot || d.Aborted != nil && *d.Aborted) {
			c.finishTurnLocked(d.Aborted, ev.Timestamp)
			c.autopilotTurn = false
		}
		return
	case *rpc.PermissionRequestedData:
		c.permissionRequestedLocked(d, ev.Timestamp, agentID)
		return
	case *rpc.PermissionCompletedData:
		after = c.permissionCompletedLocked(d)
		return
	case *rpc.SessionShutdownData:
		if d.TotalNanoAiu != nil && *d.TotalNanoAiu >= 0 {
			c.nanoAIU, c.totalKnown = *d.TotalNanoAiu, true
			c.emitUsageLocked()
		}
		c.setModelsLocked(shutdownModels(d))
		c.emitModelsLocked()
		if d.ShutdownType == rpc.ShutdownTypeError {
			reason := "Copilot session shut down"
			if d.ErrorReason != nil {
				reason += ": " + clip(displaytext.Sanitize(*d.ErrorReason), maxErrorText)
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
		return
	}
	for _, it := range c.tr.items(ev) {
		c.emitLocked(agentapi.Event{Kind: agentapi.EventItem, Item: &it})
	}
}

func deltaEvent(agentID, id string, kind agentapi.ItemKind, text string) agentapi.Event {
	return agentapi.Event{Kind: agentapi.EventDelta, Delta: &agentapi.Delta{ItemID: id, Kind: kind, Text: text, AgentID: agentID}}
}

// agentOf returns the envelope's subagent instance ID, or "" for the main
// agent and session-level events.
func agentOf(ev copilot.SessionEvent) string {
	if ev.AgentID == nil {
		return ""
	}
	return *ev.AgentID
}

// nanoPerUnit converts the CLI's nano-AI units to AI units, the unit of the
// catalog's token prices (AI Credits).
const nanoPerUnit = 1e9

// emitContextLocked reports the context once a report gave its limit.
func (c *conversation) emitContextLocked() {
	if c.usage.Limit > 0 {
		usage := c.usage
		c.emitLocked(agentapi.Event{Kind: agentapi.EventContext, Context: &usage})
	}
}

// emitUsageLocked reports the conversation's AI units when they changed.
func (c *conversation) emitUsageLocked() {
	if c.nanoAIU == c.usageSent {
		return
	}
	c.usageSent = c.nanoAIU
	c.emitLocked(agentapi.Event{Kind: agentapi.EventUsage, Usage: &agentapi.Usage{AIUnits: c.nanoAIU / nanoPerUnit}})
}

// modelUse is one model's share of a conversation's use: nano-AI units and
// model calls.
type modelUse struct {
	nano     float64
	requests int64
}

// emitModelsLocked reports the conversation's use by model when it changed,
// at most once per model call or CLI accounting report, as usage is.
func (c *conversation) emitModelsLocked() {
	if !c.modelsChanged {
		return
	}
	c.modelsChanged = false
	c.emitLocked(agentapi.Event{Kind: agentapi.EventModelUsage, Models: modelUsage(c.models)})
}

func modelUsage(models map[string]modelUse) []agentapi.ModelUsage {
	var out []agentapi.ModelUsage
	for model, u := range models {
		out = append(out, agentapi.ModelUsage{Model: model, AIUnits: u.nano / nanoPerUnit, Requests: u.requests})
	}
	return out
}

// countModelCallLocked adds a model call, a subagent's included, to its
// model.
func (c *conversation) countModelCallLocked(d *rpc.AssistantUsageData) {
	if d.Model == "" {
		return
	}
	if c.models == nil {
		c.models = map[string]modelUse{}
	}
	u := c.models[d.Model]
	u.requests++
	if d.CopilotUsage != nil && d.CopilotUsage.TotalNanoAiu > 0 {
		u.nano += d.CopilotUsage.TotalNanoAiu
	}
	c.models[d.Model] = u
	c.modelsChanged = true
}

// setModelsLocked replaces the use by model with the CLI's accounting, which
// covers every call before it; nil keeps the calls counted.
func (c *conversation) setModelsLocked(models map[string]modelUse) {
	c.modelsKnown = c.modelsKnown || models != nil
	if models != nil && !maps.Equal(models, c.models) {
		c.models, c.modelsChanged = models, true
	}
}

// providerModels is the CLI's accounting by model, nil when it has none.
func providerModels(metrics []rpc.UsageMetricsProviderModelMetric) map[string]modelUse {
	var out map[string]modelUse
	for _, m := range metrics {
		if m.ModelID == nil || *m.ModelID == "" {
			continue
		}
		var nano float64
		if m.Metrics.TotalNanoAiu != nil {
			nano = *m.Metrics.TotalNanoAiu
		}
		out = addModelUse(out, *m.ModelID, nano, m.Metrics.Requests.Count)
	}
	return out
}

// shutdownModels is a shutdown's accounting by model, nil when it has none.
func shutdownModels(d *rpc.SessionShutdownData) map[string]modelUse {
	if out := providerModels(d.ProviderModelMetrics); out != nil {
		return out
	}
	var out map[string]modelUse
	for model, m := range d.ModelMetrics {
		var nano float64
		var requests int64
		if m.TotalNanoAiu != nil {
			nano = *m.TotalNanoAiu
		}
		if m.Requests.Count != nil {
			requests = *m.Requests.Count
		}
		if model != "" {
			out = addModelUse(out, model, nano, requests)
		}
	}
	return out
}

// addModelUse adds nano-AI units and calls to model in out, ignoring
// negative ones; providers may report one model twice.
func addModelUse(out map[string]modelUse, model string, nano float64, requests int64) map[string]modelUse {
	if out == nil {
		out = map[string]modelUse{}
	}
	u := out[model]
	u.nano += max(nano, 0)
	u.requests += max(requests, 0)
	out[model] = u
	return out
}

// maxCacheBreakReasons bounds the reasons kept per turn; each becomes a
// counter name, and the provider's reasons are open strings.
const maxCacheBreakReasons = 8

// cacheBreakReason is reason as a counter-safe name: lower-case letters,
// digits and underscores, at most 40 bytes, "unknown" when empty and "other"
// once seen already holds maxCacheBreakReasons other reasons.
func cacheBreakReason(reason string, seen map[string]int) string {
	var b strings.Builder
	for _, r := range strings.ToLower(reason) {
		if b.Len() == 40 {
			break
		}
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '_':
			b.WriteRune(r)
		case r == '-' || r == '.' || r == ' ':
			b.WriteByte('_')
		}
	}
	name := cmp.Or(b.String(), "unknown")
	if _, ok := seen[name]; !ok && len(seen) >= maxCacheBreakReasons {
		return "other"
	}
	return name
}
