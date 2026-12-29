package web

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
)

// The copies on origin of the branches uam made. Once uam deleted a branch
// here, its copy goes too (store.WebSwitches.KeepRemoteBranches is off), under stricter
// rules, as others can see and use it: deleteRemoteBranch has them. What is
// still to do is kept in the store (store.WebRemoteBranch), so a restart or a
// day without the network loses nothing. A copy that origin does not let uam
// delete is named in Settings → Projects & worktrees with the reason.

const (
	// maxRemoteDeletes bounds the copies one sweep looks at, and
	// maxRemoteBranches those remembered.
	maxRemoteDeletes  = 20
	maxRemoteBranches = 500
	// remoteTries is how often a deletion that failed is tried again: after an
	// hour, then twice as long each time, so for about five days. remoteWait is
	// how long until a copy that has to stay for now is looked at again.
	// A copy that nothing merged for remoteKeep is left where it is.
	remoteTries = 7
	// remoteTime bounds the questions about one copy, and its deletion.
	remoteTime = time.Minute
	remoteWait = 6 * time.Hour
	remoteKeep = 90 * 24 * time.Hour
)

// What deleteRemoteBranch did.
type remoteResult int

const (
	remoteGone    remoteResult = iota // it is not on origin any more
	remoteStays                       // it is no branch to delete any more
	remoteWaits                       // not now: its work is not merged, or a request needs it
	remoteFails                       // origin or its host did not work
	remoteRefused                     // only the owner can change what keeps it
)

// leaveRemote remembers that the copy on origin of branch, which uam made and
// deleted in the repository repo, is to go too, while it is at the commit head.
// Without a remote-tracking ref there is none.
func (m *Manager) leaveRemote(repo *gitRepo, branch, head string) {
	if !m.remoteBranchesGo() || !validCommit(head) || !store.ValidMadeBranch(branch) || !refExists(m.ctx, repo, "refs/remotes/origin/"+branch) {
		return
	}
	m.madeMu.Lock()
	if m.remotesSeen == nil {
		m.remotesSeen = map[string]bool{}
	}
	m.remotesSeen[repo.common+"\n"+branch] = true
	m.remotes = slices.DeleteFunc(m.remotes, func(r store.WebRemoteBranch) bool { return r.Repo == repo.common && r.Branch == branch })
	m.remotes = append(m.remotes, store.WebRemoteBranch{Repo: repo.common, Branch: branch, Head: head, At: m.now()})
	m.remotes = m.remotes[max(0, len(m.remotes)-maxRemoteBranches):]
	m.madeMu.Unlock()
	if err := m.saveMade(); err != nil {
		log.Warn("branch on the remote not remembered", "branch", branch, "error", err)
	}
}

// remoteBranchesGo reports whether uam deletes merged branches on origin too.
func (m *Manager) remoteBranchesGo() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return !m.settings.KeepRemoteBranches
}

// findRemotes finds the copies on origin that earlier versions left: a Thread
// says that uam deleted its branch as merged, and the remote-tracking ref is
// still there: its commit is the one to delete. Each is looked at once in a run
// of uam.
func (m *Manager) findRemotes() {
	if !m.remoteBranchesGo() {
		return
	}
	type left struct{ dir, branch string }
	var found []left
	m.mu.Lock()
	for _, s := range m.sessions {
		if p := m.projects[s.projectID]; p != nil && !s.removed && s.folder.place != nil && s.folder.place.BranchRemoved && !s.folder.place.Existing {
			found = append(found, left{p.Dir, s.folder.place.Branch})
		}
	}
	m.mu.Unlock()
	repos := map[string]*gitRepo{}
	for _, f := range found {
		repo, ok := repos[f.dir]
		if !ok {
			repo, _, _ = openRepo(m.ctx, f.dir)
			repos[f.dir] = repo
		}
		if repo == nil {
			continue
		}
		m.madeMu.Lock()
		seen := m.remotesSeen[repo.common+"\n"+f.branch] || slices.ContainsFunc(m.remotes, func(r store.WebRemoteBranch) bool { return r.Repo == repo.common && r.Branch == f.branch })
		m.madeMu.Unlock()
		if !seen {
			head, _ := gitAnswer(m.ctx, repo)("rev-parse", "--verify", "--quiet", "refs/remotes/origin/"+f.branch+"^{commit}")
			m.leaveRemote(repo, f.branch, head)
		}
	}
}

// kickRemoteBranches looks for branches to delete on origin and deletes them,
// in the background, as the owner waits for the rest of a clean-up.
func (m *Manager) kickRemoteBranches() {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return
	}
	m.wg.Go(func() {
		defer log.Recover("branches on origin", &m.mu)
		m.findRemotes()
		m.deleteRemoteBranches()
	})
}

