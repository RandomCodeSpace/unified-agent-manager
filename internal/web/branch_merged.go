package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/ship"
)

// How uam knows that the work on a branch it made is merged, so that the
// branch can go: from the refs on disk (workIn), or from the host's own word
// (hostAnswer). Any doubt keeps the branch.

const (
	// hostAskAgain is how long the host's answer that nothing merged a branch
	// holds for a Thread that is finished. Its branch has the same commit, so
	// only a request made or merged by hand since then changes the answer.
	hostAskAgain = 6 * time.Hour
	// maxHostAsks bounds the branches one sweep asks the host about, the ones
	// asked longest ago first; hostAsksAtOnce is how many of them at a time.
	maxHostAsks    = 20
	hostAsksAtOnce = 4
	// hostAskTime bounds what uam asks a host, or fetches from it, for one
	// branch.
	hostAskTime = 20 * time.Second
	// maxLostHeads bounds the commits no branch has any more that nothingLost
	// looks into; with more the branch is kept.
	maxLostHeads = 20
)

// mergeProof is what branchProof found. tip is the branch's commit when its
// work is proven merged and nothing would be lost with it, else "" and kept
// says why it stays, in the words the owner reads.
type mergeProof struct {
	tip string
	// head is the commit that was merged: the one of the host's request that
	// holds tip, else tip. The copy of the branch on origin goes only at it.
	head string
	// into is the branch the host merged it into when the default branch is not
	// known to have the work: the Thread, used again, starts from there.
	into string
	kept string
	// unproven reports commits kept for want of a proof, not for unsaved files.
	unproven bool
}

// hostAnswer is what the host last said about the requests of a branch at tip.
type hostAnswer struct {
	tip string
	at  time.Time
	// head is the commit of the merged request that holds tip, "" without one,
	// and into the branch it was merged into.
	head, into string
	// moved counts the commits the branch got after the request was merged.
	moved int
	// open names a request of the branch that is still open, with its address.
	open, url string
	// lost says so when the request was merged and no branch on origin has its
	// work now (lostIn).
	lost string
	// failed is set when the host, or a fetch the answer needs, did not work,
	// and mute with it the reason why uam cannot ask this host at all.
	failed bool
	mute   string
}

