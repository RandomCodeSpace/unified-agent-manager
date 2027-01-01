package web

import (
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

func (m *Manager) projectsLocked() []Project {
	out := make([]Project, 0, len(m.projects))
	for _, p := range m.projects {
		out = append(out, *p)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Scratch != out[j].Scratch {
			return out[i].Scratch
		}
		if !out[i].CreatedAt.Equal(out[j].CreatedAt) {
			return out[i].CreatedAt.Before(out[j].CreatedAt)
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// Projects returns every Project: No Project first, then oldest first.
func (m *Manager) Projects() []Project {
	m.refreshBranches(m.ctx, false)
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.projectsLocked()
}

func (m *Manager) publishProjectLocked(p Project) {
	m.broadcastLocked("project", "", func(seq uint64) any { return projectEvent{Seq: seq, Project: p} })
}

// AddProject adds the directory dir as a Project and gives it a badge. A
// directory has at most one Project; adding it again reports the existing
// one with 409. No Project's folder, and any folder in it, is refused.
func (m *Manager) AddProject(dir, name string) (Project, error) {
	canonical, err := canonicalWorkdir("dir", dir)
	if err != nil {
		return Project{}, err
	}
	if m.inScratch(canonical) {
		return Project{}, newError(http.StatusBadRequest, "this folder belongs to No Project; start a thread in No Project instead")
	}
	clean, err := cleanName(name, filepath.Base(canonical))
	if err != nil {
		return Project{}, err
	}
	id, err := newUUID()
	if err != nil {
		return Project{}, fmt.Errorf("generate project id: %w", err)
	}
	branch, noGit := readBranch(m.ctx, canonical)
	var defaultBranch string
	var baseRef string
	var link *string
	if noGit == "" {
		defaultBranch = readDefaultBranch(m.ctx, canonical)
		baseRef = m.worktreeBaseRef(m.ctx, canonical)
		if detected, _, ok := m.detectBranchLink(m.ctx, canonical); ok {
			link = &detected
		}
	}
	image := findProjectImage(m.ctx, id, canonical)
	m.projectMu.Lock()
	defer m.projectMu.Unlock()
	m.mu.Lock()
	closed := m.closed
	var existing string
	for _, p := range m.projects {
		if p.Dir == canonical {
			existing = p.ID
		}
	}
	m.mu.Unlock()
	if closed {
		return Project{}, errShuttingDown
	}
	if existing != "" {
		return Project{}, projectExists(existing)
	}
	p := Project{ID: id, Name: clean, Dir: canonical, CreatedAt: m.now(), Branch: branch, NoGit: noGit, DefaultBranch: defaultBranch, WorktreeFromDefault: defaultBranch != "" && baseRef == baseRefDefault, WorktreeFromHead: baseRef == baseRefHead, Unavailable: projectUnavailable(m.ctx, canonical, branch), BranchLink: link, linkTried: true}
	p.image = image
	if err := m.store.Update(func(cfg *store.Config) error {
		for _, other := range cfg.WebProjects {
			if other.Dir == canonical {
				existing = other.ID
				return projectExists(other.ID)
			}
		}
		if cfg.WebProjects == nil {
			cfg.WebProjects = map[string]store.WebProject{}
		}
		badge := newBadge(clean, cfg.WebProjects, m.pick)
		p.Badge = Badge(badge)
		cfg.WebProjects[id] = store.WebProject{ID: id, Name: clean, Dir: canonical, CreatedAt: p.CreatedAt, Badge: badge, BranchLink: link}
		return nil
	}); err != nil {
		if existing != "" {
			return Project{}, err
		}
		if errors.Is(err, store.ErrSetAside) {
			// The save_error banner holds the details: where the old file is kept.
			return Project{}, &Error{Status: http.StatusServiceUnavailable, Message: "could not save the project: " + store.ErrSetAside.Error(), Cause: err}
		}
		return Project{}, fmt.Errorf("save web project: %w", err)
	}
	m.mu.Lock()
	m.projects[id] = &p
	m.branchAt[id] = time.Now()
	m.publishProjectLocked(p)
	m.mu.Unlock()
	log.Info("web project added", "project", id)
	return p, nil
}

func projectExists(id string) *Error {
	return &Error{Status: http.StatusConflict, Message: "this directory already has a project", ProjectID: id}
}

// UpdateProject renames a Project. An empty name resets it to the
// directory's base name.
func (m *Manager) UpdateProject(id, name string) (Project, error) {
	return m.patchProject(id, projectPatch{Name: &name})
}

type projectPatch struct {
	Name         *string     `json:"name"`
	BranchLink   *string     `json:"branch_link"`
	OutputStyle  *string     `json:"output_style"`
	BranchPrefix *string     `json:"branch_prefix"`
	CheckCommand *string     `json:"check_command"`
	SetupCommand *string     `json:"setup_command"`
	Badge        *badgePatch `json:"badge"`
	skills       *skillsPatch
	// Only apply an automatic choice while the original name and badge still match.
	initial *Project
}

func (m *Manager) patchProject(id string, patch projectPatch) (Project, error) {
	m.projectMu.Lock()
	defer m.projectMu.Unlock()
	m.mu.Lock()
	p := m.projects[id]
	var next Project
	if p != nil {
		next = *p
	}
	m.mu.Unlock()
	if p == nil {
		return Project{}, errProjectNotFound
	}
	if orig := patch.initial; orig != nil && (orig.Name != next.Name || orig.Badge != next.Badge || next.image != nil) {
		return next, nil
	}
	if b := patch.Badge; b != nil {
		pinned := patch.initial == nil && (b.Pinned == nil || *b.Pinned)
		if ((pinned || b.Icon != "") && !validProjectIcon(b.Icon)) || !slices.Contains(badgeColors, b.Color) {
			return Project{}, newError(http.StatusBadRequest, "invalid project icon or colour")
		}
		next.Badge.Icon, next.Badge.Color = b.Icon, b.Color
		next.Badge.Pinned = pinned
	}
	if patch.Name != nil && next.Scratch && *patch.Name != next.Name {
		return Project{}, newError(http.StatusBadRequest, "No Project cannot be renamed")
	}
	var err error
	if patch.Name != nil {
		if next.Name, err = cleanName(*patch.Name, filepath.Base(next.Dir)); err != nil {
			return Project{}, err
		}
	}
	if patch.BranchLink != nil {
		link, err := cleanBranchLink(*patch.BranchLink)
		if err != nil {
			return Project{}, err
		}
		next.BranchLink = &link
	}
	if patch.OutputStyle != nil {
		m.mu.Lock()
		err = checkOutputStyleChoice(m.settings.OutputStyles, *patch.OutputStyle)
		m.mu.Unlock()
		if err != nil {
			return Project{}, err
		}
		next.OutputStyle = *patch.OutputStyle
	}
	if patch.skills != nil {
		if next.Skills, err = cleanSkillChoice(patch.skills.list); err != nil {
			return Project{}, err
		}
	}
	if patch.BranchPrefix != nil {
		if next.BranchPrefix, err = cleanBranchPrefix(*patch.BranchPrefix); err != nil {
			return Project{}, err
		}
	}
	if patch.CheckCommand != nil {
		if next.CheckCommand, err = cleanCommand("check_command", *patch.CheckCommand); err != nil {
			return Project{}, err
		}
	}
	if patch.SetupCommand != nil {
		if next.SetupCommand, err = cleanCommand("setup_command", *patch.SetupCommand); err != nil {
			return Project{}, err
		}
	}
	if err := m.store.Update(func(cfg *store.Config) error {
		stored, ok := cfg.WebProjects[id]
		if !ok {
			return errProjectNotFound
		}
		stored.Badge = store.WebBadge(next.Badge)
		stored.Name, stored.BranchLink, stored.OutputStyle, stored.Skills, stored.BranchPrefix, stored.CheckCommand = next.Name, next.BranchLink, next.OutputStyle, next.Skills, next.BranchPrefix, next.CheckCommand
		stored.SetupCommand = next.SetupCommand
		cfg.WebProjects[id] = stored
		return nil
	}); err != nil {
		if errors.Is(err, errProjectNotFound) {
			return Project{}, err
		}
		return Project{}, fmt.Errorf("save web project: %w", err)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.setProjectLocked(p, next)
	return *p, nil
}

// taskDefaults checks the Task defaults setting the way Create checks a
// Task's selection and mode, and returns them with an empty context size made
// "default". The provider need only be registered.
func (m *Manager) taskDefaults(d TaskDefaults) (TaskDefaults, error) {
	d.ContextSize = cmp.Or(d.ContextSize, "default")
	m.mu.Lock()
	registered := m.providers[d.Provider] != nil
	selectionErr := m.validateSelectionLocked(d.Provider, d.Model, d.Effort, d.ContextSize)
	m.mu.Unlock()
	if !registered {
		return TaskDefaults{}, newError(http.StatusBadRequest, msgUnknownProvider, d.Provider)
	}
	if selectionErr != nil {
		return TaskDefaults{}, selectionErr
	}
	if _, err := parseMode(d.Mode); err != nil {
		return TaskDefaults{}, err
	}
	return d, nil
}

var errProjectNotFound = newError(http.StatusNotFound, "project not found")

// RemoveProject deletes a Project and its Task records. It is refused unless
// every Task in it is archived, and always for No Project. Conversations are
// never deleted at the provider, and the directory is not touched.
func (m *Manager) RemoveProject(id string) error {
	return m.removeProject(id)
}

// projectWorktrees are the worktrees on disk uam made for Project id: its
// Threads' own and those on branches uam made (madeBranch) in its
// repository no other Project's Thread has. It waits for the removals
// archiving started.
func (m *Manager) projectWorktrees(id string) []string {
	m.worktrees.ops.Lock()
	defer m.worktrees.ops.Unlock()
	var own, others []string
	m.mu.Lock()
	dir := m.projects[id].Dir
	for _, s := range m.sessions {
		if s.removed || s.folder.place == nil || s.folder.place.Worktree == "" {
			continue
		}
		if s.projectID == id {
			own = append(own, s.folder.place.Worktree)
		} else {
			others = append(others, s.folder.place.Worktree)
		}
	}
	m.mu.Unlock()
	for i, path := range others {
		others[i] = resolvedPath(path)
	}
	for _, path := range m.uamWorktrees(m.ctx, dir) {
		if !slices.Contains(others, resolvedPath(path)) {
			own = append(own, path)
		}
	}
	for i, path := range own {
		own[i] = resolvedPath(path)
	}
	var out []string
	for _, path := range m.allWorktreeDirs(m.ctx) {
		if slices.Contains(own, resolvedPath(path)) {
			out = append(out, path)
		}
	}
	return out
}

func (m *Manager) removeProject(id string) error {
	done, err := m.beginChange()
	if err != nil {
		return err
	}
	defer done()
	m.projectMu.Lock()
	defer m.projectMu.Unlock()
	m.mu.Lock()
	if m.projects[id] == nil {
		m.mu.Unlock()
		return errProjectNotFound
	}
	if m.projects[id].Scratch {
		m.mu.Unlock()
		return newError(http.StatusBadRequest, "No Project cannot be removed")
	}
	var tasks []*webSession
	removed := map[string]string{}
	for _, s := range m.sessions {
		if s.projectID == id {
			tasks = append(tasks, s)
			if s.group.ID != "" && s.group.ID != s.id {
				removed[s.id] = s.group.ID
			}
		}
	}
	m.mu.Unlock()
	// Holding every Task's op keeps prompts, opens and model changes out
	// until the Tasks are gone.
	sort.Slice(tasks, func(i, j int) bool { return tasks[i].id < tasks[j].id })
	for _, s := range tasks {
		s.op.Lock()
		defer s.op.Unlock()
	}
	m.mu.Lock()
	closed := m.closed
	unarchived := slices.ContainsFunc(tasks, func(s *webSession) bool { return !s.removed && s.stage != StageArchived })
	m.mu.Unlock()
	switch {
	case closed:
		return errShuttingDown
	case unarchived:
		return newError(http.StatusConflict, "Archive every thread in this project before removing it.")
	}
	// Without the Project nothing lists its worktrees: they go first.
	if left := m.projectWorktrees(id); len(left) > 0 {
		shown := strings.Join(left[:min(len(left), 3)], ", ")
		if len(left) > 3 {
			shown += ", …"
		}
		return newError(http.StatusConflict, "%d %s of this project %s still on disk (%s). Remove %s under Settings → Projects and worktrees first.",
			len(left), feature.Plural(len(left), "worktree", "worktrees"), feature.Plural(len(left), "is", "are"), shown, feature.Plural(len(left), "it", "them"))
	}
	// The Project's routines go with it, in the same write.
	if err := m.features.routines.RemoveProject(id, func() error {
		return m.store.Update(func(cfg *store.Config) error {
			delete(cfg.WebProjects, id)
			for key, rec := range cfg.Sessions {
				if rec.Surface == store.SurfaceWeb && rec.Web != nil && rec.Web.ProjectID == id {
					delete(cfg.Sessions, key)
				}
			}
			if len(removed) > 0 {
				keepGroupRoots(cfg, removed)
			}
			for key, r := range cfg.WebRoutines {
				if r.ProjectID == id {
					delete(cfg.WebRoutines, key)
				}
			}
			pruneGitLabCommits(cfg)
			return nil
		})
	}); err != nil {
		return fmt.Errorf("remove web project: %w", err)
	}
	m.mu.Lock()
	var convs []agentapi.Conversation
	for _, s := range tasks {
		if conv := m.forgetLocked(s); conv != nil {
			convs = append(convs, conv)
		}
	}
	delete(m.projects, id)
	delete(m.branchAt, id)
	m.forgetProjectSecretsLocked(id)
	m.broadcastLocked("project_removed", "", func(seq uint64) any { return projectRemovedEvent{Seq: seq, ProjectID: id} })
	m.mu.Unlock()
	for _, conv := range convs {
		m.closeConversation(conv)
	}
	for _, s := range tasks {
		m.removeUploads(m.taskUploadDir(s.id))
		m.features.browser.ThreadEnded(s.id)
	}
	log.Info("web project removed", "project", id, "tasks", len(tasks))
	return nil
}

func (s *Server) handleProjects(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string][]Project{"projects": s.m.Projects()})
}

func (s *Server) handleAddProject(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Dir  string `json:"dir"`
		Name string `json:"name"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	respond(w, http.StatusCreated)(s.m.AddProject(body.Dir, body.Name))
}

func (s *Server) handleUpdateProject(w http.ResponseWriter, r *http.Request) {
	var body struct {
		projectPatch
		// Skills is a list of skill names, or null for every skill.
		Skills json.RawMessage `json:"skills"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	if body.Name == nil && body.BranchLink == nil && body.OutputStyle == nil && body.Skills == nil && body.BranchPrefix == nil && body.CheckCommand == nil && body.SetupCommand == nil && body.Badge == nil {
		writeError(w, http.StatusBadRequest, "name, branch_link, output_style, skills, branch_prefix, check_command, setup_command or badge is required")
		return
	}
	if body.Skills != nil {
		body.skills = &skillsPatch{}
		if json.Unmarshal(body.Skills, &body.skills.list) != nil {
			writeError(w, http.StatusBadRequest, "skills must be a list of skill names or null")
			return
		}
	}
	respond(w, http.StatusOK)(s.m.patchProject(r.PathValue("id"), body.projectPatch))
}

func (s *Server) handleRemoveProject(w http.ResponseWriter, r *http.Request) {
	writeNoContent(w, s.m.RemoveProject(r.PathValue("id")))
}
