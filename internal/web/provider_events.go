package web

import (
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/speckit"
)

// sink routes one conversation's events to its session. gen pins it to that
// conversation so a closed or replaced one cannot change the session.
type sink struct {
	m   *Manager
	s   *webSession
	gen uint64
}

// Emit applies the event at once. A tool item's images are stored by the
// image goroutine, since storing writes files and Emit must not wait: the
// item goes out without them now and again with them once they are stored.
func (k sink) Emit(ev agentapi.Event) {
	if ev.Kind == agentapi.EventItem && ev.Item != nil && ev.Item.Kind == agentapi.ItemTool && len(ev.Item.Images) > 0 {
		it := *ev.Item
		images := it.Images
		it.Images, it.ImagesNote = nil, ""
		ev.Item = &it
		k.m.handleEvent(k.s, k.gen, ev)
		k.m.queueImages(imageJob{s: k.s, gen: k.gen, agentID: it.AgentID, itemID: it.ID, images: images})
		return
	}
	k.m.handleEvent(k.s, k.gen, ev)
}

// handleEvent applies one provider event. It only takes Manager.mu and never
// waits on browsers: subscriber queues are fed without blocking.
func (m *Manager) handleEvent(s *webSession, gen uint64, ev agentapi.Event) {
	primeSpill(ev)
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.gen != gen {
		return
	}
	s.activeAt = m.now()
	before := m.summaryLocked(s)
	// After before: a new minute publishes the summary, a further event in
	// the same minute does not.
	s.eventAt = m.now().Truncate(time.Minute)
	m.applyEventLocked(s, ev)
	m.changedLocked(s, before)
}

// applyEventLocked gives an event to the part of the Thread that it changes.
// The caller holds mu and publishes the change.
func (m *Manager) applyEventLocked(s *webSession, ev agentapi.Event) {
	switch ev.Kind {
	case agentapi.EventItem:
		if ev.Item != nil && ev.Item.ID != "" {
			m.applyItemLocked(s, *ev.Item)
		}
	case agentapi.EventDelta:
		if ev.Delta != nil && ev.Delta.ItemID != "" {
			m.applyDeltaLocked(s, *ev.Delta)
		}
	case agentapi.EventItemsReplaced:
		m.dropReplacedLocked(s, ev.Replaced)
	case agentapi.EventTurn:
		if ev.Turn != nil {
			m.countTurn(*ev.Turn)
			m.applyTurnLocked(s, *ev.Turn)
		}
	case agentapi.EventInteraction:
		if ev.Interaction != nil && ev.Interaction.ID != "" {
			m.upsertInteractionLocked(s, *ev.Interaction)
		}
	case agentapi.EventPlanPath:
		m.applyPlanPathLocked(s, ev.PlanPath, ev.PlanVersion)
	case agentapi.EventSubagent:
		if ev.Subagent != nil && ev.Subagent.ID != "" {
			m.upsertSubagentLocked(s, *ev.Subagent, true)
		}
	case agentapi.EventExecution:
		if ev.Execution != nil {
			m.applyExecutionLocked(s, *ev.Execution)
		}
	case agentapi.EventSandbox:
		s.sandbox = ev.Sandbox
	case agentapi.EventBackgroundTasks:
		if ev.BackgroundTasks != nil {
			m.backgroundTasksLocked(s, *ev.BackgroundTasks)
		}
	case agentapi.EventSchedules:
		if ev.Schedules != nil {
			m.schedulesLocked(s, ev.Schedules)
		}
	case agentapi.EventMCPStatus:
		if ev.MCPStatus != nil {
			m.mcpStatusLocked(s, *ev.MCPStatus)
		}
	case agentapi.EventSkill:
		if ev.Skill != nil {
			m.noteSkillsLocked(s, []agentapi.SkillLoad{*ev.Skill})
		}
	case agentapi.EventContext:
		if ev.Context != nil && ev.Context.Used >= 0 && ev.Context.Limit > 0 {
			m.applyContextLocked(s, *ev.Context)
		}
	case agentapi.EventModelSelection:
		if selection := ev.ModelSelection; selection != nil && validModelSelectionID(selection.Model, maxNameRunes) {
			m.applyModelSelectionLocked(s, *selection)
		}
	case agentapi.EventCompaction:
		m.applyCompactionLocked(s, ev)
	case agentapi.EventActivity:
		if ev.Activity != nil {
			m.applyActivityLocked(s, *ev.Activity)
		}
	case agentapi.EventTodos:
		if ev.Todos != nil {
			m.applyTodosLocked(s, *ev.Todos)
		}
	case agentapi.EventUsage:
		m.applyUsageLocked(s, ev.Usage)
	case agentapi.EventModelUsage:
		m.applyModelsLocked(s, ev.Models)
	case agentapi.EventTokens:
		if ev.Tokens != nil {
			m.recordTokensLocked(s.provider, *ev.Tokens)
			m.countTurnTokensLocked(s, *ev.Tokens)
			m.wrapCallLocked(s)
		}
	case agentapi.EventModelCall:
		if ev.ModelCall != nil {
			m.recordModelCall(*ev.ModelCall)
		}
	case agentapi.EventTitle:
		if title := cleanTitle(speckit.Title(ev.Title)); title != "" {
			s.title, s.titles.fallback = title, false
		}
	case agentapi.EventExit:
		m.providerExitedLocked(s, ev)
	}
}

