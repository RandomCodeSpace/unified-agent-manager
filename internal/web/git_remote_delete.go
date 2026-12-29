package web

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"path"
	"slices"
	"strings"
	"sync"
	"time"

	"mvdan.cc/sh/v3/syntax"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/shell"
)

// The way through the git guard for a branch on a remote. The main agent of an
// Allow all Thread that is no automated run may delete a branch that is proven merged
// (deleteMergedRemote), and one that is not with the owner's approval for it
// (previewGit). In both cases uam runs the command it made itself, in the
// repository it read and for the commit it checked.

const (
	// remoteDeleteTime bounds what uam asks the remote and its host before one
	// deletion. No answer in that time is no proof.
	remoteDeleteTime = 20 * time.Second

	deleteRemoteAction = "delete_remote_branch"

	pushDeletes = gitGuardLead + "this push deletes branches on the remote (--delete or a :branch refspec); push your own branch by name and leave removing remote branches to the owner."
)

// remoteDelete is a git push that deletes branches of remote and does nothing
// else, in the repository of dir.
type remoteDelete struct {
	dir, remote string
	branches    []string
}

// readRemoteDelete reads use as a remoteDelete. ok is false for anything that
// uam does not read whole: another command beside it, a redirect, a variable,
// a word the shell computes, an option it does not know, or a refspec that
// pushes. folder is where the call starts.
func readRemoteDelete(use agentapi.ToolUse, folder string) (d remoteDelete, ok bool) {
	command, _ := use.Args["command"].(string)
	file, err := syntax.NewParser(syntax.Variant(syntax.LangBash)).Parse(strings.NewReader(command), "")
	if use.Tool != "bash" || err != nil || len(file.Stmts) != 1 {
		return d, false
	}
	stmt := file.Stmts[0]
	call, ok := stmt.Cmd.(*syntax.CallExpr)
	if !ok || stmt.Negated || stmt.Background || stmt.Coprocess || len(stmt.Redirs) > 0 || len(call.Assigns) > 0 {
		return d, false
	}
	words := make([]string, len(call.Args))
	for i, w := range call.Args {
		words[i] = shell.Literal(w.Parts)
	}
	if slices.Contains(words, "") || path.Base(words[0]) != "git" {
		return d, false
	}
	d.dir, words = folder, words[1:]
	if len(words) > 1 && words[0] == "-C" {
		d.dir, words = gitTargetDir(words[1], resolvedPath(rawJoin(folder, words[1]))), words[2:]
	}
	if len(words) == 0 || words[0] != "push" {
		return d, false
	}
	named := false // the refs are names to delete, not refspecs
	var refs []string
	for _, w := range words[1:] {
		switch {
		case w == "-d" || w == "--delete":
			named = true
		case w == "-q" || w == "--quiet":
		case strings.HasPrefix(w, "-"):
			return d, false
		default:
			refs = append(refs, w)
		}
	}
	if len(refs) < 2 || len(refs)-1 > maxRemoteDeletes {
		return d, false
	}
	d.remote = refs[0]
	for _, ref := range refs[1:] {
		name, colon := strings.CutPrefix(ref, ":")
		name = strings.TrimPrefix(name, "refs/heads/")
		if colon == named || name == "" || strings.HasPrefix(name, "refs/") {
			return d, false
		}
		if !slices.Contains(d.branches, name) {
			d.branches = append(d.branches, name)
		}
	}
	return d, true
}

// remoteRefs is what a remote itself says now, with the commits it names here.
type remoteRefs struct {
	repo      *gitRepo
	git       func(args ...string) (string, int)
	name, url string
	def       string            // its default branch
	at        map[string]string // the commit of def and of each branch asked for that is there
}

// errNoAnswer marks a remote that could not be asked now.
var errNoAnswer = errors.New("did not answer")