// branchProof is the proof that the work on branch has landed. dir is the
// worktree that has it checked out (inTree), or the repository's folder. def
// is origin's default branch as the refs on disk have it
// (refs/remotes/origin/<def>), and host what the host said, nil when it was
// not asked. All three must hold:
//
//  1. Every commit the branch's reflog or its worktree's HEAD reflog names is
//     kept elsewhere, or was replaced before the merge (nothingLost). updated
//     are heads the host itself rebased into the branch for a Ship, so theirs
//     count as in it. A worktree has to be on branch, and the branch has moved
//     since it was made: a Thread that never committed has landed nothing. Only
//     an empty branch with no worktree and no copy on origin may go.
//  2. The default branch has the work (workIn), or the host says that a
//     request of this repository, from this branch, was merged with a head
//     that is the branch's commit or holds it (askHosts). A request of the
//     branch that is still open keeps it, whatever else was merged.
//  3. Nothing else would be lost: the worktree has no changed or untracked
//     file, none that is ignored and to keep (ignoredToKeep, with what uam
//     prepared), and no stash was made on the branch. The commits on no remote
//     are the ones 2 covers, so they are not counted again.
//
// A git failure, a cut-off answer or any other doubt keeps everything.
func branchProof(ctx context.Context, dir string, inTree bool, prepared map[store.WebPreparedFile]bool, branch, def string, host *hostAnswer, updated ...string) mergeProof {
	unread := mergeProof{kept: "git could not read it"}
	repo, _, err := openRepo(ctx, dir)
	if err != nil || repo == nil {
		return unread
	}
	git := gitAnswer(ctx, repo)
	ref := "refs/heads/" + branch
	if inTree {
		if head, code := git("symbolic-ref", "--quiet", "HEAD"); code != 0 || head != ref {
			return mergeProof{kept: "its worktree is on another branch"}
		}
	}
	tip, code := git("rev-parse", "--verify", "--quiet", ref+"^{commit}")
	if code != 0 || tip == "" {
		return unread
	}
	target, code := git("rev-parse", "--verify", "--quiet", "refs/remotes/origin/"+def+"^{commit}")
	if def == "" || code != 0 || target == "" {
		return mergeProof{kept: "the default branch of origin is not known here"}
	}
	moves, code := branchMoves(git, branch)
	if code != 0 {
		return unread
	}
	held, replaced := reflogCommits(moves, false)
	if !movedSince(held, tip) && (inTree || (host == nil || host.head != tip) && wasPushed(ctx, repo, branch)) {
		return mergeProof{kept: "it has no commits of its own"}
	}
	if inTree {
		wandered, code := git("reflog", "show", "--format=%H %gs", "HEAD")
		if code != 0 {
			return unread
		}
		more, _ := reflogCommits(wandered, true)
		held = append(held, more...)
	}
	if host != nil && host.tip != tip {
		host = nil // of a commit the branch had before
	}
	if host != nil && host.open != "" {
		return mergeProof{kept: host.open + " is open", unproven: true}
	}
	proof := mergeProof{tip: tip, head: tip}
	if host != nil && host.head != "" {
		proof.head = host.head
	}
	switch {
	case workIn(git, tip, target):
	case host != nil && host.head != "":
		if host.into != def {
			proof.into = host.into
		}
	default:
		return mergeProof{kept: unmerged(host), unproven: true}
	}
	merged := []string{tip, target}
	if proof.head != tip {
		merged = append(merged, proof.head)
	}
	if !nothingLost(git, branch, held, merged, append(replaced, updated...)) {
		return mergeProof{kept: "it had commits that are on no branch now", unproven: true}
	}
	if inTree {
		// Whatever the repository says to leave out of its own status.
		entries, truncated, err := repo.statusWith(ctx, "all", "--ignore-submodules=none")
		if err != nil || truncated {
			return unread
		}
		if n := len(entries); n > 0 {
			return mergeProof{kept: fmt.Sprintf("%d %s not committed", n, feature.Plural(n, "file", "files"))}
		}
		ignored, err := ignoredToKeep(ctx, repo.git, dir, prepared)
		if err != nil {
			return unread
		}
		if n := len(ignored); n > 0 {
			return mergeProof{kept: fmt.Sprintf("%d ignored %s would be lost", n, feature.Plural(n, "file", "files"))}
		}
	}
	stashes, code := git("stash", "list", "--format=%gs")
	if code != 0 {
		return unread
	}
	for line := range strings.Lines(stashes) {
		if strings.HasPrefix(line, "WIP on "+branch+":") || strings.HasPrefix(line, "On "+branch+":") {
			return mergeProof{kept: "a stash was made on it"}
		}
	}
	return proof
}

// branchMoves is the reflog of branch, as reflogCommits reads it.
func branchMoves(git func(args ...string) (string, int), branch string) (string, int) {
	return git("reflog", "show", "--format=%H %gs", "refs/heads/"+branch)
}

// movedSince reports whether a branch now at tip has moved since it was made,
// by the commits its reflog holds.
func movedSince(held []string, tip string) bool {
	return len(held) > 0 && held[len(held)-1] != tip
}

// unmerged says why a branch counts as not merged, by what the host said.
func unmerged(host *hostAnswer) string {
	switch {
	case host == nil:
		return "not merged"
	case host.mute != "":
		return "not merged as far as UAM can see: " + host.mute
	case host.failed:
		return "not merged as far as UAM can see: the Git host did not answer"
	case host.lost != "":
		return host.lost
	case host.moved > 0:
		return fmt.Sprintf("moved after the merge: %d new %s", host.moved, feature.Plural(host.moved, "commit", "commits"))
	}
	return "not merged"
}

