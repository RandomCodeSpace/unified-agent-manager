package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"slices"
	"sort"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// maxPrevious caps the previous sessions listed for a Project.
const maxPrevious = 100
const holderTimeout = 5 * time.Second

var (
	errHeldElsewhere   = newError(http.StatusConflict, "another client has this conversation open, for example copilot --resume in a terminal; close it there, then try again")
	errHolderUnknown   = newError(http.StatusBadGateway, "uam could not check whether another client has this conversation open; nothing was sent or imported")
	errAlreadyTask     = newError(http.StatusConflict, "this conversation is already a thread")
	errImportCancelled = newError(http.StatusServiceUnavailable, "import cancelled; no thread was created")
)

// checkHolder refuses a write to s's conversation while another client holds
// it open, for a provider that can tell (Capabilities.Import). The check is a
// snapshot: a client that opens the conversation right after it, or during
// the turn it starts, is not caught. The caller holds s.op; the RPC releases
// it so a slow holder check cannot block lifecycle controls. A changed Task
// must be retried against its new state.
func (m *Manager) checkHolder(s *webSession) error {
	m.mu.Lock()
	prov, convID, external := m.providers[s.provider], s.convID, s.origin.imported || s.origin.terminalID != ""
	key, gen, stop := s.key(), s.gen, s.stop.seq
	m.mu.Unlock()
	if !external || convID == "" {
		return nil
	}
	s.op.Unlock()
	held, err := m.holders(m.ctx, prov, []string{convID})
	s.op.Lock()
	m.mu.Lock()
	now := s.key()
	now.ownerAt = key.ownerAt // one more message of the owner changes nothing here
	changed, removed, closed := now != key || s.gen != gen || s.stop.seq != stop, s.removed, m.closed
	m.mu.Unlock()
	switch {
	case closed:
		return errShuttingDown
	case removed:
		return newError(http.StatusNotFound, msgSessionNotFound)
	case changed:
		return newError(http.StatusConflict, "the thread changed while checking whether its conversation is in use; try again")
	case err != nil:
		return err
	case slices.Contains(held, convID):
		return errHeldElsewhere
	}
	return nil
}

// checkedPrompt preserves request-ID idempotency when another submission
// completes while the holder check has released the operation lock.
func (m *Manager) checkedPrompt(s *webSession, requestID string) (Submission, bool, error) {
	err := m.checkHolder(s)
	m.mu.Lock()
	sub, found := s.findRequest(requestID)
	m.mu.Unlock()
	if found {
		return sub, true, nil
	}
	return Submission{}, false, err
}

func (m *Manager) holders(ctx context.Context, prov agentapi.Provider, ids []string) ([]string, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	if prov == nil || !prov.Capabilities().Import {
		return nil, errHolderUnknown
	}
	ctx, cancel := context.WithTimeout(ctx, holderTimeout)
	defer cancel()
	held, err := prov.(agentapi.Importer).InUse(ctx, ids)
	if err != nil {
		log.Warn("web in-use check failed", "provider", prov.Name(), "error", err)
		return nil, errHolderUnknown
	}
	return held, nil
}

// importersLocked returns the available providers that can import, in order.
func (m *Manager) importersLocked() []string {
	var out []string
	for _, name := range m.order {
		p := m.providers[name]
		if p.Capabilities().Import && m.infos[name].Available {
			out = append(out, name)
		}
	}
	return out
}

// linkedLocked reports whether a Task is linked to conversation id of
// provider.
func (m *Manager) linkedLocked(provider, id string) bool {
	for _, s := range m.sessions {
		if s.provider == provider && s.convID == id {
			return true
		}
	}
	return false
}