// applyItemLocked takes an item of the conversation: a message, a tool call or
// a notice, new or changed.
func (m *Manager) applyItemLocked(s *webSession, item agentapi.Item) {
	it := clampItem(item, m.now())
	if startsTurn(it) || it.Tool != nil && (it.Tool.Status == agentapi.ToolCompleted || it.Tool.Status == agentapi.ToolFailed) {
		s.files.invalidateNativeDiff()
		if s.turn.activeTiming < 0 {
			s.files.idleToolEdits++
		}
	}
	s.linkUploadsLocked(&it)
	m.notePlanAliasLocked(s, it)
	m.linkTurnTimingLocked(s, it)
	m.upsertItemLocked(s, it, true)
	if it.Kind == agentapi.ItemUser {
		m.arrivedLocked(s)
	}
	m.steerSeenLocked(s, it)
	s.budget.wrapItemLocked(it)
	if s.noteEdits(it) {
		m.kickDiffLocked(s)
	}
	m.noteFilesLocked(s, it)
}

// applyPlanPathLocked notes the plan's file and version, and tells the pages
// when one of them changed.
func (m *Manager) applyPlanPathLocked(s *webSession, path string, version uint64) {
	known := s.plan.path
	m.notePlanPathLocked(s, path)
	if version != 0 && version != s.plan.version || s.plan.path != known {
		if version != 0 {
			s.plan.version = version
		}
		m.broadcastLocked("plan_version", s.id, func(seq uint64) any {
			return struct {
				Seq         uint64 `json:"seq"`
				SessionID   string `json:"session_id"`
				PlanVersion uint64 `json:"plan_version"`
				PlanPath    string `json:"plan_path,omitempty"`
			}{seq, s.id, s.plan.version, s.plan.path}
		})
	}
}

// applyExecutionLocked notes the execution mode that the provider reports, and
// saves a new one.
func (m *Manager) applyExecutionLocked(s *webSession, state agentapi.ExecutionState) {
	s.execution.state = &state
	if state.Known && state.Mode != "" && state.Mode != s.execution.lastMode {
		s.execution.lastMode = state.Mode
		m.persistLocked(s)
	}
}

// applyContextLocked notes how full the conversation's context is.
func (m *Manager) applyContextLocked(s *webSession, usage agentapi.Context) {
	if usage.Cached < 0 || usage.Cached > usage.Prompt {
		usage.Prompt, usage.Cached = 0, 0
	}
	if usage.CacheExpiresAt.IsZero() && s.usage.context != nil {
		// A reopened conversation reports before its first model call: the
		// cache its last call left still stands.
		usage.CacheExpiresAt = s.usage.context.CacheExpiresAt
	}
	if s.usage.context == nil || *s.usage.context != usage {
		s.usage.context = &usage
		// Not part of persistKey: without this the report is saved only if
		// something else dirties the session before the next flush.
		m.dirty[s.id] = struct{}{}
	}
}

// applyModelSelectionLocked takes the model that the provider now uses, and
// those of its options that the model offers.
func (m *Manager) applyModelSelectionLocked(s *webSession, selection agentapi.ModelSelection) {
	s.model = strings.Clone(selection.Model)
	if selection.Model == "auto" {
		// Auto forbids authored per-model options. Normalize the selection for
		// reopen; retain native context usage/capacity.
		s.effort, s.contextSize = "", "default"
		return
	}
	if selection.Effort != nil && (*selection.Effort == "" || validModelSelectionID(*selection.Effort, 64)) && m.validateSelectionLocked(s.provider, selection.Model, *selection.Effort, "default") == nil {
		s.effort = strings.Clone(*selection.Effort)
	}
	if selection.ContextSize != nil && validModelSelectionID(*selection.ContextSize, 64) && m.validateSelectionLocked(s.provider, selection.Model, "", *selection.ContextSize) == nil {
		s.contextSize = strings.Clone(*selection.ContextSize)
	}
}