// readRemoteRefs asks remote for its default branch and for branches, and
// fetches their commits when one is not here. Its errors are for the agent, and
// for the owner in Settings.
func readRemoteRefs(ctx context.Context, repo *gitRepo, remote string, branches []string) (*remoteRefs, error) {
	r := &remoteRefs{repo: repo, git: gitAnswer(ctx, repo), name: remote, at: map[string]string{}}
	from, code := r.git("remote", "get-url", "--", remote)
	if code != 0 || from == "" {
		return nil, fmt.Errorf("%s has no remote %q in the list of git remote", repo.top, remote)
	}
	// What is read has to be what the push changes.
	to, code := r.git("remote", "get-url", "--push", "--all", "--", remote)
	if code != 0 || !sameRepository(from, to) {
		return nil, fmt.Errorf("the remote %q reads from one repository and pushes to another, so only the owner deletes its branches", remote)
	}
	r.url = from
	ask := []string{"HEAD"}
	for _, branch := range branches {
		if _, code := r.git("check-ref-format", "refs/heads/"+branch); code != 0 || !approvalPath(branch) {
			return nil, fmt.Errorf("%q is not a branch name", branch)
		}
		ask = append(ask, "refs/heads/"+branch)
	}
	silent := func(err error) error {
		return fmt.Errorf("the remote %q %w, so nothing is proven now: %s", remote, errNoAnswer, shortError(err))
	}
	tips, def, err := lsRemote(ctx, repo.top, remote, ask...)
	if err != nil {
		return nil, silent(err)
	}
	if def == "" || tips["HEAD"] == "" {
		return nil, fmt.Errorf("the remote %q does not say which branch is its default, so only the owner deletes its branches", remote)
	}
	r.def = def
	r.at[r.def] = tips["HEAD"]
	for _, branch := range branches {
		if tip := tips["refs/heads/"+branch]; tip != "" {
			r.at[branch] = tip
		}
	}
	if _, code := r.git(append([]string{"rev-list", "--no-walk"}, slices.Collect(maps.Values(r.at))...)...); code != 0 {
		fetch := []string{"fetch", "--no-tags", "--no-write-fetch-head", "--", remote}
		for branch := range r.at {
			fetch = append(fetch, "refs/heads/"+branch)
		}
		if _, err := runGitWrite(ctx, repo.top, nil, fetch...); err != nil {
			return nil, silent(err)
		}
	}
	return r, nil
}

// sameRepository reports whether two addresses name one repository, whatever
// the way to it: a remote can read over https and push over ssh.
func sameRepository(a, b string) bool {
	hostA, pathA, okA := codehost.ParseRemote(a)
	hostB, pathB, okB := codehost.ParseRemote(b)
	return a == b || okA && okB && hostA == hostB && strings.EqualFold(pathA, pathB) && remotePort(a) == remotePort(b)
}

// remotePort distinguishes services on the same host. Only the usual
// ports can stand for one another across protocols. The scp form has none.
func remotePort(remote string) string {
	u, err := url.Parse(strings.TrimSpace(remote))
	if err != nil || u.Port() == "" {
		return ""
	}
	switch at := u.Scheme + ":" + u.Port(); at {
	case "ssh:22", "https:443", "http:80":
		return ""
	default:
		return at
	}
}

// deletion is the command that deletes branches on r, each only while it is at
// the commit that was read: git compares it as it deletes.
func (r *remoteRefs) deletion(branches ...string) (string, error) {
	command, err := pinnedGit(r.repo)
	if err != nil {
		return "", err
	}
	command += " push"
	for _, branch := range branches {
		command += " --force-with-lease=" + shellQuote("refs/heads/"+branch+":"+r.at[branch])
	}
	command += " " + shellQuote(r.name)
	for _, branch := range branches {
		command += " " + shellQuote(":refs/heads/"+branch)
	}
	return command, nil
}