// reflogCommits reads a reflog, newest entry first, as the commits it names
// and the ones that an amend or a rebase replaced.
//
// Git writes the replaced commit's successor in the same step, so its work
// went on in the next commit, and to replace commits before a merge is normal.
// A reset says nothing of the kind: it drops a commit, or keeps its changes
// for a new one, and only the content tells which (nothingLost).
//
// In the reflog of a worktree's HEAD (steps), the commits that a rebase wrote
// one by one are copies of commits the branch's own reflog names, also when
// the rebase was given up; they are left out.
func reflogCommits(reflog string, steps bool) (held, replaced []string) {
	swapped := false // the entry above replaced this one's commit
	for line := range strings.Lines(reflog) {
		id, text, _ := strings.Cut(strings.TrimSpace(line), " ")
		if id == "" {
			continue
		}
		action, _, _ := strings.Cut(text, ": ")
		if swapped {
			replaced = append(replaced, id)
		}
		swapped = action == "commit (amend)" || strings.HasSuffix(action, "(finish)")
		if steps && strings.HasSuffix(action, ")") && !strings.HasPrefix(action, "commit") {
			continue
		}
		held = append(held, id)
	}
	return held, replaced
}

// gitAnswer runs git in repo and answers with a command's trimmed output
// and exit code, -1 when it could not run or said more than is kept.
func gitAnswer(ctx context.Context, repo *gitRepo) func(args ...string) (string, int) {
	const limit = 1 << 20
	return func(args ...string) (string, int) {
		out, code, _, err := runGit(ctx, repo.git, repo.top, limit, args...)
		if err != nil || len(out) >= limit {
			return "", -1
		}
		return strings.TrimSpace(string(out)), code
	}
}

// nothingLost reports whether removing branch, and its copies on the remotes,
// loses no commit of held, the ones reflogs name. Each is in the history of
// one of merged, of a replaced one (reflogCommits), or of another branch or a
// tag; or its changes are all in one of merged, as after a reset that made
// several commits one. One that was reset away for good, or made on a detached
// HEAD, lives only in a reflog, and both go with the removal. Reflogs too long
// for one command line fail it, which keeps everything.
func nothingLost(git func(args ...string) (string, int), branch string, held, merged, replaced []string) bool {
	slices.Sort(held)
	held = slices.Compact(held)
	if len(held) == 0 {
		return true
	}
	args := append([]string{"rev-list"}, held...)
	args = append(append(append(args, "--not"), merged...), replaced...)
	out, code := git(append(args, "--exclude="+branch, "--branches", "--exclude=*/"+branch, "--remotes", "--tags")...)
	if code != 0 {
		return false
	}
	lost := map[string]bool{}
	for _, id := range strings.Fields(out) {
		lost[id] = true
	}
	held = slices.DeleteFunc(held, func(id string) bool { return !lost[id] })
	if len(held) == 0 {
		return true
	}
	// The newest of each line of work holds what the ones before it made.
	out, code = git(append([]string{"merge-base", "--independent"}, held...)...)
	heads := strings.Fields(out)
	if code != 0 || len(heads) == 0 || len(heads) > maxLostHeads {
		return false
	}
	return !slices.ContainsFunc(heads, func(head string) bool {
		return !slices.ContainsFunc(merged, func(target string) bool { return changesIn(git, head, target) })
	})
}

// workIn reports whether target has the work on tip. Either tip is an ancestor
// of target (a merge or fast-forward: its history has every commit), or, for a
// squash or a rebase, target already holds every change (changesIn).
func workIn(git func(args ...string) (string, int), tip, target string) bool {
	_, code := git("merge-base", "--is-ancestor", tip, target)
	return code == 0 || code == 1 && changesIn(git, tip, target)
}

// changesIn reports whether target holds every change tip made: tip differs
// from their merge base, and merging it into target (git merge-tree, which
// checks nothing out) is clean and gives exactly target's tree. A change that
// never landed, one made on tip after the merge, and one that target reverted
// or changed again each make that merge differ or conflict, so none passes.
func changesIn(git func(args ...string) (string, int), tip, target string) bool {
	base, code := git("merge-base", tip, target)
	if code != 0 || base == "" {
		return false
	}
	out, code := git("rev-parse", base+"^{tree}", tip+"^{tree}", target+"^{tree}")
	trees := strings.Fields(out)
	if code != 0 || len(trees) != 3 || trees[0] == trees[1] {
		return false
	}
	// merge-tree writes the merged tree's objects and nothing else: no
	// ref, index or file changes.
	drivers, code := git("config", "-z", "--name-only", "--get-regexp", ship.MergeDrivers)
	if code != 0 && code != 1 {
		return false
	}
	args := ship.MergeTree(drivers, target, tip)
	if args == nil {
		return false
	}
	out, code = git(args...)
	return code == 0 && firstLine(out) == trees[2]
}

