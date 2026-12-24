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
	switch ev.Kind {
	case agentapi.EventItem:
		if ev.Item != nil && ev.Item.ID != "" {
			it := clampItem(*ev.Item, m.now())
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
		path := s.plan.path
		m.notePlanPathLocked(s, ev.PlanPath)
		if ev.PlanVersion != 0 && ev.PlanVersion != s.plan.version || s.plan.path != path {
			if ev.PlanVersion != 0 {
				s.plan.version = ev.PlanVersion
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
	case agentapi.EventSubagent:
		if ev.Subagent != nil && ev.Subagent.ID != "" {
			m.upsertSubagentLocked(s, *ev.Subagent, true)
		}
	case agentapi.EventExecution:
		if ev.Execution != nil {
			state := *ev.Execution
			s.execution.state = &state
			if state.Known && state.Mode != "" && state.Mode != s.execution.lastMode {
				s.execution.lastMode = state.Mode
				m.persistLocked(s)
			}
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
			usage := *ev.Context
			if usage.Cached < 0 || usage.Cached > usage.Prompt {
				usage.Prompt, usage.Cached = 0, 0
			}
			if usage.CacheExpiresAt.IsZero() && s.usage.context != nil {
				// A reopened conversation reports before its first model
				// call: the cache its last call left still stands.
				usage.CacheExpiresAt = s.usage.context.CacheExpiresAt
			}
			if s.usage.context == nil || *s.usage.context != usage {
				s.usage.context = &usage
				// Not part of persistKey: without this the report is saved only
				// if something else dirties the session before the next flush.
				m.dirty[s.id] = struct{}{}
			}
		}
	case agentapi.EventModelSelection:
		if selection := ev.ModelSelection; selection != nil && validModelSelectionID(selection.Model, maxNameRunes) {
			s.model = strings.Clone(selection.Model)
			if selection.Model == "auto" {
				// Auto forbids authored per-model options. Normalize the
				// selection for reopen; retain native context usage/capacity.
				s.effort, s.contextSize = "", "default"
			} else {
				if selection.Effort != nil && (*selection.Effort == "" || validModelSelectionID(*selection.Effort, 64)) && m.validateSelectionLocked(s.provider, selection.Model, *selection.Effort, "default") == nil {
					s.effort = strings.Clone(*selection.Effort)
				}
				if selection.ContextSize != nil && validModelSelectionID(*selection.ContextSize, 64) && m.validateSelectionLocked(s.provider, selection.Model, "", *selection.ContextSize) == nil {
					s.contextSize = strings.Clone(*selection.ContextSize)
				}
			}
		}
	case agentapi.EventCompaction:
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
		if !s.compaction.running && !busy(s.state()) {
			// The drain waited for it (drain).
			m.kickDrainLocked(s)
		}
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
		// The conversation is gone. Report it when it ran or waited for
		// anything; never replay a prompt or open a replacement on the
		// user's behalf. A shared runtime ends idle conversations too: those
		// keep their state, and the next prompt reopens, as after an idle
		// close. So does a conversation the provider detached after a stop
		// it could not confirm: it ended the turn as cancelled first.
		// Nor does one that only waits to start: it reopens at its turn.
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
			break
		}
		detail := "the provider runtime exited"
		if ev.Error != "" {
			detail = "the provider runtime exited: " + clipRunes(displaytext.Sanitize(ev.Error), maxDetailRunes)
		}
		s.setBase(StateFailed, detail)
		m.warnThread(s.id, "conversation closed while it worked", "reason", "the provider runtime exited", "provider", s.provider)
	}
	m.changedLocked(s, before)
}

func validModelSelectionID(value string, limit int) bool {
	return value != "" && len(value) <= limit && utf8.ValidString(value) && strings.IndexFunc(value, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) < 0
}

func (m *Manager) applyTurnLocked(s *webSession, turn agentapi.Turn) {
	if s.queue.refused {
		s.queue.refused = false
		defer m.startWaitingLocked()
	}
	s.files.invalidateNativeDiff()
	if model := clipRunes(strings.TrimSpace(displaytext.Sanitize(turn.Model)), maxNameRunes); model != "" {
		s.turn.model = model
	}
	m.turnActivityTurnLocked(s, turn.State)
	finalizedTiming := m.observeTurnTimingLocked(s, turn.State)
	if turn.State != agentapi.TurnWorking {
		m.kickDiffLocked(s) // the turn may have changed files without an edit tool
		// An asked call whose request no longer waits was abandoned.
		s.asks.calls = slices.DeleteFunc(s.asks.calls, func(id string) bool {
			return !slices.ContainsFunc(s.asks.all, func(ix *interaction) bool {
				return ix.ToolCallID == id && ix.State == agentapi.InteractionPending
			})
		})
	}
	m.outcomeTurnLocked(s, turn.State, turn.Completion)
	s.settleTurn(turn.State)
	if turn.State != agentapi.TurnWorking {
		s.turn.provRunning = false
	} else if !s.turn.provRunning || s.turn.provGen != s.gen {
		s.turn.provCount++
		s.turn.provRunning, s.turn.provGen = true, s.gen
	}
	switch turn.State {
	case agentapi.TurnWorking:
		if s.stop.ownerSeq != 0 && s.turn.provCount > s.stop.turn {
			// No owner action let this turn start: the provider started it
			// by itself, or the Stop overtook the prompt that did.
			m.stopUninvitedLocked(s, s.sends.withProvider)
		}
		if s.stop.ownerSeq != 0 && s.conv == nil {
			// Still opening: the Thread does not work without a conversation.
			// The stop above waits for the open.
			s.stop.code = stopOwner
			break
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
	case agentapi.TurnCompleted:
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
	case agentapi.TurnCancelled:
		code, detail := s.stop.cause(turn.Reason)
		if detail == "" && turn.Error != "" {
			// Why the provider ended the turn itself, as after a stop it
			// could not confirm.
			detail = clipRunes(displaytext.Sanitize(turn.Error), maxDetailRunes)
		}
		s.setBase(StateCancelled, detail)
		s.stop.reason, s.stop.by, s.stop.code = "", "", code
		m.pauseQueueLocked(s)
	case agentapi.TurnFailed:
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
	if finalizedTiming != nil {
		m.logTurnEndLocked(s, *finalizedTiming)
		m.kickTurnChangesLocked(s, *finalizedTiming)
		if turn.State == agentapi.TurnCompleted {
			m.startCheckGateLocked(s, finalizedTiming.EndedAt)
		}
	}
	if turn.State != agentapi.TurnWorking {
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
		m.retitleAfterTurnLocked(s, turn.State)
		m.wrapTurnEndLocked(s, turn.State)
		m.peerTurnEndLocked(s, turn.State)
	}
}
