package web

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// shipHost is a pull or merge request on a host with a real repository: gh,
// and glab with GitLab's API, answer from it, and git reaches it over ssh.
type shipHost struct {
	t      *testing.T
	github bool
	ts     *testServer
	m      *Manager
	conv   *agenttest.Conversation
	id     string
	wt     string // the Thread's worktree
	repo   string // the Project's folder
	branch string
	bare   string // the repository on the host
	host   string // a checkout of it, for what others push
	// now is what later moved uam's clock to, nil for the real time.
	now atomic.Pointer[time.Time]

	mu     sync.Mutex
	calls  []string
	state  string // "" before it is opened, opened, merged or closed
	base   string
	status string // GitLab's detailed_merge_status
	checks string // success, failed, running or "" for none
	review string // GitHub's reviewDecision
	open   bool   // an unresolved discussion by a member
	noted  bool   // there was one, which GitLab still counts
	asks   string // the state of a member's latest review on GitHub
	other  string // a GitLab pipeline's commit when it is not the head
	lose   bool   // an update of the branch drops the last commit
	run    int    // the pipeline of the head, a new one for each push
	job    string // the failed job's name; unit when empty
	going  bool   // GitHub's list still has a run that has not finished
	late   bool   // GitHub lists no run of the head yet
	merged bool   // the GitLab pipeline is one of the merged result
	of     string // the head that this result was made of, when it is an older one
	slow   bool   // a merge the host took is not finished
	down   bool   // git cannot reach the host: a read is meant to fail
	// changed is when set changed something last.
	changed time.Time
	reads   int    // how often GitLab was asked for requests, or for this one
	refuse  string // the status GitLab answers with instead, and its Retry-After
	after   string
	newer   string // the base of a newer request from the same branch
	wants   string // the state of a reviewer on GitLab
	// broken is the start of the git command that ends without an answer, once,
	// after skip others that start so.
	broken string
	skip   int
	// tip is the request's head once merged, when its branch may be gone, and
	// landed the commit that the merge made.
	tip    string
	landed string
	forked bool // origin is a fork on GitHub
	fork   bool // the request is from a fork
	onTop  bool // an open request merges into the branch
	second bool // the branch has another request, still open
	unread bool // GitLab names no commit for that one yet
	hidden bool // the list of all requests is too long to have that one
	// taken is the head GitLab's request still has while a push is taken in, and
	// listed the one its list of requests has, which it keeps for hours.
	taken, listed string
	// fail is what a command of that name answers with.
	fail map[string]error
}

const shipRepoPath = "o/r"

// newShipHost is a Thread in its own worktree of a repository whose origin
// is the host, with work it has not committed.
func newShipHost(t *testing.T, github bool) *shipHost {
	t.Helper()
	return newShipHostWith(t, github, agenttest.NewProvider("fake", allCaps))
}

func newShipHostWith(t *testing.T, github bool, prov *agenttest.Provider) *shipHost {
	t.Helper()
	root := t.TempDir()
	h := &shipHost{t: t, github: github, bare: filepath.Join(root, "remote.git"), host: filepath.Join(root, "host"), base: "main", status: "mergeable", checks: "success", fail: map[string]error{}}
	h.repo = worktreeRepo(t)
	gitIn(t, h.repo, "clone", "-q", "--bare", h.repo, h.bare)
	gitIn(t, h.repo, "clone", "-q", h.bare, h.host)
	writeGitIdentity(t, h.host)
	ssh := filepath.Join(root, "ssh")
	noErr(t, os.WriteFile(ssh, []byte("#!/bin/sh\nfor cmd; do :; done\nexec ${cmd%% *} '"+h.bare+"'\n"), 0o755))
	for _, repo := range []string{h.repo, h.bare, h.host} {
		gitIn(t, repo, "config", "gc.auto", "0") // for uam's own git too
	}
	server := "git@gitlab.example.com:"
	if github {
		server = "git@github.com:"
	}
	gitIn(t, h.repo, "config", "core.sshCommand", ssh)
	gitIn(t, h.repo, "remote", "add", "origin", server+shipRepoPath+".git")
	gitIn(t, h.repo, "fetch", "-q", "origin")
	gitIn(t, h.repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	h.start(openTestStore(t), prov)
	srv, err := NewServer(ServerConfig{Manager: h.m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	h.ts = &testServer{srv: srv, m: h.m, prov: prov}
	if _, err := h.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"ship": true}}); err != nil {
		t.Fatal(err)
	}
	sum, _ := worktreeThread(t, h.ts, h.repo, "main")
	h.id, h.wt, h.branch, h.conv = sum.ID, sum.Worktree.Path, sum.Worktree.Branch, h.ts.prov.Last()
	writeRepoFile(t, h.wt, "work.txt", "work\n")
	return h
}

// start starts a Manager on st that reaches the host. githubLoop does not
// run in it: the test makes each pass.
func (h *shipHost) start(st *store.Store, prov *agenttest.Provider) {
	// Its owner read long ago that uam deletes branches on origin. A test can
	// start it again on a full disk.
	if cfg, err := st.Load(); err != nil || cfg.WebSettings.RemoteNoticeAt.IsZero() {
		noErr(h.t, st.Update(func(cfg *store.Config) error {
			cfg.WebSettings.RemoteNoticeAt, cfg.WebSettings.RemoteNoticeClosed = time.Unix(1, 0), true
			return nil
		}))
	}
	m := NewManager(st, []agentapi.Provider{prov})
	m.review.first, m.review.every = 0, 0
	m.now = h.clock
	m.review.git = h.git
	h.m = m
	m.useGH(func(_ context.Context, _ string, args ...string) (string, error) { return h.gh(args) })
	m.useGlab(func(_ context.Context, _ string, _ []string, args ...string) (string, error) { return h.glab(args) })
	srv := httptest.NewServer(http.HandlerFunc(h.gitLab))
	h.t.Cleanup(srv.Close)
	api := gitLabTestClient(srv)
	api.now = h.clock
	m.glab.useClient(api)
	noErr(h.t, m.Start(context.Background()))
	h.t.Cleanup(func() { _ = m.Shutdown(context.Background()) })
}

// git is uam's git, but for the one command that is broken.
func (h *shipHost) git(ctx context.Context, repo *gitRepo, args ...string) ([]byte, int, string, error) {
	h.mu.Lock()
	hit := h.broken != "" && strings.HasPrefix(strings.Join(args, " "), h.broken)
	if hit && h.skip > 0 {
		h.skip--
		hit = false
	}
	if hit {
		h.broken = ""
	}
	h.mu.Unlock()
	if hit {
		return nil, -1, "", nil // killed
	}
	return runGit(ctx, repo.git, repo.top, 1<<20, args...)
}

func (h *shipHost) set(change func(h *shipHost)) {
	h.mu.Lock()
	defer h.mu.Unlock()
	change(h)
	h.changed = h.clock()
}

// resolve has the request's review thread open or not. GitLab counts the note
// all the same, and can leave the date of the request as it is.
func (h *shipHost) resolve(open bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.noted, h.open = true, open
}

// ran counts the commands that started with prefix.
func (h *shipHost) ran(prefix string) int {
	h.mu.Lock()
	defer h.mu.Unlock()
	n := 0
	for _, c := range h.calls {
		if strings.HasPrefix(c, prefix) {
			n++
		}
	}
	return n
}

func (h *shipHost) rev(ref string) string { return gitOutput(h.t, h.bare, "rev-parse", ref) }

func (h *shipHost) head() string {
	if h.tip != "" {
		return h.tip
	}
	return h.rev("refs/heads/" + h.branch)
}

// onHost runs change in a checkout of branch on the host and pushes it.
func (h *shipHost) onHost(branch string, change func(dir string)) {
	h.t.Helper()
	gitIn(h.t, h.host, "fetch", "-q", "origin")
	gitIn(h.t, h.host, "switch", "-q", "-C", branch, "origin/"+branch)
	change(h.host)
	gitIn(h.t, h.host, "push", "-q", "--force", "origin", "HEAD:"+branch)
}

// merge squash-merges the request, as either host does.
func (h *shipHost) merge() {
	if h.slow {
		return
	}
	h.tip = h.head()
	h.onHost(h.base, func(dir string) { squashInto(h.t, dir, "origin/"+h.branch) })
	h.state, h.landed = "merged", h.rev("refs/heads/"+h.base)
}

// update brings the request's branch up to date with its base: a rebase on
// GitLab, a merge on GitHub.
func (h *shipHost) update() {
	h.onHost(h.branch, func(dir string) {
		if h.github {
			gitIn(h.t, dir, "merge", "-q", "--no-ff", "-m", "update", "origin/"+h.base)
			return
		}
		if h.lose {
			gitIn(h.t, dir, "reset", "-q", "--hard", "HEAD~1")
		}
		gitIn(h.t, dir, "rebase", "-q", "origin/"+h.base)
	})
	h.status = "mergeable"
}

