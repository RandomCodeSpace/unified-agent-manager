package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

const maxPendingForks = 64

// ForkRequest selects a completed owner message, including its whole turn.
// Model is the selected target model; empty deliberately selects Default.
type ForkRequest struct {
	UserItemID string `json:"user_item_id"`
	Model      string `json:"model"`
	RequestID  string `json:"request_id"`
}

var errForkUncertain = &Error{Status: http.StatusConflict, Code: "fork_uncertain", Message: "the provider may have created this branch, but its exact result is unknown; this request will not create another branch automatically"}
var errForkRegistered = errors.New("branch request is already registered")

func forkMatches(lineage store.ForkLineage, source string, req ForkRequest) bool {
	return lineage.SourceTaskID == source && lineage.UserItemID == req.UserItemID && lineage.Model == req.Model
}

// forkKey is what must stay the same while s's record is read for a branch:
// all that is saved but the title, the name and the owner's time, which say
// nothing about the record. The title of a first turn often comes just then.
func (s *webSession) forkKey() persistKey {
	k := s.key()
	k.title, k.name, k.ownerAt = "", "", time.Time{}
	return k
}

// Fork copies recorded history without opening the source or submitting a
// turn. The native RPC has no idempotency key; the durable reservation is
// therefore written first, and an unresolved request never reissues it.
func (m *Manager) Fork(id string, req ForkRequest) (SessionSummary, error) {
	if !validRequestID(req.RequestID) {
		return SessionSummary{}, newError(http.StatusBadRequest, msgRequestIDNotUUID)
	}
	if err := checkForkItem(req.UserItemID); err != nil {
		return SessionSummary{}, err
	}
	done, err := m.beginChange()
	if err != nil {
		return SessionSummary{}, err
	}
	defer done()
	s, err := m.lookup(id)
	if err != nil {
		return SessionSummary{}, err
	}
	fork, err := m.forkRecord(s, req)
	if errors.Is(err, errForkRegistered) {
		// register saves the record before it lists the branch, holding
		// projectMu throughout; read it under projectMu, without s.op.
		m.projectMu.Lock()
		defer m.projectMu.Unlock()
		return m.Summary(fork.ID)
	}
	if err != nil {
		return SessionSummary{}, err
	}
	// register takes projectMu before any Task operation lock, matching
	// RemoveProject. The source no longer needs to be held after the copy.
	return savedFork(m.registerFork(fork))
}

func checkForkItem(id string) error {
	if id == "" || len(id) > 256 || strings.ContainsAny(id, "\x00\r\n") {
		return newError(http.StatusBadRequest, "choose an exact recorded owner message")
	}
	return nil
}

// forkSource is the Thread that a Fork copies, as it was when the copy began.
type forkSource struct {
	s *webSession
	// create is what the branch takes from the Thread, for the checks of a new
	// one.
	create CreateRequest
	convID string
	// external is set when another client can have the conversation open.
	external bool
	at       forkMark
	// place is the Thread's own, hint names the branch of a new worktree, and
	// folder is the Thread's when it runs in No Project.
	place        *store.WebPlace
	hint, folder string
}

// forkMark is what stays the same in a Thread while its record is copied.
type forkMark struct {
	key             persistKey
	gen, stop, turn uint64
}

// forkMarkLocked reads s's mark. The caller holds mu.
func (s *webSession) forkMarkLocked() forkMark {
	return forkMark{key: s.forkKey(), gen: s.gen, stop: s.stop.seq, turn: s.turn.seq}
}

