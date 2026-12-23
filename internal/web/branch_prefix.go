package web

import (
	"context"
	"net/http"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

const (
	// legacyBranchPrefix started every branch uam made before the prefix
	// became a setting. uam owned that namespace, so such a branch counts as
	// one uam made (madeBranch) whatever the setting is now.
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
// (recordBranch), or the name has legacyBranchPrefix. Every path that acts
// on branches as uam's own asks this, never the prefix setting, so a branch
// of the owner's that shares the prefix is never taken for uam's. repo ""
// accepts a record in any repository, for a stored place read without its
// repository.
func (m *Manager) madeBranch(repo, branch string) bool {
	if strings.HasPrefix(branch, legacyBranchPrefix) {
		return true
	}
	m.madeMu.Lock()
	defer m.madeMu.Unlock()
	if repo != "" {
		_, found := slices.BinarySearch(m.made[repo], branch)
		return found
	}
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
	if repo == "" || !store.ValidMadeBranch(branch) || strings.HasPrefix(branch, legacyBranchPrefix) {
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

// deleteMadeBranch deletes branch, one uam made, in the repository holding
// dir, and drops its record.
func (m *Manager) deleteMadeBranch(ctx context.Context, dir, branch string) error {
	if _, err := runGitWrite(ctx, dir, nil, "branch", "-D", branch); err != nil {
		return err
	}
	if repo := repoOf(ctx, dir); repo != "" {
		m.forgetBranch(repo, branch)
	}
	return nil
}