// deleteRemoteBranches deletes on origin the branches that uam deleted here
// and whose turn it is, each when deleteRemoteBranch allows it. One that is
// refused, or failed too often, waits for the owner (retryRemoteBranches). Why
// one stays is kept for Settings.
func (m *Manager) deleteRemoteBranches() {
	m.worktrees.remotes.Lock() // one at a time: a put away Thread and the sweep
	defer m.worktrees.remotes.Unlock()
	if !m.remoteBranchesGo() {
		return
	}
	now := m.now()
	m.madeMu.Lock()
	m.remotes = slices.DeleteFunc(m.remotes, func(r store.WebRemoteBranch) bool { return r.Refused != "" && now.Sub(r.At) > remoteKeep })
	due := slices.DeleteFunc(slices.Clone(m.remotes), func(r store.WebRemoteBranch) bool {
		return r.Refused != "" && r.Next.IsZero() || r.Next.After(now)
	})
	m.madeMu.Unlock()
	if len(due) == 0 || !m.remoteTold() {
		return
	}
	down := map[string]bool{} // the repositories whose origin or host failed now
	var round hostRound
	for _, r := range due[:min(len(due), maxRemoteDeletes)] {
		if m.ctx.Err() != nil || !m.remoteBranchesGo() {
			break // the owner can turn it off at any moment
		}
		if down[r.Repo] {
			continue // still due in the next round
		}
		var result remoteResult
		var err error
		ok, _ := round.ask(codehost.ByItself(m.ctx), originHost(m.ctx, r.Repo), remoteTime, func(ctx context.Context) error {
			if result, err = m.deleteRemoteBranch(ctx, r); result == remoteFails {
				return err
			}
			return nil
		})
		if !ok {
			continue
		}
		if m.ctx.Err() != nil || !m.remoteBranchesGo() {
			break // it says nothing about this branch
		}
		log.Info("merged branch on the remote", "branch", r.Branch, "result", result, "error", err)
		down[r.Repo] = result == remoteFails || errors.Is(err, codehost.ErrNoAccess)
		drop := result == remoteGone || result == remoteStays || now.Sub(r.At) > remoteKeep
		r.Refused, r.Next = "", time.Time{}
		switch {
		case drop:
		case result == remoteFails && r.Tries < remoteTries:
			r.Next = now.Add(time.Hour << r.Tries)
			r.Tries++
		default:
			if result == remoteWaits {
				r.Tries, r.Next = 0, now.Add(remoteWait)
			}
			r.Refused = clipRunes(displaytext.Sanitize(err.Error()), maxDetailRunes)
		}
		m.madeMu.Lock()
		i := slices.IndexFunc(m.remotes, func(o store.WebRemoteBranch) bool { return o.Repo == r.Repo && o.Branch == r.Branch })
		switch {
		case i < 0:
		case drop:
			if result == remoteGone {
				m.count("remote_removed") // with madeMu, for retryRemoteBranches
			}
			m.remotes = slices.Delete(m.remotes, i, i+1)
		default:
			m.remotes[i] = r
		}
		m.madeMu.Unlock()
	}
	if err := m.saveMade(); err != nil {
		log.Warn("branches on the remote not saved", "error", err)
	}
}

// deleteRemoteBranch deletes r's branch on origin when every one of these
// holds, and otherwise says what to do with it:
//
//   - No local branch has the name again.
//   - The branch on origin is exactly at r.Head, and that commit is proven
//     merged there now (readRemoteRefs, notMerged). Git checks the commit again
//     as it deletes (--force-with-lease), so one pushed at the last moment
//     stays.
//   - A page has said that uam does this (remoteTold), and the owner did not
//     turn it off meanwhile.
//
// A branch the host has deleted already is no failure (dropTracking). The
// remote-tracking ref of this branch goes with it, and of no other.
func (m *Manager) deleteRemoteBranch(ctx context.Context, r store.WebRemoteBranch) (remoteResult, error) {
	git, err := lookGit()
	if err != nil {
		return remoteFails, err
	}
	repo := &gitRepo{git: git, top: r.Repo, common: r.Repo} // the refs need no checkout
	answer := gitAnswer(ctx, repo)
	ref, tracking := "refs/heads/"+r.Branch, "refs/remotes/origin/"+r.Branch
	switch _, code := answer("rev-parse", "--verify", "--quiet", ref); {
	case code < 0:
		return remoteFails, errors.New("git did not answer")
	case code != 1:
		return remoteStays, errors.New("the branch was made again, or the repository is gone")
	}
	refs, err := readRemoteRefs(ctx, repo, "origin", []string{r.Branch})
	switch {
	case errors.Is(err, errNoAnswer):
		return remoteFails, err
	case err != nil:
		return remoteRefused, err
	}
	at := refs.at[r.Branch]
	switch {
	case refs.def == r.Branch:
		return remoteStays, errors.New("it is the default branch")
	case at == "":
		return m.dropTracking(ctx, refs, r)
	case at != r.Head:
		return remoteRefused, errors.New("its last commit changed after UAM deleted the branch here")
	}
	if why, result := m.notMerged(ctx, refs, r.Branch, at); why != "" {
		return result, errors.New(why)
	}
	if !m.remoteBranchesGo() {
		return remoteWaits, errors.New("turned off")
	}
	// Without the repository's pre-push hook: nothing is published, and
	// nobody is there to see what it runs.
	if out, err := runGitWrite(ctx, r.Repo, nil, "push", "--no-verify", "--force-with-lease="+ref+":"+at, "origin", ":"+ref); err != nil {
		if why := pushRefused(out); why != "" {
			return remoteRefused, errors.New(why)
		}
		return remoteFails, err
	}
	if _, code := answer("rev-parse", "--verify", "--quiet", tracking); code == 0 {
		_, _ = runGitWrite(ctx, r.Repo, nil, "update-ref", "-d", tracking)
	}
	return remoteGone, nil
}

