package web

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"hash"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/shell"
)

// Preview only operations UAM can construct itself. The provider still
// runs the command and enforces its rules. No agent-supplied shell text
// participates in the exception.
type gitPreview struct {
	command, summary, detail string
	state                    [sha256.Size]byte
}

var errGitPreview = errors.New("UAM could not verify all work at risk. Preserve the checkout and report the blocker")

// gitPreviewRun is one run of previewGit. The hash takes in all that the
// preview rests on, so a later run shows whether anything changed.
type gitPreviewRun struct {
	gitPreview
	repo *gitRepo
	hash hash.Hash
	// err is the first read that failed; the reads after it return "".
	err error
}

func (m *Manager) previewGit(ctx context.Context, s *webSession, a *ownerApproval) (gitPreview, error) {
	repo, _, err := openRepo(ctx, a.dir)
	if err != nil || repo == nil || !repo.hasHead || !approvalPath(repo.top) || !approvalPath(repo.common) ||
		a.Credits != 0 || a.QuotaPercent != 0 || !approvalPath(a.Target) {
		return gitPreview{}, errGitPreview
	}
	// Include the repository, checkout, HEAD and the exact index entries.
	r := &gitPreviewRun{repo: repo, hash: sha256.New()}
	_, _ = fmt.Fprintf(r.hash, "%q %q", repo.top, repo.common)
	if r.command, err = pinnedGit(repo); err != nil {
		return gitPreview{}, err
	}
	switch a.Action {
	case "delete_branch":
		err = m.previewBranchDelete(ctx, r, a.Target)
	case deleteRemoteAction:
		err = m.previewRemoteDelete(ctx, s, r, a.Target)
	case "remove_worktree":
		err = m.previewWorktreeRemoval(ctx, r, a.Target)
	case "discard_changes":
		err = m.previewDiscard(ctx, s, r, a.Target)
	default:
		err = errors.New("unknown approval action")
	}
	if err != nil {
		return gitPreview{}, err
	}
	return r.finish()
}

// read is what git prints in the checkout. A truncated read can never prove
// the list of affected files complete.
func (r *gitPreviewRun) read(ctx context.Context, args ...string) string {
	if r.err != nil {
		return ""
	}
	raw, code, _, err := runGit(ctx, r.repo.git, r.repo.top, maxStatusBytes, args...)
	if err != nil || code != 0 || len(raw) >= maxStatusBytes {
		r.err = errGitPreview
		return ""
	}
	_, _ = fmt.Fprintf(r.hash, "%d:", len(raw))
	r.hash.Write(raw)
	return strings.TrimSuffix(string(raw), "\n")
}

// finish is the preview with its command on top, refused when a card cannot
// show all of it as plain text.
func (r *gitPreviewRun) finish() (gitPreview, error) {
	p := r.gitPreview
	p.detail = p.command + "\n\n" + p.detail
	if len(p.detail) > maxInteractionText || !utf8.ValidString(p.detail) || strings.ContainsFunc(p.detail, func(c rune) bool { return unicode.Is(unicode.Cf, c) }) {
		return gitPreview{}, errGitPreview
	}
	copy(p.state[:], r.hash.Sum(nil))
	return p, nil
}

// previewBranchDelete lists the commits of the local branch that HEAD lacks.
func (m *Manager) previewBranchDelete(ctx context.Context, r *gitPreviewRun, branch string) error {
	ref := "refs/heads/" + branch
	if branch == "" || strings.HasPrefix(branch, "-") || m.madeBranch(r.repo.common, branch) {
		return errors.New("name one local branch not managed by UAM")
	}
	r.read(ctx, "check-ref-format", ref)
	trees := r.read(ctx, "worktree", "list", "--porcelain", "-z")
	if strings.Contains(trees, "\x00branch "+ref+"\x00") {
		return errors.New("that branch is checked out. Keep it and use a separate worktree")
	}
	tip := r.read(ctx, "rev-parse", "--verify", "--end-of-options", ref)
	head := r.read(ctx, "rev-parse", "--verify", "HEAD")
	commits := r.read(ctx, "log", "--oneline", "--no-decorate", head+".."+tip, "--")
	if r.err != nil {
		return r.err
	}
	if commits == "" {
		return errors.New("the branch is merged into HEAD. Use git branch -d with its name")
	}
	r.command += " branch -D -- " + shellQuote(branch)
	n := strings.Count(commits, "\n") + 1
	r.summary = fmt.Sprintf("Delete local branch %q in %s? %d %s outside HEAD could be lost.", branch, r.repo.top, n, feature.Plural(n, "commit", "commits"))
	r.detail = "Branch tip " + tip + "\n" + commits
	return nil
}