func validModelSelectionID(value string, limit int) bool {
	return value != "" && len(value) <= limit && utf8.ValidString(value) && strings.IndexFunc(value, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) < 0
}

// applyCompactionLocked follows a compaction of the conversation: as it starts,
// as it leaves a summary and as it ends.
func (m *Manager) applyCompactionLocked(s *webSession, ev agentapi.Event) {
	started := (ev.Compacting || ev.CompactingBackground) && !s.compaction.running && !s.compaction.background
	s.compaction.running, s.compaction.background = ev.Compacting, ev.CompactingBackground
	if started {
		m.kickMemoryNotesLocked(s)
	}
	if ev.Compacted {
		s.hints.reads = nil // the agent may not have what it read
		if ev.CompactionSummary != "" {
			s.compaction.summary = ev.CompactionSummary
		}
		m.kickMemoryPinLocked(s, ev.CompactionSummary)
	}
	if !s.compaction.running && !s.compaction.background {
		s.memory.started = time.Time{} // it ended, also when it failed or was stopped
	}
	if !s.compaction.running && !busy(s.state()) {
		// The drain waited for it (drain).
		m.kickDrainLocked(s)
	}
}

// providerExitedLocked ends the conversation that the provider ended. It
// reports the end when the conversation ran or waited for anything; it never
// replays a prompt or opens a replacement on the user's behalf. A shared
// runtime ends idle conversations too: those keep their state, and the next
// prompt reopens, as after an idle close. So does a conversation the provider
// detached after a stop it could not confirm: it ended the turn as cancelled
// first. So does one that only waits to start: it reopens at its turn.
func (m *Manager) providerExitedLocked(s *webSession, ev agentapi.Event) {
	waits := m.waitsLocked(s) && !threadWorking(s)
	lost := !ev.Detached && !waits && s.runsOrWaitsLocked()
	s.conv = nil
	s.gen++
	m.expirePendingLocked(s, "the provider runtime exited")
	m.endSubagentsLocked(s)
	m.forgetBackgroundTaskStateLocked(s)
	m.steeredBackLocked(s, true)
	if !waits {
		m.pauseQueueLocked(s)
	}
	if s.budget.wrap != nil {
		m.finishWrapLocked(s, "", "the conversation ended")
	}
	if !lost {
		m.logThread(s.id, "conversation closed", "reason", "the provider ended it", "provider", s.provider)
		return
	}
	detail := "the provider runtime exited"
	if ev.Error != "" {
		detail = "the provider runtime exited: " + clipRunes(displaytext.Sanitize(ev.Error), maxDetailRunes)
	}
	s.setBase(StateFailed, detail)
	m.filesChangedLocked(s.workdir, true) // no turn end tells it
	m.warnThread(s.id, "conversation closed while it worked", "reason", "the provider runtime exited", "provider", s.provider)
}

// applyTurnLocked takes the start or the end of a turn: first what the Thread
// knows of its turns, then the new state, then what follows from it.
func (m *Manager) applyTurnLocked(s *webSession, turn agentapi.Turn) {
	if s.queue.refused {
		s.queue.refused = false
		defer m.startWaitingLocked()
	}
	s.files.invalidateNativeDiff()
	if model := clipRunes(strings.TrimSpace(displaytext.Sanitize(turn.Model)), maxNameRunes); model != "" {
		s.turn.model = model
	}
	ended := turn.State != agentapi.TurnWorking
	m.turnActivityTurnLocked(s, turn.State)
	timing := m.observeTurnTimingLocked(s, turn.State)
	if ended {
		m.kickDiffLocked(s) // the turn may have changed files without an edit tool
		m.filesChangedLocked(s.workdir, true)
		s.asks.dropAbandoned()
	}
	m.outcomeTurnLocked(s, turn.State, turn.Completion)
	s.settleTurn(turn.State)
	if ended {
		s.turn.provRunning = false
	} else if !s.turn.provRunning || s.turn.provGen != s.gen {
		s.turn.provCount++
		s.turn.provRunning, s.turn.provGen = true, s.gen
	}
	switch turn.State {
	case agentapi.TurnWorking:
		m.turnStartedLocked(s)
	case agentapi.TurnCompleted:
		m.turnCompletedLocked(s)
	case agentapi.TurnCancelled:
		m.turnCancelledLocked(s, turn)
	case agentapi.TurnFailed:
		m.turnFailedLocked(s, turn)
	}
	if timing != nil {
		m.logTurnEndLocked(s, *timing)
		m.kickTurnChangesLocked(s, *timing)
		if turn.State == agentapi.TurnCompleted {
			m.startCheckGateLocked(s, timing.EndedAt)
		}
	}
	if ended {
		m.afterTurnLocked(s, turn.State)
	}
}

