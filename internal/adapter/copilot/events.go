package copilot

import (
	"cmp"
	"maps"
	"strings"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// onEvent runs on the SDK's event goroutine, which stalls the whole CLI
// connection while it runs; it only updates state and emits. Subagent events
// arrive on the same stream with the envelope agentId; they are tagged with
// it so they never enter the main transcript or end the main turn.
//
// To find what an event does: the observe functions each follow the kinds of
// one subject (the phase, the activity, the to-dos), observeStateLocked
// handles most kinds that change the conversation's state, and the switch
// here the ones that end a turn or change the transcript. A kind that
// several subjects follow is in several of them.
func (c *conversation) onEvent(ev copilot.SessionEvent) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return
	}

	// What every event is noted for, before its own kind is handled.
	//
	// Before the open knows the ID, nothing can have read the journal.
	if c.id != "" && (ev.Ephemeral == nil || !*ev.Ephemeral) {
		c.p.journals.changed(c.id)
	}
	c.lastEvent, c.lastEventAt = string(ev.Type()), time.Now()
	if c.tools != nil {
		c.tools.observe(ev)
	}
	agentID := agentOf(ev)
	// fresh is false for an event that came before.
	completionCtx, fresh := c.tr.completions.observe(ev)
	if agentID == "" {
		if c.silentEventLocked(ev, fresh) {
			return
		}
		c.noteModelWaitLocked(ev)
	} else {
		c.noteSubagentWaitLocked(ev, agentID)
	}
	c.observeCompactionLocked(ev, agentID)
	// The main agent went on after an error, so the error did not end the
	// turn and must not fail it. An autopilot stop has already ended the run.
	if agentID == "" && fresh && c.turnErr != "" && !c.autopilotStopped {
		switch ev.Data.(type) {
		case *rpc.AssistantTurnStartData, *rpc.AssistantMessageData, *rpc.ToolExecutionStartData:
			c.turnErr = ""
		}
	}
	c.observePhaseLocked(ev, agentID)
	c.observeModelCallLocked(ev, agentID)

	// The kinds that give no transcript item end here.
	if c.observeFusionLocked(ev) || c.observeActivityLocked(ev, agentID) || c.observeTodosLocked(ev, agentID) || c.observeMCPStatusLocked(ev, agentID) {
		return
	}
	if c.observeStateLocked(ev, agentID, completionCtx, fresh) {
		return
	}

	// The kinds that change more than the transcript, whose items follow.
	switch d := ev.Data.(type) {
	case *rpc.UserMessageData:
		if agentID == "" {
			c.userMessageLocked(ev.ID, d, fresh)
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
	case *rpc.ToolExecutionStartData:
		c.toolStartedLocked(ev, d, agentID)
	case *rpc.ToolExecutionCompleteData:
		c.toolEndedLocked(ev, d, agentID)
	case *rpc.SessionErrorData:
		// Between turns it ends no turn and stays a notice. One that arrives
		// while a prompt is on its way belongs to that prompt's turn.
		if agentID == "" && (c.turnRunning || c.sending > 0) {
			c.turnErr = turnErrorText(d)
			c.turnFailure = turnFailure(d)
		}
	case *rpc.SessionTaskCompleteData:
		if agentID == "" {
			c.taskCompletedLocked(ev, d, completionCtx, fresh)
		}
	case *rpc.SessionCompactionCompleteData:
		if agentID == "" {
			c.compactionCompletedLocked(d)
		}
	case *rpc.SessionModelChangeData:
		// The notices an agent's model change held show unless this change
		// restored the model before it (agentModelNotices).
		if agentID == "" {
			c.usage.CacheExpiresAt = time.Time{} // the other model's cache
			c.standardPick, c.standardPickLive = nil, true
			c.autoModelSelectionLocked(d)
		}
	}
	c.emitItemsLocked(ev)
}

// emitItemsLocked reports ev's transcript items.
func (c *conversation) emitItemsLocked(ev copilot.SessionEvent) {
	for _, it := range c.tr.items(ev) {
		c.emitLocked(agentapi.Event{Kind: agentapi.EventItem, Item: &it})
	}
}

