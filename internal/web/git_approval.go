package web

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// Preview only operations UAM can construct itself. The provider still
// runs the command and enforces its rules. No agent-supplied shell text
// participates in the exception.
type gitPreview struct {
	command, summary, detail string
	state                    [sha256.Size]byte
}

var errGitPreview = errors.New("UAM could not verify all work at risk. Preserve the checkout and report the blocker")

func (m *Manager) previewGit(ctx context.Context, s *webSession, a *ownerApproval) (gitPreview, error) {
	var p gitPreview
	repo, _, err := openRepo(ctx, a.dir)
	if err != nil || repo == nil || !repo.hasHead || !approvalPath(repo.top) || !approvalPath(repo.common) ||
		a.Credits != 0 || a.QuotaPercent != 0 || !approvalPath(a.Target) {
		return p, errGitPreview
	}
	// Include the repository, checkout, HEAD and the exact index entries.
	// A truncated read can never prove the list of affected files complete.
	h := sha256.New()
	_, _ = fmt.Fprintf(h, "%q %q", repo.top, repo.common)
	read := func(args ...string) string {
		if err != nil {
			return ""
		}
		raw, code, _, e := runGit(ctx, repo.git, repo.top, maxStatusBytes, args...)
		if e != nil || code != 0 || len(raw) >= maxStatusBytes {
			err = errGitPreview
			return ""
		}
		_, _ = fmt.Fprintf(h, "%d:", len(raw))
		h.Write(raw)
		return strings.TrimSuffix(string(raw), "\n")
	}
	if p.command, err = pinnedGit(repo); err != nil {
		return p, err
	}
	switch a.Action {
	case "delete_branch":
		ref := "refs/heads/" + a.Target
		if a.Target == "" || strings.HasPrefix(a.Target, "-") || m.madeBranch(repo.common, a.Target) {
			return p, errors.New("name one local branch not managed by UAM")
		}
		read("check-ref-format", ref)
		trees := read("worktree", "list", "--porcelain", "-z")
		if strings.Contains(trees, "\x00branch "+ref+"\x00") {
			return p, errors.New("that branch is checked out. Keep it and use a separate worktree")
		}
		tip := read("rev-parse", "--verify", "--end-of-options", ref)
		head := read("rev-parse", "--verify", "HEAD")
		commits := read("log", "--oneline", "--no-decorate", head+".."+tip, "--")
		if err != nil {
			return p, err
		}
		if commits == "" {
			return p, errors.New("the branch is merged into HEAD. Use git branch -d with its name")
		}
		p.command += " branch -D -- " + shellQuote(a.Target)
		n := strings.Count(commits, "\n") + 1
		p.summary = fmt.Sprintf("Delete local branch %q in %s? %d %s outside HEAD could be lost.", a.Target, repo.top, n, plural(n, "commit", "commits"))
		p.detail = "Branch tip " + tip + "\n" + commits
	case deleteRemoteAction:
		remote, branch, _ := strings.Cut(a.Target, "/")
		limit, cancel := context.WithTimeout(ctx, remoteDeleteTime)
		defer cancel()
		refs, e := readRemoteRefs(limit, repo.top, remote, []string{branch})
		if e != nil {
			return p, e
		}
		if why := m.staysOnRemote(limit, s, refs, branch); why != "" {
			return p, fmt.Errorf("%q stays: %s", branch, why)
		}
		// What no other branch and no tag has, here or on a remote.
		only := []string{refs.at[branch], "--not", refs.at[refs.def], "--branches", "--tags", "--exclude=" + a.Target, "--remotes", "--"}
		count := read(append([]string{"rev-list", "--count"}, only...)...)
		commits := read(append([]string{"log", "--oneline", "--no-decorate", "--max-count=100"}, only...)...)
		if err != nil {
			return p, err
		}
		n, e := strconv.Atoi(count)
		if p.command, err = refs.deletion(branch); err != nil || e != nil {
			return p, errGitPreview
		}
		p.summary = fmt.Sprintf("Delete the branch %q on the remote %q? %d %s only there and could be lost.", branch, remote, n, plural(n, "commit is", "commits are"))
		if n == 0 {
			p.summary = fmt.Sprintf("Delete the branch %q on the remote %q? Another branch or a tag here has all its commits.", branch, remote)
		}
		p.detail = "Branch tip " + refs.at[branch] + "\n" + commits
		if n > 100 {
			p.detail += fmt.Sprintf("\n… and %d more", n-100)
		}
	case "remove_worktree", "discard_changes":
		remove := a.Action == "remove_worktree"
		if remove {
			target, _, e := openRepo(ctx, a.Target)
			if e != nil || target == nil || !target.hasHead || !filepath.IsAbs(a.Target) || target.top != a.Target || target.common != repo.common || target.top == repo.top {
				return p, errors.New("name an unused linked worktree in this repository by its absolute path")
			}
			trees := strings.Split(read("worktree", "list", "--porcelain", "-z"), "\x00\x00")
			found := false
			for _, entry := range trees[1:] {
				if strings.HasPrefix(entry, "worktree "+a.Target+"\x00") && strings.Contains(entry, "\x00branch refs/heads/") && !strings.Contains(entry, "\x00locked") && !strings.Contains(entry, "\x00prunable") {
					found = true
				}
			}
			m.mu.Lock()
			busy := m.worktreeReservedLocked(a.Target) || len(m.worktreeThreadsLocked()[a.Target]) > 0
			m.mu.Unlock()
			if !found || busy || len(m.tasksIn(a.Target, func(*webSession) bool { return true })) > 0 {
				return p, errors.New("keep active, locked, detached or UAM-managed worktrees. Use the Thread lifecycle for a managed worktree")
			}
			repo = target
			p.command += " worktree remove --force -- " + shellQuote(a.Target)
		} else if a.Target != "" || m.sharesFolder(ctx, s, repo.top) {
			return p, errors.New("discard_changes only restores the current, unshared checkout to HEAD. Preserve shared work and use a separate worktree")
		}
		head := read("rev-parse", "--verify", "HEAD")
		branch := read("rev-parse", "--abbrev-ref", "HEAD")
		// Refuse hidden, unresolved or nested work. Git status alone omits
		// skip-worktree and assume-unchanged files.
		for entry := range strings.SplitSeq(read("ls-files", "-sv", "-z"), "\x00") {
			if entry != "" && !strings.HasPrefix(entry, "H 100") {
				return p, errGitPreview
			}
		}
		flags := []string{"status", "--porcelain", "-z", "--no-renames", "--untracked-files=no"}
		if remove {
			flags = []string{"-c", "core.untrackedCache=false", "status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--ignored"}
		}
		status := read(flags...)
		if err != nil {
			return p, err
		}
		var files strings.Builder
		n := 0
		for line := range strings.SplitSeq(status, "\x00") {
			if line == "" {
				continue
			}
			if len(line) < 4 || !approvalPath(line) || !filepath.IsLocal(line[3:]) || n >= 100 {
				return p, errGitPreview
			}
			path := filepath.Join(repo.top, line[3:])
			state, verified := verifiedFileState(path)
			if !verified || realPath(path) != path {
				return p, errGitPreview
			}
			_, _ = fmt.Fprintf(h, "%q", state)
			fmt.Fprintf(&files, "%s %q\n", line[:2], line[3:])
			n++
		}
		if n == 0 {
			return p, errors.New("no unsaved files found. No destructive approval is needed")
		}
		p.detail = fmt.Sprintf("Branch %s at %s\n%s", branch, head, files.String())
		for _, args := range [][]string{{"diff", "--cached"}, {"diff"}} {
			stat := read(append(args, "--stat", "--no-ext-diff", "--no-textconv", "--")...)
			if stat != "" {
				p.detail += "\n" + strings.Join(args, " ") + "\n" + stat + "\n"
			}
		}
		if err != nil {
			return p, err
		}
		if remove {
			p.summary = fmt.Sprintf("Remove worktree %s? All its files will be deleted, including %d unsaved %s. The branch stays.", repo.top, n, plural(n, "file", "files"))
		} else {
			p.command += " restore --source=" + head + " --staged --worktree -- ."
			p.summary = fmt.Sprintf("Discard staged and unstaged changes to %d tracked %s in %s? Git will restore HEAD. Uncommitted work could be lost.", n, plural(n, "file", "files"), repo.top)
		}
	default:
		return p, errors.New("unknown approval action")
	}
	p.detail = p.command + "\n\n" + p.detail
	if len(p.detail) > maxInteractionText || !utf8.ValidString(p.detail) || strings.ContainsFunc(p.detail, func(r rune) bool { return unicode.Is(unicode.Cf, r) }) {
		return gitPreview{}, errGitPreview
	}
	use := agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": p.command}}
	m.mu.Lock()
	specs, repos := m.specsDirLocked(m.projects[s.projectID]), m.specsReposLocked()
	m.mu.Unlock()
	if deny := specsGitDeny(use, a.dir, specs, repos); deny != "" {
		return p, errors.New(deny)
	}
	copy(p.state[:], h.Sum(nil))
	return p, nil
}

// pinnedGit starts a command that runs git in repo and nowhere else. A
// persistent Bash session can stand elsewhere and override Git's checkout or
// index, so it names the executable and the root and refuses overrides.
func pinnedGit(repo *gitRepo) (string, error) {
	var overrides string
	for _, key := range gitScopeEnv {
		if _, set := os.LookupEnv(key); set {
			return "", errGitPreview
		}
		overrides += "$" + "{" + key + "+x}"
	}
	return "test -z \"" + overrides + "\" && " + shellQuote(repo.git) + " -C " + shellQuote(repo.top), nil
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
	a := s.approval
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
	if s.approval == a {
		s.approval = nil
	}
	if !valid {
		return gitGuardLead + errApprovalChanged.Error()
	}
	return ""
}
