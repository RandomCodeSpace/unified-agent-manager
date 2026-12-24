package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/charts"
)

// View opens a session's conversation lazily for a viewer and waits a bounded
// time for it. The open runs on the service, not on ctx: a viewer leaving
// early does not abort it.
func (m *Manager) View(ctx context.Context, id string) error {
	s, err := m.lookup(id)
	if err != nil {
		return err
	}
	done := m.viewOpen(s)
	timer := time.NewTimer(viewWait)
	defer timer.Stop()
	select {
	case <-done:
	case <-timer.C:
	case <-ctx.Done():
	}
	return nil
}

// ViewWatch is View for a Thread switch on an open page. When the open reads
// the recorded transcript, which is not in memory, it returns without waiting:
// the viewer shows the transcript loading, and the open sends it in one
// history event. A transcript in memory waits as View does, so the open does
// not send it a second time. A page load still waits in View.
func (m *Manager) ViewWatch(ctx context.Context, id string) error {
	s, err := m.lookup(id)
	if err != nil {
		return err
	}
	done := m.viewOpen(s)
	m.mu.Lock()
	unread := s.opening != nil && s.history.state == "" && len(s.items.all) == 0
	m.mu.Unlock()
	if unread {
		return nil
	}
	timer := time.NewTimer(viewWait)
	defer timer.Stop()
	select {
	case <-done:
	case <-timer.C:
	case <-ctx.Done():
	}
	return nil
}

var closedChan = func() chan struct{} { ch := make(chan struct{}); close(ch); return ch }()

func (m *Manager) viewOpen(s *webSession) <-chan struct{} {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed || !m.autoOpenableLocked(s) {
		return closedChan
	}
	if s.opening != nil {
		return s.opening
	}
	before := m.summaryLocked(s)
	s.opening = make(chan struct{})
	done := s.opening
	m.changedLocked(s, before)
	m.wg.Add(1)
	go func() {
		defer log.Recover("session open", &m.mu)
		defer m.wg.Done()
		s.op.Lock()
		defer s.op.Unlock()
		_ = m.openLocked(s, false)
	}()
	return done
}

// autoOpenableLocked reports whether merely viewing s may open its
// conversation. Failed, closed, settled and archived sessions stay as they
// are until the user acts on them, so their reported outcome is not replaced
// by a page load.
func (m *Manager) autoOpenableLocked(s *webSession) bool {
	return !s.removed && s.stage == StageActive && s.conv == nil && s.convID != "" && s.base != StateFailed && s.base != StateClosed &&
		m.providers[s.provider] != nil && m.runsLocked(s.provider, s.model)
}

func (m *Manager) finishOpeningLocked(s *webSession) {
	if s.opening != nil {
		close(s.opening)
		s.opening = nil
	}
}

// onDemandTools are the uam tools few turns call. They load through the
// provider's tool search (HostTool.OnDemand) instead of adding their
// definitions to every request. uam_request_approval stays: what it says also
// keeps an agent from a loss nobody can undo.
// See docs/guide/copilot.md "MCP servers".
var onDemandTools = map[string]bool{
	createTaskToolName: true, addProjectToolName: true, publishToolName: true, secretTool.Name: true,
	charts.ToolName: true, sendToolName: true,
}

