package web

import (
	"context"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// The copies on origin of the branches uam made. Once uam deleted a branch
// here, its copy goes too (store.WebSwitches.KeepRemoteBranches is off), under stricter
// rules, as others can see and use it: deleteRemoteBranch has them. What is
// still to do is kept in the store (store.WebRemoteBranch), so a restart or a
// day without the network loses nothing. No failure is shown: a log line says it.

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
	remoteWait  = 6 * time.Hour
	remoteKeep  = 90 * 24 * time.Hour
)

// What deleteRemoteBranch did.
type remoteResult int

const (
	remoteGone  remoteResult = iota // it is not on origin any more
	remoteStays                     // it is not uam's to delete
	remoteWaits                     // not now: its work is not merged, or a request needs it
	remoteFails                     // origin or its host did not work
)

// leaveRemote remembers that the copy on origin of branch, which uam made and
// deleted in the repository repo, is to go too. Without a remote-tracking ref
// there is none. head is the commit proven merged, "" when only the host can
// say.
func (m *Manager) leaveRemote(repo *gitRepo, branch, head string) {
	if !m.remoteBranchesGo() || !store.ValidMadeBranch(branch) || !refExists(m.ctx, repo, "refs/remotes/origin/"+branch) {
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

// madeHere reports whether this uam made branch for certain: it recorded it,
// or the branch's reflog says that it was created here, and not as a copy of
// origin's. Its uam/ name alone is no reason to delete a branch on origin: the
// uam of a colleague makes such names too, and to check one out makes a local
// branch of that name.
func (m *Manager) madeHere(repo *gitRepo, branch string) bool {
	if slices.Contains(m.madeBranches(repo.common), branch) {
		return true
	}
	moves, code := gitAnswer(m.ctx, repo)("reflog", "show", "--format=%gs", "refs/heads/"+branch)
	from, ok := strings.CutPrefix(moves[strings.LastIndexByte(moves, '\n')+1:], "branch: Created from ")
	return code == 0 && ok && !strings.HasSuffix(from, "origin/"+branch)
}

// findRemotes finds the copies on origin that earlier versions left: a Thread
// says that uam deleted its branch as merged, and the remote-tracking ref is
// still there. Each is looked at once in a run of uam.
func (m *Manager) findRemotes() {
	if !m.remoteBranchesGo() {
		return
	}
	type left struct{ dir, branch string }
	var found []left
	m.mu.Lock()
	for _, s := range m.sessions {
		if p := m.projects[s.projectID]; p != nil && !s.removed && s.place != nil && s.place.BranchRemoved && !s.place.Existing {
			found = append(found, left{p.Dir, s.place.Branch})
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
			m.leaveRemote(repo, f.branch, "")
		}
	}
}

// deleteRemoteBranches deletes on origin the branches that uam deleted here
// and whose turn it is, each when deleteRemoteBranch allows it.
func (m *Manager) deleteRemoteBranches() {
	m.worktrees.remotes.Lock() // one at a time: a put away Thread and the sweep
	defer m.worktrees.remotes.Unlock()
	if !m.remoteBranchesGo() {
		return
	}
	now := m.now()
	m.madeMu.Lock()
	due := slices.DeleteFunc(slices.Clone(m.remotes), func(r store.WebRemoteBranch) bool { return r.Next.After(now) })
	m.madeMu.Unlock()
	if len(due) == 0 {
		return
	}
	for _, r := range due[:min(len(due), maxRemoteDeletes)] {
		if m.ctx.Err() != nil {
			break
		}
		result, err := m.deleteRemoteBranch(m.ctx, r)
		log.Info("merged branch on the remote", "branch", r.Branch, "result", result, "error", err)
		drop := result == remoteGone || result == remoteStays || now.Sub(r.At) > remoteKeep
		switch {
		case result == remoteGone:
			m.count("remote_removed")
		case drop:
		case result == remoteWaits:
			r.Tries, r.Next = 0, now.Add(remoteWait)
		case r.Tries >= remoteTries:
			drop = true
		default:
			r.Next = now.Add(time.Hour << r.Tries)
			r.Tries++
		}
		m.madeMu.Lock()
		i := slices.IndexFunc(m.remotes, func(o store.WebRemoteBranch) bool { return o.Repo == r.Repo && o.Branch == r.Branch })
		switch {
		case i < 0:
		case drop:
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
//   - The host answers, and no open request is from the branch or merges into
//     it: GitHub closes such a request when the branch goes.
//   - The branch on origin is exactly at the commit proven merged, or at the
//     head of a merged request from it. Git checks this again as it deletes
//     (--force-with-lease), so a commit pushed at the last moment stays.
//   - It is not the default branch, and that is known.
//
// A branch the host has deleted already is no failure. After it, the
// remote-tracking ref of this branch goes, and of no other.
func (m *Manager) deleteRemoteBranch(ctx context.Context, r store.WebRemoteBranch) (remoteResult, error) {
	git, err := lookGit()
	if err != nil {
		return remoteFails, err
	}
	answer := gitAnswer(ctx, &gitRepo{git: git, top: r.Repo})
	exists := func(ref string) bool { _, code := answer("rev-parse", "--verify", "--quiet", ref); return code == 0 }
	ref, tracking := "refs/heads/"+r.Branch, "refs/remotes/origin/"+r.Branch
	if exists(ref) {
		return remoteStays, errors.New("the branch was made again")
	}
	def := readDefaultBranch(ctx, r.Repo)
	if def == "" || def == r.Branch {
		return remoteStays, errors.New("the default branch is not known, or is this one")
	}
	reqs, err := m.requestsOf(ctx, r.Repo, "all", r.Branch, false)
	if err != nil {
		return remoteFails, err
	}
	if i := slices.IndexFunc(reqs, func(q *reviewRequest) bool { return q.state == requestOpen }); i >= 0 {
		return remoteWaits, errors.New(reqs[i].ref + " is open")
	}
	at, err := remoteTip(ctx, r.Repo, ref)
	if err != nil {
		return remoteFails, err
	}
	if at != "" {
		if at != r.Head && !slices.ContainsFunc(reqs, func(q *reviewRequest) bool { return q.state == requestMerged && q.head == at }) {
			if r.Head != "" {
				return remoteStays, errors.New("it moved after the merge")
			}
			return remoteWaits, errors.New("not merged")
		}
		onTop, err := m.requestsOf(ctx, r.Repo, requestOpen, r.Branch, true)
		if err != nil {
			return remoteFails, err
		}
		if len(onTop) > 0 {
			return remoteWaits, errors.New(onTop[0].ref + " merges into it")
		}
		// Without the repository's pre-push hook: nothing is published, and
		// nobody is there to see what it runs.
		if _, err := runGitWrite(ctx, r.Repo, nil, "push", "--no-verify", "--force-with-lease="+ref+":"+at, "origin", ":"+ref); err != nil {
			return remoteFails, err
		}
	}
	if exists(tracking) {
		_, _ = runGitWrite(ctx, r.Repo, nil, "update-ref", "-d", tracking)
	}
	return remoteGone, nil
}

// remoteTip is the commit of ref on origin now, "" when it is not there.
func remoteTip(ctx context.Context, dir, ref string) (string, error) {
	out, err := runGitWrite(ctx, dir, nil, "ls-remote", "origin", ref)
	if err != nil {
		return "", err
	}
	for line := range strings.Lines(out) {
		if f := strings.Fields(line); len(f) == 2 && f[1] == ref && validCommit(f[0]) {
			return f[0], nil
		}
	}
	return "", nil
}

func (r remoteResult) String() string {
	return [...]string{"gone", "stays", "waits", "failed"}[r]
}
