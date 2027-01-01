package web

import (
	"cmp"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// threadOrigin is where a Thread came from. It does not change after the
// Thread was made or imported.
type threadOrigin struct {
	// createRequest is the ID of the request that created it: the same
	// request again finds this Thread.
	createRequest string
	// spawnedBy is the Task whose uam_create_task call created this one.
	spawnedBy string
	// routineID is the routine whose run created this Task. Such a Task does
	// not get uam_create_task.
	routineID string
	// autoInvestigation is set when uam started it for a failed pipeline
	// without the owner (gitlab_monitor.go).
	autoInvestigation bool
	// rerunOf is the Task whose last message this one ran again (assist.go).
	rerunOf string
	// issue is the open issue the owner started this Task from (open_issues.go).
	issue store.WebIssue
	fork  *store.ForkLineage
	// terminalID preserves links imported before terminal support was retired.
	// It still requires the provider's external-holder check before sending.
	terminalID string
	imported   bool
}

// CreateRequest is the POST /api/sessions body. Name may be empty; the
// provider's title is shown until the user names the Task.
type CreateRequest struct {
	ProjectID   string `json:"project_id"`
	Provider    string `json:"provider"`
	Model       string `json:"model"`
	Effort      string `json:"effort"`
	ContextSize string `json:"context_size"`
	Agent       string `json:"agent"` // custom agent ID; "" is the provider's default
	// OutputStyle is the Thread's own output style name; "" uses its
	// Project's (output_style.go).
	OutputStyle string `json:"output_style,omitempty"`
	// Skills is the Thread's own skill list; nil uses its Project's
	// (skills_choice.go).
	Skills    *[]string `json:"skills,omitempty"`
	Name      string    `json:"name"`
	Prompt    string    `json:"prompt"`
	RequestID string    `json:"request_id"`
	// Mode is safe (also when empty) or yolo.
	Mode string `json:"mode"`
	// Place is where the Thread runs; nil is the Project's current branch.
	Place *PlaceRequest `json:"place,omitempty"`
	// Budget is the budget the Thread starts with, as PATCH sets it; nil or
	// both limits zero is none.
	Budget *LaunchBudget `json:"budget,omitempty"`
	// Autopilot turns autopilot on before the first message. It is refused
	// while Settings → Autopilot is off.
	Autopilot bool `json:"autopilot,omitempty"`
	// Issue is the open issue of the Project's repository the Thread starts
	// from (open_issues.go). Only one open Thread of a Project has it.
	Issue *store.WebIssue `json:"issue,omitempty"`
	// StartAfter is the ID of a Thread of the same Project: the first turn
	// waits until that one is done (thread_limit.go). "" starts it now.
	StartAfter string `json:"start_after,omitempty"`
	// spawnedBy is the Task whose uam_create_task call creates this one, and
	// id the new Task's ID that call chose. Only that call sets them.
	id, spawnedBy string
	// wakeCreator is that call's wake argument.
	wakeCreator bool
	// spawnCall is that call's ID: its tool item in the creator's transcript.
	spawnCall string
	// routineID is the routine whose run creates this Task, and autopilot
	// whether the run turns autopilot on before the first message; only a
	// run sets them.
	routineID string
	autopilot bool
	// budget is the budget the Task starts with (its Credits and
	// QuotaPercent); only a run sets it, from its routine.
	budget store.Budget
	// creatorLeftYolo is the creator's modeChange.leftYolo when a spawned Task took its
	// yolo mode.
	creatorLeftYolo int
	// rerunOf is the Task Rerun runs again.
	rerunOf string
	// samePlace and sameWorkdir are the worktree place and folder of that
	// Task when it has one; the new Task runs there, not in a new place.
	// sameWorkdir alone is a No Project Thread's folder, shared the same way.
	samePlace         *store.WebPlace
	sameWorkdir       string
	autoInvestigation bool
	// gitlabRegister binds the reserved investigation atomically with its Task.
	gitlabRegister func(*store.Config) error
}

// LaunchBudget is CreateRequest's budget: AI credits and the account quota
// percent the Thread may use up to; zero is no limit.
type LaunchBudget struct {
	Credits      float64 `json:"credits"`
	QuotaPercent float64 `json:"quota_percent"`
}

// Create opens a new provider conversation in a Project's directory, records
// the session (a Task), and, when a prompt is given, submits it through the
// same path as Submit.
func (m *Manager) Create(req CreateRequest) (SessionSummary, error) {
	done, err := m.beginChange()
	if err != nil {
		return SessionSummary{}, err
	}
	defer done()
	prov, workdir, mode, err := m.checkCreate(&req)
	if err != nil {
		return SessionSummary{}, err
	}
	return m.createChecked(req, prov, workdir, mode)
}

// checkCreate refuses what Create refuses before it opens a conversation.
// It cleans req's name, fills in its context size, and returns its provider,
// its Project's directory and its mode.
func (m *Manager) checkCreate(req *CreateRequest) (agentapi.Provider, string, store.Mode, error) {
	return m.checkCreateIn(req, nil)
}

// pending describes a proposed Project whose folder may not exist until
// the owner confirms the launch. Registration still validates its path.
func (m *Manager) checkCreateIn(req *CreateRequest, pending *Project) (agentapi.Provider, string, store.Mode, error) {
	prov, err := m.availableProvider(req.Provider, req.Model)
	if err != nil {
		return nil, "", "", err
	}
	m.mu.Lock()
	project := cmp.Or(pending, m.projects[req.ProjectID])
	var workdir string
	scratch := false
	if project != nil {
		workdir, scratch = project.Dir, project.Scratch
	}
	req.ContextSize = cmp.Or(req.ContextSize, "default")
	selectionErr := m.validateSelectionLocked(prov.Name(), req.Model, req.Effort, req.ContextSize)
	m.mu.Unlock()
	if project == nil {
		return nil, "", "", newError(http.StatusBadRequest, "unknown project_id %q", req.ProjectID)
	}
	if selectionErr != nil {
		return nil, "", "", selectionErr
	}
	if req.Name, err = cleanTaskName(req.Name); err != nil {
		return nil, "", "", err
	}
	if err := checkPlace(req.Place); err != nil {
		return nil, "", "", err
	}
	mode := store.ModeSafe
	if req.Mode != "" {
		if mode, err = parseMode(req.Mode); err != nil {
			return nil, "", "", err
		}
	}
	if mode == store.ModeAssisted {
		m.syncAssisted(prov.Name())
		m.mu.Lock()
		err = m.assistedSupportLocked(prov.Name())
		m.mu.Unlock()
		if err != nil {
			return nil, "", "", err
		}
	}
	// No Project's root is made with a Thread's folder (scratchFolder).
	if info, err := os.Stat(workdir); pending == nil && !scratch && (err != nil || !info.IsDir()) {
		return nil, "", "", newError(http.StatusConflict, "the project directory %s no longer exists", workdir)
	}
	if strings.TrimSpace(req.Prompt) != "" && len(req.Prompt) > maxPromptBytes {
		return nil, "", "", newError(http.StatusRequestEntityTooLarge, msgPromptTooLarge)
	}
	if err := m.checkAgent(prov.Name(), workdir, req.Agent); err != nil {
		return nil, "", "", err
	}
	m.mu.Lock()
	err = checkOutputStyleChoice(m.settings.OutputStyles, req.OutputStyle)
	m.mu.Unlock()
	if err != nil {
		return nil, "", "", err
	}
	if req.Skills, err = cleanSkillChoice(req.Skills); err != nil {
		return nil, "", "", err
	}
	if b := req.Budget; b != nil {
		if err := feature.CheckBudget(b.Credits, b.QuotaPercent); err != nil {
			return nil, "", "", err
		}
		req.budget = store.Budget{Credits: b.Credits, QuotaPercent: b.QuotaPercent}
	}
	// A routine's run sets autopilot itself (startAutopilot); the owner's
	// launch asks for it and needs the setting.
	if req.Autopilot {
		if !m.autopilotOn() {
			return nil, "", "", errAutopilotOff
		}
		req.autopilot = true
	}
	return prov, workdir, mode, nil
}

// createChecked is Create once checkCreate has taken req. The caller has begun
// a change (beginChange).
func (m *Manager) createChecked(req CreateRequest, prov agentapi.Provider, workdir string, mode store.Mode) (summary SessionSummary, err error) {
	hasPrompt := strings.TrimSpace(req.Prompt) != ""
	if req.RequestID != "" && !validRequestID(req.RequestID) {
		return SessionSummary{}, newError(http.StatusBadRequest, msgRequestIDNotUUID)
	}
	if req.RequestID != "" {
		if existing, found := m.claimCreate(req.RequestID); found {
			return existing, nil
		}
		defer m.releaseCreate(req.RequestID)
	} else if hasPrompt {
		if req.RequestID, err = newUUID(); err != nil {
			return SessionSummary{}, fmt.Errorf("generate request id: %w", err)
		}
	}
	if m.isClosed() {
		return SessionSummary{}, errShuttingDown
	}
	n := &newThread{prov: prov, mode: mode, workdir: workdir}
	if req.Issue != nil {
		n.issue = *req.Issue
		release, err := m.claimIssue(m.ctx, req.ProjectID, n.issue)
		if err != nil {
			return SessionSummary{}, err
		}
		defer release()
	}
	if n.startAfter, err = m.startAfterOf(req.StartAfter, req.ProjectID); err != nil {
		return SessionSummary{}, err
	}
	if req.id == "" {
		if req.id, err = newUUID(); err != nil {
			return SessionSummary{}, fmt.Errorf("generate session id: %w", err)
		}
	}
	n.req = req
	m.mu.Lock()
	var project Project
	if p := m.projects[req.ProjectID]; p != nil {
		project = *p
	}
	m.mu.Unlock()
	project.Dir = workdir
	undoPlace := func() error { return nil }
	if req.samePlace != nil {
		release, err := m.keepWorktree(m.ctx, project, req.sameWorkdir, req.samePlace)
		if err != nil {
			return SessionSummary{}, err
		}
		defer release()
		n.workdir, n.place = req.sameWorkdir, req.samePlace
	} else if req.sameWorkdir != "" {
		source, err := m.lookup(cmp.Or(req.rerunOf, req.spawnedBy))
		if err != nil {
			return SessionSummary{}, err
		}
		source.scratchUse.RLock()
		defer source.scratchUse.RUnlock()
		if _, err := os.Lstat(req.sameWorkdir); err != nil {
			return SessionSummary{}, newError(http.StatusConflict, "the thread's folder %s no longer exists", req.sameWorkdir)
		}
		n.workdir = req.sameWorkdir
	} else if n.workdir, n.place, undoPlace, err = m.makePlace(m.ctx, project, req.Place, firstNonEmpty(req.Name, req.Prompt), req.Name != ""); err != nil {
		return SessionSummary{}, err
	}
	registered := false
	defer func() {
		if !registered {
			if back := undoPlace(); back != nil {
				status, why := feature.ErrorStatus(err)
				err = newError(status, "%s. %s", why, back)
			}
		}
	}()
	m.buildThread(n)
	if err := m.openNewThread(n); err != nil {
		return SessionSummary{}, err
	}
	if err := m.registerNewThread(n); err != nil {
		m.closeConversation(n.conv)
		return SessionSummary{}, err
	}
	registered = true
	if req.Issue != nil {
		m.count("threads_from_issue")
	}
	m.announceNewThread(n)
	if req.autopilot {
		if err := m.startAutopilot(n.s, n.stopMark); err != nil {
			// The routine or the owner chose autopilot: the launch fails with
			// the reason and never starts as one ordinary turn. The Thread
			// stays, unsent.
			log.Warn("launch could not turn autopilot on", "thread", req.id, "error", err)
			summary, _ := m.Summary(req.id)
			return summary, newError(http.StatusBadGateway, "autopilot could not be turned on, so the run did not start: %s", shortError(err))
		}
	}
	if hasPrompt {
		if _, err := m.submit(n.s, turnInput{text: req.Prompt, routine: req.autopilot, launch: true, stopMark: n.stopMark}, req.RequestID, ModeSend); err != nil {
			log.Warn("initial web prompt not submitted", "thread", req.id, "error", err)
		}
	}
	return m.Summary(req.id)
}

// newThread is one Thread while createChecked makes it.
type newThread struct {
	// req is the request, with the IDs of the Thread and of its first message.
	req  CreateRequest
	prov agentapi.Provider
	mode store.Mode
	// workdir is the folder it runs in, and place what was made for it, nil for
	// the Project's folder as it is.
	workdir    string
	place      *store.WebPlace
	issue      store.WebIssue
	startAfter *store.WebStartAfter
	s          *webSession
	conv       agentapi.Conversation
	// projectDirs are the Project's own grants, which the open included.
	projectDirs []string
	// stopMark tells an owner's Stop that is newer than this launch.
	stopMark uint64
}

// buildThread makes n.s, the record of the Thread, which nothing else knows
// yet.
func (m *Manager) buildThread(n *newThread) {
	req := n.req
	s := newSession(req.id, n.prov.Name(), req.Name, n.workdir, "", m.now())
	n.s = s
	s.folder.checkout = m.locateCheckout(m.ctx, s.workdir)
	s.projectID, s.model, s.mode = req.ProjectID, req.Model, n.mode
	s.folder.place = n.place
	if n.place != nil {
		s.folder.branch = n.place.Branch
	} else {
		// Read, not the Project's cached branch: a Thread that just switched
		// the shared folder updates that cache in the background.
		s.folder.branch, _ = readBranch(m.ctx, n.workdir)
	}
	s.effort, s.contextSize, s.agent, s.style, s.skills.choice = req.Effort, req.ContextSize, req.Agent, req.OutputStyle, req.Skills
	m.mu.Lock()
	m.pinOutputStyleLocked(s, req.ProjectID)
	m.pinSkillsLocked(s, req.ProjectID)
	m.mu.Unlock()
	s.origin.createRequest = req.RequestID
	s.origin.spawnedBy, s.family.wakeCreator = req.spawnedBy, req.wakeCreator
	s.modeChange.inherited, s.modeChange.creatorLeftYolo = req.spawnedBy != "" && n.mode == store.ModeYolo, req.creatorLeftYolo
	s.origin.routineID = req.routineID
	s.origin.autoInvestigation = req.autoInvestigation
	s.budget.limit = store.Budget{Credits: req.budget.Credits, QuotaPercent: req.budget.QuotaPercent, QuotaFromPending: req.budget.QuotaPercent > 0}
	s.origin.rerunOf, s.origin.issue, s.limit.startAfter = req.rerunOf, n.issue, n.startAfter
	s.files.native = n.prov.Capabilities().SessionDiffNeedsTracking
	// A new conversation has no earlier record: everything streams in.
	s.history.state = HistoryLoaded
	s.files.editsKnown = true
	s.gen = 1
}

// openNewThread opens the conversation of n.s. One that starts in Assisted
// where the provider refuses that starts in Safe.
func (m *Manager) openNewThread(n *newThread) error {
	req, prov, s := n.req, n.prov, n.s
	own := m.ownerDevicesOf(s)
	m.mu.Lock()
	open := m.withHostToolsLocked(agentapi.OpenRequest{SessionID: s.id, Workdir: n.workdir, Title: req.Name, Model: req.Model, Effort: req.Effort, ContextSize: req.ContextSize, Agent: req.Agent, Events: sink{m: m, s: s, gen: 1}, ValidateFile: m.declarationValidator(s.id, n.workdir), AssistedApprovalModel: approvalModel(n.mode)}, s, own)
	if p := m.projects[s.projectID]; p != nil && !p.Scratch {
		n.projectDirs = p.directories
	}
	m.mu.Unlock()
	open.AdditionalDirectories = validDirectories(open.AdditionalDirectories)
	conv, err := m.openInTime(prov, open)
	if err != nil && n.mode == store.ModeAssisted && errors.Is(err, agentapi.ErrUnsupported) {
		m.syncAssisted(prov.Name())
		m.mu.Lock()
		refused := m.assistedSupportLocked(prov.Name())
		m.mu.Unlock()
		if refused != nil {
			// Assisted refused at the open starts the Thread in Safe, never in a
			// more permissive mode; the summary's mode tells the browser.
			log.Warn("assisted refused at open; starting in safe", "provider", prov.Name(), "error", err)
			n.mode, s.mode, open.AssistedApprovalModel = store.ModeSafe, store.ModeSafe, ""
			conv, err = m.openInTime(prov, open)
		}
	}
	if err != nil {
		log.Warn("open web conversation failed", "provider", prov.Name(), "error", err)
		status := http.StatusBadGateway
		if errors.Is(err, agentapi.ErrAgentUnavailable) {
			status = http.StatusConflict
		}
		return newError(status, "could not start a %s conversation: %s", prov.DisplayName(), shortError(err))
	}
	// The ID is persisted and later passed back as an argv/URL value; refuse
	// one the store would reject on its next load.
	if !store.ValidProviderSessionID(conv.ID()) {
		m.closeConversation(conv)
		return newError(http.StatusBadGateway, "the provider returned an unusable conversation id")
	}
	n.conv = conv
	return nil
}

// openInTime opens a conversation within openTimeout.
func (m *Manager) openInTime(prov agentapi.Provider, open agentapi.OpenRequest) (agentapi.Conversation, error) {
	ctx, cancel := context.WithTimeout(m.ctx, openTimeout)
	defer cancel()
	return prov.Open(ctx, open)
}

// registerNewThread saves the record of n.s and lists it, unless what the open
// went by has changed meanwhile.
func (m *Manager) registerNewThread(n *newThread) error {
	req, s := n.req, n.s
	rec := store.SessionRecord{
		ID: s.id, Agent: n.prov.Name(), Name: req.Name, Mode: n.mode, Workdir: n.workdir,
		CreatedAt: s.createdAt, LastSeenAt: s.createdAt, Status: store.StatusActive, Surface: store.SurfaceWeb,
		ProviderSessionID: n.conv.ID(), Web: &store.WebState{Turn: StateIdle, UpdatedAt: s.createdAt, ProjectID: req.ProjectID, Issue: n.issue, Model: req.Model, Effort: req.Effort, ContextSize: req.ContextSize, Agent: req.Agent, OutputStyle: s.style, Skills: s.skills.choice, CreateRequest: s.origin.createRequest, SpawnedBy: req.spawnedBy, ModeInherited: s.modeChange.inherited, WakeCreator: req.wakeCreator, RoutineID: req.routineID, AutoInvestigation: req.autoInvestigation, RerunOf: req.rerunOf, NativeChanges: s.files.native, Place: s.folder.clonedPlace(), Budget: budgetRecord(s.budget.limit), StartAfter: s.limit.startAfter},
	}
	// Once listed, the Thread can be stopped: the owner's Stop from here on
	// is newer than this launch, and holds what it has yet to send.
	n.stopMark = m.stopMarkOf(s)
	return m.register(s, n.conv, rec, func(cfg *store.Config) error {
		// A Project grant may have been revoked while the provider was opening.
		if !slices.Equal(n.projectDirs, cfg.WebProjects[s.projectID].Directories) {
			return newError(http.StatusConflict, "project directory access changed while starting the thread, try again")
		}
		if req.gitlabRegister != nil {
			return req.gitlabRegister(cfg)
		}
		return nil
	})
}

// announceNewThread tells the log, the creator's card, the Project and the
// budget of the Thread that was just listed.
func (m *Manager) announceNewThread(n *newThread) {
	req, s := n.req, n.s
	m.mu.Lock()
	defer m.mu.Unlock()
	m.logThread(s.id, "thread created", "project", s.projectID, "provider", s.provider, "conversation", n.conv.ID(), "place", placeMode(s.folder.place))
	m.childEventLocked(s, store.WebChildEvent{Kind: "started", At: s.createdAt}, func(t *store.WebChildThread) { t.CallID = req.spawnCall })
	if req.Place != nil && req.samePlace == nil && (req.Place.Mode == placeSwitch || req.Place.Mode == placeBranch) {
		// The Project and the Threads sharing its folder are on the new branch.
		m.kickBranchLocked(req.ProjectID)
	}
	if s.budget.limit != (store.Budget{}) {
		// A quota budget the account is already past refuses the first message.
		before := m.summaryLocked(s)
		m.checkBudgetLocked(s)
		m.changedLocked(s, before)
	}
}

// register writes a new session's record and lists it. The Project may have
// been removed while the conversation opened; projectMu orders this against
// RemoveProject. check, when set, may refuse the write from the stored
// records. conv is nil for a Task whose conversation is not open.
func (m *Manager) register(s *webSession, conv agentapi.Conversation, rec store.SessionRecord, check func(*store.Config) error) error {
	m.projectMu.Lock()
	defer m.projectMu.Unlock()
	m.registerMu.Lock()
	defer m.registerMu.Unlock()
	m.mu.Lock()
	projectGone := m.projects[s.projectID] == nil
	source := groupSource(s.origin.spawnedBy, s.origin.fork)
	if source != "" {
		if parent := m.sessions[source]; parent != nil && parent.group.ID != "" {
			rec.Web.ThreadGroup = parent.group
		} else {
			rec.Web.ThreadGroup = store.WebThreadGroup{ID: source, Name: groupTopic(parent)}
			if len(m.groupLocked(source)) > 0 {
				// The owner took the source out of the group that has its ID.
				rec.Web.ThreadGroup.ID = rand.Text()
			}
		}
	}
	m.mu.Unlock()
	if projectGone {
		return newError(http.StatusConflict, "the project was removed")
	}
	if err := m.store.Update(func(cfg *store.Config) error {
		// Once Shutdown has begun, the Task would not be listed, so its
		// record is not written either.
		if m.isClosed() {
			return errShuttingDown
		}
		if check != nil {
			if err := check(cfg); err != nil {
				return err
			}
		}
		if !cfg.PutSession(store.Key(rec.Agent, rec.ID), rec) {
			return errors.New("session id collides with an existing record")
		}
		return nil
	}); err != nil {
		return fmt.Errorf("save web session: %w", err)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	s.convID = rec.ProviderSessionID
	s.conv = conv
	s.persisted = persistKey{turn: rec.Web.Turn, name: rec.Name, convID: rec.ProviderSessionID, projectID: s.projectID, model: s.model, effort: s.effort, contextSize: s.contextSize, agent: s.agent, style: s.style, skills: skillsKey(s.skills.choice), title: rec.Web.Title, mode: s.mode}
	if rec.Web.Place != nil {
		s.persisted.place = *rec.Web.Place
	}
	s.group = rec.Web.ThreadGroup
	if parent := m.sessions[source]; parent != nil {
		m.setGroupLocked(parent, s.group)
	}
	m.sessions[s.id] = s
	if parent := m.sessions[s.origin.spawnedBy]; parent != nil {
		s.ownerAt = parent.ownerAt // an agent started it, not the owner
	}
	m.lineUsed = m.lineUsed || s.limit.startAfter != nil
	m.joinWorktreeLocked(s)
	if s.history.recordOnly {
		m.enforceHistoryBudgetLocked(s)
	}
	// A creator that left yolo while this Task was being created takes it
	// along, as it does the Tasks already listed (safeChildrenLocked), also
	// when it is back in yolo by now: returning there gives nothing back.
	if p := m.sessions[s.origin.spawnedBy]; s.modeChange.inherited && (p == nil || p.mode != store.ModeYolo || p.modeChange.unknown || p.modeChange.leftYolo != s.modeChange.creatorLeftYolo) {
		s.mode, s.modeChange.inherited = store.ModeSafe, false
	}
	m.autoAllowPendingLocked(s, false)
	// Announce the new session. Events that arrived during Open may have
	// changed its state before the record existed; this also persists that.
	m.changedLocked(s, SessionSummary{})
	return nil
}

// claimCreate makes one create per request ID proceed. A repeat of a
// finished create returns that session; a concurrent repeat waits for it.
func (m *Manager) claimCreate(reqID string) (SessionSummary, bool) {
	for {
		m.mu.Lock()
		for _, s := range m.sessions {
			if s.origin.createRequest == reqID || s.hasSubmission(reqID) {
				summary := m.summaryLocked(s)
				m.mu.Unlock()
				return summary, true
			}
		}
		wait, running := m.creating[reqID]
		if !running {
			m.creating[reqID] = make(chan struct{})
			m.mu.Unlock()
			return SessionSummary{}, false
		}
		m.mu.Unlock()
		<-wait
	}
}

func (m *Manager) releaseCreate(reqID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ch, ok := m.creating[reqID]; ok {
		close(ch)
		delete(m.creating, reqID)
	}
}

// canonicalWorkdir validates a requested directory and returns its canonical
// path. Its errors name the path as field, such as "folder".
func canonicalWorkdir(field, p string) (string, error) {
	if err := checkPathText(field, p); err != nil {
		return "", err
	}
	resolved, err := filepath.EvalSymlinks(p)
	if err != nil {
		return "", newError(http.StatusBadRequest, "%s does not exist", field)
	}
	info, err := os.Stat(resolved) // #nosec G703 -- an absolute path from the signed-in owner, checked as a folder; nothing is read from it.
	if err != nil || !info.IsDir() {
		if field == "folder" {
			// "folder is not a directory" would give one thing two names.
			return "", newError(http.StatusBadRequest, "path is not a folder")
		}
		return "", newError(http.StatusBadRequest, "%s is not a directory", field)
	}
	return filepath.Clean(resolved), nil
}

func (s *Server) handleCreate(w http.ResponseWriter, r *http.Request) {
	var req CreateRequest
	if !decodeBody(w, r, &req) {
		return
	}
	respond(w, http.StatusCreated)(s.m.Create(req))
}