// turnStartedLocked takes a turn that the provider started: s works. A turn that
// the owner's Stop did not let start is stopped.
func (m *Manager) turnStartedLocked(s *webSession) {
	if s.stop.ownerSeq != 0 && s.turn.provCount > s.stop.turn {
		// No owner action let this turn start: the provider started it
		// by itself, or the Stop overtook the prompt that did.
		m.stopUninvitedLocked(s, s.sends.withProvider)
	}
	if s.stop.ownerSeq != 0 && s.conv == nil {
		// Still opening: the Thread does not work without a conversation.
		// The stop above waits for the open.
		s.stop.code = stopOwner
		return
	}
	s.setBase(StateWorking, "")
	s.retry.cancelLocked(false) // this turn takes its place
	if s.shipping() && s.ship.current.State == shipNeedsYou {
		// The turn may solve it: the read after it says what is left.
		m.setShipLocked(s, shipFixing, "")
		m.persistLocked(s)
	}
	if s.budget.wrap != nil && s.budget.wrap.prompted {
		s.budget.wrap.started = true
	}
	if s.budget.wrap == nil && !s.budget.limit.Reached {
		// The handoff stays only until the Thread works again.
		s.budget.handoff = nil
	}
}

// turnCompletedLocked ends the turn that came to its own end, and lets the
// queue go on.
func (m *Manager) turnCompletedLocked(s *webSession) {
	s.setBase(StateCompleted, "")
	// A stop that lost the race to the turn's end must not explain a
	// later one.
	s.stop.reason, s.stop.by = "", ""
	// The whole turn is over, steers included: the queue may go on, unless
	// the owner's Deny ended the turn (letsQueueGoOn).
	if s.endingDenial() != nil {
		m.pauseQueueLocked(s)
	} else {
		m.kickDrainLocked(s)
	}
	s.retry.count = 0
}

// turnCancelledLocked ends the turn that was stopped, with who stopped it and
// why. The queue waits for the owner.
func (m *Manager) turnCancelledLocked(s *webSession, turn agentapi.Turn) {
	code, detail := s.stop.cause(turn.Reason)
	if detail == "" && turn.Error != "" {
		// Why the provider ended the turn itself, as after a stop it
		// could not confirm.
		detail = clipRunes(displaytext.Sanitize(turn.Error), maxDetailRunes)
	}
	s.setBase(StateCancelled, detail)
	s.stop.reason, s.stop.by, s.stop.code = "", "", code
	m.pauseQueueLocked(s)
}

// turnFailedLocked ends the turn that failed. The queue waits for the owner, and
// uam tries the turn again when the failure is one that can pass.
func (m *Manager) turnFailedLocked(s *webSession, turn agentapi.Turn) {
	detail := "the provider reported that the turn failed"
	if turn.Error != "" {
		detail = clipRunes(displaytext.Sanitize(turn.Error), maxDetailRunes)
	}
	s.setBase(StateFailed, detail)
	if turn.Failure != nil {
		s.failKind = agentapi.ErrorKindOf(string(turn.Failure.Kind))
	}
	s.stop.reason, s.stop.by = "", ""
	m.pauseQueueLocked(s)
	m.kickSignedOutLocked(s, detail)
	if turn.Failure != nil {
		m.scheduleRetryLocked(s, *turn.Failure)
	}
}

// afterTurnLocked starts what uam reads and does at the end of each turn,
// however it ended.
func (m *Manager) afterTurnLocked(s *webSession, state agentapi.TurnState) {
	m.kickSessionPathsLocked(s)
	// The agent may have switched branches during the turn.
	m.kickBranchLocked(s.projectID)
	m.kickWorktreeSizeLocked(s)
	m.kickQuotaLocked(s.provider)
	if s.origin.routineID != "" {
		m.kickRoutines() // its run ends now, not at the next tick
	}
	if s.titles.wait != nil {
		m.titleAfterReplyLocked(s)
	}
	m.replyFallbackLocked(s)
	m.retitleAfterTurnLocked(s, state)
	m.wrapTurnEndLocked(s, state)
	m.peerTurnEndLocked(s, state)
}

// dropAbandoned forgets the asked calls whose request no longer waits.
func (asks *threadAsks) dropAbandoned() {
	asks.calls = slices.DeleteFunc(asks.calls, func(id string) bool {
		return !slices.ContainsFunc(asks.all, func(ix *interaction) bool {
			return ix.ToolCallID == id && ix.State == agentapi.InteractionPending
		})
	})
}
