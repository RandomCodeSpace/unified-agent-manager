package web

import (
	"context"
	"errors"
	"io/fs"
	"maps"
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

// uamBranch is a branch uam made, or with made false one that only has such a
// name (legacyBranchPrefix), as the refs on disk have it.
type uamBranch struct {
	name, tip string
	made      bool
	// worktree is the folder git has it checked out in, "" for none.
	worktree string
	// pushed: see wasPushed.
	pushed bool
}

// projectRepo is a repository and the Projects whose folders are in it.
type projectRepo struct {
	*gitRepo
	projects []string
}

// projectRepos are the repositories of the Projects, each once.
func (m *Manager) projectRepos(ctx context.Context) []*projectRepo {
	dirs := map[string]string{}
	m.mu.Lock()
	for _, p := range m.projects {
		if !p.Scratch { // No Project's root is in no repository
			dirs[p.Dir] = p.ID
		}
	}
	m.mu.Unlock()
	var repos []*projectRepo
	seen := map[string]*projectRepo{}
	for _, dir := range slices.Sorted(maps.Keys(dirs)) {
		repo, _, err := openRepo(ctx, dir)
		if err != nil || repo == nil {
			continue
		}
		if seen[repo.common] == nil {
			seen[repo.common] = &projectRepo{gitRepo: repo}
			repos = append(repos, seen[repo.common])
		}
		seen[repo.common].projects = append(seen[repo.common].projects, dirs[dir])
	}
	return repos
}

// uamBranches are the local branches in repo that uam made (madeBranch), and
// those with a uam/ name that it does not know (uamBranch.made): the list shows
// them and nothing takes them. ok is false when git could not tell. gone are
// the recorded ones that are not there.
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
		if len(f) != 4 || found[name] {
			continue
		}
		// A pattern also gives the branches below a name.
		made := m.madeBranch(repo.common, name)
		if !made && !strings.HasPrefix(name, legacyBranchPrefix) {
			continue
		}
		found[name] = true
		branches = append(branches, uamBranch{name: name, tip: f[1], made: made, worktree: f[2], pushed: onOrigin[name] || f[3] == "refs/remotes/origin/"+name})
	}
	return branches, slices.DeleteFunc(recorded, func(b string) bool { return found[b] }), true
}

// branchBusyLocked reports whether a Thread needs the branch named name: an
// active one works on it, or the owner chose it for one. It is judged by name
// alone, whatever repository, as a Project can be a folder of another. The
// caller holds mu.
func (m *Manager) branchBusyLocked(name string) bool {
	for _, s := range m.sessions {
		if !s.removed && s.folder.place != nil && s.folder.place.Branch == name && (s.stage == StageActive || s.folder.place.Existing) {
			return true
		}
	}
	return false
}