func (h *shipHost) gh(args []string) (string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	line := strings.Join(args, " ")
	h.calls = append(h.calls, line)
	for name, err := range h.fail {
		if err != nil && strings.HasPrefix(line, name) {
			return "", err
		}
	}
	js := func(v any) (string, error) { out, err := json.Marshal(v); return string(out), err }
	check := map[string]any{"name": "unit", "workflowName": "CI", "startedAt": "2026-01-02T00:00:00Z", "status": "COMPLETED", "conclusion": map[string]string{"success": "SUCCESS", "failed": "FAILURE"}[h.checks]}
	switch {
	case strings.HasPrefix(line, "pr list") && strings.Contains(line, "--base "):
		if !h.onTop {
			return "[]", nil
		}
		return js([]any{map[string]any{"number": 20, "url": "https://github.com/o/r/pull/20", "state": "OPEN", "headRefOid": h.rev("main"), "baseRefName": h.branch}})
	case strings.HasPrefix(line, "pr list"):
		want := map[string]string{"opened": "open"}[h.state]
		if want == "" {
			want = h.state
		}
		list := []any{}
		if h.state != "" && (strings.Contains(line, "--state "+want+" ") || strings.Contains(line, "--state all ")) {
			list = append(list, map[string]any{"number": 12, "url": "https://github.com/o/r/pull/12", "state": strings.ToUpper(want), "headRefOid": h.head(), "baseRefName": h.base, "isCrossRepository": h.fork, "mergeCommit": map[string]string{"oid": h.landed}})
		}
		if h.second && (!h.hidden || !strings.Contains(line, "--state all ")) {
			list = append([]any{map[string]any{"number": 14, "url": "https://github.com/o/r/pull/14", "state": "OPEN", "headRefOid": h.head(), "baseRefName": "main"}}, list...)
		}
		if h.newer != "" && len(list) > 0 {
			list = append([]any{map[string]any{"number": 13, "url": "https://github.com/o/r/pull/13", "headRefOid": h.head(), "baseRefName": h.newer}}, list...)
		}
		return js(list)
	case strings.HasPrefix(line, "repo view o/r --json isFork"):
		return strconv.FormatBool(h.forked) + "\n", nil
	case strings.HasPrefix(line, "api graphql"):
		threads := []any{}
		if h.open {
			threads = append(threads, map[string]any{"path": "work.txt", "line": 1, "comments": map[string]any{"nodes": []any{map[string]any{"id": "c1", "author": map[string]string{"login": "alice"}, "authorAssociation": "MEMBER", "body": "Say why."}}}})
		}
		reviews := []any{}
		if h.asks != "" {
			reviews = append(reviews, map[string]any{"id": "r1", "author": map[string]string{"login": "alice"}, "authorAssociation": "MEMBER", "state": h.asks})
		}
		page := map[string]bool{"hasNextPage": false}
		return js(map[string]any{"data": map[string]any{"viewer": map[string]string{"login": "me"}, "repository": map[string]any{"pullRequest": map[string]any{
			"reviewThreads": map[string]any{"nodes": threads, "pageInfo": page}, "latestReviews": map[string]any{"nodes": reviews, "pageInfo": page}}}}})
	case strings.HasSuffix(line, "/permission"):
		return `{"permission":"write","role_name":"write"}`, nil
	case strings.HasPrefix(line, "pr view 12"):
		merge := map[string]string{"mergeable": "CLEAN", "need_rebase": "BEHIND", "conflict": "DIRTY", "checking": "UNKNOWN", "draft_status": "DRAFT"}[h.status]
		if merge == "" {
			merge = "BLOCKED"
		}
		checks := []any{map[string]any{"name": "unit", "workflowName": "CI", "startedAt": "2026-01-01T00:00:00Z", "status": "COMPLETED", "conclusion": "CANCELLED"}, check}
		switch h.checks {
		case "":
			checks = nil
		case "running":
			// It has not started: gh gives it no time and no conclusion.
			check["status"], check["startedAt"] = "QUEUED", "0001-01-01T00:00:00Z"
		}
		return js(map[string]any{"state": map[string]string{"opened": "OPEN", "merged": "MERGED", "closed": "CLOSED"}[h.state], "headRefOid": h.head(), "baseRefName": h.base,
			"isDraft": h.status == "draft_status", "mergeStateStatus": merge, "reviewDecision": h.review, "statusCheckRollup": checks})
	case line == "pr merge 12 --repo o/r --squash --match-head-commit "+h.head():
		h.merge()
		return "", nil
	case line == "api --method PUT repos/o/r/pulls/12/update-branch -f expected_head_sha="+h.head():
		h.update()
		return `{"message":"Updating pull request branch."}`, nil
	case strings.HasPrefix(line, "run list") && h.late:
		return "[]", nil
	case strings.HasPrefix(line, "run list") && h.going:
		return `[{"databaseId":77,"attempt":2,"status":"in_progress"}]`, nil
	case strings.HasPrefix(line, "run list"):
		return js([]any{map[string]any{"databaseId": 77, "attempt": 1, "status": "completed", "conclusion": map[string]string{"failed": "failure", "success": "success"}[h.checks], "workflowName": "CI", "url": "https://github.com/o/r/actions/runs/77"}})
	case strings.HasPrefix(line, "run view 77") && strings.Contains(line, "--log-failed"):
		return "--- FAIL: TestWork\n", nil
	case strings.HasPrefix(line, "run view 77"):
		return js(map[string]any{"jobs": []any{map[string]any{"name": cmp.Or(h.job, "unit"), "conclusion": "failure"}}})
	}
	return "", fmt.Errorf("unexpected gh %s", line)
}

func (h *shipHost) glab(args []string) (string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	line := strings.Join(args, " ")
	h.calls = append(h.calls, line)
	const repo = "https://gitlab.example.com/" + shipRepoPath
	for name, err := range h.fail {
		if err != nil && strings.HasPrefix(line, name) {
			return "", err
		}
	}
	switch line {
	case "mr rebase 5 --repo " + repo:
		h.update()
	case "mr merge 5 --repo " + repo + " --squash --sha " + h.head() + " --auto-merge --yes":
		h.merge()
	default:
		return "", fmt.Errorf("unexpected glab %s", line)
	}
	return "", nil
}

// gitLab is the host's API as GitLab has it. Its pipeline is a merge request
// pipeline, which the monitor's branch query does not find.
func (h *shipHost) gitLab(w http.ResponseWriter, r *http.Request) {
	h.mu.Lock()
	defer h.mu.Unlock()
	endpoint := strings.TrimPrefix(r.URL.RequestURI(), "/api/v4/")
	send := func(v any) { _ = json.NewEncoder(w).Encode(v) }
	project := "projects/o%2Fr"
	if strings.HasPrefix(endpoint, project+"/merge_requests?") || endpoint == project+"/merge_requests/5" {
		h.reads++
	}
	if h.refuse != "" {
		if h.after != "" {
			w.Header().Set("Retry-After", h.after)
		}
		code, _ := strconv.Atoi(h.refuse)
		w.WriteHeader(code)
		return
	}
	if err := h.fail["pr list"]; err != nil {
		code := http.StatusInternalServerError
		if strings.Contains(err.Error(), "sign") || strings.Contains(err.Error(), "auth login") {
			code = http.StatusForbidden
		}
		w.WriteHeader(code)
		return
	}
	pipeline := func() map[string]any {
		ref := "refs/merge-requests/5/head"
		if h.merged {
			ref = "refs/merge-requests/5/merge"
		}
		return map[string]any{"web_url": "https://gitlab.example.com/o/r/-/pipelines/91", "id": 90 + h.run, "project_id": 42, "status": h.checks, "sha": cmp.Or(h.other, h.taken, h.head()), "ref": ref}
	}
	row := func(iid int, state, base string) map[string]any {
		return map[string]any{"iid": iid, "web_url": fmt.Sprintf("https://gitlab.example.com/o/r/-/merge_requests/%d", iid), "state": state, "source_project_id": 42, "target_project_id": 42, "source_branch": h.branch, "target_branch": base, "updated_at": h.changed.UTC().Format(time.RFC3339)}
	}
	switch {
	case endpoint == project:
		send(map[string]any{"id": 42, "path_with_namespace": shipRepoPath})
	case h.other != "" && endpoint == project+"/repository/commits/"+h.other:
		send(map[string]any{"parent_ids": []string{h.rev("main"), cmp.Or(h.of, h.head())}})
	case endpoint == "user":
		send(map[string]any{"username": "me"})
	case strings.HasPrefix(endpoint, project+"/merge_requests?") && strings.Contains(endpoint, "target_branch="):
		list := []any{}
		if h.onTop {
			list = append(list, map[string]any{"iid": 20, "web_url": "https://gitlab.example.com/o/r/-/merge_requests/20", "state": "opened", "sha": h.rev("main"), "source_project_id": 42, "target_project_id": 42, "target_branch": h.branch})
		}
		send(list)
	case strings.HasPrefix(endpoint, project+"/merge_requests?"):
		list := []any{}
		if h.hidden && strings.Contains(endpoint, "state=all&") && !strings.Contains(endpoint, "updated_after=") {
			for iid := range gitLabPageSize - 1 {
				list = append(list, row(1000+iid, "closed", "main"))
			}
		} else if h.second {
			second := row(14, "opened", "main")
			if second["sha"] = h.head(); h.unread {
				second["sha"] = nil
			}
			list = append(list, second)
		}
		if h.newer != "" && h.state == "opened" && strings.Contains(endpoint, "state=opened&") {
			newer := row(6, "opened", h.newer)
			newer["sha"] = cmp.Or(h.listed, h.taken, h.head())
			list = append(list, newer)
		}
		if h.state != "" && (strings.Contains(endpoint, "state="+h.state+"&") || strings.Contains(endpoint, "state=all&")) {
			mr := row(5, h.state, h.base)
			if h.fork {
				mr["source_project_id"] = 43
			}
			mr["sha"], mr["merge_commit_sha"] = cmp.Or(h.listed, h.taken, h.head()), h.landed
			list = append(list, mr)
		}
		send(list)
	case strings.HasPrefix(endpoint, project+"/merge_requests/5/discussions"):
		list := []any{}
		if h.open {
			list = append(list, map[string]any{"notes": []any{map[string]any{"id": 31, "body": "Say why.", "author": map[string]any{"id": 7, "username": "bob"}, "resolvable": true}}})
		}
		send(list)
	case strings.HasPrefix(endpoint, project+"/merge_requests/5/reviewers"):
		list := []any{}
		if h.wants != "" {
			list = append(list, map[string]any{"user": map[string]any{"username": "ann", "state": "active"}, "state": "reviewed"}, map[string]any{"user": map[string]any{"username": "bob", "state": "active"}, "state": h.wants})
		}
		send(list)
	case strings.HasPrefix(endpoint, project+"/members/all/"):
		send(map[string]any{"access_level": 30})
	case endpoint == project+"/merge_requests/5":
		view := row(5, h.state, h.base)
		view["sha"], view["detailed_merge_status"] = cmp.Or(h.taken, h.head()), h.status
		view["user_notes_count"] = b2i(h.noted || h.open)
		if h.checks != "" {
			view["head_pipeline"] = pipeline()
		}
		send(view)
	case endpoint == fmt.Sprintf("projects/42/pipelines/%d", 90+h.run):
		send(pipeline())
	case strings.HasPrefix(endpoint, fmt.Sprintf("projects/42/pipelines/%d/jobs", 90+h.run)):
		send([]any{map[string]any{"id": 1, "name": cmp.Or(h.job, "unit"), "status": "failed", "failure_reason": "script_failure", "pipeline": pipeline()}})
	case endpoint == "projects/42/jobs/1/trace":
		_, _ = io.WriteString(w, "FAIL: TestWork\n")
	case strings.HasPrefix(endpoint, "projects/42/"):
		send([]any{})
	default:
		http.NotFound(w, r)
	}
}

// ship clicks Ship and returns the prompts the agent had before.
func (h *shipHost) ship(merge bool) {
	h.t.Helper()
	_, err := h.m.Ship(h.t.Context(), h.id, merge)
	noErr(h.t, err)
}

func (h *shipHost) view() ShipView { return summaryOf(h.t, h.m, h.id).Ship }

// refresh has the next pass read the Ship, as after a click.
func (h *shipHost) refresh() {
	h.m.mu.Lock()
	defer h.m.mu.Unlock()
	h.m.askShipLocked(h.m.sessions[h.id])
}

// read reads the Ship once.
func (h *shipHost) read() {
	h.refresh()
	h.m.shipPass(h.t.Context())
}

// pass is read, too. A read that failed though the host did not refuse
// it, as a git command can on a busy machine, is made again at once.
func (h *shipHost) pass() {
	for range 3 {
		h.read()
		h.mu.Lock()
		refused := h.refuse != "" || h.fail["pr list"] != nil || h.down
		h.mu.Unlock()
		h.m.mu.Lock()
		s := h.m.sessions[h.id]
		again := !refused && s != nil && s.ship.errs > 0
		if again {
			s.ship.errs, s.ship.holdUntil = 0, time.Time{}
		}
		h.m.mu.Unlock()
		if !again {
			return
		}
	}
}

func (h *shipHost) want(state, reason string) {
	h.t.Helper()
	h.pass()
	h.refresh()
	h.m.reviewPass(h.t.Context())
	if v := h.view(); v.State != state || !strings.Contains(v.Reason, reason) || reason == "" && v.Reason != "" {
		h.t.Fatalf("ship = %+v, want %s %q", v, state, reason)
	}
}

