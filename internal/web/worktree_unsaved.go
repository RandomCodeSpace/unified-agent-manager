package web

import (
	"context"
	"errors"
	"io/fs"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// worktreePending reads the branch of the worktree at dir, its files a
// removal would lose (changed, untracked, and ignored ones to keep, which
// those in prepared are not) and its commits on no remote.
func worktreePending(ctx context.Context, dir string, prepared map[store.WebPreparedFile]bool) (branch string, uncommitted *feature.Uncommitted, unpushed int) {
	repo, _, err := openRepo(ctx, dir)
	if err != nil || repo == nil {
		return "", uncommittedList(nil), 0
	}
	branch, _ = readBranch(ctx, dir)
	files, _, _ := repo.status(ctx) // none when it fails
	more := 0
	if n, ignored, err := ignoredToKeep(ctx, repo.git, repo.top, prepared); err == nil {
		for _, path := range ignored {
			files = append(files, statusEntry{path: path, status: "ignored"})
		}
		more = n - len(ignored)
	}
	uncommitted = uncommittedList(files)
	uncommitted.Total += more
	// Without a remote there is nowhere to push (readGitPending).
	if remotes, code, _, err := runGit(ctx, repo.git, repo.top, 64<<10, "remote"); err != nil || code != 0 || len(strings.Fields(string(remotes))) == 0 {
		return branch, uncommitted, 0
	}
	if out, code, _, err := runGit(ctx, repo.git, repo.top, 64, "rev-list", "--count", "HEAD", "--not", "--remotes"); err == nil && code == 0 {
		unpushed, _ = strconv.Atoi(strings.TrimSpace(string(out)))
	}
	return branch, uncommitted, unpushed
}

// worktreeHeld reports what keeps the folder at path, the worktree of a
// Thread on branch ("" for none), from being removed whatever the owner
// confirms: git no longer reads it as a worktree (its repository moved or
// was deleted), git has it locked, or its commits would go with it
// (commitsAtRisk).
func worktreeHeld(ctx context.Context, path, branch string) bool {
	repo, _, err := openRepo(ctx, path)
	if err != nil {
		return false // git could not tell: Remove says why if it fails
	}
	// A folder inside a repository that is no worktree of its own reads as that repository.
	if repo == nil || realPath(repo.top) != realPath(path) {
		return true
	}
	lock, code, _, err := runGit(ctx, repo.git, path, 4096, "rev-parse", "--path-format=absolute", "--git-path", "locked")
	if err == nil && code == 0 {
		if _, err := os.Lstat(strings.TrimSpace(string(lock))); err == nil {
			return true
		}
	}
	return commitsAtRisk(ctx, path, branch) != nil
}

// regenerable names the folders whose ignored content an install, a build or
// a test run makes again. An ignored file anywhere else may be the only copy.
var regenerable = map[string]bool{
	"node_modules": true, "dist": true, "build": true, "bin": true, "target": true,
	".venv": true, "venv": true, "__pycache__": true,
	".cache": true, ".pytest_cache": true, ".mypy_cache": true, ".ruff_cache": true, ".tox": true,
	".gradle": true, ".next": true, ".turbo": true,
	"coverage": true, "test-results": true, "playwright-report": true, ".DS_Store": true,
}

// specKitPointer is the ignored file with the feature a checkout is at. Spec
// Kit writes it again with each feature, and no commit can have it.
const specKitPointer = "/.specify/feature.json"

// ignoredToKeep lists the ignored paths in the worktree at dir that are
// outside regenerable folders and hold more than prepared files, as the
// preparation of the worktree left them (preparedSet): git removes a worktree
// holding them without a word. n is how many there are: an ignored folder
// counts once, and a list too long to read as one more.
func ignoredToKeep(ctx context.Context, git, dir string, prepared map[store.WebPreparedFile]bool) (n int, paths []string, err error) {
	paths, cut, err := ignoredPaths(ctx, git, dir)
	if err != nil {
		return 0, nil, err
	}
	more := 0
	if cut {
		more = 1
	}
	if len(paths) == 0 || len(prepared) == 0 {
		return len(paths) + more, paths, nil
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return len(paths) + more, paths, nil // what cannot be read is kept
	}
	defer func() { _ = root.Close() }()
	paths = slices.DeleteFunc(paths, func(path string) bool {
		return eachFile(root, path, func(name string) bool {
			hash, _ := fileHash(root, name)
			return prepared[store.WebPreparedFile{Path: name, Hash: hash}]
		})
	})
	return len(paths) + more, paths, nil
}

// ignoredPaths lists the ignored paths in the worktree at dir outside
// regenerable folders and specKitPointer, a folder ending with a slash; cut is set when the list
// was too long to read.
func ignoredPaths(ctx context.Context, git, dir string) (paths []string, cut bool, err error) {
	out, code, stderr, err := runGit(ctx, git, dir, maxStatusBytes+1, "status", "--porcelain=v1", "-z", "--ignored=matching")
	if err != nil {
		return nil, false, err
	}
	if code != 0 {
		return nil, false, newError(http.StatusBadGateway, "git status failed: %s", gitMessage(stderr))
	}
	for field := range strings.SplitSeq(string(out), "\x00") {
		if path, ok := strings.CutPrefix(field, "!! "); ok && !strings.HasSuffix("/"+path, specKitPointer) && !slices.ContainsFunc(strings.Split(strings.TrimSuffix(path, "/"), "/"), func(part string) bool { return regenerable[part] }) {
			paths = append(paths, path)
		}
	}
	return paths, len(out) > maxStatusBytes, nil
}

// offBranch refuses removing or putting away the worktree at path, made for
// a Thread on branch, while its HEAD is not on that branch: commits made on
// a detached HEAD are on no branch and go with the worktree, and reopening
// would bring back the branch without the work made on another. Check
// its history too after a switch back. A git failure refuses too.
func offBranch(ctx context.Context, path, branch string) error {
	if path == "" || branch == "" {
		return nil
	}
	if _, err := os.Lstat(path); errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	git, err := lookGit()
	if err != nil {
		return err
	}
	out, code, stderr, err := runGit(ctx, git, path, 4096, "symbolic-ref", "--quiet", "HEAD")
	if err != nil {
		return err
	}
	head := strings.TrimSpace(string(out))
	switch {
	case code == 0 && head == "refs/heads/"+branch:
		return worktreeHistory(ctx, git, path, branch)
	case code == 0:
		return newError(http.StatusConflict, "This thread's worktree is on %s, not on its branch %s. Switch it back to %s first.", clipRunes(displaytext.Sanitize(strings.TrimPrefix(head, "refs/heads/")), maxNameRunes), branch, branch)
	case code == 1: // --quiet: HEAD is not a symbolic ref
		return newError(http.StatusConflict, "This thread's worktree is on a detached HEAD, not on its branch %s. Put any new commits on a branch before you switch back to %s.", branch, branch)
	}
	return newError(http.StatusConflict, "git could not tell which branch this thread's worktree is on: %s", gitMessage(stderr))
}

// worktreeHistory checks what goes with the worktree's HEAD reflog after
// a switch back to the branch. The branch's own reflog stays with it and
// is checked separately before the branch goes.
func worktreeHistory(ctx context.Context, git, path, branch string) error {
	read := gitAnswer(ctx, &gitRepo{git: git, top: path})
	unread := newError(http.StatusConflict, "Git could not check this worktree's history. Check its reflog first.")
	log, code := read("reflog", "show", "--format=%H %gs", "HEAD")
	if code != 0 {
		return unread
	}
	held, replaced := reflogCommits(log, true)
	if len(held) == 0 {
		return nil
	}
	if branch != "" {
		moves, code := branchMoves(read, branch)
		if code != 0 {
			return unread
		}
		kept, _ := reflogCommits(moves, false)
		replaced = append(replaced, kept...)
	}
	args := append([]string{"rev-list", "--max-count=1"}, held...)
	args = append(args, "--not", "--branches", "--remotes", "--tags")
	commit, code := read(append(args, replaced...)...)
	if code != 0 {
		return unread
	}
	// The work of a branch that was squashed or rebased into this one, and
	// deleted then, is still here.
	if commit != "" && !nothingLost(read, "", held, []string{"HEAD"}, replaced) {
		return newError(http.StatusConflict, "Commit %s is on no branch. Put it on a branch before you remove this worktree.", commit)
	}
	return nil
}

// commitsAtRisk refuses removing the worktree at path while that would lose
// commits: a Thread's, on branch, that is not on it (offBranch), and one of no
// Thread, branch "", whose detached HEAD is on no branch or tag.
func commitsAtRisk(ctx context.Context, path, branch string) error {
	if branch != "" {
		return offBranch(ctx, path, branch)
	}
	git, err := lookGit()
	if err != nil {
		return err
	}
	out, code, stderr, err := runGit(ctx, git, path, 4096, "symbolic-ref", "--quiet", "HEAD")
	if err != nil {
		return err
	}
	if code == 0 {
		return worktreeHistory(ctx, git, path, strings.TrimPrefix(strings.TrimSpace(string(out)), "refs/heads/"))
	}
	var refs []byte
	if code == 1 { // --quiet: HEAD is not a symbolic ref
		if refs, code, stderr, err = runGit(ctx, git, path, 4096, "for-each-ref", "--count=1", "--contains", "HEAD", "refs/heads", "refs/remotes", "refs/tags"); err != nil {
			return err
		}
	}
	switch {
	case code != 0:
		return newError(http.StatusConflict, "git could not tell whether this worktree has commits on no branch: %s", gitMessage(stderr))
	case len(refs) == 0:
		return newError(http.StatusConflict, "This worktree is on a detached HEAD with commits that are on no branch and would be lost with it. Put them on a branch first.")
	}
	return worktreeHistory(ctx, git, path, "")
}