// Previous lists, newest first and at most maxPrevious, the conversations
// that providers able to import recorded for a Project's directory and that
// no Task is linked to, each marked while another client holds it open.
func (m *Manager) Previous(projectID string) ([]PreviousConversation, error) {
	m.mu.Lock()
	project := m.projects[projectID]
	names := m.importersLocked()
	m.mu.Unlock()
	if project == nil {
		return nil, errProjectNotFound
	}
	out := []PreviousConversation{}
	for _, name := range names {
		list, err := m.previousOf(name, project.Dir)
		if err != nil {
			return nil, err
		}
		out = append(out, list...)
	}
	sortPrevious(out)
	return out[:min(len(out), maxPrevious)], nil
}

// previousOf lists at most maxPrevious previous sessions of one provider for
// dir, with their in-use marks.
func (m *Manager) previousOf(name, dir string) ([]PreviousConversation, error) {
	prov := m.providers[name]
	ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
	defer cancel()
	listed, err := m.listPrevious(ctx, prov, dir)
	if err != nil {
		return nil, err
	}
	out := []PreviousConversation{}
	m.mu.Lock()
	for _, c := range listed {
		if store.ValidProviderSessionID(c.ID) && !m.linkedLocked(name, c.ID) {
			out = append(out, PreviousConversation{Provider: name, ConversationID: c.ID, Title: cleanTitle(c.Title), CreatedAt: c.CreatedAt, UpdatedAt: c.UpdatedAt})
		}
	}
	m.mu.Unlock()
	sortPrevious(out)
	out = out[:min(len(out), maxPrevious)]
	ids := make([]string, len(out))
	for i, p := range out {
		ids[i] = p.ConversationID
	}
	held, err := m.holders(ctx, prov, ids)
	if err != nil {
		return nil, err
	}
	for i := range out {
		out[i].InUse = slices.Contains(held, out[i].ConversationID)
	}
	return out, nil
}

func sortPrevious(list []PreviousConversation) {
	sort.SliceStable(list, func(i, j int) bool {
		if !list[i].UpdatedAt.Equal(list[j].UpdatedAt) {
			return list[i].UpdatedAt.After(list[j].UpdatedAt)
		}
		return list[i].ConversationID < list[j].ConversationID
	})
}

// Import creates an active Task linked to a previous conversation of a
// Project's directory. Nothing is sent. The Task starts closed with the
// transcript read without opening the conversation; its next prompt opens it.
// It keeps the conversation's model when the provider offers it, otherwise
// takes the Task defaults of Settings, and it takes their mode. A
// conversation another client holds open, or a Task is linked to, is refused
// with 409.
func (m *Manager) Import(ctx context.Context, projectID, convID string) (SessionSummary, error) {
	done, err := m.beginChange()
	if err != nil {
		return SessionSummary{}, err
	}
	defer done()
	ctx, cancelRequest := context.WithCancel(ctx)
	stop := context.AfterFunc(m.ctx, cancelRequest)
	defer func() { stop(); cancelRequest() }()
	if !store.ValidProviderSessionID(convID) {
		return SessionSummary{}, newError(http.StatusBadRequest, "invalid conversation id")
	}
	p, names, err := m.importInto(projectID, convID)
	if err != nil {
		return SessionSummary{}, err
	}
	name, found, err := m.findPrevious(ctx, names, p.Dir, convID)
	if ctx.Err() != nil {
		return SessionSummary{}, errImportCancelled
	}
	if err != nil {
		return SessionSummary{}, err
	}
	if name == "" {
		return SessionSummary{}, newError(http.StatusNotFound, "no previous session %s in this project's directory", convID)
	}
	h, err := m.readImported(ctx, m.providers[name], convID, p.Dir)
	if err != nil {
		return SessionSummary{}, err
	}
	model, effort, size, mode := m.importSettings(name, h.Model)
	id, err := newUUID()
	if err != nil {
		return SessionSummary{}, fmt.Errorf("generate session id: %w", err)
	}
	now := m.now()
	s := newSession(id, name, "", p.Dir, convID, now)
	s.folder.checkout = m.locateCheckout(m.ctx, s.workdir)
	s.projectID, s.model, s.effort, s.contextSize, s.mode = p.ID, model, effort, size, mode
	s.origin.imported = true
	s.title = cleanTitle(found.Title)
	// The conversation is not open: viewing reads it, and a prompt opens it.
	s.base = StateClosed
	if term, ok := m.terminalRecord(name, convID); ok {
		s.origin.terminalID = term.ID
	}
	for i := range h.Items {
		if h.Items[i].Kind == agentapi.ItemTool {
			m.keepImages(s, &h.Items[i])
		}
	}
	notes := notesOf(h.Items)
	m.mu.Lock()
	m.installHistoryLocked(s, h, notes) // not listed yet: nobody is told
	m.pinSkillsLocked(s, p.ID)
	s.history.usedAt = now
	m.mu.Unlock()
	rec := store.SessionRecord{
		ID: id, Agent: name, Mode: mode, Workdir: p.Dir, CreatedAt: now, LastSeenAt: now, Status: store.StatusActive, Surface: store.SurfaceWeb,
		ProviderSessionID: convID, Web: &store.WebState{Turn: StateClosed, UpdatedAt: now, ProjectID: p.ID, Model: model, Effort: effort,
			ContextSize: size, Skills: s.skills.choice, Title: s.title, TerminalSession: s.origin.terminalID, Imported: true},
	}
	unlinked := func(cfg *store.Config) error {
		if ctx.Err() != nil {
			return errImportCancelled
		}
		for _, other := range cfg.Sessions {
			if other.Surface == store.SurfaceWeb && other.Agent == name && other.ProviderSessionID == convID {
				return errAlreadyTask
			}
		}
		return nil
	}
	if err := m.register(s, nil, rec, unlinked); err != nil {
		m.removeUploads(m.taskUploadDir(s.id))
		return SessionSummary{}, err
	}
	m.logThread(id, "thread imported", "provider", name)
	return m.Summary(id)
}

