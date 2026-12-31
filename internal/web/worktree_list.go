package web

import (
	"cmp"
	"context"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// WorktreeEntry is one folder <worktrees folder>/<project>/uam-… and the
// Thread it was made for, if one still has it.
type WorktreeEntry struct {
	Path      string `json:"path"`
	Branch    string `json:"branch,omitempty"`
	ProjectID string `json:"project_id,omitempty"`
	TaskID    string `json:"task_id,omitempty"`
	Thread    string `json:"thread,omitempty"`
	Stage     string `json:"stage,omitempty"`
	// SizeBytes is omitted until measured; SizePartial says the walk
	// stopped early, so the size is at least that.
	SizeBytes   *int64 `json:"size_bytes,omitempty"`
	SizePartial bool   `json:"size_partial,omitempty"`
	// Uncommitted counts the files a removal loses: changed ones, untracked
	// ones, and ignored ones outside regenerable folders. Unpushed counts
	// commits on no remote. Incomplete says that not all of those files could be
	// read: there can be more than Uncommitted.
	Uncommitted int  `json:"uncommitted"`
	Incomplete  bool `json:"incomplete,omitempty"`
	Unpushed    int  `json:"unpushed"`
	// Unavailable holds optionRemove while RemoveWorktree would refuse
	// whatever the owner confirms: its Thread is working, it is not on its
	// Thread's branch, it has commits on no branch, git has it locked, or it
	// is no longer a git worktree.
	Unavailable []string `json:"unavailable,omitempty"`
	// Kept says why the clean-up leaves it, when no active Thread has it and
	// its branch is one uam made; URL is the open request it waits for.
	Kept string `json:"kept,omitempty"`
	URL  string `json:"url,omitempty"`
}

// Worktrees answers GET /api/worktrees, biggest first. Root is the folder
// new worktrees go in, DefaultRoot the one used without a setting; the list
// covers every folder worktrees went in. Branches are the ones uam made that
// are in no worktree of the list.
type Worktrees struct {
	Root        string            `json:"root"`
	DefaultRoot string            `json:"default_root,omitempty"`
	Disk        *DiskInfo         `json:"disk,omitempty"`
	Worktrees   []WorktreeEntry   `json:"worktrees"`
	Branches    []KeptBranch      `json:"branches,omitempty"`
	Remote      RemoteBranches    `json:"remote,omitzero"`
	Removed     []RemovedWorktree `json:"removed"`
}

// SizedWorktrees is the last list with the sizes measured since, for a page
// that only waits for those: it reads no branch again.
func (m *Manager) SizedWorktrees(ctx context.Context) (Worktrees, error) {
	m.mu.Lock()
	last := m.worktrees.last
	if last == nil {
		m.mu.Unlock()
		return m.ListWorktrees(ctx)
	}
	defer m.mu.Unlock()
	return m.withSizesLocked(*last), nil
}

// ListWorktrees lists the worktree folders in every worktrees folder
// (worktreeRoots) with the Thread each belongs to, what is not saved in it
// and its size, measuring unknown or old sizes in the background.
func (m *Manager) ListWorktrees(ctx context.Context) (Worktrees, error) {
	// Root names where new worktrees go: the Copilot CLI's place for them.
	root, _ := m.copilotWorktreeSettings("")
	out := Worktrees{Root: cmp.Or(root, "<repository>/.worktrees/<branch>"), Disk: m.Disk(), Worktrees: []WorktreeEntry{}, Remote: m.remoteBranches(), Removed: m.removedLog()}
	dirs := m.allWorktreeDirs(ctx)
	for _, dir := range dirs {
		out.Worktrees = append(out.Worktrees, WorktreeEntry{Path: dir})
	}
	// A worktree recreated since it was removed on settling is listed once,
	// as it is now.
	out.Removed = slices.DeleteFunc(out.Removed, func(r RemovedWorktree) bool {
		return slices.ContainsFunc(out.Worktrees, func(e WorktreeEntry) bool { return e.Path == r.Path })
	})
	prepared := make([]map[store.WebPreparedFile]bool, len(out.Worktrees))
	m.mu.Lock()
	for i, e := range out.Worktrees {
		prepared[i] = m.preparedAtLocked(e.Path, nil)
	}
	m.mu.Unlock()
	var wg sync.WaitGroup
	for i := range out.Worktrees {
		e := &out.Worktrees[i]
		wg.Go(func() {
			var uncommitted *feature.Uncommitted
			e.Branch, uncommitted, e.Unpushed = worktreePending(ctx, e.Path, prepared[i])
			e.Uncommitted, e.Incomplete = uncommitted.Total, uncommitted.Incomplete
		})
	}
	m.mu.Lock()
	threads := m.worktreeThreadsLocked()
	branches := make([]string, len(out.Worktrees))
	// Path only: the goroutines above are writing the entries' other fields.
	for i := range out.Worktrees {
		if users := threads[out.Worktrees[i].Path]; len(users) > 0 && users[0].folder.place != nil {
			branches[i] = users[0].folder.place.Branch
		}
	}
	m.mu.Unlock()
	held, real := make([]bool, len(out.Worktrees)), make([]string, len(out.Worktrees))
	for i := range out.Worktrees {
		path := out.Worktrees[i].Path
		wg.Go(func() { held[i], real[i] = worktreeHeld(ctx, path, branches[i]), resolvedPath(path) })
	}
	var stays map[string]stay
	wg.Go(func() { stays, out.Branches = m.branchStays(ctx, removableFolders(dirs)) })
	wg.Wait()
	m.mu.Lock()
	defer m.mu.Unlock()
	threads = m.worktreeThreadsLocked()
	for i := range out.Worktrees {
		e := &out.Worktrees[i]
		users := threads[e.Path]
		if len(users) > 0 {
			s := users[0]
			e.TaskID, e.ProjectID, e.Stage = s.id, s.projectID, stageName(s.stage)
			e.Thread = clipRunes(displaytext.Sanitize(firstNonEmpty(s.name, s.title)), maxNameRunes)
		}
		if held[i] || m.worktreeReservedLocked(e.Path, real[i]) || slices.ContainsFunc(users, func(s *webSession) bool { return s.settleableLocked() != nil }) {
			e.Unavailable = []string{optionRemove}
		}
		e.finishedStay(stays[e.Path])
	}
	m.worktrees.last = &out
	return m.withSizesLocked(out), nil
}

// allWorktreeDirs are the worktrees uam made that are on disk: the
// Threads' own, those git lists for a Project's repository on a branch uam
// made (madeBranch), and the uam-… folders in the worktrees folders earlier versions
// used.
//
// A folder holding a Project or the folder of a Thread not in its own
// worktree is never one, whatever its branch: a Project may itself be a
// linked worktree on a branch uam made. Each worktree is listed once, by the
// path its Thread knows it by: git lists resolved paths, a Thread keeps the
// one it was made with.
func (m *Manager) allWorktreeDirs(ctx context.Context) []string {
	var paths, dirs []string
	m.mu.Lock()
	for _, s := range m.sessions {
		if !s.removed && s.folder.place != nil && s.folder.place.Worktree != "" {
			paths = append(paths, s.folder.place.Worktree)
		}
	}
	for _, p := range m.projects {
		if !p.Scratch { // No Project's root is in no repository
			dirs = append(dirs, p.Dir)
		}
	}
	m.mu.Unlock()
	kept := m.homeDirs()
	for _, root := range m.worktreeRoots() {
		paths = append(paths, worktreeDirs(root)...)
	}
	for _, dir := range dirs {
		paths = append(paths, m.uamWorktrees(ctx, dir)...)
	}
	var out []string
	seen := map[string]bool{}
	for _, path := range paths {
		real := resolvedPath(path)
		info, err := lstatInParent(path)
		if seen[real] || err != nil || !info.IsDir() || slices.ContainsFunc(kept, func(dir string) bool { return withinDir(real, dir) }) {
			continue
		}
		seen[real] = true
		out = append(out, path)
	}
	slices.Sort(out)
	return out
}

// homeDirs are the folders of the Projects and of the Threads that have no
// worktree of their own, resolved: no worktree that holds one is removed.
func (m *Manager) homeDirs() []string {
	var dirs []string
	m.mu.Lock()
	for _, s := range m.sessions {
		if !s.removed && (s.folder.place == nil || s.folder.place.Worktree == "") {
			dirs = append(dirs, s.workdir)
		}
	}
	for _, p := range m.projects {
		if !p.Scratch {
			dirs = append(dirs, p.Dir)
		}
	}
	m.mu.Unlock()
	for i, dir := range dirs {
		dirs[i] = resolvedPath(dir)
	}
	return dirs
}

// uamWorktrees are the linked worktrees git lists for the repository
// holding dir that are on a branch uam made (madeBranch) or on one with a uam/
// name, as versions before the record made them; the main worktree is the
// Project's own folder and never one of them. The list shows them all: only
// the owner's click takes one on a branch uam does not know.
func (m *Manager) uamWorktrees(ctx context.Context, dir string) []string {
	repo, _, err := openRepo(ctx, dir)
	if err != nil || repo == nil {
		return nil
	}
	raw, code, _, err := runGit(ctx, repo.git, dir, maxStatusBytes, "worktree", "list", "--porcelain", "-z")
	if err != nil || code != 0 {
		return nil
	}
	var out []string
	path, n := "", 0
	for field := range strings.SplitSeq(string(raw), "\x00") {
		if p, ok := strings.CutPrefix(field, "worktree "); ok {
			path, n = p, n+1
		} else if branch, ok := strings.CutPrefix(field, "branch refs/heads/"); ok && n > 1 && (strings.HasPrefix(branch, legacyBranchPrefix) || m.madeBranch(repo.common, branch)) {
			out = append(out, path)
		}
	}
	return out
}

// worktreeDirs are the folders uam-… two levels under root, links left out:
// the names uam gives worktrees (makeWorktree), so a folder the owner chose
// for worktrees lists none of its other folders.
func worktreeDirs(root string) []string {
	var out []string
	projects, _ := os.ReadDir(root)
	for _, p := range projects {
		if !p.IsDir() {
			continue
		}
		trees, _ := os.ReadDir(filepath.Join(root, p.Name()))
		for _, t := range trees {
			if t.IsDir() && strings.HasPrefix(t.Name(), worktreeFolderPrefix) {
				out = append(out, filepath.Join(root, p.Name(), t.Name()))
			}
		}
	}
	return out
}

func (s *Server) handleWorktrees(w http.ResponseWriter, r *http.Request) {
	read := s.m.ListWorktrees
	if r.URL.Query().Has("sizes") {
		read = s.m.SizedWorktrees
	}
	list, err := read(r.Context())
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, list)
}