// forkRecord has the provider copy s's record for req, and returns the branch
// to register: the new one, or the saved result of the same request. With
// errForkRegistered it is a Thread already, and only its ID is set. It holds
// s.op.
func (m *Manager) forkRecord(s *webSession, req ForkRequest) (store.WebFork, error) {
	s.op.Lock()
	defer s.op.Unlock()
	if result, pending, err := m.recordedFork(s.id, req); err != nil {
		return store.WebFork{ID: result.ID}, err
	} else if pending != nil {
		if pending.ProviderSessionID == "" {
			return store.WebFork{}, errForkUncertain
		}
		return *pending, nil
	}
	src, err := m.readForkSource(s, req)
	if err != nil {
		return store.WebFork{}, err
	}
	prov, workdir, mode, err := m.checkCreate(&src.create)
	if err != nil {
		return store.WebFork{}, err
	}
	forker, ok := prov.(agentapi.Forker)
	if !ok || !prov.Capabilities().Fork {
		return store.WebFork{}, newError(http.StatusConflict, "this provider does not support recorded-history branches; Run again repeats the last message")
	}
	if src.external {
		if err := m.checkForkHolder(src, prov); err != nil {
			return store.WebFork{}, err
		}
	}
	var place *store.WebPlace
	folder, start, undoPlace := src.folder, "", func() {}
	if src.place != nil && src.place.Worktree != "" {
		if folder, place, start, undoPlace, err = m.branchWorktree(m.ctx, Project{ID: src.create.ProjectID, Dir: workdir}, *src.place, src.hint); err != nil {
			return store.WebFork{}, err
		}
	}
	// The worktree goes with the reservation: kept once it is saved, until a
	// definite refusal releases it.
	reserved := false
	defer func() {
		if !reserved {
			undoPlace()
		}
	}()
	ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
	defer cancel()
	boundary, err := forker.ReadForkBoundary(ctx, agentapi.ForkBoundaryRequest{ConversationID: src.convID, UserItemID: req.UserItemID})
	if err != nil {
		return store.WebFork{}, forkReadError(err)
	}
	m.mu.Lock()
	err = m.recheckForkLocked(src, "reading its record")
	wakes := s.forkWakes(req.UserItemID)
	m.mu.Unlock()
	if err != nil {
		return store.WebFork{}, err
	}
	targetID, err := newUUID()
	if err != nil {
		return store.WebFork{}, err
	}
	create := src.create
	reservation := store.WebFork{
		Place: place, Folder: folder, Start: start,
		ID: targetID, Provider: prov.Name(), SourceConversationID: src.convID, ProjectID: create.ProjectID, Workdir: workdir,
		Effort: create.Effort, ContextSize: create.ContextSize, Agent: create.Agent, Skills: create.Skills, Mode: mode, CreatedAt: m.now(), TailEventID: boundary.TailEventID,
		Lineage: store.ForkLineage{SourceTaskID: s.id, UserItemID: req.UserItemID, UserEventID: boundary.UserEventID, ToEventID: boundary.ToEventID, RequestID: req.RequestID, Model: req.Model, Wakes: wakes},
	}
	if err := m.reserveFork(reservation, req); err != nil {
		return store.WebFork{}, err
	}
	reserved = true
	providerID, err := forker.Fork(ctx, agentapi.ForkRequest{ForkBoundaryRequest: agentapi.ForkBoundaryRequest{ConversationID: src.convID, UserItemID: req.UserItemID}, Boundary: boundary})
	if err != nil {
		if errors.Is(err, agentapi.ErrForkUncertain) {
			return store.WebFork{}, errForkUncertain
		}
		if errors.Is(err, agentapi.ErrUnsupported) {
			m.forkingUnsupported(s, prov.Name())
		}
		// A definite pre-RPC/unsupported refusal can release the reservation.
		if saveErr := m.releaseFork(reservation); saveErr != nil {
			return store.WebFork{}, fmt.Errorf("branch refused, but its reservation could not be released: %w", saveErr)
		}
		undoPlace()
		return store.WebFork{}, forkReadError(err)
	}
	if !store.ValidProviderSessionID(providerID) || providerID == src.convID {
		return store.WebFork{}, errForkUncertain
	}
	reservation.ProviderSessionID = providerID
	return reservation, m.saveForkResult(reservation)
}

// readForkSource reads what the branch takes from s, and refuses a Thread that
// cannot be copied now.
func (m *Manager) readForkSource(s *webSession, req ForkRequest) (*forkSource, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := m.forkAllowedLocked(s); err != nil {
		return nil, err
	}
	src := &forkSource{
		s: s, convID: s.convID, external: s.conv == nil || s.origin.imported || s.origin.terminalID != "", at: s.forkMarkLocked(),
		create: CreateRequest{ProjectID: s.projectID, Provider: s.provider, Model: req.Model, Effort: s.effort, ContextSize: s.contextSize, Mode: string(s.mode), Agent: s.agent, Skills: cloneSkills(s.skills.choice)},
		place:  s.folder.clonedPlace(), hint: firstNonEmpty(s.name, s.title),
	}
	if req.Model != s.model {
		src.create.Effort, src.create.ContextSize = "", "default"
	}
	// A No Project Thread's branch runs in its folder.
	if p := m.projects[s.projectID]; p != nil && p.Scratch {
		src.folder = s.workdir
	}
	return src, nil
}

