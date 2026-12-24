package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// branchWorktree makes the worktree of a branch of a Thread that runs in its
// own worktree (source): a new branch at the source worktree's HEAD, with
// its uncommitted tracked changes and its untracked, not ignored files, so
// the branch continues from what the conversation saw. The source is only
// read; one with changes inside submodules or nested repositories is
// refused, as they cannot be carried. A source worktree uam removed, which
// held no changes, starts the branch from the source's branch, or from the
// branch that has its work when that one went with it (mergedStart). It returns
// the branch's folder, its place, the commit it starts at and the function
// that takes them back.
func (m *Manager) branchWorktree(ctx context.Context, project Project, source store.WebPlace, hint string) (string, *store.WebPlace, string, func(), error) {
	none := func() {}
	repo, reason, err := openRepo(ctx, project.Dir)
	if err != nil {
		return "", nil, "", none, err
	}
	if repo == nil {
		return "", nil, "", none, newError(http.StatusConflict, "%s", reason)
	}
	dir, rev := source.Worktree, "HEAD"
	_, statErr := os.Stat(source.Worktree)
	if errors.Is(statErr, fs.ErrNotExist) {
		dir, rev = repo.top, source.Branch
		// A branch removed once its work was merged: another holds it.
		if !refExists(ctx, repo, "refs/heads/"+source.Branch) {
			rev = cmp.Or(mergedStart(ctx, repo, source.MergedInto), rev)
		}
	} else if statErr != nil {
		return "", nil, "", none, newError(http.StatusConflict, "could not read the worktree: %s", shortError(statErr))
	}
	out, code, stderr, err := runGit(ctx, repo.git, dir, 4096, "rev-parse", "--verify", "--end-of-options", rev+"^{commit}")
	if err != nil {
		return "", nil, "", none, err
	}
	if code != 0 {
		return "", nil, "", none, newError(http.StatusConflict, "could not read the worktree's commit: %s", gitMessage(stderr))
	}
	start := strings.TrimSpace(string(out))
	if statErr == nil {
		paths, err := uncarried(ctx, repo.git, source.Worktree)
		if err != nil {
			return "", nil, "", none, newError(http.StatusConflict, "could not read the worktree's changes: %s", shortError(err))
		}
		if len(paths) > 0 {
			return "", nil, "", none, newError(http.StatusConflict, "Branch from here can't carry changes inside submodules or nested repositories: %s", clipRunes(displaytext.Sanitize(strings.Join(paths, ", ")), maxDetailRunes))
		}
	}
	folder, place, undo, err := m.makeNewWorktree(ctx, project, repo, givenName(hint), worktreeSource{start: start})
	if err != nil {
		return "", nil, "", none, err
	}
	place.Base = source.Base
	if statErr == nil {
		if err := copyWorktreeState(ctx, repo.git, source.Worktree, place.Worktree); err != nil {
			undo()
			return "", nil, "", none, newError(http.StatusConflict, "could not copy the worktree's uncommitted files to the branch: %s", shortError(err))
		}
	}
	return folder, place, start, undo, nil
}

// uncarried lists what copyWorktreeState cannot carry from the worktree
// dir: submodules with changes and untracked nested repositories.
func uncarried(ctx context.Context, git, dir string) ([]string, error) {
	raw, code, stderr, err := runGit(ctx, git, dir, maxStatusBytes, "diff", "HEAD", "--raw", "-z", "--no-renames", "--no-ext-diff", "--ignore-submodules=none")
	if err == nil && code != 0 {
		err = fmt.Errorf("git diff: %s", gitMessage(stderr))
	}
	if err != nil {
		return nil, err
	}
	others, code, stderr, err := runGit(ctx, git, dir, maxStatusBytes, "ls-files", "-z", "--others", "--exclude-standard")
	if err == nil && code != 0 {
		err = fmt.Errorf("git ls-files: %s", gitMessage(stderr))
	}
	if err != nil {
		return nil, err
	}
	if len(raw) >= maxStatusBytes || len(others) >= maxStatusBytes {
		return nil, errors.New("too many changed files")
	}
	var paths []string
	// Each change is ":<old mode> <new mode> <old id> <new id> <status>" and its path.
	fields := strings.Split(string(raw), "\x00")
	for i := 0; i+1 < len(fields); i += 2 {
		if modes := strings.Fields(fields[i]); len(modes) > 1 && (modes[0] == ":160000" || modes[1] == "160000") {
			paths = append(paths, fields[i+1])
		}
	}
	// git lists an untracked nested repository as its folder.
	for name := range strings.SplitSeq(string(others), "\x00") {
		if strings.HasSuffix(name, "/") {
			paths = append(paths, name)
		}
	}
	return paths, nil
}

