package web

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"slices"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// errNoWorktree marks an open that failed because the Thread's worktree
// could not be brought back.
var errNoWorktree = errors.New("could not restore this thread's worktree")

// restoreWorktree recreates the worktree of a Thread that goes on from its
// branch when it was removed, before its conversation opens there, or says
// why it could not (errNoWorktree). The caller holds s.op, and keeps the
// worktree of a Thread that is not active yet (holdWorktreeLocked).
func (m *Manager) restoreWorktree(ctx context.Context, s *webSession) error {
	m.mu.Lock()
	var path, branch, dir string
	existing := false
	place, project, workdir := s.folder.clonedPlace(), s.projectID, s.workdir
	if place != nil && place.Worktree != "" {
		path, branch, existing = place.Worktree, place.Branch, place.Existing
		if p := m.projects[project]; p != nil {
			dir = p.Dir
		}
	}
	m.mu.Unlock()
	if path == "" || dir == "" {
		return nil
	}
	// A sweep already removing the branch records that fact under ops.
	m.worktrees.ops.Lock()
	defer m.worktrees.ops.Unlock()
	m.mu.Lock()
	removed, into := false, ""
	if s.folder.place != nil {
		removed, into = s.folder.place.BranchRemoved, s.folder.place.MergedInto
	}
	m.mu.Unlock()
	made, err := m.recreateWorktree(ctx, dir, path, workdir, branch, existing, removed, into)
	if err != nil {
		log.Warn("web thread worktree not recreated", "thread", s.id, "path", path, "error", err)
		return fmt.Errorf("%w: %w", errNoWorktree, err)
	}
	if made {
		m.logThread(s.id, "worktree made again", "path", path, "branch", branch)
		// A new checkout: what the first one was given went with it.
		m.prepareWorktree(ctx, Project{ID: project, Dir: dir}, workdir, place)
		m.mu.Lock()
		s.folder.place.CopyNote = place.CopyNote
		m.persistLocked(s)
		m.mu.Unlock()
	}
	if removed {
		// The branch exists again; a later loss is no longer uam's doing.
		m.mu.Lock()
		if s.folder.place != nil && s.folder.place.BranchRemoved {
			before := m.summaryLocked(s)
			s.folder.place.BranchRemoved, s.folder.place.MergedInto = false, ""
			s.folder.place.DeferredHead = ""
			m.changedLocked(s, before)
		}
		m.mu.Unlock()
	}
	return nil
}

// uamRemovedBranch says whether the newest logged removal of the worktree at
// path took branch with it (removeMergedBranch).
// shortcut: the log keeps maxRemovedLog removals, so a branch removed before
// those reads as not removed by uam; record it on the Thread if that bites.
func (m *Manager) uamRemovedBranch(path, branch string) bool {
	for _, r := range m.removedLog() {
		if r.Path == path && r.Branch == branch {
			return r.BranchRemoved
		}
	}
	return false
}

// worktreeBase is the ref the removed worktree at path is made again from:
// its branch. A branch uam removed once its work was merged (uamRemovedBranch)
// is made again from the branch that holds that work (mergedStart). One gone any
// other way is not, nor an existing branch the owner chose: a new branch would
// stand in for work that may not be merged.
func (m *Manager) worktreeBase(ctx context.Context, repo *gitRepo, path, branch string, existing, removed bool, into string) (string, error) {
	base := "refs/heads/" + branch
	switch {
	case refExists(ctx, repo, base):
		return base, nil
	case existing:
		return "", newError(http.StatusConflict, "the branch %s is gone, so its worktree cannot be recreated", clipRunes(displaytext.Sanitize(branch), maxDetailRunes))
	case !removed && !m.uamRemovedBranch(path, branch):
		return "", newError(http.StatusConflict, "branch %s is gone, and uam has no record of removing it. Create it again (git branch %s <commit>) to use this thread.", branch, branch)
	}
	if start := mergedStart(ctx, repo, into); start != "" {
		return start, nil
	}
	return base, nil // git says what is missing
}

// recreateWorktree adds the worktree at path back on branch, in the
// repository holding dir, when it was removed, and says whether it did. A
// branch that is gone is made again when worktreeBase has what it held. The
// caller holds worktrees.ops.
func (m *Manager) recreateWorktree(ctx context.Context, dir, path, workdir, branch string, existing, removed bool, into string) (made bool, err error) {
	missing := newError(http.StatusConflict, "Check that the project folder is inside the worktree before you open it again.")
	if info, err := lstatInParent(path); !errors.Is(err, fs.ErrNotExist) {
		if err != nil || !info.IsDir() || !worktreeDirectory(path, workdir) {
			return false, missing
		}
		return false, nil
	}
	repo, reason, err := openRepo(ctx, dir)
	if err != nil {
		return false, err
	}
	if repo == nil {
		return false, newError(http.StatusConflict, "%s", reason)
	}
	// A folder deleted by hand is still registered until pruned.
	_, _ = runGitWrite(ctx, repo.top, nil, "worktree", "prune")
	base, err := m.worktreeBase(ctx, repo, path, branch, existing, removed, into)
	if err != nil {
		return false, err
	}
	args := []string{"worktree", "add", path, branch}
	branched := base != "refs/heads/"+branch
	if branched {
		args = []string{"worktree", "add", "--no-track", "-b", branch, path, base}
	}
	if _, err := runGitWrite(ctx, repo.top, nil, args...); err != nil {
		return false, gitFailed("Could not recreate the worktree", err)
	}
	if branched {
		m.recordBranch(repo.common, branch)
	}
	if !worktreeDirectory(path, workdir) {
		return false, missing
	}
	return true, nil
}

// mergedStart is where a branch uam removed as merged starts again: origin's
// copy of the branch it was merged into, else of the default branch; "" when
// neither is known.
func mergedStart(ctx context.Context, repo *gitRepo, into string) string {
	for _, branch := range []string{into, readDefaultBranch(ctx, repo.top)} {
		if start := "refs/remotes/origin/" + branch; branch != "" && refExists(ctx, repo, start+"^{commit}") {
			return start
		}
	}
	return ""
}

// keepWorktree recreates the worktree of place, in the repository of project,
// when it was removed, and keeps it from removal on settling until release
// runs, as a Thread is made there to work in workdir. It refuses one whose
// setup command runs.
func (m *Manager) keepWorktree(ctx context.Context, project Project, workdir string, place *store.WebPlace) (release func(), err error) {
	path := place.Worktree
	m.mu.Lock()
	if slices.ContainsFunc(m.worktreeThreadsLocked()[path], func(s *webSession) bool { return s.folder.setup != nil }) {
		m.mu.Unlock()
		return nil, errSettingUp
	}
	release = m.holdWorktreeLocked(path)
	m.mu.Unlock()
	m.worktrees.ops.Lock()
	defer m.worktrees.ops.Unlock()
	made, err := m.recreateWorktree(ctx, project.Dir, path, workdir, place.Branch, place.Existing, place.BranchRemoved, place.MergedInto)
	if err != nil {
		release()
		return nil, err
	}
	if made {
		log.Info("worktree made again", "project", project.ID, "path", path, "branch", place.Branch)
		m.prepareWorktree(ctx, project, workdir, place)
	}
	return release, nil
}