// branchNeeded reports whether a Thread (branchBusyLocked) or a branch request
// needs branch, or whether that cannot be told now. Every deletion that nobody
// asked for by name asks it, under worktrees.ops.
func (m *Manager) branchNeeded(branch string) bool {
	forks, ok := m.forkBranches()
	m.mu.Lock()
	defer m.mu.Unlock()
	return !ok || forks[branch] || m.branchBusyLocked(branch)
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
	for _, repo := range m.projectRepos(m.ctx) {
		branches, gone, ok := m.uamBranches(m.ctx, repo.gitRepo)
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
		folders := removableFolders(m.allWorktreeDirs(m.ctx))
		for _, b := range branches {
			if why := m.removeMergedWork(repo.gitRepo, b, def, folders); why != "" {
				log.Debug("branch kept", "branch", b.name, "reason", why) // each hour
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
		if why := m.removeMergedWork(repo, branches[i], readDefaultBranch(m.ctx, repo.top), removableFolders(m.allWorktreeDirs(m.ctx))); why != "" {
			log.Info("branch kept", "branch", branch, "reason", why)
		}
	}
}

// removableFolders are dirs, the folders uam may remove (allWorktreeDirs), by
// the path git gives them.
func removableFolders(dirs []string) map[string]string {
	folders := map[string]string{}
	for _, path := range dirs {
		folders[resolvedPath(path)] = path
	}
	return folders
}

const (
	// keptBusy is why a branch that a Thread needs stays, and keptUnknown why
	// one that only has a uam/ name does.
	keptBusy    = "a thread uses it"
	keptUnknown = "UAM has no record that it made this branch"
)

// landedWork is what mergedWork decided about a branch uam made.
type landedWork struct {
	// path is the worktree that has it checked out, or that its Thread has on
	// another branch, as uam lists it: "" for none.
	path  string
	proof mergeProof
	// held says that something has the branch, so it stays whatever its proof.
	held bool
}

// mergedWork decides whether b, and the worktree that has it checked out, can
// go: no Thread needs either, and b's work is proven merged with nothing else
// to lose (branchProof). A worktree goes only when it is one of folders. One
// that somebody deleted by hand counts as gone if the folder it was in is
// still there: a disk that is not mounted looks the same otherwise.
func (m *Manager) mergedWork(ctx context.Context, repo *gitRepo, b uamBranch, def string, folders map[string]string) landedWork {
	var w landedWork
	if b.worktree != "" {
		w.path = folders[resolvedPath(b.worktree)]
	}
	hold := func(why string) landedWork {
		w.held, w.proof = true, mergeProof{kept: why}
		return w
	}
	if b.name == def {
		return hold("it is the default branch")
	}
	var off []string
	m.mu.Lock()
	busy := m.branchBusyLocked(b.name)
	for _, s := range m.sessions {
		if !s.removed && s.folder.place != nil && s.folder.place.Branch == b.name {
			off = append(off, s.folder.place.Worktree)
		}
	}
	m.mu.Unlock()
	if busy {
		return hold(keptBusy)
	}
	dir := repo.top
	if b.worktree != "" {
		info, err := os.Lstat(b.worktree)
		switch {
		case err == nil && info.IsDir() && w.path != "":
			dir = w.path
		case err == nil:
			return hold("it is checked out in a folder that UAM does not remove")
		case !errors.Is(err, fs.ErrNotExist) || !isDir(filepath.Dir(b.worktree)):
			return hold("its worktree cannot be reached now")
		}
	} else if i := slices.IndexFunc(off, func(p string) bool { _, err := os.Lstat(p); return p != "" && !errors.Is(err, fs.ErrNotExist) }); i >= 0 {
		w.path = off[i]
		return hold("its worktree is on another branch")
	}
	switch {
	case branchesInSteps(repo.common)[b.name]:
		return hold("a rebase or a bisect in a worktree goes back to it")
	case !b.made:
		w.proof.kept = keptUnknown
		return w
	}
	m.mu.Lock()
	prepared := m.preparedAtLocked(w.path, nil)
	m.mu.Unlock()
	w.proof = branchProof(ctx, dir, w.path != "", prepared, b.name, def, m.hostSaid(repo.common, b.name))
	return w
}

// removeMergedWork removes b from repo, and first the worktree that has it
// checked out, when both can go (mergedWork). It returns why they stay, "" when
// they went or a removal that failed said so itself.
func (m *Manager) removeMergedWork(repo *gitRepo, b uamBranch, def string, folders map[string]string) string {
	m.mu.Lock()
	busy := m.branchBusyLocked(b.name)
	m.mu.Unlock()
	if path := folders[resolvedPath(b.worktree)]; path != "" && b.made && !busy {
		m.measureOnce(path)
	}
	// Recreating a worktree from its branch waits for this.
	m.worktrees.ops.Lock()
	defer m.worktrees.ops.Unlock()
	work := m.mergedWork(m.ctx, repo, b, def, folders)
	switch {
	case work.proof.tip == "":
		return work.proof.kept
	case m.branchNeeded(b.name):
		return keptBusy
	}
	var removed RemovedWorktree
	switch {
	case work.path != "":
		var ok bool
		if removed, ok = m.takeWorktree(work.path, b.name, nil); !ok {
			return ""
		}
	case b.worktree != "":
		if _, err := runGitWrite(m.ctx, repo.top, nil, "worktree", "remove", b.worktree); err != nil {
			log.Info("worktree deleted by hand kept on git's list", "path", b.worktree, "error", err)
			return ""
		}
	}
	removed.BranchRemoved = m.takeMergedBranch(repo, b.name, work.proof)
	if work.path != "" {
		m.logThread(removed.TaskID, "worktree removed", "path", work.path, "reason", "its work is merged")
		m.logRemoved(removed)
	}
	return ""
}

// takeMergedBranch deletes branch, which uam made, at the commit proven merged
// by proof, and says so on the Threads that had it; its copy on origin is to go
// too. It reports whether it did: one that is needed (branchNeeded) or that got
// a commit since then stays. The caller holds worktrees.ops.
func (m *Manager) takeMergedBranch(repo *gitRepo, branch string, proof mergeProof) bool {
	if m.branchNeeded(branch) {
		return false
	}
	if err := m.deleteMadeBranch(m.ctx, repo, branch, proof.tip); err != nil {
		log.Info("merged branch kept", "branch", branch, "error", err)
		return false
	}
	log.Info("merged branch removed", "branch", branch, "commit", proof.tip)
	m.count("merged_removed")
	var deferred string
	if m.remoteBranchesGo() {
		m.leaveRemote(repo, branch, proof.head)
	} else if refExists(m.ctx, repo, "refs/remotes/origin/"+branch) {
		deferred = proof.head
	}
	m.markBranchRemoved(repo.common, branch, proof.into, deferred)
	return true
}

// takeWorktree removes the worktree at path, on branch, and returns its record
// for the log of removals: of the Thread in it, whose place is own when it is
// deleted already. ok is false when it stays: a Thread or a command uses it, a
// Project has its folder there, or git would lose files with it. The caller
// holds worktrees.ops.
func (m *Manager) takeWorktree(path, branch string, own *store.WebPlace) (removed RemovedWorktree, ok bool) {
	removed = RemovedWorktree{Path: path, Branch: branch}
	base := 0
	if own != nil {
		base = own.PortBase
	}
	real := resolvedPath(path)
	m.mu.Lock()
	inUse := m.worktreeInUseLocked(path, real)
	prepared := m.preparedAtLocked(path, own)
	size := m.worktrees.sizes[path]
	if users := m.worktreeThreadsLocked()[path]; len(users) > 0 {
		s := users[0]
		removed.ProjectID, removed.TaskID, removed.Thread = s.projectID, s.id, clipRunes(displaytext.Sanitize(firstNonEmpty(s.name, s.title)), maxNameRunes)
	}
	m.mu.Unlock()
	if inUse || slices.ContainsFunc(m.homeDirs(), func(dir string) bool { return withinDir(real, dir) }) {
		// Reopened meanwhile, or another Thread runs there.
		m.logThread(removed.TaskID, "worktree kept", "branch", branch, "reason", "a thread, a command or a project uses it")
		return removed, false
	}
	end, err := m.beginWrite(path)
	if err == nil {
		defer end()
		err = removeWorktree(m.ctx, path, branch, false, prepared)
	}
	if err != nil {
		m.logThread(removed.TaskID, "worktree kept", "path", path, "error", err)
		return removed, false
	}
	m.mu.Lock()
	m.forgetWorktreeLocked(path, base)
	m.mu.Unlock()
	removed.SizeBytes, removed.At = size.bytes, m.now()
	return removed, true
}