// copyWorktreeState copies the uncommitted tracked changes and the untracked,
// not ignored files of the worktree from into the worktree to, at the same
// commit. from is only read.
func copyWorktreeState(ctx context.Context, git, from, to string) error {
	patch, err := os.CreateTemp("", "uam-branch-*.patch")
	if err != nil {
		return err
	}
	defer func() { _ = os.Remove(patch.Name()) }()
	if err := patch.Close(); err != nil {
		return err
	}
	// Fixed prefixes, no external diff or textconv: a patch git apply takes
	// whatever the repository's diff settings are. uncarried refused
	// submodule changes first.
	_, code, stderr, err := runGit(ctx, git, from, 4096, "diff", "--binary", "--no-ext-diff", "--no-textconv", "--no-color", "--no-relative",
		"--src-prefix=a/", "--dst-prefix=b/", "--ignore-submodules=all", "--output="+patch.Name(), "HEAD")
	if err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("git diff: %s", gitMessage(stderr))
	}
	if info, err := os.Stat(patch.Name()); err != nil {
		return err
	} else if info.Size() > 0 {
		if _, err := runGitWrite(ctx, to, nil, "apply", "--binary", "--whitespace=nowarn", patch.Name()); err != nil {
			return err
		}
	}
	out, code, stderr, err := runGit(ctx, git, from, maxStatusBytes, "ls-files", "-z", "--others", "--exclude-standard")
	if err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("git ls-files: %s", gitMessage(stderr))
	}
	if len(out) >= maxStatusBytes {
		return errors.New("too many untracked files")
	}
	src, err := os.OpenRoot(from)
	if err != nil {
		return err
	}
	defer func() { _ = src.Close() }()
	dst, err := os.OpenRoot(to)
	if err != nil {
		return err
	}
	defer func() { _ = dst.Close() }()
	for name := range strings.SplitSeq(string(out), "\x00") {
		// A nested repository, listed as its folder, was refused by uncarried.
		if name == "" || strings.HasSuffix(name, "/") {
			continue
		}
		if err := copyUntracked(src, dst, filepath.FromSlash(name)); err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
	}
	return nil
}

// copyUntracked copies the file or symlink name from src to dst; a file gone
// since it was listed is skipped.
func copyUntracked(src, dst *os.Root, name string) error {
	info, err := src.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := dst.MkdirAll(filepath.Dir(name), 0o750); err != nil {
		return err
	}
	if info.Mode()&fs.ModeSymlink != 0 {
		target, err := src.Readlink(name)
		if err != nil {
			return err
		}
		return dst.Symlink(target, name)
	}
	if !info.Mode().IsRegular() {
		return nil
	}
	return copyRegular(src, dst, name, name, info.Mode().Perm(), io.Discard)
}

// copyRegular copies the content of the file name in src to target, a new file
// in dst whose folder exists, and to hash.
func copyRegular(src, dst *os.Root, name, target string, perm fs.FileMode, hash io.Writer) error {
	in, err := src.Open(name)
	if err != nil {
		return err
	}
	defer func() { _ = in.Close() }()
	out, err := dst.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, perm)
	if err != nil {
		return err
	}
	if _, err := io.Copy(io.MultiWriter(out, hash), in); err != nil {
		_ = out.Close()
		return err
	}
	return out.Close()
}