// previewRemoteDelete lists the commits that only the branch on the remote
// has. target is "<remote>/<branch>".
func (m *Manager) previewRemoteDelete(ctx context.Context, s *webSession, r *gitPreviewRun, target string) error {
	remote, branch, _ := strings.Cut(target, "/")
	limit, cancel := context.WithTimeout(ctx, remoteDeleteTime)
	defer cancel()
	refs, err := readRemoteRefs(limit, r.repo, remote, []string{branch})
	if err != nil {
		return err
	}
	if why := m.staysOnRemote(limit, s, refs, branch); why != "" {
		return fmt.Errorf("%q stays: %s", branch, why)
	}
	// What no other branch and no tag has, here or on a remote.
	only := []string{refs.at[branch], "--not", refs.at[refs.def], "--branches", "--tags", "--exclude=" + target, "--remotes", "--"}
	count := r.read(ctx, append([]string{"rev-list", "--count"}, only...)...)
	commits := r.read(ctx, append([]string{"log", "--oneline", "--no-decorate", "--max-count=100"}, only...)...)
	if r.err != nil {
		return r.err
	}
	n, countErr := strconv.Atoi(count)
	if r.command, err = refs.deletion(branch); err != nil || countErr != nil {
		return errGitPreview
	}
	r.summary = fmt.Sprintf("Delete the branch %q on the remote %q? %d %s only there and could be lost.", branch, remote, n, feature.Plural(n, "commit is", "commits are"))
	if n == 0 {
		r.summary = fmt.Sprintf("Delete the branch %q on the remote %q? Another branch or a tag here has all its commits.", branch, remote)
	}
	r.detail = "Branch tip " + refs.at[branch] + "\n" + commits
	if n > 100 {
		r.detail += fmt.Sprintf("\n… and %d more", n-100)
	}
	return nil
}

// previewWorktreeRemoval lists the unsaved files of the linked worktree at
// path, ignored ones included. From here on r reads in that worktree.
func (m *Manager) previewWorktreeRemoval(ctx context.Context, r *gitPreviewRun, path string) error {
	target, _, err := openRepo(ctx, path)
	if err != nil || target == nil || !target.hasHead || !filepath.IsAbs(path) || target.top != path || target.common != r.repo.common || target.top == r.repo.top {
		return errors.New("name an unused linked worktree in this repository by its absolute path")
	}
	free := r.hasFreeWorktree(ctx, path)
	real := resolvedPath(path)
	m.mu.Lock()
	busy := m.worktreeReservedLocked(path, real) || len(m.worktreeThreadsLocked()[path]) > 0
	m.mu.Unlock()
	if !free || busy || len(m.tasksIn(path, func(*webSession) bool { return true })) > 0 {
		return errors.New("keep active, locked, detached or UAM-managed worktrees. Use the Thread lifecycle for a managed worktree")
	}
	r.repo = target
	r.command += " worktree remove --force -- " + shellQuote(path)
	_, n, err := r.unsavedWork(ctx, "-c", "core.untrackedCache=false", "status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--ignored")
	if err != nil {
		return err
	}
	r.summary = fmt.Sprintf("Remove worktree %s? All its files will be deleted, including %d unsaved %s. The branch stays.", target.top, n, feature.Plural(n, "file", "files"))
	return nil
}

// hasFreeWorktree reports whether the repository has a linked worktree at
// path that is on a branch and neither locked nor prunable.
func (r *gitPreviewRun) hasFreeWorktree(ctx context.Context, path string) bool {
	trees := strings.Split(r.read(ctx, "worktree", "list", "--porcelain", "-z"), "\x00\x00")
	return slices.ContainsFunc(trees[1:], func(entry string) bool {
		return strings.HasPrefix(entry, "worktree "+path+"\x00") && strings.Contains(entry, "\x00branch refs/heads/") && !strings.Contains(entry, "\x00locked") && !strings.Contains(entry, "\x00prunable")
	})
}

// previewDiscard lists the changed tracked files of the Thread's own checkout.
func (m *Manager) previewDiscard(ctx context.Context, s *webSession, r *gitPreviewRun, target string) error {
	if target != "" || m.sharesFolder(ctx, s, r.repo.top) {
		return errors.New("discard_changes only restores the current, unshared checkout to HEAD. Preserve shared work and use a separate worktree")
	}
	head, n, err := r.unsavedWork(ctx, "status", "--porcelain", "-z", "--no-renames", "--untracked-files=no")
	if err != nil {
		return err
	}
	// A staged deletion can hide a new ignored file at the same path.
	deleted := r.read(ctx, "diff", "--cached", "--no-renames", "--name-only", "--diff-filter=D", "-z", head, "--")
	if err := checkRestore(ctx, r.repo, strings.Split(deleted, "\x00")...); err != nil {
		return err
	}
	r.command += " restore --source=" + head + " --staged --worktree -- ."
	r.summary = fmt.Sprintf("Discard staged and unstaged changes to %d tracked %s in %s? Git will restore HEAD. Uncommitted work could be lost.", n, feature.Plural(n, "file", "files"), r.repo.top)
	return nil
}