// checkForkHolder refuses to copy a conversation that another client holds
// open. The caller holds the Thread's op; the RPC releases it, as in
// checkHolder.
func (m *Manager) checkForkHolder(src *forkSource, prov agentapi.Provider) error {
	src.s.op.Unlock()
	held, checkErr := m.holders(m.ctx, prov, []string{src.convID})
	src.s.op.Lock()
	m.mu.Lock()
	err := m.recheckForkLocked(src, "checking its holder")
	m.mu.Unlock()
	switch {
	case err != nil:
		return err
	case checkErr != nil:
		return checkErr
	case slices.Contains(held, src.convID):
		return errHeldElsewhere
	}
	return nil
}

// recheckForkLocked refuses the copy when the Thread changed, or may not be
// copied any more, while uam was doing what doing says. The caller holds mu.
func (m *Manager) recheckForkLocked(src *forkSource, doing string) error {
	if err := m.forkAllowedLocked(src.s); err != nil {
		return err
	}
	if src.s.forkMarkLocked() != src.at {
		return newError(http.StatusConflict, "the thread changed while %s; choose the turn again", doing)
	}
	return nil
}

// reserveFork saves fork before the provider is asked to copy, so an unknown
// outcome is never tried again by itself.
func (m *Manager) reserveFork(fork store.WebFork, req ForkRequest) error {
	if err := m.store.Update(func(cfg *store.Config) error {
		if m.isClosed() {
			return errShuttingDown
		}
		if !forkSourcePresent(cfg, fork) {
			return newError(http.StatusConflict, "the source thread or project changed before branching")
		}
		if _, exists := cfg.Sessions[store.Key(fork.Provider, fork.ID)]; exists {
			return errors.New("the reserved task identity is already in use")
		}
		if cfg.WebForks == nil {
			cfg.WebForks = map[string]store.WebFork{}
		}
		if _, exists := cfg.WebForks[req.RequestID]; exists {
			return errForkUncertain
		}
		for _, pending := range cfg.WebForks {
			if forkMatches(pending.Lineage, fork.Lineage.SourceTaskID, req) {
				return errForkUncertain
			}
		}
		if len(cfg.WebForks) >= maxPendingForks {
			return newError(http.StatusConflict, "unresolved branch requests must be reconciled before creating more branches")
		}
		cfg.WebForks[req.RequestID] = fork
		return nil
	}); err != nil {
		return fmt.Errorf("reserve task branch: %w", err)
	}
	return nil
}

// forkingUnsupported takes Branch away from the Threads of provider, which
// refused to copy s.
func (m *Manager) forkingUnsupported(s *webSession, provider string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	before := m.summaryLocked(s)
	info := m.infos[provider]
	info.Capabilities.Fork = false
	m.infos[provider] = info
	m.changedLocked(s, before)
}

// releaseFork drops the reservation of a copy that the provider refused.
func (m *Manager) releaseFork(fork store.WebFork) error {
	return m.store.Update(func(cfg *store.Config) error {
		pending, exists := cfg.WebForks[fork.Lineage.RequestID]
		if !exists || pending.ID != fork.ID || pending.ProviderSessionID != "" {
			return errForkUncertain
		}
		delete(cfg.WebForks, fork.Lineage.RequestID)
		return nil
	})
}

// saveForkResult saves the conversation that the provider made for fork.
func (m *Manager) saveForkResult(fork store.WebFork) error {
	if err := m.store.Update(func(cfg *store.Config) error {
		pending, exists := cfg.WebForks[fork.Lineage.RequestID]
		if !exists || pending.ID != fork.ID {
			return errors.New("the reserved branch identity changed")
		}
		cfg.WebForks[fork.Lineage.RequestID] = fork
		return nil
	}); err != nil {
		return fmt.Errorf("the provider created the branch, but its exact result could not be saved; no retry will create another: %w", err)
	}
	return nil
}