// staysOnRemote says why branch is not to be deleted on r, also with the
// owner's approval; "" when nothing forbids it.
func (m *Manager) staysOnRemote(ctx context.Context, s *webSession, r *remoteRefs, branch string) string {
	switch {
	case branch == r.def:
		return "it is the default branch"
	case r.at[branch] == "":
		return "there is no such branch on the remote. Leave it out"
	}
	type user struct{ name, dir string }
	var users []user
	m.mu.Lock()
	for _, o := range m.sessions {
		if o != s && !o.removed && o.stage == StageActive && (o.folder.branch == branch || o.folder.place != nil && o.folder.place.Branch == branch) {
			users = append(users, user{clipRunes(displaytext.Sanitize(firstNonEmpty(o.name, o.title, "another thread")), maxNameRunes), o.workdir})
		}
	}
	m.mu.Unlock()
	for _, u := range users {
		// A folder that cannot be read may be of this repository.
		other, _, err := openRepo(ctx, u.dir)
		if err == nil && other != nil && other.common != r.repo.common {
			if url, code := gitAnswer(ctx, other)("remote", "get-url", "origin"); code != 0 || !sameRepository(url, r.url) {
				continue
			}
		}
		return fmt.Sprintf("the thread “%s” works on it. Wait until that thread is settled", u.name)
	}
	return ""
}

// notMerged says why the work at head of branch does not count as merged on r now, ""
// when it does: its commit is in the default branch, or it is the head of a
// merged request from it whose work is still there (keptIn). While a request
// from it or into it is open it does not count, as GitHub closes such a request
// when the branch goes; so neither does it while the host cannot say, for a
// remote that is not origin, and for a fork on GitHub, whose requests are in the
// other repository. result is what that means for a branch uam wants to delete.
func (m *Manager) notMerged(ctx context.Context, r *remoteRefs, branch, head string) (why string, result remoteResult) {
	dir := r.repo.top
	_, code := r.git("merge-base", "--is-ancestor", head, r.at[r.def])
	missing := r.def + " does not have its last commit"
	unknown := missing + ", and "
	if code == 0 {
		unknown = r.def + " has its last commit, but "
	}
	isOrigin := func() bool {
		origin, code := r.git("remote", "get-url", "origin")
		return code == 0 && sameRepository(origin, r.url)
	}
	const notAsked = "UAM only asks the Git host of origin about requests"
	if !isOrigin() {
		return unknown + notAsked, remoteRefused
	}
	at, err := m.host.Repo(ctx, dir)
	var reqs, onTop []*codehost.Request
	if err == nil {
		reqs, err = at.Requests(ctx, codehost.Any, branch, false)
	}
	if err == nil {
		onTop, err = at.Requests(ctx, codehost.Open, branch, true)
	}
	if host, path, _ := codehost.ParseRemote(r.url); err == nil && host == "github.com" {
		var fork string
		if fork, err = m.host.GH(ctx, dir, "repo", "view", path, "--json", "isFork", "--jq", ".isFork"); err == nil && strings.TrimSpace(fork) != "false" {
			return unknown + "origin is a fork, and UAM does not see its requests in the other repository", remoteRefused
		}
	}
	switch {
	case !isOrigin(): // it changed during the questions: the answers are of another repository
		return unknown + notAsked, remoteRefused
	case errors.Is(err, codehost.ErrNoAccess), errors.Is(err, codehost.ErrNoHost):
		return unknown + err.Error(), remoteRefused
	case err != nil:
		return unknown + "the Git host did not answer", remoteFails
	case len(onTop) > 0:
		return onTop[0].Ref + " merges into it", remoteWaits
	}
	if i := slices.IndexFunc(reqs, func(req *codehost.Request) bool { return req.State == codehost.Open }); i >= 0 {
		return reqs[i].Ref + " is open", remoteWaits
	}
	if code == 0 {
		return "", remoteGone
	}
	why = missing
	for _, req := range reqs {
		switch {
		case req.State != codehost.Merged:
		case req.Head != head:
			why = "it moved after " + req.Ref + " was merged"
		default:
			into, err := keptIn(ctx, r.repo, r.def, req, func(branch string) error { return fetchBranch(ctx, dir, branch) })
			switch {
			case into != "":
				return "", remoteGone
			case err != nil:
				return unknown + "the remote did not answer", remoteFails
			}
			return "it was " + lostIn(req, r.def), remoteWaits
		}
	}
	return why, remoteWaits
}