// turn waits for the agent's nth message, does work in the worktree as its
// turn, and returns the message.
func (h *shipHost) turn(n int, work func()) string {
	h.t.Helper()
	waitUntil(h.t, fmt.Sprintf("message %d", n), func() bool { return len(sentTexts(h.conv)) == n })
	h.conv.EmitTurn(agentapi.TurnWorking, "")
	if work != nil {
		work()
	}
	h.conv.EmitTurn(agentapi.TurnCompleted, "")
	waitIdle(h.t, h.m, h.id)
	return sentTexts(h.conv)[n-1]
}

// openRequest is the agent's opening turn: commit, push, open. It ends with a
// reply, which no later turn may be judged by.
func (h *shipHost) openRequest() string {
	h.t.Helper()
	return h.turn(1, func() {
		h.push("work.txt", "work\n")
		h.set(func(h *shipHost) { h.state = "opened" })
		h.says("I opened the request.")
	})
}

// says ends the agent's turn with text.
func (h *shipHost) says(text string) {
	h.conv.EmitItem(agentapi.Item{ID: fmt.Sprintf("reply-%d", len(sentTexts(h.conv))), Kind: agentapi.ItemAssistant, Text: text})
}

func (h *shipHost) push(name, text string) {
	h.t.Helper()
	commitFile(h.t, h.wt, name, text)
	gitIn(h.t, h.wt, "push", "-q", "-u", "origin", h.branch)
	h.set(func(h *shipHost) { h.run++ })
}

// clock is uam's clock. It is set before the Manager starts, as its loops
// read it.
func (h *shipHost) clock() time.Time {
	if now := h.now.Load(); now != nil {
		return *now
	}
	return time.Now()
}

// later moves uam's clock.
func (h *shipHost) later(d time.Duration) { h.now.Store(new(h.clock().Add(d))) }

func bothHosts(t *testing.T, test func(t *testing.T, h *shipHost)) {
	for name, github := range map[string]bool{"GitHub": true, "GitLab": false} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			test(t, newShipHost(t, github))
		})
	}
}

// One click: the agent opens the request, uam merges it once its checks pass,
// fetches the base, and the merged-work sweep takes the worktree and branch.
// Every server-wide switch is off.
func TestShipMergesAndCleansUp(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		if base := summaryOf(t, h.m, h.id).ShipBase; base != "main" {
			t.Fatalf("ship base = %q", base)
		}
		h.ship(true)
		if v := h.view(); v.State != shipOpening || !v.Merge || v.Base != "main" {
			t.Fatalf("after the click = %+v", v)
		}
		if _, err := h.m.Ship(t.Context(), h.id, true); statusOf(err) != http.StatusConflict {
			t.Fatalf("a second click = %v", err)
		}
		h.set(func(h *shipHost) { h.checks = "running" })
		request := "a merge request into main"
		if h.github {
			request = "a pull request into main"
		}
		if text := h.openRequest(); !strings.Contains(text, request) || !strings.Contains(text, "`git push -u origin "+h.branch+"`") || !strings.Contains(text, "do not merge it yourself") {
			t.Fatalf("message = %s", text)
		}
		h.want(shipChecks, "")
		if v := h.view(); v.Ref == "" || v.URL == "" {
			t.Fatalf("the request is not named: %+v", v)
		}
		h.m.noteMergeRequest(h.id, []GitLabMergeRequest{{IID: 5, State: "opened"}})
		h.set(func(h *shipHost) { h.checks = "success" })
		h.later(shipGrace)
		h.pass()
		got := summaryOf(t, h.m, h.id)
		if !h.github && got.MergeRequest.State != "merged" {
			t.Fatalf("the request of the settled Thread is %+v", got.MergeRequest)
		}
		if got.Ship.State != shipMerged || got.Stage != StageSettled || got.SettledBy != settledByMerged || got.ShipBase != "" {
			t.Fatalf("after the merge = %+v, stage %q by %q", got.Ship, got.Stage, got.SettledBy)
		}
		waitUntil(t, "the worktree and branch to go", func() bool { return worktreeGone(h.wt) && !branchExists(t, h.repo, h.branch) })
		if n := h.ran("pr merge") + h.ran("mr merge"); n != 1 || len(sentTexts(h.conv)) != 1 {
			t.Fatalf("%d merges, messages %q", n, sentTexts(h.conv))
		}
		d, err := h.m.Detail(h.id)
		noErr(t, err)
		if !slices.ContainsFunc(d.Items, func(it agentapi.Item) bool {
			return it.Kind == agentapi.ItemNotice && strings.HasSuffix(it.Text, " is merged into main.")
		}) {
			t.Fatalf("no merge note in %+v", d.Items)
		}
		// The page shows the message as uam's caption, not as the owner's words.
		if tt := d.TurnTimings; len(tt) != 1 || tt[0].UAMPrompt != "ship" {
			t.Fatalf("turns = %+v", tt)
		}
	})
}

// While nobody knows whether the owner's last message arrived, its Ship merges
// nothing and then tells them. It goes on by itself once the conversation shows
// the message, or after their next one.
func TestShipWaitsForTheOutcomeOfAMessage(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"it shows", "it shows before the call failed", "the next message", "another click"} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			h := newShipHost(t, true)
			h.push("work.txt", "work\n")
			h.set(func(h *shipHost) { h.state, h.checks = "opened", "running" })
			h.ship(true)
			h.want(shipChecks, "")
			show := func() {
				h.conv.EmitItem(agentapi.Item{ID: "u1", Kind: agentapi.ItemUser, Text: "not yet", Time: h.clock()})
			}
			early := how == "it shows before the call failed"
			h.conv.SetSendHook(func(context.Context, string) error {
				if early {
					h.conv.EmitTurn(agentapi.TurnWorking, "")
					show()
				}
				return fmt.Errorf("%w: timed out", agentapi.ErrSubmissionUncertain)
			})
			want := SubmissionUncertain
			if early {
				want = SubmissionAccepted
			}
			mustSubmit(t, h.m, h.id, "not yet", mustUUID(t), ModeSend, want)
			h.conv.SetSendHook(nil)
			h.set(func(h *shipHost) { h.checks = "success" })
			h.later(shipGrace)
			if early {
				h.conv.EmitTurn(agentapi.TurnCompleted, "")
				waitIdle(t, h.m, h.id)
			} else {
				h.want(shipChecks, "")
				h.later(shipOpenWait)
				h.want(shipNeedsYou, "not known whether the last message arrived")
				if n := h.ran("pr merge"); n != 0 {
					t.Fatalf("%d merges", n)
				}
			}
			switch how {
			case "it shows":
				h.conv.EmitTurn(agentapi.TurnWorking, "")
				show()
				h.conv.EmitTurn(agentapi.TurnCompleted, "")
				if last := detail(t, h.m, h.id).LastSubmission; last == nil || last.Status != SubmissionAccepted || last.Error != "" {
					t.Fatalf("last = %+v", last)
				}
			case "the next message":
				mustSubmit(t, h.m, h.id, "go on", mustUUID(t), ModeSend, SubmissionAccepted)
				h.turn(2, nil)
			case "another click":
				h.ship(true)
				if text := h.turn(2, nil); !strings.HasPrefix(text, "Ship this work.") {
					t.Fatalf("message = %s", text)
				}
				h.want(shipChecks, "") // its first look at this head
				h.later(shipGrace)
			}
			waitIdle(t, h.m, h.id)
			h.want(shipMerged, "")
		})
	}
}

// A rewind that is not reconciled holds a Ship too, and a start's check of a
// message does without a word to the owner, as it ends by itself.
func TestShipWaitsForARewindAndTheStartsCheck(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.push("work.txt", "work\n")
	h.set(func(h *shipHost) { h.state = "opened" })
	set := func(change func(s *webSession)) {
		h.m.mu.Lock()
		defer h.m.mu.Unlock()
		change(h.m.sessions[h.id])
	}
	set(func(s *webSession) { s.rewind = &store.WebRewind{State: rewindUncertain} })
	if _, err := h.m.Ship(t.Context(), h.id, true); !errors.Is(err, errRewindUnreconciled) {
		t.Fatalf("a click before the rewind is reconciled = %v", err)
	}
	set(func(s *webSession) { s.rewind = nil })
	h.ship(true)
	set(func(s *webSession) { s.sends.unconfirmed = &sentPrompt{} })
	h.later(shipOpenWait)
	h.want(shipChecks, "")
	set(func(s *webSession) { s.sends.unconfirmed, s.rewind = nil, &store.WebRewind{State: rewindUncertain} })
	h.want(shipNeedsYou, "the last rewind must be reconciled first")
	set(func(s *webSession) { s.rewind = nil })
	h.want(shipChecks, "") // its first look at this head
	h.later(shipGrace)
	h.want(shipMerged, "")
}

// A request that is open with all of the branch's work needs no message, and
// "open it, do not merge" stops at ready, also with Merge when green on.
func TestShipOpenOnlyAndWithoutAMessage(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		if _, err := h.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"merge_when_green": true}}); err != nil {
			t.Fatal(err)
		}
		h.push("work.txt", "work\n")
		h.set(func(h *shipHost) { h.state = "opened" })
		h.ship(false)
		h.later(shipGrace)
		h.pass()
		h.later(shipGrace)
		h.want(shipReady, "")
		if len(sentTexts(h.conv)) != 0 || h.ran("pr merge")+h.ran("mr merge") != 0 {
			t.Fatalf("messages %q, calls %q", sentTexts(h.conv), h.calls)
		}
		// Closed on the host, the Ship ends without needing anyone.
		h.set(func(h *shipHost) { h.state = "closed" })
		h.want("", "")
		d, err := h.m.Detail(h.id)
		noErr(t, err)
		if last := d.Items[len(d.Items)-1]; !strings.HasSuffix(last.Text, " was closed.") {
			t.Fatalf("last item = %+v", last)
		}
	})
}

// Failed checks go to the agent for two rounds, a merge request pipeline's
// too; then the owner is needed, is told so once, and their message starts
// the rounds again.
func TestShipFixesChecksForTwoRounds(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		sub, _, err := h.m.Subscribe("")
		noErr(t, err)
		defer h.m.Unsubscribe(sub)
		h.set(func(h *shipHost) { h.checks = "failed" })
		h.ship(true)
		h.openRequest()
		for round := 1; round <= maxCIRounds; round++ {
			h.pass()
			if v := h.view(); v.State != shipFixing || v.Round != round || v.Of != maxCIRounds || v.needsYou() {
				t.Fatalf("round %d = %+v", round, v)
			}
			text := h.turn(1+round, func() { h.push("work.txt", fmt.Sprintf("round %d\n", round)) })
			if !strings.Contains(text, "Failed jobs:\n> unit\n") || !strings.Contains(text, "FAIL: TestWork") {
				t.Fatalf("round %d = %s", round, text)
			}
		}
		h.want(shipNeedsYou, "still failing after 2 rounds: unit")
		h.m.mu.Lock()
		needs := h.m.needsYouLocked()
		h.m.mu.Unlock()
		if needs != 1 {
			t.Fatalf("needs you = %d", needs)
		}
		told := func() (stuck []noticeEvent, finished int) {
			for _, n := range notices(t, sub) {
				switch n.Kind {
				case noticeShip:
					stuck = append(stuck, n)
				case noticeFinished:
					finished++
				}
			}
			return stuck, finished
		}
		stuck, finished := told()
		// A notice can show on a locked screen: it does not say why.
		if len(stuck) != 1 || !strings.HasSuffix(stuck[0].Title, ": Ship stuck") || stuck[0].Body != "" || finished == 0 {
			t.Fatalf("notices = %+v, %d finished", stuck, finished)
		}
		// While the agent works on the owner's message nobody is needed, and
		// it starts the rounds again. A round that leaves the same checks
		// failed is not sent twice.
		mustSubmit(t, h.m, h.id, "try the other way", mustUUID(t), ModeSend, SubmissionAccepted)
		if v := h.view(); v.State != shipFixing || v.needsYou() {
			t.Fatalf("while the owner's turn runs = %+v", v)
		}
		h.turn(2+maxCIRounds, nil)
		h.pass()
		if v := h.view(); v.State != shipFixing || v.Round != 1 {
			t.Fatalf("after the owner's message = %+v", v)
		}
		h.turn(3+maxCIRounds, nil)
		h.want(shipNeedsYou, "failed: unit")
		if stuck, _ := told(); len(stuck) != 1 || stuck[0].Body != "" {
			t.Fatalf("notices = %+v", stuck)
		}
		// The Ship moves on by itself: no turn finished.
		h.set(func(h *shipHost) { h.checks = "running" })
		h.want(shipChecks, "")
		if stuck, finished := told(); len(stuck) != 0 || finished != 0 {
			t.Fatalf("notices = %+v, %d finished", stuck, finished)
		}
	})
}

