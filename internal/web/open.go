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
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/browser"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/charts"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/computer"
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
	charts.ToolName: true, sendToolName: true, browser.ToolName: true, computer.ToolName: true,
}

// withHostToolsLocked adds the host tools of s, req's Task, when there are
// any, the built-in skills and the compaction threshold to req. own is
// ownerDevicesOf's answer, asked first: the routines take mu inside their own
// lock. The caller holds mu.
func (m *Manager) withHostToolsLocked(req agentapi.OpenRequest, s *webSession, own ownerDevices) agentapi.OpenRequest {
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
	req.Hooks.Prompt = func(context.Context) string {
		if m.holdsNotes(s) {
			return ""
		}
		return m.takePromptNotes(s)
	}
	req.Hooks.PromptQuiet = func(context.Context) string {
		if m.holdsNotes(s) {
			return ""
		}
		return strings.TrimSpace(m.budgetTurnNote(s) + "\n\n" + m.allowAllDecideNote(s))
	}
	req.Hooks.SubagentModel = m.subagentModel
	req.Hooks.SubagentStalled = func(agentID string) {
		m.mu.Lock()
		defer m.mu.Unlock()
		m.tellSubagentStoppedLocked(s, agentID, false)
	}
	req.Hooks.KeepCache = func() bool { return m.mayKeepCache(s) }
	req.Hooks.Count = m.count
	req.SkillDirectories = m.skillDirs
	req.AssistedInstructions = m.assistedRules
	req.Instructions = m.placeInstructionsLocked(s)
	if req.Instructions != "" {
		s.folder.toldBranch = s.folder.branch // "" with noBranchNote
	}
	if s.origin.spawnedBy != "" {
		note := "A parent Thread (" + s.origin.spawnedBy + ") started you. You have the rights of any other Thread, but only the parent can start another Thread or manage routines. Do the work yourself: start subagents only when the owner or your task asks for them. Work within your assignment. A request for a new Thread or a change of scope goes to the parent, also when the owner asks you for a new Thread: put it first in your final reply, or use uam_send when it is offered. If the parent is gone, say so in your reply. The parent cannot grant owner permissions."
		req.Instructions = strings.TrimSpace(req.Instructions + "\n\n" + note)
	}
	if s.origin.autoInvestigation || s.origin.routineID != "" {
		req.Instructions = strings.TrimSpace(req.Instructions + "\n\nThis is an automated run. Stay within its assigned Project and instructions. You cannot add Projects or launch Threads. Report unmet prerequisites in your result.")
	}
	req.OutputStyle = m.outputStyleLocked(s)
	req.Skills = s.skills.choice
	req.AdditionalDirectories = m.directoriesLocked(s)
	if t := m.settings.CompactionThreshold; t != nil {
		req.CompactionThreshold = float64(*t) / 100
	}
	s.compaction.at = m.settings.compactionThreshold()
	if m.hostTools != nil {
		req.Tools, req.CallTool = m.hostTools(req.SessionID, s.ownerAgent(""), !s.mainAgent(""), own)
		// Only where the owner works: a routine's run would wait for nobody.
		req.SecretPrompts = m.settings.SecretInput && s.mainAgent("")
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

// openAttempt is one run of openLocked: what it asks the provider for, and what
// came of it.
type openAttempt struct {
	s    *webSession
	prov agentapi.Provider
	// explicit is openLocked's.
	explicit bool
	// gen is the s.gen of the conversation to come: a later one makes this
	// attempt stale.
	gen uint64
	// ctx ends with the service, and with the owner's Stop (stopStartLocked):
	// cancel gives the cause.
	ctx    context.Context
	cancel context.CancelCauseFunc
	// active is set unless the Thread was put away, and worktreeErr is why its
	// worktree is not there.
	active      bool
	worktreeErr error
	// settingsErr is why the provider cannot run the Thread as it is set.
	settingsErr error
	// located is set when git's folders of the working folder are known.
	located bool

	req agentapi.OpenRequest
	// unused is set for a Thread whose conversation the provider may not know,
	// as nothing was ever sent in it.
	unused bool
	conv   agentapi.Conversation

	// withHistory is set when the provider tells the transcript.
	withHistory bool
	history     agentapi.History
	histErr     error
}

// openLocked reopens s's exact conversation. The caller holds s.op. explicit
// is true for user actions (sending a prompt); a viewer only opens sessions
// autoOpenableLocked allows.
func (m *Manager) openLocked(s *webSession, explicit bool) error {
	m.syncAssisted(s.provider)
	m.refreshSharedBranch(s)
	o, err := m.beginOpen(s, explicit)
	if o == nil {
		return err
	}
	defer o.cancel(nil)
	if o.active {
		o.worktreeErr = m.restoreWorktree(m.ctx, s)
	}
	m.prepareOpen(o)
	if !o.located {
		loc := m.locateCheckout(m.ctx, s.workdir)
		m.mu.Lock()
		s.folder.checkout = loc
		m.mu.Unlock()
	}
	ctx, cancel := context.WithTimeout(o.ctx, openTimeout)
	defer cancel()
	err = m.openExact(ctx, o)
	if err == nil && o.withHistory {
		m.readOpened(ctx, o)
	}
	return m.endOpen(o, err)
}

// refreshSharedBranch reads the branch of a Thread that shares its folder, so
// that reopening after a switch never tells the agent a stale branch.
func (m *Manager) refreshSharedBranch(s *webSession) {
	m.mu.Lock()
	shares := !s.removed && s.folder.place != nil && s.folder.place.Mode == placeBranch
	dir, seq := s.workdir, s.folder.branchSeq
	m.mu.Unlock()
	if !shares || dir == "" {
		return
	}
	// Any read but a branch name, a failed one included, is no branch.
	branch, _ := readBranch(m.ctx, dir)
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.folder.branchSeq == seq {
		m.applyBranchLocked(s, branch)
	}
}

// beginOpen marks s as opening. It returns nil when there is nothing to open,
// with the reason when the caller needs a conversation and gets none.
func (m *Manager) beginOpen(s *webSession, explicit bool) (*openAttempt, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.removed {
		m.finishOpeningLocked(s)
		return nil, newError(http.StatusNotFound, msgSessionNotFound)
	}
	before := m.summaryLocked(s)
	if s.conv != nil || m.closed || (!explicit && !m.autoOpenableLocked(s)) {
		m.finishOpeningLocked(s)
		// A viewer told the transcript was loading gets it read instead.
		m.viewHistoryLocked(s)
		m.changedLocked(s, before)
		if s.conv == nil && m.closed {
			return nil, errShuttingDown
		}
		return nil, nil
	}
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
		return nil, newError(http.StatusConflict, "%s", detail)
	}
	if s.opening == nil {
		s.opening = make(chan struct{})
	}
	s.history.stopReadLocked()
	s.gen++
	o := &openAttempt{s: s, prov: prov, explicit: explicit, gen: s.gen, active: s.stage == StageActive}
	o.ctx, o.cancel = context.WithCancelCause(m.ctx)
	s.stop.cancelOpen = o.cancel
	s.compaction.running, s.compaction.background, s.memory.started = false, false, time.Time{}
	m.changedLocked(s, before)
	return o, nil
}

// prepareOpen makes the request for the provider, and checks that it can run the
// Thread with its settings.
func (m *Manager) prepareOpen(o *openAttempt) {
	s := o.s
	if o.active && o.worktreeErr == nil {
		m.givePorts(s) // The instructions below name them.
	}
	own := m.ownerDevicesOf(s)
	m.mu.Lock()
	defer m.mu.Unlock()
	before := m.summaryLocked(s)
	o.req = m.withHostToolsLocked(agentapi.OpenRequest{SessionID: s.id, ConversationID: s.convID, Workdir: s.workdir, Title: s.name, Agent: s.agent, Events: sink{m: m, s: s, gen: o.gen}, ValidateFile: m.declarationValidator(s.id, s.workdir), AssistedApprovalModel: approvalModel(s.mode), LeaveAutopilot: s.execution.leaveAutopilot, ApplyMCPSettings: s.mcp.applySaved}, s, own)
	o.req.Model, o.req.Effort, o.req.ContextSize = s.model, s.effort, cmp.Or(s.contextSize, "default")
	if s.folder.note == o.req.Instructions || o.req.Instructions == noBranchNote {
		s.folder.note, s.folder.noteFor = "", "" // the new instructions already say it, or say where the folder is better
	}
	o.withHistory, o.unused = m.infos[s.provider].Capabilities.History, s.unusedLocked()
	if o.req.Effort != "" || o.req.ContextSize != "default" {
		o.settingsErr = m.validateSelectionLocked(s.provider, o.req.Model, o.req.Effort, o.req.ContextSize)
	}
	if o.settingsErr == nil && s.mode == store.ModeAssisted {
		o.settingsErr = m.assistedSupportLocked(s.provider)
	}
	m.changedLocked(s, before)
	// A worktree missing at Start was not located; restoring brings it back.
	o.located = s.folder.checkout.Common != ""
}

// openExact opens the Thread's own conversation with its model. No other
// conversation takes its place, but for a Thread that was never used.
func (m *Manager) openExact(ctx context.Context, o *openAttempt) error {
	// A worktree that is not back fails the open: the folder may not exist.
	if err := cmp.Or(o.worktreeErr, o.settingsErr); err != nil {
		return err
	}
	o.req.AdditionalDirectories = validDirectories(o.req.AdditionalDirectories)
	conv, err := o.prov.Open(ctx, o.req)
	if o.unused && errors.Is(err, agentapi.ErrConversationNotFound) {
		// Copilot keeps no record of a conversation without a message, so a
		// Thread that waited to start over a restart gets a new one.
		o.req.ConversationID = ""
		if conv, err = o.prov.Open(ctx, o.req); err == nil && !store.ValidProviderSessionID(conv.ID()) {
			m.closeConversation(conv)
			return errors.New("the provider returned an unusable conversation id")
		} else if err == nil {
			o.req.ConversationID = conv.ID()
		}
	}
	if err != nil {
		return err
	}
	if conv.ID() != o.req.ConversationID {
		// Exactness is the contract: a different conversation is a failure,
		// not a substitute.
		m.closeConversation(conv)
		return fmt.Errorf("provider opened conversation %q instead of %q", conv.ID(), o.req.ConversationID)
	}
	// Apply the selected model before anything is sent: it may have been
	// changed while the conversation was closed. A conversation that cannot
	// take it, ErrUnsupported included (a provider with a catalog must
	// switch), is not used with another model.
	if o.req.Model != "" {
		if err := conv.SetModel(ctx, o.req.Model, o.req.Effort, o.req.ContextSize); err != nil {
			m.closeConversation(conv)
			return fmt.Errorf("apply model %s: %w", o.req.Model, err)
		}
	}
	o.conv = conv
	return nil
}

// readOpened reads the transcript of the conversation and stores its images.
func (m *Manager) readOpened(ctx context.Context, o *openAttempt) {
	if o.history, o.histErr = o.conv.History(ctx); o.histErr != nil {
		log.Warn("read web conversation history failed", "thread", o.s.id, "error", o.histErr)
	}
	// Only a conversation that is still the current one stores images.
	m.mu.Lock()
	current := o.s.gen == o.gen && !m.closed
	m.mu.Unlock()
	for i := range o.history.Items {
		if current && o.history.Items[i].Kind == agentapi.ItemTool {
			m.keepImages(o.s, &o.history.Items[i])
		}
	}
}

// endOpen gives the Thread its open conversation, or for err the state it has
// without one, and returns what the caller of openLocked is told.
func (m *Manager) endOpen(o *openAttempt, err error) error {
	s, notes := o.s, notesOf(o.history.Items)
	m.mu.Lock()
	before := m.summaryLocked(s)
	stale := s.gen != o.gen || m.closed
	stopped := err != nil && errors.Is(context.Cause(o.ctx), errStoppedFirst)
	s.stop.cancelOpen = nil
	switch {
	case err == nil && !stale:
		m.openedLocked(o, notes)
	case err != nil && s.settle.reopening != nil:
		// Nothing is open, and the prompt stays with the owner (submit).
		m.settleAgainLocked(s)
		before = m.summaryLocked(s)
	case stopped:
		// The Stop said what the Thread is now.
	case err != nil && s.gen == o.gen:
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

	switch {
	case stopped:
		return errStoppedFirst
	case err != nil:
		return m.openFailure(o, err)
	case stale:
		m.closeConversation(o.conv)
		return newError(http.StatusConflict, "the session changed while its conversation was opening")
	}
	return nil
}

// openedLocked makes o's conversation the one of the Thread. notes are the notes
// in its transcript. The caller holds mu and publishes the change.
func (m *Manager) openedLocked(o *openAttempt, notes []itemNote) {
	s, read := o.s, o.withHistory && o.histErr == nil
	s.conv, s.convID = o.conv, o.req.ConversationID
	s.modeChange.unknown = false // the open applied the recorded mode
	if o.req.LeaveAutopilot && s.execution.leaveAutopilot {
		s.execution.leaveAutopilot = false // the open left autopilot
		m.persistLocked(s)
	}
	if o.req.ApplyMCPSettings {
		s.mcp.applySaved = false // the open applied the saved MCP settings
	}
	s.activeAt = m.now()
	// A turn that failed while the conversation opened keeps its end.
	if s.base == StateClosed || s.base == StateFailed && !s.family.turnRan {
		s.setBase(StateIdle, "")
	}
	m.noteHistoryLocked(s, o.history, notes, read)
	m.applyHistoryLocked(s, o.history, false)
	m.openedHistoryLocked(s, o.withHistory, o.histErr)
	if read {
		m.rereadRewindLocked(s)
	}
	m.autoAllowPendingLocked(s, false)
	why := "a page shows the thread"
	if o.explicit {
		why = "a message or an action needs it"
	}
	m.logThread(s.id, "conversation opened", "conversation", s.convID, "reason", why)
}

// openFailure is what the caller of openLocked is told of err.
func (m *Manager) openFailure(o *openAttempt, err error) error {
	s := o.s
	log.Warn("reopen web conversation failed", "thread", s.id, "provider", s.provider, "error", err)
	if errors.Is(err, agentapi.ErrUnsupported) {
		m.syncAssisted(s.provider)
	}
	status := http.StatusBadGateway
	if errors.Is(err, agentapi.ErrConversationNotFound) || errors.Is(err, agentapi.ErrAgentUnavailable) || errors.Is(err, errNoWorktree) {
		status = http.StatusConflict
	}
	return newError(status, "%s", openFailureDetail(err, o.req.ConversationID))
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