// deleteMergedRemote answers a push that the guard refuses because it deletes
// branches on a remote: with the arguments of the command that deletes exactly
// what was checked when every branch is proven merged, else with the refusal.
func (m *Manager) deleteMergedRemote(ctx context.Context, s *webSession, use agentapi.ToolUse) (args map[string]any, deny string) {
	m.mu.Lock()
	folder, stop := cmp.Or(use.Workdir, s.workdir), s.stop.seq
	declined := maps.Clone(s.asks.declined)
	m.mu.Unlock()
	d, ok := readRemoteDelete(use, folder)
	if !ok {
		return nil, gitGuardLead + fmt.Sprintf("a merged branch may go, but name each branch: run git push <remote> --delete <branch> alone in one bash call, with up to %d plain names and no other command, option, variable, loop or redirect. For another folder, start with git -C <folder> push.", maxRemoteDeletes)
	}
	ctx, cancel := context.WithTimeout(ctx, remoteDeleteTime)
	defer cancel()
	repo, _, err := openRepo(ctx, d.dir)
	if err != nil || repo == nil {
		return nil, gitGuardLead + "UAM could not read a Git repository in " + d.dir + "."
	}
	refs, err := readRemoteRefs(ctx, repo, d.remote, d.branches)
	if err != nil {
		return nil, gitGuardLead + err.Error() + "."
	}
	stays, unproven := make([]string, len(d.branches)), make([]string, len(d.branches))
	slots := make(chan struct{}, hostAsksAtOnce)
	var wg sync.WaitGroup
	for i, branch := range d.branches {
		slots <- struct{}{}
		wg.Go(func() {
			defer func() { <-slots }()
			if stays[i] = m.staysOnRemote(ctx, s, refs, branch); stays[i] != "" {
				return
			}
			if declined[deleteRemoteAction+"\x00"+d.remote+"/"+branch] {
				stays[i] = "the owner declined to delete it"
				return
			}
			unproven[i], _ = m.notMerged(ctx, refs, branch, refs.at[branch])
		})
	}
	wg.Wait()
	refusal, next := "", ""
	for i, branch := range d.branches {
		if why := stays[i] + unproven[i]; why != "" {
			refusal += fmt.Sprintf(" %q stays: %s.", branch, why)
		}
		if unproven[i] != "" {
			next = fmt.Sprintf(" UAM lets only merged branches go by themselves. If the owner's goal requires more, ask once for each branch with %s: action %s, target %s/<branch>.", approvalTool.Name, deleteRemoteAction, d.remote)
		}
	}
	if refusal != "" {
		return nil, gitGuardLead + "nothing was deleted." + refusal + next
	}
	command, err := refs.deletion(d.branches...)
	if err != nil {
		return nil, gitGuardLead + err.Error() + "."
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if !s.allowAllAgent(use.AgentID) || s.stop.seq != stop {
		return nil, pushDeletes
	}
	args = maps.Clone(use.Args)
	args["command"] = command
	return args, ""
}

// remoteDeleteReason is what the card of an approval says beside the loss: why
// uam does not let the branch go by itself. One that may go needs no approval.
func (m *Manager) remoteDeleteReason(ctx context.Context, a *ownerApproval) (string, error) {
	remote, branch, _ := strings.Cut(a.Target, "/")
	ctx, cancel := context.WithTimeout(ctx, remoteDeleteTime)
	defer cancel()
	repo, _, err := openRepo(ctx, a.dir)
	if err != nil || repo == nil {
		return "", errGitPreview
	}
	refs, err := readRemoteRefs(ctx, repo, remote, []string{branch})
	if err != nil {
		return "", err
	}
	why, _ := m.notMerged(ctx, refs, branch, refs.at[branch])
	if why == "" {
		return "", fmt.Errorf("the branch is merged and needs no approval. Run git push %s --delete %s alone in one bash call", remote, branch)
	}
	return "UAM does not delete it by itself: " + why + ".", nil
}