// dropTracking deletes the remote-tracking ref of a branch that is not on
// origin any more. That ref can be the last copy of its commit, so it goes only
// when the work is merged, also after the host rebased or squashed it (workIn).
// Else it stays, with nothing left to do on origin.
func (m *Manager) dropTracking(ctx context.Context, refs *remoteRefs, r store.WebRemoteBranch) (remoteResult, error) {
	tracking := "refs/remotes/origin/" + r.Branch
	at, code := refs.git("rev-parse", "--verify", "--quiet", tracking)
	switch code {
	case 0:
	case 1:
		return remoteGone, nil
	default:
		return remoteFails, errors.New("git did not answer")
	}
	if !workIn(refs.git, at, refs.at[refs.def]) {
		if at != r.Head {
			return remoteGone, nil
		}
		if why, result := m.notMerged(ctx, refs, r.Branch, at); result == remoteFails {
			return result, errors.New(why)
		} else if why != "" {
			return remoteGone, nil
		}
	}
	if _, err := runGitWrite(ctx, r.Repo, nil, "update-ref", "-d", tracking, at); err != nil {
		return remoteFails, err
	}
	return remoteGone, nil
}

// pushRefused reads what git said of a push that failed: the server's own
// reason when it does not allow the push, as for a protected branch or an
// account that may only read, and "" for any other failure.
func pushRefused(out string) string {
	refused, why := strings.Contains(out, "error: 403"), ""
	for line := range strings.Lines(out) {
		line = strings.TrimSpace(line)
		if _, reason, ok := strings.Cut(line, "[remote rejected]"); ok {
			refused = true
			if _, reason, ok = strings.Cut(reason, "("); ok && why == "" {
				why = strings.TrimSuffix(reason, ")")
			}
		}
		// What the server says is before that, between lines of "=" from GitLab.
		said, remote := strings.CutPrefix(line, "remote:")
		said = strings.Trim(said, " =")
		text, denied := strings.CutPrefix(said, "ERROR: ")
		refused = refused || denied
		if (remote || denied) && text != "" && why == "" {
			why = strings.TrimPrefix(text, "GitLab: ")
		}
	}
	if !refused {
		return ""
	}
	return cmp.Or(why, "the server does not allow it")
}

// retryRemoteBranches has the copies that stay tried once more, as the owner
// asks for it. It counts the copies whose turn it is now, without those that
// waited for a request or a merge, and those that went since gone was counted.
func (m *Manager) retryRemoteBranches(gone int) int {
	if !m.remoteBranchesGo() {
		return 0
	}
	m.madeMu.Lock()
	defer m.madeMu.Unlock()
	now, due := m.now(), m.counted("remote_removed")-gone
	for i, r := range m.remotes {
		if r.Refused != "" {
			m.remotes[i].Refused, m.remotes[i].Tries, m.remotes[i].Next = "", 0, time.Time{}
		}
		if !r.Next.After(now) {
			due++
		}
	}
	return due
}

// lsRemote is what remote itself says now: the commit of each of refs that is
// there, and with HEAD among them the branch that is its default.
func lsRemote(ctx context.Context, dir, remote string, refs ...string) (tips map[string]string, def string, err error) {
	git, err := lookGit()
	if err != nil {
		return nil, "", err
	}
	// Not with what git and ssh say on the side (runGitWrite): a server's
	// greeting could read as a ref.
	out, code, stderr, err := runGitEnv(ctx, git, dir, networkEnv(ctx, git, dir), nil, maxGitOutput, append([]string{"ls-remote", "--symref", "--", remote}, refs...)...)
	if err != nil {
		return nil, "", err
	}
	if code != 0 {
		return nil, "", newError(http.StatusBadGateway, "git ls-remote failed: %s", gitMessage(stderr))
	}
	tips = map[string]string{}
	for line := range strings.Lines(string(out)) {
		switch f := strings.Fields(line); {
		case len(f) == 3 && f[0] == "ref:" && f[2] == "HEAD":
			def, _ = strings.CutPrefix(f[1], "refs/heads/")
		case len(f) == 2 && validCommit(f[0]) && slices.Contains(refs, f[1]):
			tips[f[1]] = f[0]
		}
	}
	return tips, def, nil
}

func (r remoteResult) String() string {
	return [...]string{"gone", "stays", "waits", "failed", "refused"}[r]
}
