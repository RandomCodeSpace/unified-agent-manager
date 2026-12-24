package web

import (
	"cmp"
	"encoding/json"
	"maps"
	"net/http"
	"slices"
	"sort"
	"sync"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func (m *Manager) lookup(id string) (*webSession, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	if s == nil {
		return nil, newError(http.StatusNotFound, msgSessionNotFound)
	}
	return s, nil
}

func (m *Manager) summaryLocked(s *webSession) SessionSummary {
	permissions, questions := s.pendingKinds()
	capabilities := m.infos[s.provider].Capabilities
	if capabilities.SessionDiffNeedsTracking && !s.nativeChanges {
		capabilities.SessionDiff = false
	}
	forkOf, forkUser := "", ""
	if s.fork != nil {
		forkOf, forkUser = s.fork.SourceTaskID, s.fork.UserItemID
	}
	out := SessionSummary{
		ID: s.id, ProjectID: s.projectID, Provider: s.provider, Model: s.model, Name: s.name, Title: s.title,
		Effort: s.effort, ContextSize: cmp.Or(s.contextSize, "default"), Agent: s.agent, OutputStyle: s.style, Skills: s.skillChoice, Context: s.context, Usage: s.usage, ModelsUsed: s.modelsUsed, Budget: m.budgetViewLocked(s), Handoff: s.handoff,
		LastModel: s.lastModel, SubagentsRunning: s.runningSubagents(), BackgroundTasksRunning: s.runningBackgroundTasks(), Workdir: s.workdir, RealWorkdir: s.realWorkdir, ConversationID: s.convID,
		Execution: s.shownExecution(), Sandbox: s.sandbox, State: s.state(), StateDetail: s.detail, InterruptedAt: s.interruptedAt, Open: s.conv != nil, Pending: permissions + questions,
		CreatedAt: s.createdAt, UpdatedAt: s.updatedAt, Capabilities: capabilities, Queued: len(s.queue), QueuePaused: s.queuePaused, Sending: s.queueSending != nil || s.starting || s.resuming != nil && s.waitingResume() == nil,
		Mode: string(s.mode), ModeUnknown: s.modeUnknown, Stage: s.stage, SettledAt: s.settledAt, SettledBy: s.settledBy, ArchivedAt: s.archivedAt, SpawnedBy: s.spawnedBy, RoutineID: s.routineID, Pinned: s.pinned, NoSettleSuggestion: s.noSettle,
		Ask: s.pendingAsk(), Denied: s.deniedLast(), GrantsClearedAt: s.grantsClearedAt, EventAt: s.eventAt, Compacting: s.compacting && s.conv != nil, CompactingBackground: s.compactingBackground && s.conv != nil, CompactThreshold: s.openCompactAt(), CompactFirstAt: s.compactFirstFrom(),
		Diff:       s.diff,
		GitPending: m.gitPending[m.pendingTop[s.workdir]],
		RerunOf:    s.rerunOf, Issue: s.issue, Outcome: s.outcome, SettleSuggestion: m.settleSuggestionLocked(s), SettleCheck: s.settleCheckResult(), StopReason: s.shownStopReason(), FailureKind: string(s.failKind), Retry: s.retry,
		ForkOf: forkOf, ForkUserItemID: forkUser, NotStarted: s.fork != nil && s.base == StateClosed && len(s.turnTimings) == 0, Rewind: s.rewindSummary(),
		Branch:            s.branch,
		TitlePending:      s.titling || s.titleWait != nil,
		TitleJob:          s.titleJob,
		TitleKept:         s.titleKept,
		Unread:            s.unseenEnd && s.stage == StageActive,
		MergeRequest:      s.mergeRequest,
		Artifacts:         s.artifacts,
		ArtifactsRevision: s.artifactsRevision,
		Waiting:           m.waitingLocked(s),
	}
	out.Ship, out.ShipBase = s.shipViewLocked(), m.shipBaseLocked(s)
	out.BranchLinkURL, out.BranchLinkBranch = m.branchLinkLocked(s)
	if s.setup != nil {
		out.SetupStartedAt, out.SetupSpecKit = s.setup.started, s.setup.specKit
	}
	if s.place != nil && s.place.Worktree != "" {
		out.Worktree = WorktreeInfo{Path: s.place.Worktree, Branch: s.place.Branch, Existing: s.place.Existing, Base: s.place.Base, SizeBytes: m.worktrees.sizes[s.place.Worktree].bytes}
	}
	return out
}

// detailLocked builds the retained web transcript and controls.
func (m *Manager) detailLocked(s *webSession) SessionDetail {
	d := m.detailControlsLocked(s)
	d.Items, d.Subagents = s.agentItems(""), s.subagentList()
	return d
}

// detailControlsLocked is detailLocked without the transcript lists, which
// the compact representation shadows with its own.
func (m *Manager) detailControlsLocked(s *webSession) SessionDetail {
	m.ownStoredTurnChangesLocked(s)
	timings := store.CloneTurnTimings(s.turnTimings)
	if timings == nil {
		timings = []TurnTiming{}
	}
	d := SessionDetail{
		PlanVersion:      s.planVersion,
		PlanPath:         s.planPath,
		SessionSummary:   m.summaryLocked(s),
		Seq:              m.seq,
		TurnTimings:      timings,
		SteeredPeers:     slices.Clone(s.steeredPeers),
		ChildThreads:     cloneChildThreads(s.childThreads),
		Interactions:     make([]agentapi.Interaction, 0, len(s.interactions)),
		HistoryTruncated: s.truncated,
		Queue:            s.queueSnapshot(),
		History:          s.historyState(),
		HistoryReason:    s.historyReason,
	}
	if s.fork != nil {
		d.ForkWakes = s.fork.Wakes
	}
	for _, ix := range s.interactions {
		d.Interactions = append(d.Interactions, ix.public())
	}
	if s.backgroundTasks != nil {
		snapshot := *s.backgroundTasks
		snapshot.Tasks = slices.Clone(snapshot.Tasks)
		d.BackgroundTasks = &snapshot
	}
	if s.schedules != nil {
		snapshot := *s.schedules
		snapshot.Entries = slices.Clone(snapshot.Entries)
		d.Schedules = &snapshot
	}
	if s.mcpStatus != nil {
		snapshot := *s.mcpStatus
		snapshot.Servers = slices.Clone(snapshot.Servers)
		d.MCPStatus = &snapshot
	}
	d.SkillsLoaded = slices.Clone(s.skills)
	activity := s.turnActivity
	d.TurnActivity = &activity
	if s.last != nil {
		last := *s.last
		d.LastSubmission = &last
	}
	return d
}

func (m *Manager) summariesLocked() []SessionSummary {
	out := make([]SessionSummary, 0, len(m.sessions))
	for _, s := range m.sessions {
		out = append(out, m.summaryLocked(s))
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].CreatedAt.Equal(out[j].CreatedAt) {
			return out[i].CreatedAt.After(out[j].CreatedAt)
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// summaryJSON keeps each Thread's summary as a snapshot last encoded it,
// with that encoding, so a snapshot encodes only the summaries that changed.
// An encoding is reused only for a summary equal to the one it encodes.
type summaryJSON struct {
	mu      sync.Mutex
	gen     uint64
	entries map[string]*encodedSummary
}

type encodedSummary struct {
	summary SessionSummary // owned: snapshotSummary
	raw     []byte
	gen     uint64
}

// appendJSON appends sums as json.Marshal encodes them, with room for
// reserve more bytes; sums must be owned (snapshotSummary), as they are
// kept. It keeps only sums' entries.
func (c *summaryJSON) appendJSON(dst []byte, sums []SessionSummary, reserve int) ([]byte, error) {
	if sums == nil {
		return append(dst, "null"...), nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.entries == nil {
		c.entries = map[string]*encodedSummary{}
	}
	c.gen++
	raws := make([][]byte, len(sums))
	size := len(sums) + 1
	for i := range sums {
		e := c.entries[sums[i].ID]
		if e == nil || !sameSummary(&e.summary, &sums[i]) {
			raw, err := json.Marshal(&sums[i])
			if err != nil {
				return nil, err
			}
			e = &encodedSummary{summary: sums[i], raw: raw}
			c.entries[sums[i].ID] = e
		}
		e.gen = c.gen
		raws[i] = e.raw
		size += len(e.raw)
	}
	maps.DeleteFunc(c.entries, func(_ string, e *encodedSummary) bool { return e.gen != c.gen })
	dst = append(slices.Grow(dst, size+reserve), '[')
	for i, raw := range raws {
		if i > 0 {
			dst = append(dst, ',')
		}
		dst = append(dst, raw...)
	}
	return append(dst, ']'), nil
}

// List returns every web session, newest first.
func (m *Manager) List() []SessionSummary {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.summariesLocked()
}

// Summary returns one session's summary.
func (m *Manager) Summary(id string) (SessionSummary, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[id]
	if s == nil {
		return SessionSummary{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	return m.summaryLocked(s), nil
}

// Detail returns one session with its retained transcript. Asking for it
// starts a read-only load of the recorded transcript when the conversation
// is not open and the transcript is not in memory.
func (m *Manager) Detail(id string) (SessionDetail, error) {
	s, err := m.lookup(id)
	if err != nil {
		return SessionDetail{}, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.removed {
		return SessionDetail{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	m.viewHistoryLocked(s)
	return m.detailLocked(s), nil
}

// shownExecution is the conversation's execution state; while no
// conversation is open (settled, archived, closed idle or not yet reopened
// after a restart), it carries the mode the conversation last reported,
// still not known: nothing runs in that mode until a live conversation
// reports again.
func (s *webSession) shownExecution() *agentapi.ExecutionState {
	if s.conv != nil || s.executionMode == "" || s.execution != nil && s.execution.Known {
		return s.execution
	}
	state := agentapi.ExecutionState{}
	if s.execution != nil {
		state = *s.execution
	}
	state.Known, state.Mode = false, s.executionMode
	return &state
}

func (s *Server) handleList(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.m.List())
}

func (s *Server) handleDetail(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.m.View(r.Context(), id); err != nil {
		writeFailure(w, err)
		return
	}
	s.m.checkBranchLink(r.Context(), id)
	if r.URL.Query().Get("view") == compactRepresentation {
		respond(w, http.StatusOK)(s.m.CompactDetail(id))
		return
	}
	detail, err := s.m.Detail(id)
	if err != nil {
		writeFailure(w, err)
		return
	}
	if r.URL.Query().Get("history") == "recent" {
		detail = recentDetail(detail)
	}
	writeJSON(w, http.StatusOK, detail)
}
