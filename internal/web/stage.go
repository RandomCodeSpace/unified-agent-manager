package web

import (
	"net/http"
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// Settle marks an active Task complete and closes its conversation. It is
// refused while the Task is busy, has queued prompts, waits for an answer, or
// still runs subagents or background tasks. Its host tool calls in progress
// end.
func (m *Manager) Settle(id string) (SessionSummary, error) {
	summary, err := m.moveStage(id, StageSettled, StageActive)
	if err == nil {
		m.endCalls(id)
		m.count("settle")
	}
	return summary, err
}

// Reopen makes a settled Task active again. Its next prompt reopens the same
// conversation.
func (m *Manager) Reopen(id string) (SessionSummary, error) {
	return m.moveStage(id, StageActive, StageSettled)
}

// Unarchive restores an archived Task as finished without starting a turn.
// Its next prompt continues the same conversation.
func (m *Manager) Unarchive(id string) (SessionSummary, error) {
	return m.moveStage(id, StageActive, StageArchived)
}

// Archive puts away an active or settled Task, read-only until unarchived.
// An active Task must meet the same conditions as for Settle.
// Archiving ends the Task's host tool calls in progress.
func (m *Manager) Archive(id string) (SessionSummary, error) {
	summary, err := m.moveStage(id, StageArchived, StageActive, StageSettled)
	if err == nil {
		m.endCalls(id)
		m.count("archive")
	}
	return summary, err
}

// Pin keeps an active Task in the sidebar's Pinned section until it is
// unpinned or leaves the active stage. It is not Task activity.
func (m *Manager) Pin(id string) (SessionSummary, error) {
	return m.setPinned(id, true)
}

// Unpin puts a pinned Task back in the sidebar's list.
func (m *Manager) Unpin(id string) (SessionSummary, error) {
	return m.setPinned(id, false)
}

func (m *Manager) setPinned(id string, pinned bool) (SessionSummary, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	if s == nil {
		return SessionSummary{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	if pinned {
		if err := s.readOnlyLocked(); err != nil {
			return SessionSummary{}, err
		}
	}
	if s.pinned != pinned {
		before := m.summaryLocked(s)
		s.pinned = pinned
		m.changedLocked(s, before)
		m.persistLocked(s)
	}
	return m.summaryLocked(s), nil
}

// moveStage moves a Task from one of the stages in from to stage to. Leaving
// the active stage closes the conversation. Holding s.op keeps prompts, drains
// and opens out while the preconditions are checked.
func (m *Manager) moveStage(id, to string, from ...string) (_ SessionSummary, err error) {
	s, err := m.lookup(id)
	if err != nil {
		return SessionSummary{}, err
	}
	defer func() {
		if err != nil {
			m.logThread(id, "thread stage not changed", "stage", stageName(to), "reason", feature.Reason(err))
		}
	}()
	s.op.Lock()
	defer s.op.Unlock()
	m.mu.Lock()
	switch {
	case s.removed:
		m.mu.Unlock()
		return SessionSummary{}, newError(http.StatusNotFound, msgSessionNotFound)
	case m.closed:
		m.mu.Unlock()
		return SessionSummary{}, errShuttingDown
	case !slices.Contains(from, s.stage):
		m.mu.Unlock()
		return SessionSummary{}, newError(http.StatusConflict, "a thread that is %s cannot be %s", stageName(s.stage), stageVerb(to))
	}
	conv, err := m.restageLocked(s, to, "")
	if err != nil {
		m.mu.Unlock()
		return SessionSummary{}, err
	}
	m.logThread(id, "thread stage changed", "stage", stageName(to), "by", "owner")
	m.mu.Unlock()
	if conv != nil {
		m.closeConversation(conv)
	}
	if err := m.flush(); err != nil {
		log.Warn("persist web task stage failed", "thread", id, "error", err)
	}
	return m.Summary(id)
}

// restageLocked moves s to stage to and returns the conversation to close
// outside mu, or nil. by is who settles it: "" for the owner, settledByAuto
// for the quiet-Task sweep and settledByMerged for the merged-work sweep,
// whose settles are not Task activity. The caller
// holds s.op and mu and checked the stage s leaves.
func (m *Manager) restageLocked(s *webSession, to, by string) (agentapi.Conversation, error) {
	before := m.summaryLocked(s)
	var conv agentapi.Conversation
	if s.stage == StageActive {
		if err := s.settleableLocked(); err != nil {
			return nil, err
		}
		// Only a stage change waits for a compaction: fork, rewind and git
		// actions may run during one.
		if s.compaction.running && s.conv != nil {
			return nil, newError(http.StatusConflict, "the thread is compacting its conversation; wait for it to finish")
		}
		if s.conv != nil {
			conv = m.disconnectLocked(s, "the thread is put away")
		}
	}
	now := m.now()
	if by == "" {
		s.ownerAt = now
	}
	switch to {
	case StageSettled:
		s.settle.at, s.settle.by = now, by
	case StageArchived:
		s.archivedAt = now
	case StageActive:
		s.settle.at, s.settle.by = time.Time{}, ""
		// A reopened Thread never resumes autopilot by itself: its next
		// open starts interactive (openLocked).
		s.execution.leaveAutopilot = true
		if s.stage == StageArchived {
			s.archivedAt = time.Time{}
			s.setBase(StateCompleted, "")
			s.stop.code, s.unseenEnd = "", false
		}
	}
	s.stage = to
	if to != StageActive {
		s.listCache = threadListCache{}
		// Pinning is for active Tasks; Reopen and Unarchive do not pin again.
		s.pinned = false
		m.dropShipClickLocked(s)
		if s.shipping() {
			if by == settledByMerged {
				if note := m.shipReviewNoteLocked(s, s.ship.current.Head, s.ship.current.Base); note != "" {
					m.noteShipLocked(s, "", upperFirst(s.ship.current.Ref)+" is merged into "+s.ship.current.Base+"."+note)
				}
				m.setShipLocked(s, shipMerged, "")
			} else {
				m.dropShipLocked(s)
			}
		}
		m.releaseClosedHistoryLocked(s)
		m.kickWorktreeRemoveLocked(s)
		s.loops.endGateLocked(true)
		s.retry.cancelLocked(false)
		m.forgetStartLocked(s)
		m.endMessagesLocked(s, stageVerb(s.stage))
	}
	if by != "" {
		// updated_at stays the Task's last activity.
		s.persisted = s.key()
		m.persistLocked(s)
	}
	m.changedLocked(s, before)
	return conv, nil
}

// settleableLocked reports why an active Task cannot be settled or archived
// now, or nil. A pending interaction that does not make the Task busy is a
// yolo approval still on its way to the provider.
func (s *webSession) settleableLocked() error {
	if len(s.sends.steered) > 0 {
		return newError(http.StatusConflict, "a message is still on its way to the agent; try again when the agent has it")
	}
	return s.restsLocked()
}

// restsLocked is settleableLocked, but for a message that the provider holds
// and did not use yet: closing the conversation puts that one in the queue.
func (s *webSession) restsLocked() error {
	switch {
	case busy(s.state()):
		return newError(http.StatusConflict, "the thread is running or waiting for input; stop the turn first")
	case slices.ContainsFunc(s.asks.all, func(ix *interaction) bool { return ix.State == agentapi.InteractionPending }):
		return newError(http.StatusConflict, "a permission request is still being answered; try again")
	case s.queued() || s.queue.sending != nil || s.sends.unconfirmed != nil:
		return newError(http.StatusConflict, "the thread has queued prompts; send or clear them first")
	case s.subagents.running() > 0:
		return newError(http.StatusConflict, "subagents are still running; wait for them or stop them first")
	case s.runningBackgroundTasks() > 0:
		return newError(http.StatusConflict, "background tasks are still running; wait for them or stop them first")
	}
	return nil
}

// readOnlyLocked refuses changes to a settled or archived Task.
func (s *webSession) readOnlyLocked() error {
	switch s.stage {
	case StageSettled:
		return newError(http.StatusConflict, "the thread is settled; reopen it first")
	case StageArchived:
		return newError(http.StatusConflict, "the thread is archived")
	}
	return nil
}

func stageName(stage string) string {
	if stage == StageActive {
		return "active"
	}
	return stage
}

func stageVerb(stage string) string {
	switch stage {
	case StageSettled:
		return "settled"
	case StageArchived:
		return "archived"
	}
	return "reopened"
}

// handleStage serves a Task stage change, answering with the summary.
func (s *Server) handleStage(move func(*Manager, string) (SessionSummary, error)) http.HandlerFunc {
	return s.stageHandler(move, false)
}

// handlePutAway serves Settle and Archive: unless the body says
// {"force": true}, a Task with unsaved git work of its own (putAwayWork) is
// refused with 409 unsaved_work, its counts and first changed files.
func (s *Server) handlePutAway(move func(*Manager, string) (SessionSummary, error)) http.HandlerFunc {
	return s.stageHandler(move, true)
}

// handleArchiveCheck is Archive's dry run: the 409 unsaved_work refusal an
// unforced Archive would meet now, or 204. Nothing moves. It is a GET so an
// older instance answers 405 instead of archiving.
func (s *Server) handleArchiveCheck(w http.ResponseWriter, r *http.Request) {
	writeNoContent(w, s.m.checkUnsaved(r.Context(), r.PathValue("id")))
}

func (s *Server) stageHandler(move func(*Manager, string) (SessionSummary, error), guarded bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if guarded {
			var body struct {
				Force bool `json:"force"`
			}
			if !decodeOptionalBody(w, r, &body) {
				return
			}
			if !body.Force {
				if err := s.m.checkUnsaved(r.Context(), r.PathValue("id")); err != nil {
					writeFailure(w, err)
					return
				}
			}
		}
		respond(w, http.StatusOK)(move(s.m, r.PathValue("id")))
	}
}
