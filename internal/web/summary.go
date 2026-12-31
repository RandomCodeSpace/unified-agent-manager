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
	permissions, questions := s.asks.pendingKinds()
	capabilities := m.infos[s.provider].Capabilities
	if capabilities.SessionDiffNeedsTracking && !s.files.native {
		capabilities.SessionDiff = false
	}
	forkOf, forkUser := "", ""
	if s.origin.fork != nil {
		forkOf, forkUser = s.origin.fork.SourceTaskID, s.origin.fork.UserItemID
	}
	out := SessionSummary{
		ID: s.id, ProjectID: s.projectID, Provider: s.provider, Model: s.model, Name: s.name, Title: s.title,
		Effort: s.effort, ContextSize: cmp.Or(s.contextSize, "default"), Agent: s.agent, OutputStyle: s.style, Skills: s.skills.choice, Context: s.usage.context, Usage: s.usage.total, ModelsUsed: s.usage.models, Budget: m.budgetViewLocked(s), Handoff: s.budget.handoff,
		LastModel: s.turn.model, SubagentsRunning: s.subagents.running(), BackgroundTasksRunning: s.runningBackgroundTasks(), Workdir: s.workdir, RealWorkdir: s.realWorkdir, ConversationID: s.convID,
		Execution: s.shownExecution(), Sandbox: s.sandbox, State: s.state(), StateDetail: s.detail, InterruptedAt: s.resume.interruptedAt, Open: s.conv != nil, Pending: permissions + questions,
		CreatedAt: s.createdAt, UpdatedAt: s.updatedAt, OwnerAt: s.ownerAt, Capabilities: capabilities, Queued: len(s.queue.prompts), QueuePaused: s.queue.paused, Sending: s.queue.sending != nil || s.limit.starting || s.resume.interrupted != nil && s.queue.waitingResume() == nil,
		Mode: string(s.mode), ModeUnknown: s.modeChange.unknown, Stage: s.stage, SettledAt: s.settle.at, SettledBy: s.settle.by, ArchivedAt: s.archivedAt, SpawnedBy: s.origin.spawnedBy, RoutineID: s.origin.routineID, Pinned: s.pinned, NoSettleSuggestion: s.settle.off,
		Ask: s.asks.summary(), Denied: s.deniedLast(), GrantsClearedAt: s.asks.grantsClearedAt, EventAt: s.eventAt, Compacting: s.compaction.running && s.conv != nil, CompactingBackground: s.compaction.background && s.conv != nil, CompactThreshold: s.openCompactAt(), CompactFirstAt: s.compactFirstFrom(),
		Diff:       s.files.diff,
		GitPending: m.gitPending[m.pendingTop[s.workdir]],
		RerunOf:    s.origin.rerunOf, Issue: s.origin.issue, Outcome: s.assist.outcome, SettleSuggestion: m.settleSuggestionLocked(s), SettleCheck: s.settle.checkResult(), StopReason: s.shownStopReason(), FailureKind: string(s.failKind), Retry: s.retry.pending,
		ForkOf: forkOf, ForkUserItemID: forkUser, NotStarted: s.origin.fork != nil && s.base == StateClosed && len(s.turn.timings) == 0, Rewind: s.rewindSummary(),
		Branch:            s.folder.branch,
		TitlePending:      s.titles.running || s.titles.wait != nil,
		TitleJob:          s.titles.jobs,
		TitleKept:         s.titles.kept,
		Unread:            s.unseenEnd && s.stage == StageActive,
		MergeRequest:      s.folder.mergeRequest,
		Artifacts:         s.artifacts,
		ArtifactsRevision: s.artifactsRevision,
		Waiting:           m.waitingLocked(s),
		Computer:          s.computer,
	}
	out.Ship, out.ShipBase = s.shipViewLocked(), m.shipBaseLocked(s)
	out.BranchLinkURL, out.BranchLinkBranch = m.branchLinkLocked(s)
	if s.folder.setup != nil {
		out.SetupStartedAt, out.SetupSpecKit = s.folder.setup.started, s.folder.setup.specKit
	}
	if s.folder.place != nil && s.folder.place.Worktree != "" {
		out.Worktree = WorktreeInfo{Path: s.folder.place.Worktree, Branch: s.folder.place.Branch, Existing: s.folder.place.Existing, Base: s.folder.place.Base, SizeBytes: m.worktrees.sizes[s.folder.place.Worktree].bytes}
	}
	return out
}

// detailLocked builds the retained web transcript and controls.
func (m *Manager) detailLocked(s *webSession) SessionDetail {
	d := m.detailControlsLocked(s)
	d.Items, d.Subagents = s.items.ofAgent(""), s.subagents.list()
	return d
}

// detailControlsLocked is detailLocked without the transcript lists, which
// the compact representation shadows with its own.
func (m *Manager) detailControlsLocked(s *webSession) SessionDetail {
	m.ownStoredTurnChangesLocked(s)
	timings := store.CloneTurnTimings(s.turn.timings)
	if timings == nil {
		timings = []TurnTiming{}
	}
	d := SessionDetail{
		PlanVersion:      s.plan.version,
		PlanPath:         s.plan.path,
		FilesAt:          cmp.Or(s.files.toldAt, m.files.since),
		SessionSummary:   m.summaryLocked(s),
		Seq:              m.seq,
		TurnTimings:      timings,
		SteeredPeers:     slices.Clone(s.peers.steeredItems),
		ChildThreads:     cloneChildThreads(s.family.childThreads),
		Interactions:     make([]agentapi.Interaction, 0, len(s.asks.all)),
		HistoryTruncated: s.items.truncated,
		Queue:            s.queue.snapshot(),
		History:          s.history.reported(),
		HistoryReason:    s.history.reason,
	}
	if s.origin.fork != nil {
		d.ForkWakes = s.origin.fork.Wakes
	}
	for _, ix := range s.asks.all {
		d.Interactions = append(d.Interactions, ix.public())
	}
	if s.subagents.backgroundTasks != nil {
		snapshot := *s.subagents.backgroundTasks
		snapshot.Tasks = slices.Clone(snapshot.Tasks)
		d.BackgroundTasks = &snapshot
	}
	if s.schedules != nil {
		snapshot := *s.schedules
		snapshot.Entries = slices.Clone(snapshot.Entries)
		d.Schedules = &snapshot
	}
	if s.mcp.status != nil {
		snapshot := *s.mcp.status
		snapshot.Servers = slices.Clone(snapshot.Servers)
		d.MCPStatus = &snapshot
	}
	d.SkillsLoaded = slices.Clone(s.skills.loaded)
	activity := s.turn.activity
	d.TurnActivity = &activity
	if s.sends.last != nil {
		last := *s.sends.last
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
	if s.conv != nil || s.execution.lastMode == "" || s.execution.state != nil && s.execution.state.Known {
		return s.execution.state
	}
	state := agentapi.ExecutionState{}
	if s.execution.state != nil {
		state = *s.execution.state
	}
	state.Known, state.Mode = false, s.execution.lastMode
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
