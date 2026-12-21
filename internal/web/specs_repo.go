package web

import (
	"context"
	"errors"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// A specs repo is a separate local git checkout a Project's new Spec Kit
// features and OpenSpec changes go to, in a folder of the Project's own
// (store.WebSpecsRepo). With Settings → SDD → Allow a specs repo off, no
// Project has one: everything stays in the Project's folder.

// maxSpecsCandidates caps the folders the specs repo chooser lists.
const maxSpecsCandidates = 200

// SpecsRepoFolder is one folder the specs repo chooser lists, or the
// check of one folder. Git says it is the top of a git checkout; Branch
// is the branch checked out there, "" when unknown. Project names the UAM
// Project the folder is, is in or holds, which cannot be a specs repo.
// Problem is why another git repo cannot be one, "" when it can. UsedBy
// are the Projects whose specs repo it is.
type SpecsRepoFolder struct {
	Name    string   `json:"name"`
	Path    string   `json:"path"`
	Git     bool     `json:"git"`
	Branch  string   `json:"branch,omitempty"`
	Project string   `json:"project,omitempty"`
	Problem string   `json:"problem,omitempty"`
	UsedBy  []string `json:"used_by"`
}

// SpecsRepoList answers GET /api/specs-repos.
type SpecsRepoList struct {
	Folders []SpecsRepoFolder `json:"folders"`
}

func (s *Server) specsRepoRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/specs-repos", s.handleSpecsRepos)
	mux.HandleFunc("GET /api/specs-repos/check", s.handleCheckSpecsRepo)
	mux.HandleFunc("POST /api/specs-repos", s.handleCreateSpecsRepo)
	mux.HandleFunc("PUT /api/projects/{id}/specs-repo", s.handleSetSpecsRepo)
}

// specsRepoOff answers 404 while the setting is off and reports whether it did.
func (s *Server) specsRepoOff(w http.ResponseWriter) bool {
	s.m.mu.Lock()
	on := s.m.settings.specsRepoEnabled()
	s.m.mu.Unlock()
	if !on {
		writeError(w, http.StatusNotFound, "specs repos are off in Settings")
	}
	return !on
}

func (s *Server) handleSpecsRepos(w http.ResponseWriter, _ *http.Request) {
	if s.specsRepoOff(w) {
		return
	}
	writeJSON(w, http.StatusOK, s.m.SpecsRepoCandidates())
}

func (s *Server) handleCheckSpecsRepo(w http.ResponseWriter, r *http.Request) {
	if s.specsRepoOff(w) {
		return
	}
	respond(w, http.StatusOK)(s.m.CheckSpecsRepo(r.URL.Query().Get("dir")))
}