// A pass of the failed-pipeline loop that found no run for the head does not
// keep a Ship from its rounds once the host says that a check failed.
func TestShipFixesChecksListedLate(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	_, err := h.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"ci_fix_loop": true}})
	noErr(t, err)
	h.set(func(h *shipHost) { h.checks, h.late = "failed", true })
	h.ship(true)
	h.openRequest()
	h.m.gitHubCIPass(t.Context())
	h.later(shipGrace)
	h.m.gitHubCIPass(t.Context())
	h.set(func(h *shipHost) { h.late = false })
	h.pass()
	if v := h.view(); v.State != shipFixing || v.Round != 1 {
		t.Fatalf("ship = %+v", v)
	}
	if text := h.turn(2, nil); !strings.Contains(text, "FAIL: TestWork") {
		t.Fatalf("round = %s", text)
	}
}

// A failed GitLab pipeline of the merged result, whose commit is on no branch,
// is sent to the agent as the head's own is, and the message says where it ran.
func TestShipFixesAMergedResultPipeline(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, false)
	h.set(func(h *shipHost) { h.checks, h.merged, h.other = "failed", true, strings.Repeat("ab", 20) })
	h.ship(true)
	h.openRequest()
	h.pass()
	if v := h.view(); v.State != shipFixing || v.Round != 1 {
		t.Fatalf("ship = %+v", v)
	}
	before := h.head()
	text := h.turn(2, func() { h.push("work.txt", "fixed\n") })
	if !strings.Contains(text, "Failed jobs:\n> unit\n") || !strings.Contains(text, "FAIL: TestWork") || !strings.Contains(text, "merged with main") {
		t.Fatalf("round = %s", text)
	}
	// GitLab still names the pipeline of the head before: nobody is needed.
	h.set(func(h *shipHost) { h.run, h.of = h.run-1, before })
	h.want(shipChecks, "")
	h.set(func(h *shipHost) { h.run, h.of, h.other = h.run+1, "", strings.Repeat("cd", 20) })
	h.pass()
	if v := h.view(); v.State != shipFixing || v.Round != 2 {
		t.Fatalf("after the second pipeline = %+v", v)
	}
	h.turn(3, nil)
	h.later(shipOpenWait)
	h.want(shipNeedsYou, "still failing after 2 rounds: unit")
	h.set(func(h *shipHost) { h.checks = "success" })
	h.later(shipGrace)
	h.pass()
	if v := h.view(); v.State != shipMerged {
		t.Fatalf("ship = %+v", v)
	}
}

// A base that moves on again and again gets maxShipUpdates updates of one
// Ship, then the owner is told; a new click goes on.
func TestShipStopsUpdatingABusyBase(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		h.ship(true)
		h.set(func(h *shipHost) { h.checks = "running" })
		h.openRequest()
		h.want(shipChecks, "")
		moves, updates := 0, func() int { return h.ran("mr rebase") + h.ran("api --method PUT") }
		moveOn := func() {
			moves++
			h.set(func(h *shipHost) {
				h.onHost("main", func(dir string) { commitFile(t, dir, "other.txt", fmt.Sprintf("other %d\n", moves)) })
				h.status = "need_rebase"
			})
		}
		moveOn()
		h.want(shipChecks, "")
		setSession(h.m, h.id, func(s *webSession) {
			if s.ship.current.Updates != 1 {
				t.Errorf("updates = %d", s.ship.current.Updates)
			}
			s.ship.current.Updates = maxShipUpdates - 1
		})
		moveOn()
		h.want(shipChecks, "")
		if updates() != 2 {
			t.Fatalf("%d updates in %q", updates(), h.calls)
		}
		moveOn()
		h.want(shipNeedsYou, "main moved on 20 times before ")
		h.pass()
		if updates() != 2 {
			t.Fatalf("%d updates in %q", updates(), h.calls)
		}
		h.ship(true)
		h.want(shipChecks, "")
		if updates() != 3 {
			t.Fatalf("after a new click: %d updates in %q", updates(), h.calls)
		}
	})
}

// The base moved on: the host brings the branch up to date, no message is
// sent, the clean worktree follows, and the merge and the cleanup go on. A
// rebase replaced the Thread's commits, and the proof still holds.
func TestShipBringsTheBranchUpToDate(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		h.ship(true)
		h.set(func(h *shipHost) { h.checks = "running" })
		h.openRequest()
		h.want(shipChecks, "")
		before := gitOutput(t, h.wt, "rev-parse", "HEAD")
		h.set(func(h *shipHost) {
			h.onHost("main", func(dir string) { commitFile(t, dir, "other.txt", "other\n") })
			h.status = "need_rebase"
		})
		h.want(shipChecks, "")
		if n := h.ran("mr rebase") + h.ran("api --method PUT"); n != 1 {
			t.Fatalf("%d updates in %q", n, h.calls)
		}
		if after := gitOutput(t, h.wt, "rev-parse", "HEAD"); after == before || after != h.rev("refs/heads/"+h.branch) || after != gitOutput(t, h.wt, "rev-parse", "@{upstream}") {
			t.Fatalf("the worktree is at %s, was at %s", after, before)
		}
		h.set(func(h *shipHost) { h.checks = "success" })
		h.later(shipGrace)
		h.pass()
		if v := h.view(); v.State != shipMerged {
			t.Fatalf("ship = %+v", v)
		}
		waitUntil(t, "the worktree and branch to go", func() bool { return worktreeGone(h.wt) && !branchExists(t, h.repo, h.branch) })
		if len(sentTexts(h.conv)) != 1 {
			t.Fatalf("messages = %q", sentTexts(h.conv))
		}
	})
}

// Files that are not committed, and commits that are not pushed, are never
// moved over: the first leaves the branch here and the host's merge goes on,
// the second goes to the agent.
func TestShipNeverMovesOverLocalWork(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		h.ship(true)
		h.set(func(h *shipHost) { h.checks = "running" })
		h.openRequest()
		h.want(shipChecks, "")
		writeRepoFile(t, h.wt, "notes.txt", "mine\n")
		before := gitOutput(t, h.wt, "rev-parse", "HEAD")
		h.set(func(h *shipHost) { h.status = "need_rebase" })
		h.set(func(h *shipHost) {
			h.onHost("main", func(dir string) { commitFile(t, dir, "other.txt", "other\n") })
		})
		h.want(shipChecks, "")
		if gitOutput(t, h.wt, "rev-parse", "HEAD") != before {
			t.Fatal("moved a worktree with a file that is not committed")
		}
		// The agent committed without a push.
		commitFile(t, h.wt, "notes.txt", "mine\n")
		local := gitOutput(t, h.wt, "rev-parse", "HEAD")
		h.pass()
		if v := h.view(); v.State != shipFixing || v.Reason != shipCommits || v.Round != 1 {
			t.Fatalf("ship = %+v", v)
		}
		text := h.turn(2, nil)
		if !strings.Contains(text, "does not have the commits of this branch") || !strings.Contains(text, "never with force") || gitOutput(t, h.wt, "rev-parse", "HEAD") != local {
			t.Fatalf("message = %s", text)
		}
		h.want(shipNeedsYou, "do not have the same commits")
	})
}

// A conflict is one message; the same head is never sent twice. A host that
// could not update the branch is one message too.
func TestShipSendsAConflictOnce(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		h.set(func(h *shipHost) { h.status = "conflict" })
		h.ship(true)
		h.openRequest()
		h.pass()
		if v := h.view(); v.State != shipConflict || v.Round != 1 || v.Of != maxCIRounds {
			t.Fatalf("ship = %+v", v)
		}
		if text := h.turn(2, nil); !strings.Contains(text, "It conflicts with main. Fetch origin and merge origin/main into this branch") || !strings.Contains(text, "round 1 of 2") {
			t.Fatalf("message = %s", text)
		}
		h.want(shipNeedsYou, "the conflict with main is still there")
		// The agent solves it with the owner, and the base moves again.
		h.set(func(h *shipHost) {
			h.status = "need_rebase"
			h.fail["mr rebase"], h.fail["api --method PUT"] = errors.New("not allowed"), errors.New("not allowed")
		})
		h.push("work.txt", "solved\n")
		h.want(shipChecks, "")
		h.later(shipGrace)
		h.pass()
		if text := h.turn(3, nil); !strings.Contains(text, "It is behind main and the host could not update it.") {
			t.Fatalf("message = %s", text)
		}
		if n := h.ran("mr rebase") + h.ran("api --method PUT"); n != 1 {
			t.Fatalf("%d updates of one head", n)
		}
	})
}

// What only a person on the host can do is waited for and named, without
// "needs you"; comments of an open discussion go to the agent first.
func TestShipWaitsForPeople(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		h.ship(true)
		h.set(func(h *shipHost) { h.status, h.review = "not_approved", "REVIEW_REQUIRED" })
		h.openRequest()
		h.want(shipWaiting, shipApproval)
		h.set(func(h *shipHost) { h.status, h.review = "draft_status", "" })
		h.want(shipWaiting, shipDraft)
		// A pipeline no round can fix needs the owner, however new the head is.
		if !h.github {
			h.set(func(h *shipHost) { h.status, h.checks = "ci_must_pass", "canceled" })
			h.want(shipNeedsYou, "failed: pipeline #91 canceled")
			h.set(func(h *shipHost) { h.checks = "success" })
		}
		// A rule may only wait for a check to report: a new head gets a moment.
		h.set(func(h *shipHost) { h.status = "merge_request_blocked" })
		h.want(shipChecks, "")
		h.later(shipGrace)
		h.want(shipWaiting, shipPolicy)
		h.set(func(h *shipHost) { h.status, h.open = "mergeable", true })
		h.pass()
		if v := h.view(); v.State != shipFixing || v.Reason != shipDiscussions || v.Round != 1 {
			t.Fatalf("ship = %+v", v)
		}
		if text := h.turn(2, nil); !strings.Contains(text, "> Say why.") {
			t.Fatalf("message = %s", text)
		}
		h.want(shipWaiting, shipDiscussions)
		h.m.mu.Lock()
		needs := h.m.needsYouLocked()
		h.m.mu.Unlock()
		if needs != 0 || h.ran("pr merge")+h.ran("mr merge") != 0 {
			t.Fatalf("needs you = %d, calls %q", needs, h.calls)
		}
		// A quiet week does not settle it: an approval may take that long.
		h.later(autoSettleAfter)
		h.m.autoSettle()
		if sum := summaryOf(t, h.m, h.id); sum.Stage != StageActive {
			t.Fatalf("settled while shipping: %+v", sum)
		}
	})
}

