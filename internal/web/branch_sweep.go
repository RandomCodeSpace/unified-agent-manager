package web

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// The clean-up of the branches uam made and of their worktrees, once their
// work is merged (branchProof): when a Thread settles, is archived or deleted
// (kickWorktreeRemoveLocked), and every hour for what stayed then.

// uamBranch is a branch uam made, as the refs on disk have it.
type uamBranch struct {
	name, tip string
	// worktree is the folder git has it checked out in, "" for none.
	worktree string
	// pushed: see wasPushed.
	pushed bool
}

// projectRepos are the repositories of the Projects, each once.
func (m *Manager) projectRepos(ctx context.Context) []*gitRepo {
	var dirs []string
	m.mu.Lock()
	for _, p := range m.projects {
		if !p.Scratch { // No Project's root is in no repository
			dirs = append(dirs, p.Dir)
		}
	}
	m.mu.Unlock()
	slices.Sort(dirs)
	var repos []*gitRepo
	seen := map[string]bool{}
	for _, dir := range dirs {
		repo, _, err := openRepo(ctx, dir)
		if err != nil || repo == nil || seen[repo.common] {
			continue
		}
		seen[repo.common] = true
		repos = append(repos, repo)
	}
	return repos
}

// uamBranches are the local branches uam made in repo (madeBranch: the
// recorded ones and the legacy uam/… ones). ok is false when git could not
// tell. gone are the recorded ones that are not there.
func (m *Manager) uamBranches(ctx context.Context, repo *gitRepo) (branches []uamBranch, gone []string, ok bool) {
	recorded := m.madeBranches(repo.common)
	args := []string{"for-each-ref", "--format=%(refname)%00%(objectname)%00%(worktreepath)%00%(upstream)", "refs/heads/" + legacyBranchPrefix}
	for _, b := range recorded {
		args = append(args, "refs/heads/"+b)
	}
	git := gitAnswer(ctx, repo)
	refs, code := git(args...)
	if code != 0 {
		return nil, nil, false
	}
	tracked, code := git("for-each-ref", "--format=%(refname)", "refs/remotes/origin")
	if code != 0 {
		return nil, nil, false
	}
	onOrigin := map[string]bool{}
	for line := range strings.Lines(tracked) {
		onOrigin[strings.TrimPrefix(strings.TrimSpace(line), "refs/remotes/origin/")] = true
	}
	found := map[string]bool{}
	for line := range strings.Lines(refs) {
		f := strings.Split(strings.TrimSuffix(line, "\n"), "\x00")
		name := strings.TrimPrefix(f[0], "refs/heads/")
		// A pattern also gives the branches below a name.
		if len(f) != 4 || found[name] || !m.madeBranch(repo.common, name) {
			continue
		}
		found[name] = true
		branches = append(branches, uamBranch{name: name, tip: f[1], worktree: f[2], pushed: onOrigin[name] || f[3] == "refs/remotes/origin/"+name})
	}
	return branches, slices.DeleteFunc(recorded, func(b string) bool { return found[b] }), true
}

// branchBusyLocked reports whether a Thread needs the branch named name: an
// active one works on it, or the owner chose it for one. It is judged by name
// alone, whatever repository, as a Project can be a folder of another. The
// caller holds mu.
func (m *Manager) branchBusyLocked(name string) bool {
	for _, s := range m.sessions {
		if !s.removed && s.place != nil && s.place.Branch == name && (s.stage == StageActive || s.place.Existing) {
			return true
		}
	}
	return false
}

// forkBranches are the branches of the branch requests that no Thread has
// yet. ok is false when they could not be read.
func (m *Manager) forkBranches() (names map[string]bool, ok bool) {
	cfg, err := m.store.Load()
	if err != nil {
		return nil, false
	}
	names = map[string]bool{}
	for _, f := range cfg.WebForks {
		if f.Place != nil {
			names[f.Place.Branch] = true
		}
	}
	return names, true
}

// removeLandedBranches removes the branches uam made that Threads left behind
// when the owner settled, archived or deleted them, and the worktrees that
// stayed then, once their work is proven merged (removeMergedWork). It runs in
// the hourly sweep and reads the refs on disk and what the host last said
// (fetchMerged): nothing is fetched.
// shortcut: every unproven branch is read again each hour, remember them per commit if that costs.
func (m *Manager) removeLandedBranches() {
	forks, ok := m.forkBranches()
	if !ok {
		return
	}
	for _, repo := range m.projectRepos(m.ctx) {
		branches, gone, ok := m.uamBranches(m.ctx, repo)
		if !ok {
			continue
		}
		// A recorded branch that is gone was deleted by someone else: its
		// record must not make a later branch of that name uam's.
		m.forgetBranch(repo.common, gone...)
		if len(branches) == 0 {
			continue
		}
		def := readDefaultBranch(m.ctx, repo.top)
		folders := m.removableFolders(m.ctx)
		for _, b := range branches {
			if !forks[b.name] {
				m.removeMergedWork(repo, b, def, folders)
			}
		}
	}
}