// importInto returns the Project that takes the conversation convID, and the
// providers that can have it. It refuses a Project that cannot take one, and a
// conversation that a Task is linked to.
func (m *Manager) importInto(projectID, convID string) (Project, []string, error) {
	m.mu.Lock()
	var p Project
	project, closed := m.projects[projectID], m.closed
	if project != nil {
		p = *project
	}
	names := m.importersLocked()
	linked := slices.ContainsFunc(names, func(name string) bool { return m.linkedLocked(name, convID) })
	m.mu.Unlock()
	switch {
	case closed:
		return Project{}, nil, errShuttingDown
	case project == nil:
		return Project{}, nil, errProjectNotFound
	case p.Scratch:
		return Project{}, nil, newError(http.StatusBadRequest, "a conversation cannot be imported into No Project: its threads each get a new folder")
	case linked:
		return Project{}, nil, errAlreadyTask
	}
	if info, err := os.Stat(p.Dir); err != nil || !info.IsDir() {
		return Project{}, nil, newError(http.StatusConflict, "the project directory %s no longer exists", p.Dir)
	}
	return p, names, nil
}

// readImported reads the record of the conversation convID of prov in dir,
// without opening it, unless another client holds it open.
func (m *Manager) readImported(ctx context.Context, prov agentapi.Provider, convID, dir string) (agentapi.History, error) {
	checkCtx, cancel := context.WithTimeout(ctx, controlTimeout)
	held, err := m.holders(checkCtx, prov, []string{convID})
	cancel()
	switch {
	case ctx.Err() != nil:
		return agentapi.History{}, errImportCancelled
	case err != nil:
		return agentapi.History{}, err
	case slices.Contains(held, convID):
		return agentapi.History{}, errHeldElsewhere
	}
	reader, ok := prov.(agentapi.HistoryReader)
	if !ok {
		return agentapi.History{}, newError(http.StatusConflict, "%s cannot read the conversation without opening it", prov.DisplayName())
	}
	h, err := m.readHistory(ctx, reader, convID, dir)
	switch {
	case ctx.Err() != nil:
		return agentapi.History{}, errImportCancelled
	case errors.Is(err, agentapi.ErrConversationNotFound):
		return agentapi.History{}, newError(http.StatusNotFound, "provider conversation %s no longer exists", convID)
	case err != nil && isHistoryBusy(err):
		return agentapi.History{}, err
	case err != nil:
		return agentapi.History{}, newError(http.StatusBadGateway, "could not read the conversation: %s", shortError(err))
	}
	return h, nil
}