// No checks at all count only once the head is a while old, and a refused
// merge is tried once more before the owner is needed.
func TestShipWithoutChecksAndRefusedMerge(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		h.set(func(h *shipHost) {
			h.checks = ""
			h.fail["mr merge"], h.fail["pr merge"] = errors.New("rejected by a rule"), errors.New("rejected by a rule")
		})
		h.ship(true)
		h.openRequest()
		h.want(shipChecks, "")
		if h.ran("mr merge")+h.ran("pr merge") != 0 {
			t.Fatal("merged before the checks could start")
		}
		h.later(shipGrace)
		h.want(shipMerging, shipRefused)
		h.want(shipMerging, shipRefused)
		if n := h.ran("mr merge") + h.ran("pr merge"); n != 1 {
			t.Fatalf("%d merges", n)
		}
		h.later(shipGrace)
		h.want(shipNeedsYou, "the merge was refused: rejected by a rule")
		h.later(shipGrace)
		h.want(shipNeedsYou, "the merge was refused: rejected by a rule")
		if n := h.ran("mr merge") + h.ran("pr merge"); n != shipMergeTries {
			t.Fatalf("%d merges", n)
		}
	})
}

// An agent that opens no request, or one into another branch, and a host that
// cannot be read need the owner.
func TestShipNeedsYou(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		h.ship(true)
		h.turn(1, nil)
		h.want(shipOpening, "")
		// A failed turn that uam is about to try again has not ended for a Ship.
		retry := func(r *FailureRetry) {
			h.m.mu.Lock()
			h.m.sessions[h.id].retry.pending = r
			h.m.mu.Unlock()
		}
		retry(&FailureRetry{})
		h.later(shipOpenWait)
		h.want(shipOpening, "")
		retry(nil)
		h.later(shipOpenWait)
		h.want(shipNeedsYou, "no request was opened")
		h.push("work.txt", "work\n")
		h.set(func(h *shipHost) { h.state, h.base = "opened", "feature" })
		h.want(shipNeedsYou, "goes into feature, not into main")
		h.set(func(h *shipHost) { h.base, h.checks = "main", "running" })
		h.want(shipChecks, "")
		h.set(func(h *shipHost) { h.fail["pr list"] = errors.New("not signed in") })
		for range shipReadTries {
			h.pass()
			h.later(shipHoldMax)
		}
		h.want(shipNeedsYou, "the request could not be read")
		gitIn(t, h.wt, "switch", "-q", "-c", "elsewhere")
		h.later(gitLabRefusedFor)
		h.want(shipNeedsYou, "this folder is on elsewhere, not on "+h.branch)
	})
}

// The owner's Stop holds a Ship until their next message; Stop shipping ends
// it and takes back what it had queued; settling the Thread ends it too.
func TestShipHoldsAndStops(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.set(func(h *shipHost) { h.checks = "failed" })
	h.ship(true)
	h.openRequest()
	h.pass()
	waitUntil(t, "the round", func() bool { return len(sentTexts(h.conv)) == 2 })
	h.conv.EmitTurn(agentapi.TurnWorking, "")
	if _, err := h.m.Cancel(h.id); err != nil {
		t.Fatal(err)
	}
	h.conv.EmitTurn(agentapi.TurnCancelled, "")
	calls := len(h.calls)
	h.pass()
	if v := h.view(); v.Held != "stopped" || v.needsYou() || len(h.calls) != calls {
		t.Fatalf("stopped = %+v, calls %q", v, h.calls[calls:])
	}
	mustSubmit(t, h.m, h.id, "go on", mustUUID(t), ModeSend, SubmissionAccepted)
	h.turn(3, func() { h.push("work.txt", "fixed\n"); h.set(func(h *shipHost) { h.checks = "running" }) })
	h.want(shipChecks, "")
	h.m.mu.Lock()
	h.m.sessions[h.id].budget.limit = store.Budget{Credits: 1, Reached: true}
	h.m.mu.Unlock()
	if v := h.view(); v.Held != "budget" {
		t.Fatalf("at the budget = %+v", v)
	}
	if _, err := h.m.StopShip(h.id); err != nil {
		t.Fatal(err)
	}
	if v := h.view(); v != (ShipView{}) {
		t.Fatalf("after Stop shipping = %+v", v)
	}
	h.m.mu.Lock()
	h.m.sessions[h.id].budget.limit = store.Budget{}
	h.m.mu.Unlock()

	// Queued behind a running turn, and taken back.
	mustSubmit(t, h.m, h.id, "one more", mustUUID(t), ModeSend, SubmissionAccepted)
	h.conv.EmitTurn(agentapi.TurnWorking, "")
	writeRepoFile(t, h.wt, "more.txt", "more\n")
	h.ship(true)
	if d, _ := h.m.Detail(h.id); len(d.Queue) != 1 || !strings.HasPrefix(d.Queue[0].Text, "Ship this work.") {
		t.Fatalf("queue = %+v", d.Queue)
	}
	if _, err := h.m.StopShip(h.id); err != nil {
		t.Fatal(err)
	}
	if d, _ := h.m.Detail(h.id); len(d.Queue) != 0 {
		t.Fatalf("queue after Stop shipping = %+v", d.Queue)
	}
	h.conv.EmitTurn(agentapi.TurnCompleted, "")
	waitIdle(t, h.m, h.id)
	h.push("more.txt", "more\n")
	h.set(func(h *shipHost) { h.state = "opened" })
	h.ship(true)
	if _, err := h.m.Settle(h.id); err != nil {
		t.Fatal(err)
	}
	if v := h.view(); v != (ShipView{}) {
		t.Fatalf("settled = %+v", v)
	}
	if _, err := h.m.StopShip("nope"); statusOf(err) != http.StatusNotFound {
		t.Fatalf("an unknown Thread = %v", err)
	}
}

// Stop shipping, and a click that needs no message, are saved before they are
// answered. On a full disk the Ship is stopped all the same, and a click that
// cannot be saved starts none and leaves the Thread as it was.
func TestShipIsSavedBeforeItIsAnswered(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.push("work.txt", "work\n")
	h.set(func(h *shipHost) { h.state, h.checks = "opened", "running" })
	saved := func() *store.WebShip {
		cfg, err := h.m.store.Load()
		noErr(t, err)
		return cfg.Sessions[store.Key("fake", h.id)].Web.Ship
	}
	free := fillDisk(t, h.m.store)
	h.m.mu.Lock()
	s := h.m.sessions[h.id]
	s.setBase(StateCancelled, "why")
	s.stop.seq, s.stop.ownerSeq, s.stop.code = 1, 1, stopOwner
	h.m.mu.Unlock()
	was := summaryOf(t, h.m, h.id)
	_, err := h.m.Ship(t.Context(), h.id, true)
	wantNoSpace(t, "Ship", err)
	if got := summaryOf(t, h.m, h.id); got.Ship != (ShipView{}) || got.State != was.State || got.StateDetail != was.StateDetail || got.StopReason != was.StopReason {
		t.Fatalf("after a click that was not saved = %+v, want %+v", got, was)
	}
	h.m.mu.Lock()
	held := s.stop.ownerSeq
	h.m.mu.Unlock()
	if held != 1 {
		t.Fatalf("the Stop is %d", held)
	}

	free()
	h.ship(true)
	if saved() == nil {
		t.Fatal("the Ship was reported before it was saved")
	}
	if _, err := h.m.StopShip(h.id); err != nil || saved() != nil {
		t.Fatalf("Stop shipping = %v, saved %+v", err, saved())
	}

	h.ship(true)
	free = fillDisk(t, h.m.store)
	_, err = h.m.StopShip(h.id)
	wantNoSpace(t, "Stop shipping", err)
	h.set(func(h *shipHost) { h.checks = "success" })
	h.later(shipGrace)
	h.pass()
	if v := h.view(); v != (ShipView{}) || h.ran("pr merge") != 0 {
		t.Fatalf("a stopped Ship went on: %+v", v)
	}
	// Asked again it still says what is missing, until it is saved.
	_, err = h.m.StopShip(h.id)
	wantNoSpace(t, "Stop shipping again", err)
	free()
	if _, err := h.m.StopShip(h.id); err != nil || saved() != nil {
		t.Fatalf("with space again = %v, saved %+v", err, saved())
	}
}

// stoppedForShip is a Ship's Thread that the owner stopped, with its request
// open.
func stoppedForShip(t *testing.T) (*shipHost, *webSession) {
	t.Helper()
	h := newShipHost(t, true)
	h.push("work.txt", "work\n")
	h.set(func(h *shipHost) { h.state = "opened" })
	h.m.mu.Lock()
	s := h.m.sessions[h.id]
	s.setBase(StateCancelled, "why")
	s.stop.seq, s.stop.ownerSeq, s.stop.code = 1, 1, stopOwner
	h.m.mu.Unlock()
	noErr(t, h.m.flush())
	return h, s
}

// clickWhileSaving clicks Ship and returns with the click still being saved,
// until saved is called, which returns the click's answer.
func (h *shipHost) clickWhileSaving() (saved func() error) {
	h.t.Helper()
	h.m.persistMu.Lock()
	clicked := make(chan error, 1)
	go func() {
		_, err := h.m.Ship(context.Background(), h.id, true)
		clicked <- err
	}()
	waitUntil(h.t, "the click", func() bool {
		h.m.mu.Lock()
		defer h.m.mu.Unlock()
		_, waits := h.m.dirty[h.id]
		return waits
	})
	return func() error {
		h.m.persistMu.Unlock()
		return <-clicked
	}
}

// passesMeanwhile makes the passes that merge a request which is ready, while
// something else is held. One that needs what is held waits for it: that fails
// the test. The passes have ended once the channel is closed.
func (h *shipHost) passesMeanwhile() <-chan struct{} {
	h.t.Helper()
	passed := make(chan struct{})
	go func() {
		defer close(passed)
		h.pass()
		h.later(shipGrace)
		h.pass()
	}()
	select {
	case <-passed:
	case <-time.After(20 * time.Second):
		h.t.Error("a round began too early")
	}
	return passed
}