// observeStateLocked handles the kinds of event that change the state of the
// conversation and give no transcript item. It reports whether ev was one.
func (c *conversation) observeStateLocked(ev copilot.SessionEvent, agentID string, completionCtx completionContext, fresh bool) bool {
	switch d := ev.Data.(type) {
	// The turn, and what can end it.
	case *rpc.AssistantTurnStartData:
		c.stepStartedLocked(agentID, ev.Timestamp, completionCtx, fresh)
	case *rpc.AssistantIdleData:
		if agentID == "" {
			c.assistantIdleLocked(d, ev.Timestamp)
		}
	case *rpc.SessionIdleData:
		if agentID == "" {
			c.sessionIdleLocked(d, ev.Timestamp)
		}
	case *rpc.SessionAutopilotStoppedData:
		if agentID == "" {
			c.autopilotStoppedLocked(d, ev.Timestamp)
		}
	case *rpc.SessionModeChangedData:
		if agentID == "" {
			c.modeChangedLocked(d.NewMode, ev.Timestamp)
		}
	case *rpc.SessionAutopilotObjectiveChangedData:
		if agentID == "" {
			c.executionRevision++
			c.checkExecutionLocked()
		}
	case *rpc.SessionShutdownData:
		c.sessionShutDownLocked(d)

	// Text as the model writes it.
	case *rpc.AssistantMessageDeltaData:
		c.streamedLocked(agentID, d.MessageID)
		c.emitLocked(deltaEvent(agentID, d.MessageID, agentapi.ItemAssistant, d.DeltaContent))
	case *rpc.AssistantReasoningDeltaData:
		c.tr.streamedReasoning(agentID)
		c.streamedLocked(agentID, reasoningItemID(d.ReasoningID))
		c.emitLocked(deltaEvent(agentID, reasoningItemID(d.ReasoningID), agentapi.ItemReasoning, d.DeltaContent))

	// What waits for the owner.
	case *rpc.PermissionRequestedData:
		c.permissionRequestedLocked(d, ev.Timestamp, agentID)
	case *rpc.PermissionCompletedData:
		c.permissionCompletedLocked(d)
	case *rpc.UserInputRequestedData:
		// A question event without a tool call adds nothing to its question.
		if call := strings.TrimSpace(deref(d.ToolCallID)); call != "" {
			c.requestedLocked(requestEvent{requestID: d.RequestID, toolCallID: call, agentID: agentID, at: time.Now()})
		}
	case *rpc.ElicitationRequestedData:
		c.requestedLocked(requestEvent{requestID: d.RequestID, toolCallID: strings.TrimSpace(deref(d.ToolCallID)), agentID: agentID, title: elicitTitle(d), at: time.Now()})
	case *rpc.ElicitationCompletedData:
		c.elicitCompletedLocked(d)
	case *rpc.AutoModeSwitchRequestedData, *rpc.AutoModeSwitchCompletedData:
		// The callback lacks RequestID: these notifications cannot identify
		// which private question to settle and must never dismiss another.

	// Work beside the main agent.
	case *rpc.SubagentStartedData, *rpc.SubagentConfiguredData, *rpc.SubagentCompletedData, *rpc.SubagentFailedData:
		c.subagentChangedLocked(ev)
	case *rpc.SessionBackgroundTasksChangedData:
		// Shell changes and follow-up completion both invalidate the task list.
		c.checkTasksLocked()
	case *rpc.SessionScheduleCreatedData, *rpc.SessionScheduleCancelledData, *rpc.SessionScheduleRearmedData:
		c.checkSchedulesLocked()

	// The context, and what the conversation costs.
	case *rpc.SessionCompactionStartData:
		// Manual (/compact) and automatic compaction both report here.
		if agentID == "" {
			c.compaction = compactionBlocking
			c.emitLocked(agentapi.Event{Kind: agentapi.EventCompaction, Compacting: true})
		}
	case *rpc.SessionUsageInfoData:
		if agentID == "" && d.CurrentTokens >= 0 && d.TokenLimit > 0 {
			c.usage.Used, c.usage.Limit = d.CurrentTokens, d.TokenLimit
			c.emitContextLocked()
		}
	case *rpc.AssistantUsageData:
		c.modelCallUsageLocked(ev, d, agentID)
	case *rpc.PromptCacheBreakData:
		c.cacheBreakLocked(d)
	case *rpc.SessionUsageCheckpointData:
		// The CLI's session-wide total, which the next reopen reads back.
		c.usageTotalLocked(&d.TotalNanoAiu, providerModels(d.ProviderModelMetrics))

	// The rest of what the page shows about the conversation.
	case *rpc.SessionTitleChangedData:
		c.emitLocked(agentapi.Event{Kind: agentapi.EventTitle, Title: d.Title})
	case *rpc.SessionPlanChangedData:
		if agentID == "" {
			c.planChangedLocked(ev.ID)
		}
	case *rpc.SkillInvokedData, *rpc.SkillInvokedRefData:
		if load, ok := skillLoad(ev); ok {
			c.emitLocked(agentapi.Event{Kind: agentapi.EventSkill, Skill: &load})
		}
	case *rpc.SessionSandboxStateChangedData:
		c.publishSandboxLocked(d.Incarnation, d.Revision, sandboxState(d.Config, d.ConfigSource, d.DisabledForSession, d.SessionOverride))
	default:
		return false
	}
	return true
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