// withHostToolsLocked adds the host tools of s, req's Task, when there are
// any, the built-in skills and the compaction threshold to req. The caller
// holds mu.
func (m *Manager) withHostToolsLocked(req agentapi.OpenRequest, s *webSession) agentapi.OpenRequest {
	req.Hooks.Unattended = func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return s.origin.routineID != "" || unattended(s)
	}
	req.Hooks.Pre = func(ctx context.Context, use agentapi.ToolUse) agentapi.ToolVerdict { return m.preToolUse(ctx, s, use) }
	req.Hooks.Failed = func(ctx context.Context, use agentapi.ToolUse, failure string) string {
		return m.failedToolUse(ctx, s, use, failure)
	}
	req.Hooks.Succeeded = func(ctx context.Context, use agentapi.ToolUse) { m.succeededToolUse(ctx, s, use) }
	req.Hooks.Digest = checkDigest
	req.Hooks.Prompt = func(context.Context) string { return m.takePromptNotes(s) }
	req.Hooks.PromptQuiet = func(context.Context) string {
		return strings.TrimSpace(m.budgetTurnNote(s) + "\n\n" + m.allowAllDecideNote(s))
	}
	req.Hooks.SubagentModel = m.subagentModel
	req.SkillDirectories = m.skillDirs
	req.AssistedInstructions = m.assistedRules
	req.Instructions = m.placeInstructionsLocked(s)
	if req.Instructions != "" {
		s.folder.toldBranch = s.folder.branch // "" with noBranchNote
	}
	if s.origin.spawnedBy != "" {
		note := "A parent Thread (" + s.origin.spawnedBy + ") started you. Only the parent can add projects or start another Thread. Work within your assignment. Requests for more resources or a change of scope go to the parent: put the request first in your final reply, or use uam_send when it is offered. If the owner explicitly asks for a new Thread, direct that request to the parent. Leave the decision to the parent. Do not ask the owner to relay it. The parent cannot grant owner permissions."
		req.Instructions = strings.TrimSpace(req.Instructions + "\n\n" + note)
	}
	if s.origin.autoInvestigation || s.origin.routineID != "" {
		req.Instructions = strings.TrimSpace(req.Instructions + "\n\nThis is an automated run. Stay within its assigned Project and instructions. You cannot add Projects or launch Threads. Report unmet prerequisites in your result.")
	}
	req.OutputStyle = m.outputStyleLocked(s)
	req.Skills = s.skills.choice
	req.AdditionalDirectories = m.directoriesLocked(s)
	s.openStyle = req.OutputStyle
	if t := m.settings.CompactionThreshold; t != nil {
		req.CompactionThreshold = float64(*t) / 100
	}
	s.compaction.at = m.settings.compactionThreshold()
	if m.hostTools != nil {
		req.Tools, req.CallTool = m.hostTools(req.SessionID, !s.ownerAgent(""))
		// Only where the owner works: a routine's run would wait for nobody.
		req.SecretPrompts = m.settings.SecretInput && s.ownerAgent("")
		for i := range req.Tools {
			req.Tools[i].OnDemand = onDemandTools[req.Tools[i].Name]
		}
	}
	return req
}

// unusedLocked reports whether the active s never had a turn and nothing was
// ever sent in it, as when its first message waited to start, was stopped or
// was removed: its provider may have no record of the conversation, and none
// is lost. The command a launch runs to turn autopilot on is no message. The
// caller holds mu.
func (s *webSession) unusedLocked() bool {
	reached := func(sub Submission) bool {
		return (sub.Status == SubmissionAccepted || sub.Status == SubmissionUncertain) && !strings.HasPrefix(sub.RequestID, launchRequestPrefix)
	}
	// A notice is uam's, such as one on the setup of the folder.
	said := func(it agentapi.Item) bool { return it.Kind != agentapi.ItemNotice }
	switch s.base {
	case StateIdle, StateCancelled, StateClosed, StateFailed:
	default:
		return false // an older version kept no timing of its turns
	}
	return s.stage == StageActive && len(s.turn.timings) == 0 && !slices.ContainsFunc(s.items.all, said) && !s.origin.imported && s.origin.terminalID == "" && s.origin.fork == nil && s.sends.message == nil && s.sends.unconfirmed == nil &&
		!slices.ContainsFunc(s.sends.submissions, reached) && !slices.ContainsFunc(s.sends.ledger, reached)
}