// While a click that needs no message is saved nothing knows of it: no pass
// merges, the Stop still holds, and no page shows it. Once saved it goes on, and
// on a full disk all is as it was.
func TestShipDoesNothingBeforeItsClickIsSaved(t *testing.T) {
	t.Parallel()
	for _, full := range []bool{false, true} {
		t.Run(fmt.Sprintf("full=%t", full), func(t *testing.T) {
			t.Parallel()
			h, _ := stoppedForShip(t)
			was := summaryOf(t, h.m, h.id)
			free := func() {}
			if full {
				free = fillDisk(t, h.m.store)
			}
			saved := h.clickWhileSaving()
			passed := h.passesMeanwhile()
			got := summaryOf(t, h.m, h.id)
			err := saved()
			<-passed
			if got.Ship != was.Ship || got.State != was.State || got.StateDetail != was.StateDetail || h.ran("pr merge") != 0 {
				t.Fatalf("while it was saved = %+v, calls %q", got, h.calls)
			}
			if full {
				wantNoSpace(t, "Ship", err)
				if got := summaryOf(t, h.m, h.id); got.Ship != was.Ship || got.State != was.State {
					t.Fatalf("after a click that was not saved = %+v, want %+v", got, was)
				}
				free()
				return
			}
			noErr(t, err)
			h.want(shipChecks, "")
			h.later(shipGrace)
			h.pass()
			if v := h.view(); v.State != shipMerged {
				t.Fatalf("ship = %+v", v)
			}
		})
	}
}

// A click refused after its save is off the disk before the answer: a restart
// starts no Ship that the owner was told did not start.
func TestShipClickRefusedAfterItsSave(t *testing.T) {
	t.Parallel()
	for how, c := range map[string]struct {
		end func(m *Manager, s *webSession) // the caller holds mu
		why string
	}{
		"the switch goes off": {func(m *Manager, _ *webSession) {
			m.settings.Ship = false
			m.endShipsLocked()
		}, errShipOff.Error()},
		"the thread is settled": {func(m *Manager, s *webSession) {
			_, err := m.restageLocked(s, StageSettled, "")
			noErr(t, err)
		}, "the thread is settled; reopen it first"},
		"the budget is reached": {func(_ *Manager, s *webSession) { s.budget.limit.Reached = true }, errBudgetReached.Error()},
	} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			h, s := stoppedForShip(t)
			done := h.clickWhileSaving()
			h.m.mu.Lock()
			c.end(h.m, s)
			h.m.mu.Unlock()
			err := done()
			rec, _ := loadRecord(t, h.m.store, "fake", h.id)
			if statusOf(err) != http.StatusConflict || err.Error() != c.why {
				t.Errorf("the click = %v, want %q", err, c.why)
			}
			if rec.Web.Ship != nil {
				t.Errorf("a click that was refused is saved: %+v", rec.Web.Ship)
			}
		})
	}
}

// Until its message is in the queue nothing acts on a Ship: the request that is
// open and ready has not what the message asks the agent to push.
func TestShipWaitsForItsMessage(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.push("work.txt", "work\n")
	h.set(func(h *shipHost) { h.state, h.checks = "opened", "success" })
	writeRepoFile(t, h.wt, "more.txt", "more\n")
	s := mustLookup(t, h.m, h.id)
	s.op.Lock() // as an agent that starts holds it
	clicked := make(chan error, 1)
	go func() {
		_, err := h.m.Ship(context.Background(), h.id, true)
		clicked <- err
	}()
	waitUntil(t, "the Ship", func() bool { return h.view().State != "" })
	passed := h.passesMeanwhile()
	got := h.view()
	s.op.Unlock()
	noErr(t, <-clicked)
	<-passed
	if got.State != shipOpening || got.Ref != "" || h.ran("pr merge") != 0 {
		t.Fatalf("before its message was queued = %+v, calls %q", got, h.calls)
	}
	waitUntil(t, "the message", func() bool { return len(sentTexts(h.conv)) == 1 })
}

// No pass acts on a Ship before the start is saved, so the end of that has them
// read at once.
func TestTheStartReadsTheShips(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.push("work.txt", "work\n")
	h.set(func(h *shipHost) { h.state, h.checks = "opened", "running" })
	h.ship(true)
	h.want(shipChecks, "")
	st, conversation := h.m.store, summaryOf(t, h.m, h.id).ConversationID
	noErr(t, h.m.Shutdown(context.Background()))
	prov := agenttest.NewProvider("fake", allCaps)
	prov.AddConversation(conversation, nil)
	h.start(st, prov)
	select {
	case <-h.m.review.wake:
	default:
		t.Fatal("the Ships wait for the next pass")
	}
}

// What the owner does while a click is saved is newer: Stop shipping and a
// Stop hold, a second click is refused, and one that is saved as uam ends goes
// on after the restart.
func TestShipClickWhileItIsSaved(t *testing.T) {
	t.Parallel()
	saved := func(h *shipHost) *store.WebState {
		cfg, err := h.m.store.Load()
		noErr(h.t, err)
		return cfg.Sessions[store.Key("fake", h.id)].Web
	}
	t.Run("Stop shipping", func(t *testing.T) {
		t.Parallel()
		h, s := stoppedForShip(t)
		done := h.clickWhileSaving()
		if _, err := h.m.Ship(t.Context(), h.id, true); err == nil || !strings.Contains(err.Error(), "shipped already") {
			t.Errorf("a second click = %v", err)
		}
		stopped := make(chan error, 1)
		go func() {
			_, err := h.m.StopShip(h.id)
			stopped <- err
		}()
		waitUntil(t, "Stop shipping", func() bool {
			h.m.mu.Lock()
			defer h.m.mu.Unlock()
			return s.ship.click == nil
		})
		if err := done(); !errors.Is(err, errShipClickStopped) {
			t.Fatalf("the click = %v", err)
		}
		noErr(t, <-stopped)
		if v, w := h.view(), saved(h); v != (ShipView{}) || w.Ship != nil || *w.OwnerStop != 1 {
			t.Fatalf("ship = %+v, saved %+v", v, w)
		}
	})
	t.Run("a Stop", func(t *testing.T) {
		t.Parallel()
		h, s := stoppedForShip(t)
		done := h.clickWhileSaving()
		h.m.mu.Lock()
		s.stop.seq++
		h.m.holdStopLocked(s)
		h.m.mu.Unlock()
		noErr(t, done())
		if got := summaryOf(t, h.m, h.id); got.State != StateCancelled || got.Ship.State != shipChecks {
			t.Fatalf("after a newer Stop = %+v", got)
		}
		noErr(t, h.m.flush())
		if w := saved(h); w.Ship == nil || *w.OwnerStop != 2 || w.Turn != StateCancelled {
			t.Fatalf("saved %+v", w)
		}
	})
	t.Run("the end of uam", func(t *testing.T) {
		t.Parallel()
		h, _ := stoppedForShip(t)
		done := h.clickWhileSaving()
		h.m.mu.Lock()
		h.m.closed = true
		h.m.mu.Unlock()
		err := done()
		w := saved(h)
		h.m.mu.Lock()
		h.m.closed = false
		h.m.mu.Unlock()
		if err != nil || w.Ship == nil || *w.OwnerStop != 0 || w.Turn != StateCompleted {
			t.Fatalf("the click = %v, saved %+v", err, w)
		}
	})
}

// A restart goes on with a Ship: with its interrupted turn, though Settings
// continues no turn by itself, and with the request it follows.
func TestShipGoesOnAfterARestart(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.ship(true)
	waitUntil(t, "the message", func() bool { return len(sentTexts(h.conv)) == 1 })
	h.conv.EmitTurn(agentapi.TurnWorking, "")
	restart := func() {
		t.Helper()
		st, conversation := h.m.store, summaryOf(t, h.m, h.id).ConversationID
		noErr(t, h.m.Shutdown(context.Background()))
		prov := agenttest.NewProvider("fake", allCaps)
		prov.AddConversation(conversation, nil)
		h.start(st, prov)
		h.ts.prov = prov
	}
	restart()
	waitUntil(t, "the interrupted turn to go on", func() bool {
		h.conv = h.ts.prov.Last()
		h.m.mu.Lock()
		defer h.m.mu.Unlock()
		return h.m.sessions[h.id].resume.interrupted == nil && h.conv != nil && len(sentTexts(h.conv)) == 1
	})
	h.set(func(h *shipHost) { h.checks = "running" })
	if v := h.view(); v.State != shipOpening {
		t.Fatalf("while the turn goes on = %+v", v)
	}
	h.m.mu.Lock()
	h.m.sessions[h.id].mode = store.ModeSafe
	h.m.mu.Unlock()
	if text := h.turn(1, func() {
		if !h.ask("push", "git push -u origin "+h.branch, h.wt) {
			t.Error("the turn that goes on is the Ship's no more")
		}
		h.push("work.txt", "work\n")
		h.set(func(h *shipHost) { h.state = "opened" })
	}); !strings.Contains(text, "UAM restarted during your last turn") {
		t.Fatalf("message = %s", text)
	}
	h.want(shipChecks, "")
	was := h.view()
	restart()
	if v := h.view(); v != was {
		t.Fatalf("after a restart = %+v, want %+v", v, was)
	}
	h.set(func(h *shipHost) { h.checks = "success" })
	h.later(shipGrace)
	h.pass()
	if v := h.view(); v.State != shipMerged {
		t.Fatalf("ship = %+v", v)
	}
}

// A Ship loaded on a full disk merges nothing until the start is saved: what
// the disk has of it can be old, as after a Stop shipping it did not take.
func TestShipWaitsForTheStartToBeSaved(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.push("work.txt", "work\n")
	h.set(func(h *shipHost) { h.state = "opened" })
	h.ship(true)
	st, conversation := h.m.store, summaryOf(t, h.m, h.id).ConversationID
	noErr(t, h.m.Shutdown(context.Background()))
	free := fillDisk(t, st)
	prov := agenttest.NewProvider("fake", allCaps)
	prov.AddConversation(conversation, nil)
	h.start(st, prov)
	calls := h.ran("")
	h.pass()
	if v := h.view(); v.State != shipChecks || h.ran("") != calls {
		t.Fatalf("before the start is saved = %+v, calls %q", v, h.calls)
	}
	free()
	waitIdle(t, h.m, h.id)
	h.want(shipChecks, "")
	h.later(shipGrace)
	h.pass()
	if v := h.view(); v.State != shipMerged {
		t.Fatalf("ship = %+v", v)
	}
}

// A message a restart found in the queue is sent when it is the Ship's, and
// waits for the owner when anything else is with it.
func TestShipQueueAfterARestart(t *testing.T) {
	t.Parallel()
	ship := &store.WebShip{Prompt: mustUUID(t), State: shipOpening}
	for _, tc := range []struct {
		name   string
		ship   *store.WebShip
		ids    []string
		paused bool
	}{
		{"the Ship's", ship, []string{ship.Prompt}, false},
		{"and the owner's", ship, []string{ship.Prompt, mustUUID(t)}, true},
		{"no Ship", nil, []string{mustUUID(t)}, true},
	} {
		var queue []QueuedPrompt
		for _, id := range tc.ids {
			queue = append(queue, QueuedPrompt{RequestID: id, Text: "x"})
		}
		raw, err := json.Marshal(queue)
		noErr(t, err)
		s := sessionFromRecord(store.SessionRecord{ID: "a", Web: &store.WebState{Ship: tc.ship, Queue: raw}})
		if len(s.queue.prompts) != len(tc.ids) || s.queue.paused != tc.paused {
			t.Errorf("%s: %d queued, paused %v", tc.name, len(s.queue.prompts), s.queue.paused)
		}
	}
}