// hostRound is one round of questions to the Git hosts. A host that took long to
// fail in it is silent: no other Project is to wait for it again.
type hostRound struct {
	mu     sync.Mutex
	silent map[string]bool
}

// ask runs do, which may take limit, unless host is silent; ok is false then.
func (r *hostRound) ask(ctx context.Context, host string, limit time.Duration, do func(context.Context) error) (ok bool, err error) {
	r.mu.Lock()
	silent := r.silent[host]
	r.mu.Unlock()
	if silent {
		return false, errors.New("the Git host did not answer")
	}
	started := time.Now()
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	if err = do(ctx); err != nil && time.Since(started) >= min(limit/4, 5*time.Second) {
		r.mu.Lock()
		defer r.mu.Unlock()
		if r.silent == nil {
			r.silent = map[string]bool{}
		}
		r.silent[host] = true
	}
	return true, err
}

// originHost is the host of origin in the repository of dir, "" when its
// address names none.
func originHost(ctx context.Context, dir string) string {
	remote, _ := gitText(ctx, dir, "remote", "get-url", "origin")
	host, _, _ := codehost.ParseRemote(remote)
	return host
}

// hostAsk is one branch to ask the host about: branch at tip, in the
// repository whose common git directory is repo, with a folder of it, dir.
type hostAsk struct{ repo, dir, branch, tip string }

// askHosts asks the host of each branch in asks for its requests and
// remembers the answers. A request that is merged proves the branch's work
// merged when it is from this repository, not from a fork, and its head is
// the branch's commit or has it in its history (somebody pushed one more
// commit on the host) or holds all its changes (the host rebased it). The
// branch it was merged into is fetched, so the refs on disk have the work too.
// The first failure of a repository's host ends the questions to it, and a
// silent host (hostRound) those of every repository on it.
func (m *Manager) askHosts(ctx context.Context, asks []hostAsk) {
	type asked struct {
		reqs []*codehost.Request
		err  error
	}
	answers := make([]asked, len(asks))
	var round hostRound
	limit := cmp.Or(m.worktrees.askTime, hostAskTime)
	hosts := map[string]string{}
	for _, a := range asks {
		if _, ok := hosts[a.repo]; !ok {
			hosts[a.repo] = originHost(ctx, a.dir)
		}
	}
	var mu sync.Mutex
	down := map[string]error{}
	slots := make(chan struct{}, hostAsksAtOnce)
	var wg sync.WaitGroup
	for i, a := range asks {
		slots <- struct{}{}
		mu.Lock()
		skip := down[a.repo] != nil || ctx.Err() != nil
		mu.Unlock()
		if skip {
			mu.Lock()
			answers[i].err = down[a.repo]
			mu.Unlock()
			if answers[i].err == nil {
				answers[i].err = ctx.Err()
			}
			<-slots
			continue
		}
		wg.Go(func() {
			defer func() { <-slots }()
			var reqs []*codehost.Request
			_, err := round.ask(ctx, hosts[a.repo], limit, func(ctx context.Context) error {
				repo, err := m.host.Repo(ctx, a.dir)
				if err == nil {
					reqs, err = repo.Requests(ctx, codehost.Any, a.branch, false)
				}
				return err
			})
			answers[i] = asked{reqs, err}
			if err != nil {
				log.Debug("requests of a branch not read", "branch", a.branch, "error", err)
				mu.Lock()
				down[a.repo] = err
				mu.Unlock()
			}
		})
	}
	wg.Wait()
	fetched := map[string]error{}
	fetch := func(ctx context.Context, a hostAsk, base string) error {
		key := a.repo + "\n" + base
		err, done := fetched[key]
		if !done {
			err = fetchBranch(ctx, a.dir, base)
			fetched[key] = err
		}
		return err
	}
	for i, a := range asks {
		answer := hostAnswer{tip: a.tip, at: m.now(), failed: answers[i].err != nil}
		if err := answers[i].err; errors.Is(err, codehost.ErrNoAccess) || errors.Is(err, codehost.ErrNoHost) {
			answer.mute = err.Error()
		}
		if !answer.failed {
			_, err := round.ask(ctx, hosts[a.repo], limit, func(ctx context.Context) error {
				return m.readAnswer(ctx, a, answers[i].reqs, fetch, &answer)
			})
			if err != nil {
				log.Info("merged work of a branch not fetched", "branch", a.branch, "error", err)
				answer.failed = true
			}
		}
		m.rememberHost(a, answer)
	}
}