// savedFork marks a failed registration of a saved native result, which the
// picker can add again or dismiss; the Copilot session is never deleted.
func savedFork(sum SessionSummary, err error) (SessionSummary, error) {
	if err == nil || errors.Is(err, errForkUncertain) {
		return sum, err
	}
	status, msg := errorStatus(err)
	return SessionSummary{}, &Error{Status: status, Code: "fork_saved", Message: "could not add the existing branch: " + msg}
}

func (m *Manager) forkAllowedLocked(s *webSession) error {
	if m.closed {
		return errShuttingDown
	}
	if s.removed {
		return newError(http.StatusNotFound, msgSessionNotFound)
	}
	if s.convID == "" {
		return newError(http.StatusConflict, "this thread has no recorded provider conversation")
	}
	if s.opening != nil {
		return newError(http.StatusConflict, "wait for the thread to finish opening before branching")
	}
	if err := s.rewindHoldLocked(); err != nil {
		return err
	}
	return s.settleableLocked()
}

func forkReadError(err error) error {
	switch {
	case errors.Is(err, agentapi.ErrItemNotFound), errors.Is(err, agentapi.ErrConversationNotFound):
		return newError(http.StatusNotFound, "the exact recorded owner turn is no longer available")
	case errors.Is(err, agentapi.ErrBusy):
		return newError(http.StatusConflict, "wait for the selected owner turn to finish before branching")
	case errors.Is(err, agentapi.ErrUnsupported):
		return newError(http.StatusConflict, "this provider does not support recorded-history branches; Run again repeats the last message")
	default:
		return newError(http.StatusBadGateway, "could not verify the branch: %s", shortError(err))
	}
}

func (m *Manager) recordedFork(source string, req ForkRequest) (SessionSummary, *store.WebFork, error) {
	cfg, err := m.store.Load()
	if err != nil {
		return SessionSummary{}, nil, err
	}
	for _, rec := range cfg.Sessions {
		if rec.Surface != store.SurfaceWeb || rec.Web == nil || rec.Web.Fork == nil || rec.Web.Fork.RequestID != req.RequestID {
			continue
		}
		if !forkMatches(*rec.Web.Fork, source, req) {
			return SessionSummary{}, nil, newError(http.StatusConflict, "this branch request ID was already used for a different selection")
		}
		return SessionSummary{ID: rec.ID}, nil, errForkRegistered
	}
	if pending, exists := cfg.WebForks[req.RequestID]; exists {
		if !forkMatches(pending.Lineage, source, req) {
			return SessionSummary{}, nil, newError(http.StatusConflict, "this branch request ID was already used for a different selection")
		}
		return SessionSummary{}, &pending, nil
	}
	for _, pending := range cfg.WebForks {
		if pending.ProviderSessionID != "" && forkMatches(pending.Lineage, source, req) {
			return SessionSummary{}, &pending, nil
		}
	}
	return SessionSummary{}, nil, nil
}

func forkSourcePresent(cfg *store.Config, fork store.WebFork) bool {
	source, exists := cfg.Sessions[store.Key(fork.Provider, fork.Lineage.SourceTaskID)]
	project, projectExists := cfg.WebProjects[fork.ProjectID]
	if !exists || source.Web == nil {
		return false
	}
	// Folder without a place is a No Project Thread's folder.
	sameFolder := source.Workdir == cmp.Or(fork.Folder, fork.Workdir)
	if fork.Place != nil { // the source runs in its own worktree, not the Project's folder
		sameFolder = source.Web.Place != nil && source.Web.Place.Worktree != ""
	}
	return source.ID == fork.Lineage.SourceTaskID && source.Agent == fork.Provider && source.Surface == store.SurfaceWeb && source.ProviderSessionID == fork.SourceConversationID && sameFolder && source.Web.ProjectID == fork.ProjectID && projectExists && project.Dir == fork.Workdir
}