func (s *Server) handleCreateSpecsRepo(w http.ResponseWriter, r *http.Request) {
	if s.specsRepoOff(w) {
		return
	}
	var body struct {
		Parent string `json:"parent"`
		Name   string `json:"name"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	respond(w, http.StatusCreated)(s.m.CreateSpecsRepo(r.Context(), body.Parent, body.Name))
}

func (s *Server) handleSetSpecsRepo(w http.ResponseWriter, r *http.Request) {
	if s.specsRepoOff(w) {
		return
	}
	var body struct {
		SpecsRepo *store.WebSpecsRepo `json:"specs_repo"`
	}
	if !decodeBody(w, r, &body) {
		return
	}
	respond(w, http.StatusOK)(s.m.SetProjectSpecsRepo(r.PathValue("id"), body.SpecsRepo))
}

// clonedSpecsRepo is a copy of r, nil for nil.
func clonedSpecsRepo(r *store.WebSpecsRepo) *store.WebSpecsRepo {
	if r == nil {
		return nil
	}
	return &store.WebSpecsRepo{Dir: r.Dir, Folder: r.Folder}
}

// derefSpecsRepo is *r, or the zero value for nil.
func derefSpecsRepo(r *store.WebSpecsRepo) store.WebSpecsRepo {
	if r == nil {
		return store.WebSpecsRepo{}
	}
	return *r
}

// checkSpecsFolder refuses a Project folder name in a specs repo that is
// not one plain, visible path element.
func checkSpecsFolder(name string) error {
	if err := checkDirName(name); err != nil {
		return newError(http.StatusBadRequest, "folder for this Project: %s", err.Error())
	}
	if strings.HasPrefix(name, ".") || !displayable(name) {
		return newError(http.StatusBadRequest, "folder for this Project cannot start with a dot")
	}
	return nil
}

// specsViewLocked is where Project p's specs go as its Feature panel shows
// it: nil while it has none, it is No Project or the setting is off, and
// with Dir "" while validSpecsRepoLocked refuses it, as for a repo that is
// gone. The caller holds mu.
func (m *Manager) specsViewLocked(p *Project) *spectools.Specs {
	if p == nil || p.Scratch || p.SpecsRepo == nil || !m.settings.specsRepoEnabled() {
		return nil
	}
	specs := specsOf(p.SpecsRepo)
	if m.validSpecsRepoLocked(p.SpecsRepo.Dir, p.SpecsRepo.Folder, p.ID) != nil {
		specs.Dir = ""
	}
	return specs
}

// specsLocked is Project p's folder in its specs repo when its Threads may
// use it now, checked again at each call; nil otherwise. The caller holds
// mu.
func (m *Manager) specsLocked(p *Project) *spectools.Specs {
	if specs := m.specsViewLocked(p); specs != nil && specs.Dir != "" {
		return specs
	}
	return nil
}

func specsOf(r *store.WebSpecsRepo) *spectools.Specs {
	repo := filepath.Base(r.Dir)
	return &spectools.Specs{Repo: r.Dir, Dir: filepath.Join(r.Dir, r.Folder), StoreID: spectools.StoreID(repo, r.Folder), Label: repo + "/" + r.Folder}
}

// specsDirLocked is Project p's folder in its specs repo, "" without one.
// The caller holds mu.
func (m *Manager) specsDirLocked(p *Project) string {
	if specs := m.specsLocked(p); specs != nil {
		return specs.Dir
	}
	return ""
}

// gitTop reports whether dir is the top of a repository: its .git is a
// folder, not the file of a linked worktree or a submodule.
func gitTop(dir string) bool {
	info, err := os.Lstat(filepath.Join(dir, ".git")) // #nosec G703 -- an absolute folder the signed-in owner chose or UAM lists; only its .git entry is looked at.
	return err == nil && info.IsDir()
}

// specsRepoBranch reads the branch checked out in dir from .git/HEAD, without
// running git; "" for a detached HEAD, a linked worktree or a failed read.
func specsRepoBranch(dir string) string {
	root, err := os.OpenRoot(filepath.Join(dir, ".git"))
	if err != nil {
		return ""
	}
	defer func() { _ = root.Close() }()
	b, err := root.ReadFile("HEAD")
	if err != nil || len(b) > 1024 {
		return ""
	}
	branch, ok := strings.CutPrefix(strings.TrimSpace(string(b)), "ref: refs/heads/")
	if !ok || !displayable(branch) {
		return ""
	}
	return branch
}

// projectAt names the Project whose folder or tracked worktree dir is, is
// in or holds, "" for none: such a folder cannot be a specs repo. UAM's own
// folder counts as one.
func (b specsBounds) projectAt(dir string) string {
	if b.config != "" && overlaps(dir, b.config) {
		return "UAM"
	}
	for _, o := range b.owned {
		if overlaps(dir, o.dir) {
			return o.name
		}
	}
	return ""
}

// usedByLocked lists the Projects whose specs repo dir is, by name. The
// caller holds mu.
func (m *Manager) usedByLocked(dir string) []string {
	used := []string{}
	for _, p := range m.projects {
		if p.SpecsRepo != nil && p.SpecsRepo.Dir == dir {
			used = append(used, p.Name)
		}
	}
	slices.Sort(used)
	return used
}

func (m *Manager) folderLocked(dir string, b specsBounds) SpecsRepoFolder {
	f := SpecsRepoFolder{Name: filepath.Base(dir), Path: dir, Git: gitTop(dir), Project: b.projectAt(dir), UsedBy: m.usedByLocked(dir)}
	if f.Git {
		f.Branch = specsRepoBranch(dir)
	}
	if err := b.checkRepo(dir); f.Git && f.Project == "" && err != nil {
		f.Problem = err.Error()
	}
	return f
}

// SpecsRepoCandidates lists the folders UAM can see for a specs repo: the
// Project folders, the recent folders, the default Project folder and the
// folders next to each, git checkouts first. Links and hidden folders are
// left out.
func (m *Manager) SpecsRepoCandidates() SpecsRepoList {
	m.mu.Lock()
	var roots []string
	for _, p := range m.projects {
		if !p.Scratch && p.Dir != "" {
			roots = append(roots, p.Dir)
		}
		if p.SpecsRepo != nil {
			roots = append(roots, p.SpecsRepo.Dir)
		}
	}
	def := m.settings.DefaultProjectDir
	m.mu.Unlock()
	roots = append(roots, m.RecentWorkdirs()...)
	seen := map[string]bool{}
	var dirs []string
	add := func(dir string) {
		if !seen[dir] && len(dirs) < maxSpecsCandidates {
			seen[dir] = true
			dirs = append(dirs, dir)
		}
	}
	parents := map[string]bool{}
	if def != "" {
		parents[def] = true
	}
	for _, root := range roots {
		if filepath.IsAbs(root) && filepath.Clean(root) == root {
			add(root)
			parents[filepath.Dir(root)] = true
		}
	}
	for _, parent := range slices.Sorted(maps.Keys(parents)) {
		list, err := listDirs(parent, false, "", maxDirEntries)
		if err != nil {
			continue
		}
		for _, e := range list.Entries {
			if !e.Link {
				add(e.Path)
			}
		}
	}
	m.mu.Lock()
	out := SpecsRepoList{Folders: []SpecsRepoFolder{}}
	b := m.specsBoundsLocked()
	for _, dir := range dirs {
		if isDir(dir) {
			out.Folders = append(out.Folders, m.folderLocked(dir, b))
		}
	}
	m.mu.Unlock()
	rank := func(f SpecsRepoFolder) int {
		switch {
		case f.Git && f.Project == "" && f.Problem == "" && len(f.UsedBy) > 0:
			return 0
		case f.Git && f.Project == "" && f.Problem == "":
			return 1
		case f.Project == "":
			return 2
		}
		return 3
	}
	slices.SortStableFunc(out.Folders, func(a, b SpecsRepoFolder) int {
		if c := rank(a) - rank(b); c != 0 {
			return c
		}
		return strings.Compare(strings.ToLower(a.Name), strings.ToLower(b.Name))
	})
	return out
}

// CheckSpecsRepo checks dir as a specs repo, as the chooser lists it.
func (m *Manager) CheckSpecsRepo(dir string) (SpecsRepoFolder, error) {
	canonical, err := canonicalWorkdir("specs repo", dir)
	if err != nil {
		return SpecsRepoFolder{}, err
	}
	if canonical != dir {
		return SpecsRepoFolder{}, newError(http.StatusBadRequest, "use the resolved folder path %q", canonical)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.folderLocked(dir, m.specsBoundsLocked()), nil
}

// CreateSpecsRepo makes the folder name in parent and runs git init in
// it. It never makes missing parents and never pushes or commits.
func (m *Manager) CreateSpecsRepo(ctx context.Context, parent, name string) (SpecsRepoFolder, error) {
	if parent != "" {
		canonical, err := canonicalWorkdir("parent", parent)
		if err != nil {
			return SpecsRepoFolder{}, err
		}
		if canonical != parent {
			return SpecsRepoFolder{}, newError(http.StatusBadRequest, "use the resolved folder path %q", canonical)
		}
	}
	if err := checkSpecsFolder(name); err != nil {
		return SpecsRepoFolder{}, newError(http.StatusBadRequest, "name cannot start with a dot or hold / or control characters")
	}
	m.mu.Lock()
	err := m.specsBoundsLocked().checkPlace(filepath.Join(parent, name))
	m.mu.Unlock()
	if err != nil {
		return SpecsRepoFolder{}, err
	}
	git, err := execpath.Resolve("git")
	if err != nil {
		return SpecsRepoFolder{}, newError(http.StatusConflict, "git is not installed")
	}
	dir, err := makeDir(parent, name)
	if err != nil {
		return SpecsRepoFolder{}, err
	}
	if _, code, stderr, err := runGit(ctx, git, dir, 4096, "init", "--quiet"); err != nil || code != 0 {
		// The folder is new and git init failed: take it back if still empty.
		_ = os.Remove(dir)
		if err == nil {
			err = errors.New(gitMessage(stderr))
		}
		return SpecsRepoFolder{}, newError(http.StatusBadGateway, "git init failed: %s", err.Error())
	}
	log.Info("specs repo created", "path", dir)
	return m.CheckSpecsRepo(dir)
}

// SetProjectSpecsRepo sets Project id's specs repo, or with nil keeps its
// specs in its own folder again. Nothing moves: features and changes stay
// where they are. The Project's Threads get the new folder as an
// additional folder at once where Copilot can grant it, else when they
// reopen; one that had the old folder is closed when idle, as a revoked
// grant is, and a busy one refuses the change.
func (m *Manager) SetProjectSpecsRepo(id string, in *store.WebSpecsRepo) (Project, error) {
	var next *store.WebSpecsRepo
	if in != nil {
		next = &store.WebSpecsRepo{Dir: in.Dir, Folder: in.Folder}
	}
	m.projectMu.Lock()
	m.mu.Lock()
	p := m.projects[id]
	var err error
	switch {
	case m.closed:
		err = errShuttingDown
	case !m.settings.specsRepoEnabled():
		// The feature may have been disabled while the request waited for projectMu.
		err = newError(http.StatusNotFound, "specs repos are off in Settings")
	case p == nil:
		err = errProjectNotFound
	case p.Scratch:
		err = newError(http.StatusBadRequest, "No Project keeps no specs")
	case next != nil:
		err = m.validSpecsRepoLocked(next.Dir, next.Folder, id)
	}
	if err != nil {
		m.mu.Unlock()
		m.projectMu.Unlock()
		return Project{}, err
	}
	oldDir, newDir := "", ""
	if p.SpecsRepo != nil {
		oldDir = specsOf(p.SpecsRepo).Dir
	}
	if next != nil {
		newDir = specsOf(next).Dir
	}
	m.mu.Unlock()
	revoke := map[string]string{}
	if oldDir != "" && oldDir != newDir {
		revoke[id] = oldDir
	}
	locked, live, err := m.detachSpecsThreads(revoke)
	defer func() {
		for _, s := range locked {
			s.op.Unlock()
		}
	}()
	if err == nil {
		defer func() {
			for _, conv := range live {
				m.closeConversation(conv)
			}
		}()
	}
	if err == nil {
		err = m.store.Update(func(cfg *store.Config) error {
			stored, ok := cfg.WebProjects[id]
			if !ok {
				return errProjectNotFound
			}
			stored.SpecsRepo, stored.SpecsRepoNote = next, ""
			cfg.WebProjects[id] = stored
			return nil
		})
	}
	if err != nil {
		m.projectMu.Unlock()
		return Project{}, err
	}
	m.mu.Lock()
	updated := *p
	updated.SpecsRepo, updated.SpecsRepoNote = next, ""
	m.setProjectLocked(p, updated)
	out := *p
	var grant []agentapi.Conversation
	if newDir != "" && newDir != oldDir && isDir(newDir) {
		for _, s := range m.sessions {
			if s.projectID == id && !s.removed && s.conv != nil {
				grant = append(grant, s.conv)
			}
		}
	}
	m.mu.Unlock()
	m.projectMu.Unlock()
	ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
	defer cancel()
	for _, conv := range grant {
		if g, ok := conv.(agentapi.DirectoryGranter); ok {
			_ = g.GrantDirectory(ctx, newDir)
		}
	}
	log.Info("project specs repo set", "project", id, "specs_repo", next != nil)
	return out, nil
}

// detachSpecsThreads takes Project folders in specs repos, dirs by Project
// ID, back from the live Threads of those Projects: each idle conversation
// is saved for reopening and detached, and a busy one refuses the change.
// The caller holds projectMu, releases the op locks of the returned Threads
// and closes live once the change is saved.
func (m *Manager) detachSpecsThreads(dirs map[string]string) ([]*webSession, []agentapi.Conversation, error) {
	m.mu.Lock()
	var locked []*webSession
	var err error
	for _, id := range slices.Sorted(maps.Keys(dirs)) {
		var more []*webSession
		more, err = m.lockDirectoryThreadsLocked(id, nil, dirs[id], false)
		locked = append(locked, more...)
		if err != nil {
			break
		}
	}
	var live []agentapi.Conversation
	for _, s := range locked {
		if s.conv != nil {
			live = append(live, s.conv)
		}
	}
	m.mu.Unlock()
	if err == nil && len(locked) > 0 {
		ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
		defer cancel()
		err = m.detachForRevocation(ctx, locked, live)
	}
	return locked, live, err
}

// makeSpecsFolder makes Project folder specs.Dir in its specs repo, inside
// the repo's root only, and refuses one that is a link or no folder.
func makeSpecsFolder(r *store.WebSpecsRepo) error {
	root, err := os.OpenRoot(r.Dir)
	if err != nil {
		return newError(http.StatusConflict, "specs repo not found: %s", r.Dir)
	}
	defer func() { _ = root.Close() }()
	if err := root.Mkdir(r.Folder, 0o755); err != nil && !errors.Is(err, fs.ErrExist) {
		return newError(http.StatusConflict, "cannot create %s in the specs repo", r.Folder)
	}
	info, err := root.Lstat(r.Folder)
	if err != nil || !info.IsDir() {
		return newError(http.StatusConflict, "%s in the specs repo is not a folder", r.Folder)
	}
	return nil
}

// projectSpecs is Project id's specs repo, nil without one or with the
// setting off, checked again now: one validSpecsRepoLocked refuses is a
// 409, so that nothing falls back to the Project's own folder.
func (m *Manager) projectSpecs(id string) (*store.WebSpecsRepo, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	p := m.projects[id]
	if m.specsViewLocked(p) == nil {
		return nil, nil
	}
	r := *p.SpecsRepo
	if err := m.validSpecsRepoLocked(r.Dir, r.Folder, id); err != nil {
		return nil, newError(http.StatusConflict, "the specs repo cannot be used: %s", err.Error())
	}
	return &r, nil
}

// specKitDirFor is where Project p's Spec Kit is: its folder in its specs
// repo, "" while that cannot be used, else its own folder.
func (m *Manager) specKitDirFor(p Project) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if specs := m.specsViewLocked(&p); specs != nil {
		return specs.Dir
	}
	return p.Dir
}

// specsNoteLocked tells s's agent where its Project's specs are, "" when
// they are in its folder. The caller holds mu.
func (m *Manager) specsNoteLocked(s *webSession) string {
	specs := m.specsLocked(m.projects[s.projectID])
	if specs == nil {
		return ""
	}
	note := "uam specs: this Project keeps its specs in " + specs.Dir + ", its folder in a separate git checkout."
	if m.settings.specEnabled(spectools.SpecKit) {
		note += " Run Spec Kit scripts from " + specs.Dir + "/.specify/scripts/ with SPECIFY_INIT_DIR=" + specs.Dir +
			". UAM sets it for shell commands that name specify. Create new features in " + specs.Dir + "/specs/."
	}
	if m.settings.specEnabled(spectools.OpenSpec) {
		note += " OpenSpec changes are in that folder's openspec/ directory, in store " + specs.StoreID +
			". Run openspec from your project folder."
	}
	return note + " Commit spec edits in the specs repo with git -C " + specs.Dir +
		". Changes and Rewind in this Thread do not show edits there."
}

// specKitEnvArgs returns use's shell call with SPECIFY_INIT_DIR exported
// first when it names specify and s's Project keeps its specs in a specs
// repo; nil when it changes nothing. args are the call's arguments so far.
func (m *Manager) specKitEnvArgs(s *webSession, use agentapi.ToolUse, args map[string]any) map[string]any {
	if use.Tool != "bash" && use.Tool != "shell" {
		return nil
	}
	if args == nil {
		args = use.Args
	}
	command, _ := args["command"].(string)
	if !strings.Contains(command, "specify") {
		return nil
	}
	m.mu.Lock()
	var dir string
	if m.settings.specEnabled(spectools.SpecKit) {
		dir = m.specsDirLocked(m.projects[s.projectID])
	}
	m.mu.Unlock()
	if dir == "" {
		return nil
	}
	out := maps.Clone(args)
	out["command"] = "export SPECIFY_INIT_DIR=" + shellQuote(dir) + "; " + command
	return out
}

// shellQuote quotes s as one single-quoted shell word.
func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}