// removeLandedBranch is removeLandedBranches for branch alone, in the
// repository holding dir, as its Thread is put away.
func (m *Manager) removeLandedBranch(dir, branch string) {
	repo, _, err := openRepo(m.ctx, dir)
	if err != nil || repo == nil {
		return
	}
	branches, _, _ := m.uamBranches(m.ctx, repo)
	if i := slices.IndexFunc(branches, func(b uamBranch) bool { return b.name == branch }); i >= 0 {
		m.removeMergedWork(repo, branches[i], readDefaultBranch(m.ctx, repo.top), m.removableFolders(m.ctx))
	}
}

// removableFolders are the folders uam may remove (allWorktreeDirs), by the
// path git gives them.
func (m *Manager) removableFolders(ctx context.Context) map[string]string {
	folders := map[string]string{}
	for _, path := range m.allWorktreeDirs(ctx) {
		folders[resolvedPath(path)] = path
	}
	return folders
}

// removeMergedWork removes b from repo, and first the worktree that has it
// checked out, when no Thread needs either and b's work is proven merged with
// nothing else to lose (branchProof). A worktree goes only when it is one of
// folders. One that somebody deleted by hand is only taken off git's list, if
// the folder it was in is still there: a disk that is not mounted looks the
// same otherwise.
func (m *Manager) removeMergedWork(repo *gitRepo, b uamBranch, def string, folders map[string]string) {
	if b.name == def {
		return
	}
	// Recreating a worktree from its branch waits for this.
	m.worktrees.ops.Lock()
	defer m.worktrees.ops.Unlock()
	m.mu.Lock()
	busy, made := m.branchBusyLocked(b.name), false
	var off []string
	for _, s := range m.sessions {
		if !s.removed && s.place != nil && s.place.Branch == b.name {
			made, off = true, append(off, s.place.Worktree)
		}
	}
	m.mu.Unlock()
	if busy {
		return
	}
	dir, path := repo.top, ""
	if b.worktree != "" {
		info, err := os.Lstat(b.worktree)
		switch {
		case err == nil && info.IsDir():
			if path = folders[resolvedPath(b.worktree)]; path == "" {
				return
			}
			dir = path
		case errors.Is(err, fs.ErrNotExist) && isDir(filepath.Dir(b.worktree)):
		default:
			return
		}
	} else if slices.ContainsFunc(off, func(p string) bool { _, err := os.Lstat(p); return p != "" && !errors.Is(err, fs.ErrNotExist) }) {
		return // its Thread's worktree is there, on another branch or commit
	}
	proof := branchProof(m.ctx, dir, path != "", b.name, def, m.hostSaid(repo.common, b.name))
	if proof.tip == "" {
		return
	}
	var removed RemovedWorktree
	switch {
	case path != "":
		var ok bool
		if removed, ok = m.takeWorktree(path, b.name, nil); !ok {
			return
		}
	case b.worktree != "":
		if _, err := runGitWrite(m.ctx, repo.top, nil, "worktree", "remove", b.worktree); err != nil {
			log.Info("worktree deleted by hand kept on git's list", "path", b.worktree, "error", err)
			return
		}
	}
	removed.BranchRemoved = m.takeMergedBranch(repo, b.name, proof, made || m.madeHere(repo, b.name))
	if path != "" {
		m.logRemoved(removed)
	}
}

// takeMergedBranch deletes branch, proven merged by proof, and says so on the
// Threads that had it; its copy on origin is to go too when uam made it for
// certain (mine). It reports whether it did.
func (m *Manager) takeMergedBranch(repo *gitRepo, branch string, proof mergeProof, mine bool) bool {
	if !m.removeMergedBranch(m.ctx, repo.top, branch, proof.tip) {
		return false
	}
	m.count("merged_removed")
	m.markBranchRemoved(repo.common, branch, proof.into)
	if mine {
		m.leaveRemote(repo, branch, proof.head)
	}
	return true
}

// takeWorktree removes the worktree at path, on branch, and returns its record
// for the log of removals: of the Thread in it, whose place is own when it is
// deleted already. ok is false when it stays: a Thread or a command uses it,
// or git would lose files with it. The caller holds worktrees.ops.
func (m *Manager) takeWorktree(path, branch string, own *store.WebPlace) (removed RemovedWorktree, ok bool) {
	removed = RemovedWorktree{Path: path, Branch: branch}
	base := 0
	if own != nil {
		base = own.PortBase
	}
	m.mu.Lock()
	inUse := m.worktreeInUseLocked(path)
	prepared := m.preparedAtLocked(path, own)
	size, known := m.worktrees.sizes[path]
	if users := m.worktreeThreadsLocked()[path]; len(users) > 0 {
		s := users[0]
		removed.ProjectID, removed.TaskID, removed.Thread = s.projectID, s.id, clipRunes(displaytext.Sanitize(firstNonEmpty(s.name, s.title)), maxNameRunes)
	}
	m.mu.Unlock()
	if inUse {
		return removed, false // reopened meanwhile, or another Thread runs there
	}
	if !known {
		size.bytes, _ = measureDir(m.ctx, path)
	}
	if err := removeWorktree(m.ctx, path, branch, false, prepared); err != nil {
		log.Info("worktree kept", "path", path, "error", err)
		return removed, false
	}
	log.Info("worktree removed", "path", path)
	m.mu.Lock()
	m.forgetWorktreeLocked(path, base)
	m.mu.Unlock()
	removed.SizeBytes, removed.At = size.bytes, m.now()
	return removed, true
}