func (m *Manager) registerFork(fork store.WebFork) (SessionSummary, error) {
	if !validRequestID(fork.ID) || !validRequestID(fork.Lineage.RequestID) || !store.ValidProviderSessionID(fork.ProviderSessionID) || fork.ProviderSessionID == fork.SourceConversationID {
		return SessionSummary{}, errForkUncertain
	}
	create := CreateRequest{ProjectID: fork.ProjectID, Provider: fork.Provider, Model: fork.Lineage.Model, Effort: fork.Effort, ContextSize: fork.ContextSize, Mode: string(fork.Mode), Agent: fork.Agent}
	_, workdir, _, err := m.checkCreate(&create)
	if err != nil {
		return SessionSummary{}, err
	}
	if workdir != fork.Workdir {
		return SessionSummary{}, newError(http.StatusConflict, "the branch project directory changed")
	}
	s := newSession(fork.ID, fork.Provider, "", cmp.Or(fork.Folder, fork.Workdir), fork.ProviderSessionID, fork.CreatedAt)
	s.folder.checkout = m.locateCheckout(m.ctx, s.workdir)
	s.projectID, s.model, s.effort, s.contextSize, s.mode, s.agent = fork.ProjectID, fork.Lineage.Model, fork.Effort, fork.ContextSize, fork.Mode, fork.Agent
	s.skills.choice = fork.Skills
	s.base, s.origin.fork = StateClosed, &fork.Lineage
	if s.folder.place = m.loadedPlace(fork.Place); s.folder.place != nil {
		s.folder.branch = s.folder.place.Branch
	}
	// The branch starts with its source's name or title as its title, marked
	// as the branch so the two read apart.
	m.mu.Lock()
	source := m.sessions[fork.Lineage.SourceTaskID]
	if source != nil {
		s.title = branchTitle(firstNonEmpty(source.name, source.title))
		s.peers.tagged = slices.Clone(source.peers.tagged)
	}
	m.mu.Unlock()
	rec := store.SessionRecord{ID: s.id, Agent: s.provider, Workdir: s.workdir, Mode: s.mode, CreatedAt: s.createdAt, LastSeenAt: s.createdAt, Status: store.StatusActive, Surface: store.SurfaceWeb, ProviderSessionID: s.convID,
		Web: &store.WebState{Turn: StateClosed, UpdatedAt: s.updatedAt, ProjectID: s.projectID, Model: s.model, Effort: s.effort, ContextSize: s.contextSize, Agent: s.agent, Skills: s.skills.choice, Fork: s.origin.fork, Title: s.title, Place: s.folder.clonedPlace(), Tagged: slices.Clone(s.peers.tagged)}}
	check := func(cfg *store.Config) error {
		if existing, exists := cfg.Sessions[store.Key(fork.Provider, fork.ID)]; exists {
			if existing.ID == fork.ID && existing.ProviderSessionID == fork.ProviderSessionID && existing.Web != nil && existing.Web.Fork != nil && existing.Web.Fork.RequestID == fork.Lineage.RequestID {
				return errForkRegistered
			}
			return errors.New("the reserved task identity is already in use; its native branch result is preserved")
		}
		if !forkSourcePresent(cfg, fork) {
			return newError(http.StatusConflict, "the provider created the branch, but the source thread or project changed; its exact result is saved for reconciliation")
		}
		pending, exists := cfg.WebForks[fork.Lineage.RequestID]
		if !exists || pending.ID != fork.ID || pending.ProviderSessionID != fork.ProviderSessionID {
			return errors.New("the reserved branch result changed")
		}
		for _, existing := range cfg.Sessions {
			if existing.ProviderSessionID == fork.ProviderSessionID {
				return errors.New("the forked provider conversation is already registered")
			}
		}
		delete(cfg.WebForks, fork.Lineage.RequestID)
		return nil
	}
	// Held from before the branch is visible until its inherited artifacts
	// are copied and counted, so a publish or delete in the branch waits.
	s.artifactMu.Lock()
	if err := m.register(s, nil, rec, check); err != nil {
		s.artifactMu.Unlock()
		if errors.Is(err, errForkRegistered) {
			return m.Summary(fork.ID)
		}
		return SessionSummary{}, err
	}
	if source != nil {
		m.copyUploads(source, s)
	}
	s.artifactMu.Unlock()
	return m.Summary(s.id)
}

// branchSuffix marks a branch's title.
const branchSuffix = " (branch)"

// branchTitle is a branch's first title: its source's, marked once.
func branchTitle(source string) string {
	title := strings.TrimSuffix(cleanTitle(source), branchSuffix)
	if title == "" {
		return ""
	}
	return clipRunes(title, maxNameRunes-utf8.RuneCountInString(branchSuffix)) + branchSuffix
}

