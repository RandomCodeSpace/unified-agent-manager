package web

import (
	"cmp"
	"context"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// defaultWorktreesDir is ~/.uam/worktrees, or worktreeRoot when set.
func (m *Manager) defaultWorktreesDir() (string, error) {
	if m.worktreeRoot != "" {
		return m.worktreeRoot, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", newError(http.StatusConflict, "the server has no home directory for worktrees")
	}
	return filepath.Join(home, ".uam", "worktrees"), nil
}

// worktreeRoots are the folders earlier versions put Thread worktrees in:
// ~/.uam/worktrees and the ones a setting named. New worktrees go where the
// Copilot CLI puts its own (worktreePath).
func (m *Manager) worktreeRoots() []string {
	var roots []string
	if dir, err := m.defaultWorktreesDir(); err == nil {
		roots = append(roots, dir)
	}
	m.mu.Lock()
	roots = append(roots, m.oldWorktreeRoots...)
	m.mu.Unlock()
	slices.Sort(roots)
	return slices.Compact(roots)
}

// inGitRepo reports whether dir, or its nearest existing parent, is in a
// git repository.
func inGitRepo(ctx context.Context, dir string) bool {
	git, err := lookGit()
	if err != nil {
		return false
	}
	for {
		if _, err := os.Stat(dir); err == nil { // #nosec G703 -- read-only probe of a folder the owner named.
			break
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return false
		}
		dir = parent
	}
	_, code, _, err := runGit(ctx, git, dir, 4096, "rev-parse", "--git-dir")
	return err == nil && code == 0
}

// makeWorktreesFolder makes dir, the worktrees folder inside a repository,
// and has the repository ignore it. The repository's content or an agent
// can put anything at that name, so only a real folder is used: a link
// there would place the worktree, and what uam later removes, wherever it
// points.
func makeWorktreesFolder(dir string) error {
	if err := os.Mkdir(dir, 0o700); err != nil && !errors.Is(err, fs.ErrExist) {
		return newError(http.StatusConflict, "could not make the worktrees folder: %s", shortError(err))
	}
	if info, err := os.Lstat(dir); err != nil || !info.IsDir() {
		return newError(http.StatusConflict, "%s is not a folder, so no worktree goes there. Remove it, or set worktreePathTemplate in Copilot's settings", dir)
	}
	ignoreWorktreesFolder(dir)
	return nil
}

// ignoreWorktreesFolder keeps the repository's own git from listing dir, the
// worktrees folder inside it, as untracked: a .gitignore of its own that
// ignores everything in it, written once and never over the owner's. The
// exclusive create follows no link left at that name.
func ignoreWorktreesFolder(dir string) {
	f, err := os.OpenFile(filepath.Join(dir, ".gitignore"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600) // #nosec G304 -- the worktrees folder uam just made
	if err != nil {
		if !errors.Is(err, fs.ErrExist) {
			log.Warn("worktrees folder not ignored", "error", err)
		}
		return
	}
	_, err = f.WriteString("*\n")
	if cerr := f.Close(); err != nil || cerr != nil {
		log.Warn("worktrees folder not ignored", "error", cmp.Or(err, cerr))
	}
}

// worktreePath is where the worktree of branch goes, as the Copilot CLI
// places its own: by the owner's worktreePathTemplate ({repoPath},
// {repo}, {branch}, {branchSlug}, leading ~), else
// <repository>/.worktrees/<branchSlug> inside the repository. For a branch
// uam made (made), branchSlug is worktreeFolderPrefix and the branch without
// legacyBranchPrefix, whatever the branch prefix, so uam/x keeps uam-x and
// worktreeDirs finds every one.
func worktreePath(template, top, branch string, made bool) (string, error) {
	branchSlug := strings.ReplaceAll(branch, "/", "-")
	if made {
		branchSlug = worktreeFolderPrefix + strings.ReplaceAll(strings.TrimPrefix(branch, legacyBranchPrefix), "/", "-")
	}
	if template == "" {
		return filepath.Join(top, feature.WorktreesFolder, branchSlug), nil
	}
	path := template
	if rest, ok := strings.CutPrefix(path, "~"); ok && (rest == "" || rest[0] == '/') {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", newError(http.StatusConflict, "the server has no home directory for worktrees")
		}
		path = home + rest
	}
	path = strings.NewReplacer("{repoPath}", top, "{repo}", filepath.Base(top), "{branchSlug}", branchSlug, "{branch}", branch).Replace(path)
	if !filepath.IsAbs(path) {
		return "", newError(http.StatusConflict, "the Copilot setting worktreePathTemplate %q is not an absolute path or ~/…", clipRunes(displaytext.Sanitize(template), maxDetailRunes))
	}
	return filepath.Clean(path), nil
}