func (m *Manager) rememberHost(a hostAsk, answer hostAnswer) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.worktrees.asked == nil {
		m.worktrees.asked = map[string]hostAnswer{}
	}
	m.worktrees.asked[a.repo+"\n"+a.branch] = answer
}

// readAnswer fills answer from reqs, the requests of a's branch, newest first.
// It fails when what the host merged cannot be fetched.
func (m *Manager) readAnswer(ctx context.Context, a hostAsk, reqs []*codehost.Request, fetch func(context.Context, hostAsk, string) error, answer *hostAnswer) error {
	// Before its commit is looked at: GitLab names none for a request it has
	// not read yet.
	if i := slices.IndexFunc(reqs, func(r *codehost.Request) bool { return r.State != codehost.Merged && r.State != codehost.Closed }); i >= 0 {
		answer.open, answer.url = reqs[i].Ref, reqs[i].URL
		return nil
	}
	reqs = slices.DeleteFunc(reqs, func(r *codehost.Request) bool { return r.State != codehost.Merged || !validCommit(r.Head) })
	if len(reqs) == 0 {
		return nil
	}
	req := reqs[max(0, slices.IndexFunc(reqs, func(r *codehost.Request) bool { return r.Head == a.tip }))]
	repo, _, err := openRepo(ctx, a.dir)
	if err != nil || repo == nil {
		return cmp.Or(err, errors.New("git could not read the repository"))
	}
	git := gitAnswer(ctx, repo)
	if err := fetchMissing(ctx, repo, req.Head); err != nil {
		return err
	}
	if req.Head != a.tip && !workIn(git, a.tip, req.Head) {
		if n, code := git("rev-list", "--count", a.tip, "--not", req.Head); code == 0 {
			if _, code := git("merge-base", "--is-ancestor", req.Head, a.tip); code == 0 {
				_, _ = fmt.Sscan(n, &answer.moved)
			}
		}
		return nil
	}
	// The Thread, used again, starts from the branch that has its work.
	def := readDefaultBranch(ctx, a.dir)
	into, err := keptIn(ctx, repo, def, req, func(branch string) error { return fetch(ctx, a, branch) })
	switch {
	case err != nil:
		return err
	case into == "":
		answer.lost = lostIn(req, def)
	default:
		answer.head, answer.into = req.Head, into
	}
	return nil
}

// fetchMissing fetches commit from origin when it is not here. It is not a
// ref: the host keeps the commit of a request when its branch is gone.
func fetchMissing(ctx context.Context, repo *gitRepo, commit string) error {
	if _, code := gitAnswer(ctx, repo)("cat-file", "-e", commit+"^{commit}"); code == 0 {
		return nil
	}
	_, err := runGitWrite(ctx, repo.top, nil, "fetch", "--no-tags", "--no-write-fetch-head", "origin", commit)
	return err
}

// keptIn is the branch on origin that has the work of the merged request req
// now: the one it was merged into, or when that is gone or was pushed back the
// default branch def. A stack of requests leaves such a branch behind, and so
// does one that was given up: then the work is nowhere else, and keptIn is "".
// fetch brings a branch of origin here.
func keptIn(ctx context.Context, repo *gitRepo, def string, req *codehost.Request, fetch func(branch string) error) (string, error) {
	err := fetch(req.Base)
	if err == nil {
		has, err := hasRequest(ctx, repo, req, req.Base)
		if has {
			return req.Base, nil
		}
		if err != nil {
			return "", err
		}
	}
	if def == "" || def == req.Base || fetch(def) != nil {
		return "", err
	}
	has, err := hasRequest(ctx, repo, req, def)
	if !has {
		return "", err
	}
	return def, nil
}