// copyUploads gives a branch its source's kept files, the uploads its
// prompts carried and the images its tools returned, so the copied history
// shows them as chips and thumbnails as the source does, and its
// threadFiles and committed artifact versions, so its charts and lists show
// too. The caller holds branch's artifactMu. Each upload keeps its ID
// and record; the bytes are linked where the file system allows, else
// copied. A file that cannot be copied shows by name only, as before.
func (m *Manager) copyUploads(source, branch *webSession) {
	m.mu.Lock()
	var kept []upload
	for _, u := range source.uploads {
		if u.Tool || !u.UsedAt.IsZero() {
			kept = append(kept, *u)
		}
	}
	m.mu.Unlock()
	from, to := m.taskUploadDir(source.id), m.taskUploadDir(branch.id)
	if _, err := os.Stat(from); err != nil && (m.store.Records() == nil || !errors.Is(err, fs.ErrNotExist)) {
		return
	}
	if err := privateDirs(m.uploadRoot(), to); err != nil {
		log.Warn("copy branch attachments failed", "thread", branch.id, "error", err)
		return
	}
	copied := map[string]*upload{}
	for i := range kept {
		u := &kept[i]
		if err := m.copyUpload(from, to, u); err != nil {
			log.Warn("copy branch attachment failed", "thread", branch.id, "error", err)
			continue
		}
		copied[u.ID] = u
	}
	copyState := copyThreadFile
	if r := m.store.Records(); r != nil {
		copyState = r.CopyTree
	}
	for _, name := range threadFiles {
		if err := copyState(filepath.Join(from, name), filepath.Join(to, name)); err != nil {
			log.Warn("copy branch file failed", "thread", branch.id, "file", name, "error", err)
		}
	}
	source.artifactMu.Lock()
	artifacts := m.copyArtifacts(filepath.Join(from, artifactsDir), filepath.Join(to, artifactsDir))
	source.artifactMu.Unlock()
	m.mu.Lock()
	removed := branch.removed
	if !removed {
		if branch.uploads == nil {
			branch.uploads = map[string]*upload{}
		}
		maps.Copy(branch.uploads, copied)
		before := m.summaryLocked(branch)
		branch.artifacts = artifacts
		branch.artifactsRevision++
		m.changedLocked(branch, before)
	}
	m.mu.Unlock()
	if removed {
		m.removeUploads(to)
	}
}

// copyArtifacts copies the versions the metadata under from lists to to,
// each file linked (a snapshot never changes) or else copied, and returns
// how many artifacts it copied. A version that cannot be copied is left out.
func (m *Manager) copyArtifacts(from, to string) int {
	n := 0
	for _, a := range m.readArtifacts(from) {
		var kept []ArtifactVersion
		for _, v := range a.Versions {
			if err := copyTree(artifactVersionDir(from, a.ID, v.Version), artifactVersionDir(to, a.ID, v.Version)); err != nil {
				log.Warn("copy branch artifact failed", "artifact", a.ID, "error", err)
				continue
			}
			kept = append(kept, v)
		}
		if len(kept) == 0 {
			continue
		}
		a.Last = max(a.Last, a.Versions[len(a.Versions)-1].Version)
		a.Versions = kept
		if err := m.writePrivateJSON(m.uploadRoot(), filepath.Join(to, a.ID, artifactMetaFile), a); err != nil {
			log.Warn("copy branch artifact failed", "artifact", a.ID, "error", err)
			continue
		}
		n++
	}
	return n
}

// copyTree links or copies the folders and regular files of src to dst.
func copyTree(src, dst string) error {
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, p)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		switch {
		case d.IsDir():
			return os.MkdirAll(target, 0o700)
		case !d.Type().IsRegular() || os.Link(p, target) == nil: // #nosec G122 -- uam's own snapshot tree, which holds no links; WalkDir does not follow them.
			return nil
		}
		return copyThreadFile(p, target)
	})
}

