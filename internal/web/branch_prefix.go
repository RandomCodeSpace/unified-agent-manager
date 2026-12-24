package web

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

const (
	// legacyBranchPrefix started every branch uam made before the prefix
	// became a setting, and those have no record. The uam of a colleague makes
	// such names too, so the name alone says nothing (madeBranch).
	legacyBranchPrefix = "uam/"
	// worktreeFolderPrefix starts the folder of every worktree uam makes on a
	// branch of its own, whatever the branch prefix (worktreeFolder).
	worktreeFolderPrefix = "uam-"
	// worktreesFolder is the folder inside a repository that holds the
	// worktrees uam makes of it. It is not part of the folder it is in
	// (inDir, withinOwnDir): a Thread there does not work in its worktrees.
	worktreesFolder = ".worktrees"
	// maxBranchPrefixBytes caps the branch prefix setting.
	maxBranchPrefixBytes = 40
	// branchPrefixChars are the characters a branch prefix segment may hold.
	branchPrefixChars = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-"
)

// cleanBranchPrefix checks a branch prefix setting and returns it trimmed.
// It is "" (no prefix) or segments joined by "/", each of ASCII letters,
// digits, ".", "_" and "-", not starting with "." or "-" and not ending in
// ".lock", with no "..". It ends in "/" or "-"; one ending in a segment
// character gets a "/". So the prefix and any slug (slug) make a valid git
// branch name.
func cleanBranchPrefix(raw string) (string, error) {
	prefix := strings.TrimSpace(raw)
	if prefix == "" {
		return "", nil
	}
	if !strings.HasSuffix(prefix, "/") && !strings.HasSuffix(prefix, "-") {
		prefix += "/"
	}
	bad := newError(http.StatusBadRequest, "branch_prefix must be at most %d characters of letters, digits, '.', '_', '-' and '/', with no segment starting with '.' or '-' or ending in .lock, and no ..", maxBranchPrefixBytes)
	if len(prefix) > maxBranchPrefixBytes || strings.Contains(prefix, "..") {
		return "", bad
	}
	segments := strings.Split(prefix, "/")
	for i, seg := range segments {
		last := i == len(segments)-1
		if last && seg == "" {
			break // the prefix ends in "/"
		}
		if seg == "" || seg[0] == '.' || seg[0] == '-' || !last && strings.HasSuffix(seg, ".lock") ||
			strings.Trim(seg, branchPrefixChars) != "" {
			return "", bad
		}
	}
	return prefix, nil
}

// loadedBranchPrefix is a stored prefix, or fallback when it is invalid.
func loadedBranchPrefix(stored, fallback string) string {
	prefix, err := cleanBranchPrefix(stored)
	if err != nil {
		log.Warn("ignoring invalid stored branch prefix")
		return fallback
	}
	return prefix
}

// storedBranchPrefix is the stored form of a clean prefix: nil for the
// default, so only another prefix writes anything.
func storedBranchPrefix(prefix string) *string {
	if prefix == store.DefaultBranchPrefix {
		return nil
	}
	return &prefix
}

// branchPrefix is the global prefix of new Thread branches.
func (s Settings) branchPrefix() string {
	if s.BranchPrefix == nil {
		return store.DefaultBranchPrefix
	}
	return *s.BranchPrefix
}

// branchPrefix starts the names of the branches uam makes for the Threads
// of the Project id: its own prefix, else the global one.
func (m *Manager) branchPrefix(id string) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	if p := m.projects[id]; p != nil && p.BranchPrefix != "" {
		return p.BranchPrefix
	}
	return m.settings.branchPrefix()
}

// madeBranch reports whether uam made branch in the repository whose common
// git directory is repo: it recorded the branch when it made it
// (recordBranch), or it is one from before the record (legacyBranchPrefix) that
// a Thread of this repository has as its own, which is then recorded. Every
// path that acts on branches as uam's own asks this, never the name or the
// prefix setting, so a branch of the owner's or of a colleague's that shares
// the prefix is never taken for uam's.
func (m *Manager) madeBranch(repo, branch string) bool {
	m.madeMu.Lock()
	_, found := slices.BinarySearch(m.made[repo], branch)
	m.madeMu.Unlock()
	if found || repo == "" || !strings.HasPrefix(branch, legacyBranchPrefix) {
		return found
	}
	dirs := map[string]bool{}
	m.mu.Lock()
	for _, s := range m.sessions {
		if p := m.projects[s.projectID]; p != nil && !s.removed && ownBranch(s.folder.place) == branch {
			dirs[p.Dir] = true
		}
	}
	m.mu.Unlock()
	for dir := range dirs {
		if repoOf(m.ctx, dir) == repo {
			m.recordBranch(repo, branch)
			return true
		}
	}
	return false
}

// ownBranch is the branch uam made for the Thread at place, while uam did not
// delete it; "" for none.
func ownBranch(place *store.WebPlace) string {
	if place == nil || place.Existing || place.BranchRemoved {
		return ""
	}
	return place.Branch
}

// recordedAnywhere reports whether uam recorded branch in any repository, for
// a stored place read without its repository.
func (m *Manager) recordedAnywhere(branch string) bool {
	m.madeMu.Lock()
	defer m.madeMu.Unlock()
	for _, names := range m.made {
		if _, found := slices.BinarySearch(names, branch); found {
			return true
		}
	}
	return false
}