// lostIn says of a merged request that keptIn finds no branch with its work.
func lostIn(req *codehost.Request, def string) string {
	text := "merged into " + clipRunes(displaytext.Sanitize(req.Base), maxNameRunes) + ", which does not have the work on the remote now"
	if def != req.Base {
		text += ", and " + firstNonEmpty(def, "the default branch") + " does not have it"
	}
	return text
}

// hasRequest reports whether origin's branch, as fetched, has the work of the
// merged request req: the commit that the merge made, or all that its head has
// (workIn).
func hasRequest(ctx context.Context, repo *gitRepo, req *codehost.Request, branch string) (bool, error) {
	git, ref := gitAnswer(ctx, repo), "refs/remotes/origin/"+branch
	if validCommit(req.Landed) {
		if _, code := git("merge-base", "--is-ancestor", req.Landed, ref); code == 0 {
			return true, nil
		}
	}
	if err := fetchMissing(ctx, repo, req.Head); err != nil {
		return false, err
	}
	return workIn(git, req.Head, ref), nil
}

// askAbout asks the host about branch, which uam made in the repository
// holding dir, when it was pushed and the answer can be new (askDue).
func (m *Manager) askAbout(ctx context.Context, dir, branch string) {
	repo, _, err := openRepo(ctx, dir)
	if err != nil || repo == nil || !m.madeBranch(repo.common, branch) || !wasPushed(ctx, repo, branch) {
		return
	}
	tip := branchTip(ctx, repo, branch)
	if tip != "" && m.hostSaid(repo.common, branch).askDue(tip, true, false, m.now()) {
		m.askHosts(ctx, []hostAsk{{repo: repo.common, dir: dir, branch: branch, tip: tip}})
	}
}

// wasPushed reports whether branch was ever pushed to origin, by its
// remote-tracking ref, or its upstream once a fetch pruned that ref. Without a
// push there can be no request to ask the host about.
func wasPushed(ctx context.Context, repo *gitRepo, branch string) bool {
	up, _ := gitAnswer(ctx, repo)("for-each-ref", "--format=%(upstream)", "refs/heads/"+branch)
	return up == "refs/remotes/origin/"+branch || refExists(ctx, repo, "refs/remotes/origin/"+branch+"^{commit}")
}

// hostSaid is the host's last answer about branch in repo, nil when it was
// not asked.
func (m *Manager) hostSaid(repo, branch string) *hostAnswer {
	m.mu.Lock()
	defer m.mu.Unlock()
	if a, ok := m.worktrees.asked[repo+"\n"+branch]; ok {
		return &a
	}
	return nil
}

// askDue reports whether the host is to be asked about branch at tip again.
// That it was merged at this commit stays true. That nothing merged it holds
// for hostAskAgain, unless the branch's Thread is active, a request is open or
// the last question failed: each sweep asks then. The owner's own click (now)
// asks always.
func (a *hostAnswer) askDue(tip string, active, now bool, at time.Time) bool {
	switch {
	case a == nil || a.tip != tip:
		return true
	case a.head != "":
		return false
	}
	return now || active || a.open != "" || a.failed || at.Sub(a.at) >= hostAskAgain
}

// oldestAsks are the limit asks that were made longest ago, or never.
func (m *Manager) oldestAsks(asks []hostAsk, limit int) []hostAsk {
	m.mu.Lock()
	defer m.mu.Unlock()
	last := func(a hostAsk) time.Time { return m.worktrees.asked[a.repo+"\n"+a.branch].at }
	slices.SortStableFunc(asks, func(a, b hostAsk) int { return last(a).Compare(last(b)) })
	return asks[:min(len(asks), limit)]
}

// validCommit reports whether id, the host's word, is a full commit ID and so
// never an option to git.
func validCommit(id string) bool {
	return (len(id) == 40 || len(id) == 64) && strings.Trim(id, "0123456789abcdef") == ""
}