// copyUpload links or copies one stored upload's bytes and writes its record.
func (m *Manager) copyUpload(from, to string, u *upload) error {
	src, dst := filepath.Join(from, u.ID), filepath.Join(to, u.ID)
	if err := os.Link(src, dst); err != nil {
		data, err := os.ReadFile(src) // #nosec G304 -- UAM's own directory; the ID is a stored UUID.
		if err != nil {
			return err
		}
		if int64(len(data)) != u.Size {
			return fmt.Errorf("attachment %s changed size", u.ID)
		}
		return m.writeUpload(filepath.Dir(to), to, u, data)
	}
	if m.store.Records() != nil {
		if err := atomicfile.SyncDir(to); err != nil {
			return err
		}
	}
	return m.writeUploadRecord(to, u)
}

// copyThreadFile copies the file src, or the files of the folder src, to
// dst, owner-only. Appended files change in place, so each is copied, never
// linked. A missing src copies nothing.
func copyThreadFile(src, dst string) error {
	info, err := os.Lstat(src)
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return nil
	case err != nil:
		return err
	case info.IsDir():
		entries, err := os.ReadDir(src)
		if err == nil {
			err = privateDirs(dst)
		}
		for _, e := range entries {
			if err == nil && e.Type().IsRegular() {
				err = copyThreadFile(filepath.Join(src, e.Name()), filepath.Join(dst, e.Name()))
			}
		}
		return err
	case !info.Mode().IsRegular():
		return nil
	}
	data, err := os.ReadFile(src) // #nosec G304 -- UAM's own directory and file name.
	if err != nil {
		return err
	}
	return atomicfile.Write(dst, ".copy-*", data)
}

// DismissFork clears the one unresolved reservation for this source, owner
// message and model, uncertain or saved but unregistered, so a later explicit
// request may fork again. It deletes no Copilot session and waits for an
// in-flight fork.
func (m *Manager) DismissFork(id string, req ForkRequest) error {
	if err := checkForkItem(req.UserItemID); err != nil {
		return err
	}
	s, err := m.lookup(id)
	if err != nil {
		return err
	}
	s.op.Lock()
	defer s.op.Unlock()
	var dropped store.WebFork
	if err := m.store.Update(func(cfg *store.Config) error {
		for requestID, pending := range cfg.WebForks {
			if !forkMatches(pending.Lineage, id, req) {
				continue
			}
			dropped = pending
			delete(cfg.WebForks, requestID)
			return nil
		}
		return newError(http.StatusNotFound, "no unresolved branch request for that reply and model")
	}); err != nil {
		return err
	}
	m.mu.Lock()
	m.kickForkWorktreesRemoveLocked([]store.WebFork{dropped})
	m.mu.Unlock()
	return nil
}

func (s *Server) handleDismissFork(w http.ResponseWriter, r *http.Request) {
	var req ForkRequest
	if !decodeBody(w, r, &req) {
		return
	}
	writeNoContent(w, s.m.DismissFork(r.PathValue("id"), req))
}

func (s *Server) handleFork(w http.ResponseWriter, r *http.Request) {
	var req ForkRequest
	if !decodeBody(w, r, &req) {
		return
	}
	result, err := s.m.Fork(r.PathValue("id"), req)
	if err != nil {
		writeFailure(w, err)
		return
	}
	s.m.count("forks")
	writeJSON(w, http.StatusCreated, result)
}

// forkWakes are the wake turns of s a branch at the message user inherits:
// those s inherited itself and its own, up to that message.
func (s *webSession) forkWakes(user string) []store.ForkWake {
	var out []store.ForkWake
	if s.origin.fork != nil {
		for _, w := range s.origin.fork.Wakes {
			out = append(out, w)
			if w.UserItemID == user {
				return out
			}
		}
	}
	for _, t := range s.turn.timings {
		if len(t.Woke) > 0 && t.UserItemID != "" {
			out = append(out, store.ForkWake{UserItemID: t.UserItemID, StartedAt: t.StartedAt, Woke: slices.Clone(t.Woke)})
		}
		if t.UserItemID == user {
			return out
		}
	}
	// user is a message with no timing here (one s inherited): a wake prompt
	// after it in the loaded conversation is not in the branch.
	if at := slices.IndexFunc(s.items.all, func(it agentapi.Item) bool { return it.ID == user }); at >= 0 {
		out = slices.DeleteFunc(out, func(w store.ForkWake) bool {
			return slices.IndexFunc(s.items.all, func(it agentapi.Item) bool { return it.ID == w.UserItemID }) > at
		})
	}
	return out
}