// unsavedWork puts the files that git status lists, and the size of their
// changes, in the detail. It returns the commit checked out and the number of
// files.
func (r *gitPreviewRun) unsavedWork(ctx context.Context, status ...string) (head string, n int, err error) {
	head = r.read(ctx, "rev-parse", "--verify", "HEAD")
	branch := r.read(ctx, "rev-parse", "--abbrev-ref", "HEAD")
	// Refuse hidden, unresolved or nested work. Git status alone omits
	// skip-worktree and assume-unchanged files.
	for entry := range strings.SplitSeq(r.read(ctx, "ls-files", "-sv", "-z"), "\x00") {
		if entry != "" && !strings.HasPrefix(entry, "H 100") {
			return "", 0, errGitPreview
		}
	}
	listed := r.read(ctx, status...)
	if r.err != nil {
		return "", 0, r.err
	}
	files, n, err := r.verifiedFiles(listed)
	if err != nil {
		return "", 0, err
	}
	if n == 0 {
		return "", 0, errors.New("no unsaved files found. No destructive approval is needed")
	}
	r.detail = fmt.Sprintf("Branch %s at %s\n%s", branch, head, files)
	for _, args := range [][]string{{"diff", "--cached"}, {"diff"}} {
		stat := r.read(ctx, append(args, "--stat", "--no-ext-diff", "--no-textconv", "--")...)
		if stat != "" {
			r.detail += "\n" + strings.Join(args, " ") + "\n" + stat + "\n"
		}
	}
	return head, n, r.err
}

// verifiedFiles has the content of each file in listed, from git status -z, in
// the hash, and returns one line for each file and their number.
func (r *gitPreviewRun) verifiedFiles(listed string) (string, int, error) {
	var files strings.Builder
	n := 0
	for line := range strings.SplitSeq(listed, "\x00") {
		if line == "" {
			continue
		}
		if len(line) < 4 || !approvalPath(line) || !filepath.IsLocal(line[3:]) || n >= 100 {
			return "", 0, errGitPreview
		}
		path := filepath.Join(r.repo.top, line[3:])
		state, verified := verifiedFileState(path)
		if !verified || realPath(path) != path {
			return "", 0, errGitPreview
		}
		_, _ = fmt.Fprintf(r.hash, "%q", state)
		fmt.Fprintf(&files, "%s %q\n", line[:2], line[3:])
		n++
	}
	return files.String(), n, nil
}

// pinnedGit starts a command that runs git in repo and nowhere else. A
// persistent Bash session can stand elsewhere and override Git's checkout or
// index, so it names the executable and the root and refuses overrides.
func pinnedGit(repo *gitRepo) (string, error) {
	var overrides string
	for _, key := range shell.GitScopeEnv {
		if _, set := os.LookupEnv(key); set {
			return "", errGitPreview
		}
		overrides += "$" + "{" + key + "+x}"
	}
	return "test -z \"" + overrides + "\" && " + shellQuote(repo.git) + " -C " + shellQuote(repo.top), nil
}

// shellQuote quotes s as one single-quoted shell word.
func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func approvalPath(s string) bool {
	return utf8.ValidString(s) && !strings.ContainsFunc(s, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) })
}

// Consume under mu before re-reading anything. Concurrent attempts and a
// replay after a stale preview can never use the same approval.
func (m *Manager) consumeGitApproval(ctx context.Context, s *webSession, use agentapi.ToolUse, denial string) string {
	if use.Tool != "bash" || use.AgentID != "" || use.ToolCallID == "" || !validToolCallID(use.ToolCallID) {
		return denial
	}
	m.mu.Lock()
	a := s.asks.approval
	if a == nil || !a.ready || a.git.command != use.Args["command"] {
		m.mu.Unlock()
		return denial
	}
	a.ready = false
	m.mu.Unlock()
	preview, err := m.previewGit(ctx, s, a)
	m.mu.Lock()
	defer m.mu.Unlock()
	valid := m.checkApprovalLocked(ctx, s, a) == nil && err == nil && preview == a.git
	if s.asks.approval == a {
		s.asks.approval = nil
	}
	if !valid {
		return gitGuardLead + errApprovalChanged.Error()
	}
	return ""
}