// importSettings is what a Task for a conversation of the provider name starts
// with: recorded, the conversation's model, when that is still offered, else
// the model, effort and context size of the Task defaults, and their mode.
func (m *Manager) importSettings(name, recorded string) (model, effort, size string, mode store.Mode) {
	m.mu.Lock()
	defaults := m.settings.TaskDefaults
	size = "default"
	if recorded != "" && m.validateSelectionLocked(name, recorded, "", "default") == nil {
		model = recorded
	} else if d := defaults; d.Provider == name && m.validateSelectionLocked(name, d.Model, d.Effort, cmp.Or(d.ContextSize, "default")) == nil {
		model, effort, size = d.Model, d.Effort, cmp.Or(d.ContextSize, "default")
	}
	m.mu.Unlock()
	mode = store.ModeSafe
	switch store.Mode(defaults.Mode) {
	case store.ModeYolo:
		mode = store.ModeYolo
	case store.ModeAssisted:
		// A provider that cannot offer Assisted imports in Safe, never Allow all.
		m.syncAssisted(name)
		m.mu.Lock()
		if m.assistedSupportLocked(name) == nil {
			mode = store.ModeAssisted
		}
		m.mu.Unlock()
	}
	return model, effort, size, mode
}

// findPrevious returns the provider among names that lists conversation id
// for dir, with its listing, or "" when none does.
func (m *Manager) findPrevious(ctx context.Context, names []string, dir, id string) (string, agentapi.PreviousConversation, error) {
	for _, name := range names {
		prov := m.providers[name]
		ctx, cancel := context.WithTimeout(ctx, controlTimeout)
		listed, err := m.listPrevious(ctx, prov, dir)
		cancel()
		if err != nil {
			return "", agentapi.PreviousConversation{}, err
		}
		if i := slices.IndexFunc(listed, func(c agentapi.PreviousConversation) bool { return c.ID == id }); i >= 0 {
			return name, listed[i], nil
		}
	}
	return "", agentapi.PreviousConversation{}, nil
}

func (m *Manager) listPrevious(ctx context.Context, prov agentapi.Provider, dir string) ([]agentapi.PreviousConversation, error) {
	listed, err := prov.(agentapi.Importer).Previous(ctx, dir)
	if err != nil {
		return nil, newError(http.StatusBadGateway, "could not list previous %s sessions: %s", prov.DisplayName(), shortError(err))
	}
	return listed, nil
}

// terminalRecord returns the terminal session record tied to conversation id
// of provider, the most recently seen when there are several. The record
// stays the terminal's.
func (m *Manager) terminalRecord(provider, id string) (store.SessionRecord, bool) {
	cfg, err := m.store.Load()
	if err != nil {
		log.Warn("load terminal sessions failed", "error", err)
		return store.SessionRecord{}, false
	}
	var best store.SessionRecord
	found := false
	for _, rec := range cfg.Sessions {
		if rec.Surface != "" || rec.ID == "" || rec.Agent != provider || rec.ProviderSessionID != id {
			continue
		}
		if !found || rec.LastSeenAt.After(best.LastSeenAt) {
			best, found = rec, true
		}
	}
	return best, found
}

func isHistoryBusy(err error) bool {
	code, _ := errorStatus(err)
	return code == http.StatusServiceUnavailable
}

func (s *Server) handlePrevious(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.Previous(r.PathValue("id")))
}

// handleImport imports a previous conversation as a Task. The body, if any,
// is ignored.
func (s *Server) handleImport(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusCreated)(s.m.Import(r.Context(), r.PathValue("id"), r.PathValue("conversation_id")))
}