// openLocked reopens s's exact conversation. The caller holds s.op. explicit
// is true for user actions (sending a prompt); a viewer only opens sessions
// autoOpenableLocked allows.
func (m *Manager) openLocked(s *webSession, explicit bool) error {
	m.syncAssisted(s.provider)
	// Refresh a shared-folder branch place against disk before building
	// instructions, so reopening after a switch never tells the agent a stale branch.
	m.mu.Lock()
	checkPlaceBranch := !s.removed && s.folder.place != nil && s.folder.place.Mode == placeBranch
	checkDir, seq := s.workdir, s.folder.branchSeq
	m.mu.Unlock()
	if checkPlaceBranch && checkDir != "" {
		// Any read but a branch name, a failed one included, is no branch.
		branch, _ := readBranch(m.ctx, checkDir)
		m.mu.Lock()
		if s.folder.branchSeq == seq {
			m.applyBranchLocked(s, branch)
		}
		m.mu.Unlock()
	}
	m.mu.Lock()
	if s.removed {
		m.finishOpeningLocked(s)
		m.mu.Unlock()
		return newError(http.StatusNotFound, msgSessionNotFound)
	}
	if s.conv != nil || m.closed || (!explicit && !m.autoOpenableLocked(s)) {
		before := m.summaryLocked(s)
		m.finishOpeningLocked(s)
		// A viewer told the transcript was loading gets it read instead.
		m.viewHistoryLocked(s)
		m.changedLocked(s, before)
		open, closed := s.conv != nil, m.closed
		m.mu.Unlock()
		if !open && closed {
			return errShuttingDown
		}
		return nil
	}
	before := m.summaryLocked(s)
	prov := m.providers[s.provider]
	if prov == nil || s.convID == "" {
		detail := fmt.Sprintf("provider %q is not available in this service", s.provider)
		if s.convID == "" {
			detail = "this session has no provider conversation id; uam will not create a replacement"
		}
		if s.settle.reopening == nil {
			s.setBase(StateFailed, detail)
		}
		m.finishOpeningLocked(s)
		m.changedLocked(s, before)
		m.mu.Unlock()
		return newError(http.StatusConflict, "%s", detail)
	}
	if s.opening == nil {
		s.opening = make(chan struct{})
	}
	s.history.stopReadLocked()
	s.gen++
	gen := s.gen
	// The owner's Stop ends the start of the agent (stopStartLocked).
	stopCtx, stopOpen := context.WithCancelCause(m.ctx)
	defer stopOpen(nil)
	s.stop.cancelOpen = stopOpen
	s.compaction.running, s.compaction.background = false, false
	active := s.stage == StageActive
	m.changedLocked(s, before)
	m.mu.Unlock()

	var worktreeErr error
	if active {
		worktreeErr = m.restoreWorktree(m.ctx, s)
	}
	m.mu.Lock()
	before = m.summaryLocked(s)
	// Read only now: a removal of the worktree that was under way took the
	// ports back, and the instructions below name the ones it has.
	if p := s.folder.place; active && worktreeErr == nil && p != nil && p.Worktree != "" && p.PortBase == 0 {
		p.PortBase = m.freePortsLocked()
		m.shareWorktreeLocked(p)
	}
	req := m.withHostToolsLocked(agentapi.OpenRequest{SessionID: s.id, ConversationID: s.convID, Workdir: s.workdir, Title: s.name, Agent: s.agent, Events: sink{m: m, s: s, gen: gen}, ValidateFile: m.declarationValidator(s.id, s.workdir), AssistedApprovalModel: approvalModel(s.mode), LeaveAutopilot: s.execution.leaveAutopilot, ApplyMCPSettings: s.mcp.applySaved}, s)
	if s.folder.note == req.Instructions || req.Instructions == noBranchNote {
		s.folder.note, s.folder.noteFor = "", "" // the new instructions already say it, or say where the folder is better
	}
	withHistory, unused := m.infos[s.provider].Capabilities.History, s.unusedLocked()
	model, effort, contextSize := s.model, s.effort, cmp.Or(s.contextSize, "default")
	req.Model, req.Effort, req.ContextSize = model, effort, contextSize
	// The same conversation reopens with the context its last report gave.
	if s.convID == "" {
		s.usage.context = nil
	}
	var selectionErr error
	if effort != "" || contextSize != "default" {
		selectionErr = m.validateSelectionLocked(s.provider, model, effort, contextSize)
	}
	if selectionErr == nil && s.mode == store.ModeAssisted {
		selectionErr = m.assistedSupportLocked(s.provider)
	}
	m.changedLocked(s, before)
	// A worktree missing at Start was not located; restoring brings it back.
	located := s.folder.checkout.Common != ""
	m.mu.Unlock()
	if !located {
		loc := m.locateCheckout(m.ctx, s.workdir)
		m.mu.Lock()
		s.folder.checkout = loc
		m.mu.Unlock()
	}
	ctx, cancel := context.WithTimeout(stopCtx, openTimeout)
	defer cancel()
	var conv agentapi.Conversation
	// A worktree that is not back fails the open: the folder may not exist.
	err := cmp.Or(worktreeErr, selectionErr)
	if err == nil {
		req.AdditionalDirectories = validDirectories(req.AdditionalDirectories)
		conv, err = prov.Open(ctx, req)
	}
	if unused && errors.Is(err, agentapi.ErrConversationNotFound) {
		// Copilot keeps no record of a conversation without a message, so a
		// Thread that waited to start over a restart gets a new one.
		req.ConversationID = ""
		if conv, err = prov.Open(ctx, req); err == nil && !store.ValidProviderSessionID(conv.ID()) {
			m.closeConversation(conv)
			err = errors.New("the provider returned an unusable conversation id")
		} else if err == nil {
			req.ConversationID = conv.ID()
		}
	}
	if err == nil && conv.ID() != req.ConversationID {
		// Exactness is the contract: a different conversation is a failure,
		// not a substitute.
		m.closeConversation(conv)
		err = fmt.Errorf("provider opened conversation %q instead of %q", conv.ID(), req.ConversationID)
	}
	// Apply the selected model before anything is sent: it may have been
	// changed while the conversation was closed. A conversation that cannot
	// take it, ErrUnsupported included (a provider with a catalog must
	// switch), is not used with another model.
	if err == nil && model != "" {
		if setErr := conv.SetModel(ctx, model, effort, contextSize); setErr != nil {
			m.closeConversation(conv)
			err = fmt.Errorf("apply model %s: %w", model, setErr)
		}
	}
	var history agentapi.History
	var histErr error
	if err == nil && withHistory {
		if history, histErr = conv.History(ctx); histErr != nil {
			log.Warn("read web conversation history failed", "thread", s.id, "error", histErr)
		}
		// Only a conversation that is still the current one stores images.
		m.mu.Lock()
		current := s.gen == gen && !m.closed
		m.mu.Unlock()
		for i := range history.Items {
			if current && history.Items[i].Kind == agentapi.ItemTool {
				m.keepImages(s, &history.Items[i])
			}
		}
	}
	notes := notesOf(history.Items)

	m.mu.Lock()
	before = m.summaryLocked(s)
	stale := s.gen != gen || m.closed
	stopped := err != nil && errors.Is(context.Cause(stopCtx), errStoppedFirst)
	s.stop.cancelOpen = nil
	switch {
	case err == nil && !stale:
		s.conv, s.convID = conv, req.ConversationID
		s.modeChange.unknown = false // the open applied the recorded mode
		if req.LeaveAutopilot && s.execution.leaveAutopilot {
			s.execution.leaveAutopilot = false // the open left autopilot
			m.persistLocked(s)
		}
		if req.ApplyMCPSettings {
			s.mcp.applySaved = false // the open applied the saved MCP settings
		}
		s.activeAt = m.now()
		// A turn that failed while the conversation opened keeps its end.
		if s.base == StateClosed || s.base == StateFailed && !s.family.turnRan {
			s.setBase(StateIdle, "")
		}
		m.noteHistoryLocked(s, history, notes, withHistory && histErr == nil)
		m.applyHistoryLocked(s, history, false)
		m.openedHistoryLocked(s, withHistory, histErr)
		if withHistory && histErr == nil {
			m.rereadRewindLocked(s)
		}
		m.autoAllowPendingLocked(s, false)
		why := "a page shows the thread"
		if explicit {
			why = "a message or an action needs it"
		}
		m.logThread(s.id, "conversation opened", "conversation", s.convID, "reason", why)
	case err != nil && s.settle.reopening != nil:
		// Nothing is open, and the prompt stays with the owner (submit).
		m.settleAgainLocked(s)
		before = m.summaryLocked(s)
	case stopped:
		// The Stop said what the Thread is now.
	case err != nil && s.gen == gen:
		s.setBase(StateFailed, openFailureDetail(err, s.convID))
		// The failed conversation's schedules are not this Task's.
		if s.schedules != nil {
			m.schedulesLocked(s, nil)
		}
	}
	m.finishOpeningLocked(s)
	if err == nil && !stale {
		// A Resume while the conversation opened found the Thread busy and
		// left the queue to the next trigger: this is it.
		m.kickDrainLocked(s)
	}
	if err != nil && s.history.state == "" {
		// A viewer may be waiting for the transcript this open was to read.
		m.viewHistoryLocked(s)
	}
	m.changedLocked(s, before)
	m.mu.Unlock()

	if stopped {
		return errStoppedFirst
	}
	if err != nil {
		log.Warn("reopen web conversation failed", "thread", s.id, "provider", s.provider, "error", err)
		if errors.Is(err, agentapi.ErrUnsupported) {
			m.syncAssisted(s.provider)
		}
		if errors.Is(err, agentapi.ErrConversationNotFound) || errors.Is(err, agentapi.ErrAgentUnavailable) || errors.Is(err, errNoWorktree) {
			return newError(http.StatusConflict, "%s", openFailureDetail(err, req.ConversationID))
		}
		return newError(http.StatusBadGateway, "%s", openFailureDetail(err, req.ConversationID))
	}
	if stale {
		m.closeConversation(conv)
		return newError(http.StatusConflict, "the session changed while its conversation was opening")
	}
	return nil
}

func openFailureDetail(err error, convID string) string {
	if errors.Is(err, agentapi.ErrConversationNotFound) {
		return fmt.Sprintf("provider conversation %s no longer exists; uam did not create a replacement", convID)
	}
	if errors.Is(err, agentapi.ErrAgentUnavailable) {
		return shortError(err) + "; choose another agent or the default agent for this thread"
	}
	if errors.Is(err, errNoWorktree) {
		return shortError(err)
	}
	return "could not open the provider conversation: " + shortError(err)
}