// Ship is refused, with a reason, where there is nothing it could merge, and
// a child Thread its creator merges has none.
func TestShipRefusals(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	refused := func(want string) {
		t.Helper()
		if _, err := h.m.Ship(t.Context(), h.id, true); statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), want) {
			t.Fatalf("Ship = %v, want %q", err, want)
		}
		if v := h.view(); v != (ShipView{}) {
			t.Fatalf("a refused Ship left %+v", v)
		}
	}
	noErr(t, os.Remove(filepath.Join(h.wt, "work.txt")))
	refused("no work to ship yet")
	writeRepoFile(t, h.wt, "work.txt", "work\n")
	gitIn(t, h.repo, "update-ref", "-d", "refs/remotes/origin/main")
	refused("origin has no branch main")
	gitIn(t, h.repo, "remote", "set-url", "origin", h.bare)
	refused("not a GitHub or GitLab address")
	h.m.mu.Lock()
	h.m.sessions[h.id].budget.limit = store.Budget{Credits: 1, Reached: true}
	h.m.mu.Unlock()
	gitIn(t, h.repo, "remote", "set-url", "origin", "git@github.com:o/r.git")
	gitIn(t, h.repo, "fetch", "-q", "origin")
	refused("budget")
	h.m.mu.Lock()
	h.m.sessions[h.id].budget.limit = store.Budget{}
	h.m.mu.Unlock()
	gitIn(t, h.wt, "switch", "-q", "-c", "elsewhere")
	refused("is not on " + h.branch)
	gitIn(t, h.wt, "switch", "-q", h.branch)
	if _, err := h.m.Ship(t.Context(), "nope", true); statusOf(err) != http.StatusNotFound {
		t.Fatalf("an unknown Thread = %v", err)
	}

	child, err := h.m.Create(CreateRequest{Provider: "fake", ProjectID: summaryOf(t, h.m, h.id).ProjectID, Place: &PlaceRequest{Mode: placeWorktree, Base: h.branch}, spawnedBy: h.id})
	noErr(t, err)
	if child.ShipBase != "" {
		t.Fatalf("a child its creator merges can ship into %q", child.ShipBase)
	}
	shared, err := h.m.Create(CreateRequest{Provider: "fake", ProjectID: child.ProjectID})
	noErr(t, err)
	if shared.ShipBase != "" {
		t.Fatalf("a Thread on the default branch can ship into %q", shared.ShipBase)
	}
	h.id = shared.ID
	refused("no branch of its own")
	if _, err := h.m.Settle(shared.ID); err != nil {
		t.Fatal(err)
	}
	refused("settled")
}

// The routes: the body says whether to merge, and stop is always fine.
func TestShipRoutes(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	path := "/api/sessions/" + h.id + "/ship"
	h.ts.want(t, http.StatusBadRequest, http.MethodPost, path, "", withCookie(h.ts))
	body := h.ts.want(t, http.StatusOK, http.MethodPost, path, `{"merge":false}`, withCookie(h.ts)).Body.String()
	if !strings.Contains(body, `"ship":{"state":"opening","base":"main"}`) {
		t.Fatalf("body = %s", body)
	}
	h.openRequest()
	body = h.ts.want(t, http.StatusOK, http.MethodPost, path+"/stop", "", withCookie(h.ts)).Body.String()
	if strings.Contains(body, `"ship":`) || !strings.Contains(body, `"ship_base":"main"`) {
		t.Fatalf("body = %s", body)
	}
	h.ts.want(t, http.StatusOK, http.MethodPost, path+"/stop", "", withCookie(h.ts))
}

// In Safe the click allows the commit, the push of this branch and the
// request into the base, and nothing else; without a Ship it allows nothing.
func TestShipAllowsInSafe(t *testing.T) {
	t.Parallel()
	here := t.TempDir()
	writeRepoFile(t, here, "notes.md", "It is.\n")
	for command, want := range map[string]bool{
		"git add work.txt && git commit -m 'feat: work' && git push -u origin b": true,
		"git commit -am \"fix: a\"\ngit push origin HEAD:b":                      true,
		// As uam marks the agent's commit in a repository on GitLab.
		markGitLabCommits("git add a && git commit -m 'feat: a' && git push -u origin b", gitLabCommitAction("11111111-2222-4333-8444-555555555555", "b", glabGate{Host: "gitlab.example.com", Path: "o/r"})): true,
		"GIT_REFLOG_ACTION=other git commit -m x":                                                        false,
		"GIT_REFLOG_ACTION=uam-commit:$(id) git commit -m x":                                             false,
		"GIT_REFLOG_ACTION=uam-commit:1 GIT_DIR=x git commit -m x":                                       false,
		"GIT_REFLOG_ACTION=uam-commit:1 git push origin main":                                            false,
		"GIT_REFLOG_ACTION=uam-commit:1 git push origin b":                                               false,
		"git push --set-upstream origin HEAD:refs/heads/b":                                               true,
		"gh pr create --repo o/r --base main --head b --title 'T' --body 'It is.'":                       true,
		"gh pr create -R o/r -B main -H b -t T -b 'It is.'":                                              true,
		"glab mr create --repo https://gitlab.example.com/o/r --target-branch=main -s b -t T -d D --yes": true,
		"gh pr create --base main --head b --title 'T' --body 'It is.'":                                  false,
		"gh pr create --repo parent/r --base main --head b --title 'T' --body B":                         false,
		"glab mr create --target-branch=main -s b -t T -d D --yes":                                       false,
		"glab mr create --repo o/r --target-branch=main -s b -t T -d D --yes":                            false,
		"glab mr create --repo https://gitlab.example.com/parent/r --target-branch=main -s b -t T --yes": false,
		"git push":                                                          false,
		"git push -u origin HEAD":                                           false,
		"git push origin main":                                              false,
		"git push origin b:main":                                            false,
		"git push --force origin b":                                         false,
		"git push --force-with-lease origin b":                              false,
		"git push origin +b":                                                false,
		"git push --receive-pack=./x origin b":                              false,
		"git -c core.hooksPath=x push origin b":                             false,
		"git commit -F notes.md":                                            false,
		"git commit --amend -m x":                                           false,
		"git commit -m":                                                     false,
		"gh pr create --repo o/r --head b --base release":                   false,
		"gh pr create --repo o/r --head b --base main --repo other/r":       false,
		"gh pr create --repo o/r --head b --base main --body-file notes.md": false,
		"gh pr create --repo o/r --head b --base main -F notes.md":          false,
		"gh pr merge 12":                                                    false,
		"gh pr create --repo o/r --head b --base main extra":                false,
		"glab mr merge 5":                                                   false,
		"git push origin b; rm -rf x":                                       false,
		"git push origin b || true":                                         false,
		"git push origin b &":                                               false,
		"git push origin b > out":                                           false,
		"GIT_SSH_COMMAND=x git push origin b":                               false,
		"git commit -m \"$(cat notes.md)\"":                                 false,
		"(git push origin b)":                                               false,
		"git":                                                               false,
		"":                                                                  false,
		"git push origin 'b":                                                false,
		"go test ./...":                                                     false,
	} {
		repo := "o/r"
		if strings.HasPrefix(command, "glab") {
			repo = "https://gitlab.example.com/o/r"
		}
		if got := (shipLimits{repo: repo, branch: "b", base: "main", folder: here, cwd: here}).allow(command); got != want {
			t.Errorf("allow(%q) = %v", command, got)
		}
	}

	// Without a Ship nothing is allowed; with one, the owner still answers for
	// every other command.
	h := newShipHost(t, true)
	push := "git push -u origin " + h.branch
	if _, err := h.m.SetMode(h.id, string(store.ModeSafe)); err != nil {
		t.Fatal(err)
	}
	mustSubmit(t, h.m, h.id, "hello", mustUUID(t), ModeSend, SubmissionAccepted)
	h.conv.EmitTurn(agentapi.TurnWorking, "")
	if h.ask("p0", push, h.wt) {
		t.Fatal("allowed without a Ship")
	}
	h.conv.EmitTurn(agentapi.TurnCompleted, "")
	waitIdle(t, h.m, h.id)
	h.ship(true)
	h.turn(2, func() {
		if !h.ask("p1", push, h.wt) || h.ask("p2", "go test ./...", h.wt) {
			t.Fatal("the push was not allowed, or another command was")
		}
	})
}

// The hourly sweep sees a merge made on the host's page: it fetches the base
// of a pushed Thread's merged request, once, and nothing for a Thread whose
// request is still open or that has none.
func TestSweepFetchesMergedRequests(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		tracked := func() string { return gitOutput(t, h.repo, "rev-parse", "refs/remotes/origin/main") }
		h.set(func(h *shipHost) {
			h.onHost("main", func(dir string) { commitFile(t, dir, "other.txt", "other\n") })
		})
		commitFile(t, h.wt, "work.txt", "work\n")
		was := tracked()
		h.m.settleMerged()
		if len(h.calls) != 0 || tracked() != was {
			t.Fatalf("a branch never pushed: calls %q", h.calls)
		}
		gitIn(t, h.wt, "push", "-q", "-u", "origin", h.branch)
		h.set(func(h *shipHost) { h.state = "opened" })
		h.m.settleMerged()
		if tracked() != was {
			t.Fatal("fetched for a request that is still open")
		}
		h.set(func(h *shipHost) { h.merge() })
		h.m.settleMerged()
		if tracked() == was {
			t.Fatal("the merge on the host was not fetched")
		}
		if sum := summaryOf(t, h.m, h.id); sum.Stage != StageSettled || sum.SettledBy != settledByMerged {
			t.Fatalf("summary = %+v", sum)
		}
		waitUntil(t, "the worktree and branch to go", func() bool { return worktreeGone(h.wt) && !branchExists(t, h.repo, h.branch) })
	})
}

// A Ship whose Thread was stopped still ends as merged when the sweep settles
// it, and the host's answers map to one state each.
func TestShipMergedOnTheHostWhileHeld(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, false)
	h.set(func(h *shipHost) { h.checks = "running" })
	h.ship(true)
	h.openRequest()
	h.want(shipChecks, "")
	h.m.mu.Lock()
	h.m.sessions[h.id].stop.ownerSeq = 1
	h.m.mu.Unlock()
	h.set(func(h *shipHost) { h.merge() })
	h.pass()
	if v := h.view(); v.State != shipChecks || v.Held != "stopped" {
		t.Fatalf("held = %+v", v)
	}
	h.m.settleMerged()
	if sum := summaryOf(t, h.m, h.id); sum.Stage != StageSettled || sum.Ship.State != shipMerged || sum.Ship.Held != "" {
		t.Fatalf("summary = %+v", sum.Ship)
	}
}

// A click on a stopped Thread lifts the Stop, as a message would, also when
// no message is needed; a reached budget refuses it, and a merge tried by
// Merge when green does not count.
func TestShipClickOnAHeldThread(t *testing.T) {
	t.Parallel()
	h := newShipHost(t, true)
	h.push("work.txt", "work\n")
	h.set(func(h *shipHost) { h.state, h.checks = "opened", "running" })
	hold := func(change func(s *webSession)) {
		h.m.mu.Lock()
		defer h.m.mu.Unlock()
		change(h.m.sessions[h.id])
	}
	hold(func(s *webSession) {
		s.setBase(StateCancelled, "")
		s.stop.ownerSeq, s.budget.limit = 1, store.Budget{Credits: 1, Reached: true}
		s.loops.review = &store.WebReviewLoop{MergeTried: h.head(), Seen: []string{"gh:x"}}
	})
	if _, err := h.m.Ship(t.Context(), h.id, true); !errors.Is(err, errBudgetReached) {
		t.Fatalf("at the budget = %v", err)
	}
	hold(func(s *webSession) { s.budget.limit = store.Budget{} })
	h.ship(true)
	h.want(shipChecks, "")
	if v := h.view(); v.Held != "" || len(sentTexts(h.conv)) != 0 {
		t.Fatalf("ship = %+v, messages %q", v, sentTexts(h.conv))
	}
	h.set(func(h *shipHost) { h.checks = "success" })
	h.later(shipGrace)
	h.pass()
	if v := h.view(); v.State != shipMerged {
		t.Fatalf("ship = %+v", v)
	}
}