// madeBranches are the branches recorded for the repository repo.
func (m *Manager) madeBranches(repo string) []string {
	m.madeMu.Lock()
	defer m.madeMu.Unlock()
	return slices.Clone(m.made[repo])
}

// recordBranch records that uam made branch in the repository repo (a common
// git directory), in memory and in the store. A record that could not be
// stored lasts until restart; the branch then counts as the owner's, which
// only keeps it.
func (m *Manager) recordBranch(repo, branch string) {
	if repo == "" || !store.ValidMadeBranch(branch) {
		return
	}
	m.madeMu.Lock()
	if m.made == nil {
		m.made = map[string][]string{}
	}
	if i, found := slices.BinarySearch(m.made[repo], branch); !found {
		m.made[repo] = slices.Insert(m.made[repo], i, branch)
	}
	m.madeMu.Unlock()
	if err := m.saveMade(); err != nil {
		log.Warn("web thread branch not recorded", "branch", branch, "error", err)
	}
}

// saveMade writes m.made and m.remotes whole, and so what an earlier save could
// not write.
func (m *Manager) saveMade() error {
	err := m.store.Update(func(cfg *store.Config) error {
		m.madeMu.Lock()
		defer m.madeMu.Unlock()
		cfg.WebBranches = nil
		for repo, names := range m.made {
			if cfg.WebBranches == nil {
				cfg.WebBranches = map[string][]string{}
			}
			cfg.WebBranches[repo] = slices.Clone(names)
		}
		cfg.WebRemoteBranches = slices.Clone(m.remotes)
		return nil
	})
	m.madeMu.Lock()
	m.madeUnsaved = err != nil
	m.madeMu.Unlock()
	return err
}

// forgetBranch drops the records of branches of the repository repo, as uam
// deleted them or they are gone.
func (m *Manager) forgetBranch(repo string, branches ...string) {
	m.madeMu.Lock()
	names := m.made[repo]
	kept := slices.DeleteFunc(slices.Clone(names), func(n string) bool { return slices.Contains(branches, n) })
	changed := len(kept) != len(names) || m.madeUnsaved
	if len(kept) > 0 {
		m.made[repo] = kept
	} else {
		delete(m.made, repo)
	}
	m.madeMu.Unlock()
	if !changed {
		return
	}
	if err := m.saveMade(); err != nil {
		log.Warn("web thread branch record not dropped", "error", err)
	}
}

// repoOf is the common git directory of the repository holding dir, "" when
// git cannot tell.
func repoOf(ctx context.Context, dir string) string {
	repo, _, err := openRepo(ctx, dir)
	if err != nil || repo == nil {
		return ""
	}
	return repo.common
}

// deleteMadeBranch deletes branch, one uam made, in repo while it is at tip,
// and drops its record.
func (m *Manager) deleteMadeBranch(ctx context.Context, repo *gitRepo, branch, tip string) error {
	if err := deleteBranch(ctx, repo, branch, tip); err != nil {
		return err
	}
	m.forgetBranch(repo.common, branch)
	return nil
}

// branchTip is the commit of the local branch, "" when git cannot tell.
func branchTip(ctx context.Context, repo *gitRepo, branch string) string {
	tip, _ := gitAnswer(ctx, repo)("rev-parse", "--verify", "--quiet", "refs/heads/"+branch+"^{commit}")
	return tip
}

// deleteBranch deletes the local branch while it is at tip, the commit that
// was checked: git compares it as it deletes, so a commit made meanwhile keeps
// the branch. One that a worktree has checked out, or that a rebase or a
// bisect goes back to, stays.
func deleteBranch(ctx context.Context, repo *gitRepo, branch, tip string) error {
	ref := "refs/heads/" + branch
	where, code := gitAnswer(ctx, repo)("for-each-ref", "--format=%(worktreepath)", ref)
	if code != 0 || where != "" || tip == "" || branchesInSteps(repo.common)[branch] {
		return fmt.Errorf("%s is in use, or could not be read", branch)
	}
	if _, err := runGitWrite(ctx, repo.top, nil, "update-ref", "-d", ref, tip); err != nil {
		return err
	}
	// The branch's settings, as git branch -D removes them; it can have none.
	_, _ = runGitWrite(ctx, repo.top, nil, "config", "--local", "--remove-section", "branch."+branch)
	return nil
}

// branchesInSteps are the branches of the repository whose common git
// directory is common that a rebase or a bisect in one of its worktrees goes
// back to, or that a rebase moves with it. HEAD is on none of them meanwhile,
// so git names no worktree for them.
func branchesInSteps(common string) map[string]bool {
	in := map[string]bool{}
	dirs := []string{common}
	trees, _ := os.ReadDir(filepath.Join(common, "worktrees"))
	for _, t := range trees {
		dirs = append(dirs, filepath.Join(common, "worktrees", t.Name()))
	}
	for _, dir := range dirs {
		for _, name := range []string{"rebase-merge/head-name", "rebase-apply/head-name", "rebase-merge/update-refs", "BISECT_START"} {
			raw, _ := os.ReadFile(filepath.Join(dir, name)) // #nosec G304 -- git's own state files.
			for line := range strings.Lines(string(raw)) {
				in[strings.TrimPrefix(strings.TrimSpace(line), "refs/heads/")] = true
			}
		}
	}
	return in
}