// The request can be merged before uam reads it once. A merge the host took
// and does not finish, and runs that go again, need no message.
func TestShipFollowsTheHost(t *testing.T) {
	t.Parallel()
	bothHosts(t, func(t *testing.T, h *shipHost) {
		h.ship(true)
		h.set(func(h *shipHost) {
			if h.checks = "running"; h.github {
				h.checks, h.going = "failed", true
			}
		})
		h.turn(1, func() { h.push("work.txt", "work\n"); h.set(func(h *shipHost) { h.state = "opened" }) })
		h.want(shipChecks, "")
		h.set(func(h *shipHost) { h.checks, h.slow = "success", true })
		h.later(shipGrace)
		h.pass()
		h.want(shipMerging, "")
		h.want(shipMerging, "")
		if n := h.ran("pr merge") + h.ran("mr merge"); n != 1 {
			t.Fatalf("%d merges", n)
		}
		h.later(shipMergeWait)
		h.want(shipMerging, "")
		h.later(shipMergeWait)
		h.want(shipNeedsYou, "the host did not finish the merge")
		if n := h.ran("pr merge") + h.ran("mr merge"); n != shipMergeTries {
			t.Fatalf("%d merges", n)
		}
		h.set(func(h *shipHost) { h.slow = false; h.merge() })
		h.pass()
		if v := h.view(); v.State != shipMerged {
			t.Fatalf("ship = %+v", v)
		}
	})
	t.Run("merged at once", func(t *testing.T) {
		t.Parallel()
		h := newShipHost(t, true)
		h.ship(true)
		h.turn(1, func() {
			h.push("work.txt", "work\n")
			h.set(func(h *shipHost) { h.state = "opened"; h.merge() })
		})
		h.pass()
		if v := h.view(); v.State != shipMerged || v.Ref != "pull request #12" {
			t.Fatalf("ship = %+v", v)
		}
	})
	t.Run("git cannot reach the host", func(t *testing.T) {
		t.Parallel()
		h := newShipHost(t, true)
		h.push("work.txt", "work\n")
		h.set(func(h *shipHost) { h.state, h.checks = "opened", "running" })
		h.ship(true)
		h.want(shipChecks, "")
		h.set(func(h *shipHost) {
			h.onHost("main", func(dir string) { commitFile(t, dir, "other.txt", "other\n") })
			h.status = "need_rebase"
		})
		h.pass()
		gitIn(t, h.repo, "config", "core.sshCommand", "false")
		h.set(func(h *shipHost) { h.down = true })
		for range shipReadTries {
			h.pass()
			h.later(shipHoldMax)
		}
		h.want(shipNeedsYou, "the request could not be read")
		h.set(func(h *shipHost) { h.merge() })
		h.later(shipHoldMax)
		h.pass()
		if sum := summaryOf(t, h.m, h.id); sum.Ship.State != shipMerged || sum.Stage != StageActive {
			t.Fatalf("merged without the proof here = %+v, stage %q", sum.Ship, sum.Stage)
		}
	})
}

func TestReadGitHubShipStates(t *testing.T) {
	t.Parallel()
	m := &Manager{}
	for body, want := range map[string]shipState{
		`{"state":"OPEN","mergeStateStatus":"BLOCKED","reviewDecision":"CHANGES_REQUESTED","statusCheckRollup":[{"context":"ci/x","state":"SUCCESS",AT},{"name":"lint","status":"COMPLETED","conclusion":"SKIPPED",AT}]}`: {state: "open", hold: shipDiscussions, checks: checksPassed},
		`{"state":"OPEN","mergeStateStatus":"UNSTABLE","statusCheckRollup":[{"context":"ci/x","state":"ERROR",AT},{"name":"lint","status":"COMPLETED","conclusion":"TIMED_OUT",AT}]}`:                                     {state: "open", hold: holdChecking, checks: checksFailed, failed: []string{"ci/x", "lint"}},
		`{"state":"OPEN","mergeStateStatus":"HAS_HOOKS","statusCheckRollup":[{"context":"ci/x","state":"PENDING",AT},{"name":"lint","status":"COMPLETED","conclusion":"FAILURE",AT}]}`:                                    {state: "open", checks: checksRunning, failed: []string{"lint"}},
		`{"state":"MERGED","mergeStateStatus":"UNKNOWN"}`: {state: "merged", hold: holdChecking},
		// A run that is queued again has no start time yet: the pass before it
		// does not count. Neither does a commit status without one.
		`{"state":"OPEN","mergeStateStatus":"CLEAN","statusCheckRollup":[{"name":"unit","status":"COMPLETED","conclusion":"SUCCESS",AT},{"name":"unit","status":"QUEUED","startedAt":"0001-01-01T00:00:00Z"}]}`: {state: "open", checks: checksRunning},
		`{"state":"OPEN","mergeStateStatus":"CLEAN","statusCheckRollup":[{"name":"unit","status":"IN_PROGRESS",AT}]}`:                                                                                           {state: "open", checks: checksRunning},
		`{"state":"OPEN","mergeStateStatus":"CLEAN","statusCheckRollup":[{"context":"ci/x","state":"SUCCESS"}]}`:                                                                                                {state: "open", checks: checksRunning},
	} {
		body = strings.ReplaceAll(body, "AT}", `"startedAt":"2026-01-01T00:00:00Z"}`)
		m.useGH(func(context.Context, string, ...string) (string, error) { return body, nil })
		got, err := m.readGitHubShip(t.Context(), shipPlace{repo: "o/r", github: true}, "12")
		noErr(t, err)
		if got.state != want.state || got.hold != want.hold || got.checks != want.checks || !slices.Equal(got.failed, want.failed) {
			t.Errorf("%s = %+v, want %+v", body, got, want)
		}
	}
	m.useGH(func(context.Context, string, ...string) (string, error) { return "no", nil })
	if _, err := m.readGitHubShip(t.Context(), shipPlace{}, "12"); err == nil {
		t.Error("an answer that is not JSON was read")
	}
}

func TestReadGitLabShipStates(t *testing.T) {
	t.Parallel()
	for body, want := range map[string]shipState{
		// Another commit's pipeline says nothing. That of a merged result counts
		// when it is made of the head: b is, c is of an older one, d is gone.
		`{"state":"opened","detailed_merge_status":"mergeable","sha":"a","head_pipeline":{"id":9,"status":"success","sha":"b"}}`:                                     {state: "open", late: true},
		`{"state":"opened","detailed_merge_status":"mergeable","sha":"a","head_pipeline":{"id":9,"status":"success","sha":"b","ref":"refs/merge-requests/5/merge"}}`: {state: "open", checks: checksPassed},
		`{"state":"opened","detailed_merge_status":"mergeable","sha":"a","head_pipeline":{"id":9,"status":"success","sha":"c","ref":"refs/merge-requests/5/merge"}}`: {state: "open", late: true},
		`{"state":"opened","detailed_merge_status":"mergeable","sha":"a","head_pipeline":{"id":9,"status":"failed","sha":"c","ref":"refs/merge-requests/5/merge"}}`:  {state: "open", late: true},
		`{"state":"opened","detailed_merge_status":"mergeable","sha":"a","head_pipeline":{"id":9,"status":"success","sha":"d","ref":"refs/merge-requests/5/merge"}}`: {state: "open", late: true},
		`{"state":"opened","detailed_merge_status":"mergeable","sha":"a","head_pipeline":{"id":9,"status":"failed","sha":"b","ref":"refs/merge-requests/5/merge"}}`:  {state: "open", checks: checksFailed, failed: []string{"pipeline #9 failed"}},
		`{"state":"locked","detailed_merge_status":"mergeable"}`:                                                                      {state: "open"},
		`{"state":"opened","detailed_merge_status":"requested_changes","head_pipeline":{"id":9,"status":"manual"}}`:                   {state: "open", hold: shipDiscussions, checks: checksFailed, failed: []string{"pipeline #9 waits for a manual job"}},
		`{"state":"opened","detailed_merge_status":"conflict","merge_status":"cannot_be_merged","has_conflicts":true}`:                {state: "open", hold: holdConflict},
		`{"state":"opened","detailed_merge_status":"conflict","merge_status":"cannot_be_merged_recheck","has_conflicts":false}`:       {state: "open", hold: holdChecking},
		`{"state":"opened","detailed_merge_status":"conflict","merge_status":"cannot_be_merged_recheck","has_conflicts":true}`:        {state: "open", hold: holdChecking},
		`{"state":"opened","detailed_merge_status":"checking","merge_status":"checking","has_conflicts":true}`:                        {state: "open", hold: holdChecking},
		`{"state":"opened","detailed_merge_status":"ci_still_running","head_pipeline":{"id":9,"status":"pending"}}`:                   {state: "open", hold: holdChecking, checks: checksRunning},
		`{"state":"opened","detailed_merge_status":"not_approved","has_conflicts":true,"head_pipeline":{"id":9,"status":"canceled"}}`: {state: "open", hold: holdConflict, checks: checksFailed, failed: []string{"pipeline #9 canceled"}},
		`{"state":"opened","detailed_merge_status":"security_policy_violations","head_pipeline":{"id":9,"status":"success"}}`:         {state: "open", hold: shipPolicy, checks: checksPassed},
	} {
		gate := gitLabClientFake(t, map[string]gitLabFixtureResponse{
			"projects/group%2Fsub%2Frepo/merge_requests/5":     {body: body},
			"projects/group%2Fsub%2Frepo/repository/commits/b": {body: `{"parent_ids":["main","a"]}`},
			"projects/group%2Fsub%2Frepo/repository/commits/c": {body: `{"parent_ids":["main","older"]}`},
		})
		got, err := readGitLabShip(t.Context(), gate, "5")
		noErr(t, err)
		if got.state != want.state || got.hold != want.hold || got.late != want.late || got.checks != want.checks || !slices.Equal(got.failed, want.failed) || got.pipeline.ID != 0 && !got.merged && got.pipeline.SHA != got.head {
			t.Errorf("%s = %+v, want %+v", body, got, want)
		}
	}
	if _, err := readGitLabShip(t.Context(), gitLabClientFake(t, nil), "5"); err == nil {
		t.Error("a missing request was read")
	}
	// Not known is not "of another head", which would end the Ship.
	if _, err := readGitLabShip(t.Context(), gitLabClientFake(t, map[string]gitLabFixtureResponse{
		"projects/group%2Fsub%2Frepo/merge_requests/5":     {body: `{"state":"opened","sha":"a","head_pipeline":{"id":9,"status":"running","sha":"b","ref":"refs/merge-requests/5/merge"}}`},
		"projects/group%2Fsub%2Frepo/repository/commits/b": {status: http.StatusForbidden, body: `{}`},
	}), "5"); err == nil {
		t.Error("the merged result was not read, and nobody was told")
	}
}
