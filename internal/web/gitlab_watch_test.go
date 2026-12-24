package web

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

// pacedGitLab is a GitLab of one project whose clock the test moves. It notes
// each question with its time.
type pacedGitLab struct {
	mu        sync.Mutex
	now       time.Time
	pipelines []codehosttest.Pipeline
	requests  []codehosttest.MergeRequest
	unsolved  map[int64]bool // the merge requests with an open review thread
	asked     []pacedQuestion
	note      int                                    // the review comment's number
	parent    string                                 // the head that merged results are of
	foreign   bool                                   // it is no GitLab
	answer    func(http.ResponseWriter, string) bool // in place of the project's
}

type pacedQuestion struct {
	at   time.Time
	what string
}

var pacedNumber = regexp.MustCompile(`/(pipelines|merge_requests)/(\d+)(.*)$`)

func (g *pacedGitLab) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	g.mu.Lock()
	defer g.mu.Unlock()
	path, q := strings.TrimPrefix(r.URL.Path, "/api/v4/"), r.URL.Query()
	what := strings.TrimPrefix(strings.TrimPrefix(path, "projects/group/repo"), "projects/42")
	for _, key := range []string{"updated_after", "sha", "source_branch"} {
		if q.Has(key) {
			what += " by " + key
		}
	}
	if q.Get("state") == "opened" && q.Has("order_by") {
		what += " by " + q.Get("order_by")
	}
	g.asked = append(g.asked, pacedQuestion{g.now, what})
	w.Header().Set("Date", g.now.UTC().Format(http.TimeFormat))
	if !g.foreign {
		w.Header().Set("X-Gitlab-Meta", "{}")
	}
	if g.answer != nil && g.answer(w, what) {
		return
	}
	after := func(at string) bool {
		since, err := time.Parse(time.RFC3339, q.Get("updated_after"))
		have, _ := time.Parse(time.RFC3339, at)
		return err != nil || have.After(since)
	}
	number, rest := int64(0), ""
	if m := pacedNumber.FindStringSubmatch(path); m != nil {
		number, _ = strconv.ParseInt(m[2], 10, 64)
		rest = m[3]
	}
	pipelines, requests := []codehosttest.Pipeline{}, []codehosttest.MergeRequest{}
	for _, p := range slices.Backward(g.pipelines) {
		if (!q.Has("sha") || q.Get("sha") == p.SHA) && after(p.UpdatedAt) && (number == 0 || number == p.ID) {
			pipelines = append(pipelines, p)
		}
	}
	for _, mr := range slices.Backward(g.requests) {
		state := q.Get("state")
		if (!q.Has("source_branch") || q.Get("source_branch") == mr.SourceBranch) && after(mr.UpdatedAt.Format(time.RFC3339Nano)) && (number == 0 || number == mr.IID) && (state == "" || state == "all" || state == mr.State) {
			if mr.Pipeline == nil {
				for _, p := range g.pipelines {
					if p.SHA == mr.SHA {
						mr.Pipeline = &p
					}
				}
			}
			requests = append(requests, mr)
		}
	}
	var body any
	switch {
	case what == "":
		body = map[string]any{"id": 42, "path_with_namespace": "group/repo", "web_url": "https://gitlab.example.com/group/repo", "default_branch": "main"}
	case path == "user":
		body = map[string]any{"id": 1, "username": "me"}
	case strings.HasSuffix(path, "/jobs"):
		body = []any{map[string]any{"id": number * 10, "name": "unit", "stage": "test", "status": pipelines[0].Status, "pipeline": pipelines[0]}}
	case strings.HasSuffix(path, "/trace"):
		_, _ = fmt.Fprintln(w, "FAIL: a test")
		return
	case strings.HasSuffix(path, "/discussions"):
		body = []any{map[string]any{"notes": []any{map[string]any{"id": 7 + g.note, "body": "Use the helper.", "resolvable": true, "resolved": !g.unsolved[number], "author": map[string]any{"id": 7, "username": "bob"}}}}}
	case strings.Contains(path, "/members/"):
		body = map[string]any{"access_level": 40}
	case strings.HasSuffix(path, "/reviewers"):
		body = []any{}
	case strings.Contains(path, "/repository/commits/") && !strings.HasSuffix(path, "/merge_requests"):
		body = map[string]any{"parent_ids": []string{g.parent}}
	case strings.Contains(path, "/repository/commits/"):
		body = slices.DeleteFunc(requests, func(mr codehosttest.MergeRequest) bool { return !strings.Contains(path, "/"+mr.SHA+"/") })
	case strings.Contains(path, "/pipelines") && number != 0 && rest == "":
		body = pipelines[0]
	case strings.Contains(path, "/pipelines"):
		body = pipelines
	case strings.Contains(path, "/merge_requests") && number != 0 && rest == "":
		body = requests[0]
	case strings.Contains(path, "/merge_requests"):
		if q.Get("order_by") == "updated_at" {
			slices.SortStableFunc(requests, func(a, b codehosttest.MergeRequest) int { return b.UpdatedAt.Compare(a.UpdatedAt) })
		}
		size, _ := strconv.Atoi(q.Get("per_page"))
		page, _ := strconv.Atoi(q.Get("page"))
		from := min(max(page-1, 0)*size, len(requests))
		body = requests[from:min(from+size, len(requests))]
	default:
		http.NotFound(w, r)
		return
	}
	_, _ = fmt.Fprint(w, codehosttest.JSON(body))
}

// paced is a uam with Threads on branches of their own in one project of a
// pacedGitLab, both on the test's clock.
type paced struct {
	t       *testing.T
	m       *Manager
	st      *store.Store
	git     *pacedGitLab
	repo    string
	project string
	ticks   int
	pages   int
	merged  atomic.Int32 // what uam merged
}

func newPaced(t *testing.T) *paced {
	t.Helper()
	p := &paced{t: t, git: &pacedGitLab{now: time.Date(2026, 3, 2, 9, 0, 0, 0, time.UTC), unsolved: map[int64]bool{}}, repo: branchRepo(t)}
	srv := httptest.NewServer(p.git)
	t.Cleanup(srv.Close)
	gitIn(t, p.repo, "remote", "add", "origin", "https://gitlab.example.com/group/repo.git")
	prov := agenttest.NewProvider("fake", utilityCaps)
	prov.SetModels(selectionModels(), nil)
	p.st = openTestStore(t)
	p.m = startManager(t, p.st, prov)
	api := gitLabTestClient(srv)
	api.count = p.m.count
	api.now = p.clock
	p.m.now = p.clock
	p.m.useGitLab(t, api)
	p.m.useGlab(t, func(_ context.Context, _ string, _ []string, args ...string) (string, error) {
		if strings.HasPrefix(strings.Join(args, " "), "mr merge") {
			p.merged.Add(1)
		}
		return "", nil
	})
	gitIn(t, p.repo, "update-ref", "refs/remotes/origin/main", "HEAD")
	gitIn(t, p.repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	p.project = addProject(t, p.m, p.repo)
	p.git.take()
	return p
}

func (p *paced) clock() time.Time {
	p.git.mu.Lock()
	defer p.git.mu.Unlock()
	return p.git.now
}

// take are the questions since the last take.
func (g *pacedGitLab) take() []pacedQuestion {
	g.mu.Lock()
	defer g.mu.Unlock()
	out := g.asked
	g.asked = nil
	return out
}

func (g *pacedGitLab) later(d time.Duration) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.now = g.now.Add(d)
}

func (g *pacedGitLab) answers(status int, header map[string]string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.answer = func(w http.ResponseWriter, _ string) bool {
		for name, value := range header {
			w.Header().Set(name, value)
		}
		if status != 0 {
			w.WriteHeader(status)
		}
		return status != 0
	}
}

// thread is a Thread on a branch with a commit of uam's own, pushed now.
func (p *paced) thread(name string) (id, sha string) {
	p.t.Helper()
	dir := p.t.TempDir()
	p.gitNow("worktree", "add", "-q", "-b", name, dir+"/w", "HEAD")
	dir += "/w"
	gitIn(p.t, dir, "commit", "-q", "--allow-empty", "-m", name)
	project := addProject(p.t, p.m, dir)
	s, err := p.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: name})
	noErr(p.t, err)
	sha = gitOutput(p.t, dir, "rev-parse", "HEAD")
	noErr(p.t, p.m.recordGitLabCommit(p.t.Context(), s.ID, sha, name))
	p.push(name, sha)
	p.git.take()
	return s.ID, sha
}

// push has origin's copy of branch be sha since now.
func (p *paced) push(branch, sha string) {
	p.t.Helper()
	p.gitNow("update-ref", "--create-reflog", "-m", "update by push", "refs/remotes/origin/"+branch, sha)
}

// gitNow runs git in the repository, which notes the test's time.
func (p *paced) gitNow(args ...string) {
	p.t.Helper()
	gitAt(p.t, p.clock(), p.repo, args...)
}

// gitAt runs git in dir as at the time at, which its reflogs note.
func gitAt(t *testing.T, at time.Time, dir string, args ...string) {
	t.Helper()
	cmd := exec.CommandContext(t.Context(), "git", args...)
	cmd.Dir, cmd.Env = dir, append(os.Environ(), "GIT_COMMITTER_DATE="+at.Format(time.RFC3339), "GIT_COMMITTER_NAME=x", "GIT_COMMITTER_EMAIL=x@example.com")
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %s: %v %s", args, err, out)
	}
}

func (p *paced) pipeline(id int64, sha, branch, status string) {
	p.git.mu.Lock()
	defer p.git.mu.Unlock()
	at := p.git.now.UTC().Format(time.RFC3339)
	for i := range p.git.pipelines {
		if p.git.pipelines[i].ID == id {
			p.git.pipelines[i].Status, p.git.pipelines[i].UpdatedAt = status, at
			return
		}
	}
	p.git.pipelines = append(p.git.pipelines, codehosttest.Pipeline{ID: id, SHA: sha, Ref: branch, Status: status, UpdatedAt: at, CreatedAt: at, ProjectID: 42})
}

func (p *paced) settings(names ...string) {
	p.t.Helper()
	on := map[string]bool{}
	for _, name := range names {
		on[name] = true
	}
	_, err := p.m.UpdateSettings(SettingsPatch{Switches: on})
	noErr(p.t, err)
}

// open has a new page show the Thread id.
func (p *paced) open(id string) (leave func()) {
	p.t.Helper()
	p.pages++
	return p.connect(fmt.Sprintf("page-%d", p.pages), id)
}

// connect has page show the Thread id over a new event stream.
func (p *paced) connect(page, id string) (cut func()) {
	p.t.Helper()
	sub, _, err := p.m.Subscribe(id)
	noErr(p.t, err)
	p.m.notePage(sub, page)
	p.m.SetViewing(page, id)
	return func() { p.m.Unsubscribe(sub) }
}

// run lets d pass, with the passes of the loops in it, and returns the
// questions with their time since the start of it. The pass over all Threads
// starts git for each one. The service makes it every minute, and run only every
// five: nothing changes a repository while run goes on.
func (p *paced) run(d time.Duration) []string {
	p.t.Helper()
	start := p.clock()
	for end := start.Add(d); p.clock().Before(end); p.ticks++ {
		since := p.clock().Sub(start)
		p.m.gitLabPass(p.t.Context(), since%(5*time.Minute) == 0)
		if p.ticks%6 == 0 {
			p.m.gitHubTick(p.t.Context(), p.ticks/6+1)
		}
		p.m.shipPass(p.t.Context())
		step := gitLabTick
		if p.clock().Sub(start) >= time.Hour {
			step, p.ticks = 5*time.Minute, p.ticks/6*6+5 // each one is a full pass
		}
		p.git.mu.Lock()
		p.git.now = p.git.now.Add(step)
		p.git.mu.Unlock()
	}
	var out []string
	for _, q := range p.git.take() {
		out = append(out, fmt.Sprintf("%s%s", q.at.Sub(start), q.what))
	}
	return out
}

// times are the times of the questions that have what in them.
func times(asked []string, what string) []time.Duration {
	var out []time.Duration
	for _, q := range asked {
		at, rest, _ := strings.Cut(q, "/")
		if d, err := time.ParseDuration(at); err == nil && strings.Contains("/"+rest, what) {
			out = append(out, d)
		}
	}
	return out
}

// near reports whether got are the times want, each time between two at most a
// tenth and a pass longer.
func near(got []time.Duration, want ...time.Duration) bool {
	if len(got) != len(want) {
		return false
	}
	for i, w := range want {
		if got[i] < w || got[i] > w+w/10+time.Duration(i+1)*gitLabTick {
			return false
		}
	}
	return true
}

// Nobody looks and nothing automatic is on: GitLab hears nothing, whatever the
// Thread's pipeline does.
func TestGitLabIsNotAskedForAThreadNobodyLooksAt(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	_, sha := p.thread("work")
	p.pipeline(1, sha, "work", "running")
	if asked := p.run(2 * time.Hour); len(asked) != 0 {
		t.Fatalf("asked = %q", asked)
	}
}

// A commit without a pipeline is looked at three times in the five minutes after
// its push, and then not before the next one.
func TestGitLabIsAskedThreeTimesForACommitWithoutAPipeline(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("ci_fix_loop")
	_, sha := p.thread("work")
	asked := p.run(3 * time.Hour)
	if got := times(asked, "/pipelines by updated_after"); !near(got, 5*time.Second, time.Minute, 5*time.Minute) {
		t.Fatalf("reads = %s of %q", got, asked)
	}
	if len(asked) != 4 || len(times(asked, "/pipelines by sha")) != 1 { // and at last the commit alone
		t.Fatalf("asked = %q", asked)
	}
	p.push("work", sha+"~1") // somebody pushed the branch back, and then again
	p.run(time.Minute)
	p.push("work", sha)
	if got := times(p.run(time.Hour), "/pipelines by updated_after"); len(got) != 3 {
		t.Fatalf("after a push: %s", got)
	}
}

// What runs is read after half a minute, one and two minutes, and then every
// five; once more five minutes after its end; and again from the start when
// somebody starts a job again.
func TestGitLabReadsOfAPipeline(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("ci_fix_loop")
	_, sha := p.thread("work")
	p.pipeline(1, sha, "work", "running")
	looks := "/pipelines by updated_after"
	if got := times(p.run(22*time.Minute), looks); !near(got, 5*time.Second, 35*time.Second, 95*time.Second, 215*time.Second, 515*time.Second, 815*time.Second, 1115*time.Second) {
		t.Fatalf("while it runs: %s", got)
	}
	p.pipeline(1, sha, "work", "failed")
	p.run(5*time.Minute + 40*time.Second)
	p.pipeline(1, sha, "work", "running") // somebody started a job of it again
	if got := times(p.run(16*time.Minute), looks); len(got) < 5 || len(got) > 6 || got[1]-got[0] > 50*time.Second {
		t.Fatalf("after a job was started again: %s", got)
	}
	p.pipeline(1, sha, "work", "success")
	if got := times(p.run(3*time.Hour), looks); len(got) != 2 {
		t.Fatalf("after the end: %s", got)
	}
	p.pipeline(1, sha, "work", "running")
	if got := p.run(time.Hour); len(got) != 0 {
		t.Fatalf("nobody pushed or looked: %q", got)
	}
	// A pipeline that waits for a person has ended.
	p.pipeline(1, sha, "work", "success")
	_, sha = p.thread("manual")
	p.pipeline(2, sha, "manual", "manual")
	if got := times(p.run(3*time.Hour), looks); len(got) != 2 {
		t.Fatalf("waiting for a person: %s", got)
	}
}

// Threads of one project share a read, and one that did not change costs none
// of its own.
func TestGitLabReadsAreForAProject(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("ci_fix_loop")
	shas := map[string]string{}
	for i := range 4 {
		name := fmt.Sprintf("work-%d", i)
		_, shas[name] = p.thread(name)
		p.pipeline(int64(i+1), shas[name], name, "running")
	}
	asked := p.run(40 * time.Minute)
	if looks := times(asked, "/pipelines by updated_after"); len(looks) != len(asked) || len(looks) > 12 {
		t.Fatalf("%d looks of %d questions: %q", len(looks), len(asked), asked)
	}
	// Only the one that failed is read, to send its log back.
	p.pipeline(3, shas["work-2"], "work-2", "failed")
	asked = p.run(10 * time.Minute)
	if own := times(asked, "/pipelines/3"); len(own) != 2 || len(times(asked, "/trace")) == 0 || len(times(asked, "/pipelines/1")) != 0 {
		t.Fatalf("asked = %q", asked)
	}
}

// A Thread that a page opens is read once, and again only after a minute. While
// the page stays open, what runs is read as for a loop.
func TestGitLabReadsForAPage(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	id, sha := p.thread("work")
	p.pipeline(1, sha, "work", "success")
	p.run(3 * time.Hour)
	whole := func(asked []string) int { return len(times(asked, "/repository/commits/")) }
	leave := p.open(id)
	if asked := p.run(20 * time.Minute); whole(asked) != 1 || len(asked) != 4 {
		t.Fatalf("opened: %q", asked)
	}
	leave()
	opens := 0
	for range 3 {
		leave = p.open(id)
		opens += whole(p.run(10 * time.Second))
		leave()
	}
	if opens != 1 { // the first of them, and no other within its minute
		t.Fatalf("%d reads for three opens in half a minute", opens)
	}
	if state, err := p.m.gitLabState(t.Context(), id, false); err != nil || state.Pipeline == nil || state.Pipeline.Status != "success" {
		t.Fatalf("the page shows %+v, %v", state, err)
	}
	p.pipeline(1, sha, "work", "running")
	p.run(time.Minute)
	defer p.open(id)()
	if asked := p.run(10 * time.Minute); whole(asked) != 1 || len(times(asked, "/pipelines by updated_after")) != 4 {
		t.Fatalf("while it runs: %q", asked)
	}
	// Its end is on the page at the next look.
	p.pipeline(1, sha, "work", "failed")
	p.run(5*time.Minute + 40*time.Second)
	if state, err := p.m.gitLabState(t.Context(), id, false); err != nil || state.Pipeline.Status != "failed" || len(state.Jobs) != 1 {
		t.Fatalf("the page shows %+v, %v", state, err)
	}
}

// A turn can start a job again, or open a merge request that starts a pipeline,
// without a push: its end has the pipeline read once more, but not each turn of
// many. A commit that is not on origin has none.
func TestGitLabReadsAfterATurn(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("ci_fix_loop")
	id, sha := p.thread("work")
	turn := func() {
		p.m.mu.Lock()
		defer p.m.mu.Unlock()
		p.m.gitLabLookAtLocked(id, false)
	}
	looks := "/pipelines by updated_after"
	p.run(3 * time.Hour)
	turn()
	p.run(20 * time.Second)
	p.pipeline(1, sha, "work", "running") // that of the merge request
	if got := times(p.run(5*time.Minute), looks); len(got) < 3 {
		t.Fatalf("after a turn that opened a merge request: %s", got)
	}
	p.pipeline(1, sha, "work", "success")
	p.run(3 * time.Hour)
	p.pipeline(1, sha, "work", "failed")
	turn()
	if asked := p.run(4 * time.Minute); len(times(asked, looks)) != 1 || len(times(asked, "/trace")) == 0 {
		t.Fatalf("after a turn that ran a job again: %q", asked)
	}
	p.run(3 * time.Hour)
	many := func(what string) (asked []string) {
		for range 10 {
			turn()
			asked = append(asked, p.run(time.Minute)...)
		}
		if got := times(asked, looks); len(got) == 0 || len(got) > 3 {
			t.Fatalf("%s: %d reads for ten turns in ten minutes", what, len(got))
		}
		return asked
	}
	many("a pipeline that ended")
	id, _ = p.thread("none")
	p.run(time.Hour)
	if asked := many("no pipeline"); len(times(asked, looks)) != len(asked) {
		t.Fatalf("a question of its own for each turn: %q", asked)
	}
	gitIn(t, detail(t, p.m, id).Workdir, "commit", "--allow-empty", "-m", "not pushed")
	turn()
	if asked := p.run(time.Hour); len(asked) != 0 {
		t.Fatalf("asked for a commit that is not on origin: %q", asked)
	}
}

// A repository that keeps no reflog does not say when a branch was pushed: its
// pipeline is read from the time that uam saw the push.
func TestGitLabReadsWithoutAReflog(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("ci_fix_loop")
	_, sha := p.thread("work")
	ref := "refs/remotes/origin/work"
	gitIn(t, p.repo, "config", "core.logAllRefUpdates", "false")
	gitIn(t, p.repo, "update-ref", "-d", ref)
	if asked := p.run(3 * time.Hour); len(asked) != 0 {
		t.Fatalf("before the push: %q", asked)
	}
	gitIn(t, p.repo, "update-ref", ref, sha)
	if out := gitOutput(t, p.repo, "log", "-g", "--format=%gd", ref, "--"); out != "" {
		t.Fatalf("there is a reflog: %q", out)
	}
	if got := times(p.run(time.Hour), "/pipelines by updated_after"); len(got) != 3 {
		t.Fatalf("after the push: %s", got)
	}
	p.m.gitlab.mu.Lock()
	p.m.gitlab.follow = nil // as after a restart
	p.m.gitlab.mu.Unlock()
	if got := times(p.run(time.Hour), "/pipelines by updated_after"); len(got) != 1 {
		t.Fatalf("after a restart: %s", got)
	}
}

// A project that was deleted, or that the account cannot see any more, costs one
// question an hour for each list, however many Threads and routines want it.
func TestGitLabReadsOfAProjectThatIsGone(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("review_feedback")
	for i := range 3 {
		name := fmt.Sprintf("work-%d", i)
		_, sha := p.thread(name)
		p.request(int64(i+1), sha, name, nil)
	}
	p.run(20 * time.Minute)
	p.git.answers(http.StatusNotFound, nil)
	routine := func() (failed int) {
		for _, kind := range []string{store.ScheduleRequestOpened, store.SchedulePipelineFailed} {
			if _, err := p.m.readRoutineEvents(codehost.ByItself(t.Context()), p.repo, store.RoutineSchedule{Kind: kind}); err != nil {
				failed++
			}
		}
		return failed
	}
	var asked []string
	for range 3 * 12 {
		if routine() != 2 {
			t.Fatal("a refused routine reads as one without events")
		}
		asked = append(asked, p.run(5*time.Minute)...)
	}
	if n := len(asked); n == 0 || n > 4*3 { // the three lists, once an hour
		t.Fatalf("%d questions in three hours: %q", n, asked)
	}
	routine() // the last refusal is at most an hour old
	p.git.answers(0, nil)
	if routine() != 2 {
		t.Fatal("a refusal does not hold for an hour")
	}
	p.m.checkGlabStatus(t.Context(), p.repo) // the owner checks the access
	if n := routine(); n != 0 {
		t.Fatalf("%d of 2 routines fail with access again", n)
	}
}

// What does not change for a day is not read any more, and the Thread says so.
func TestGitLabReadsStopAfterADay(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("ci_fix_loop")
	id, sha := p.thread("work")
	p.pipeline(1, sha, "work", "running")
	p.run(time.Hour)
	p.git.later(23 * time.Hour)
	p.run(10 * time.Minute)
	if asked := p.run(2 * time.Hour); len(asked) != 0 {
		t.Fatalf("on the second day: %q", asked)
	}
	said := 0
	d, err := p.m.Detail(id)
	noErr(t, err)
	for _, item := range d.Items {
		said += strings.Count(item.Text, "Pipeline #1 did not change for 24 hours. UAM asks GitLab about it again when you open this thread, push, or select Refresh.")
	}
	if said != 1 {
		t.Fatalf("said %d times: %+v", said, d.Items)
	}
	if _, err := p.m.gitLabState(t.Context(), id, true); err != nil || len(times(p.run(10*time.Minute), "/pipelines")) < 3 {
		t.Fatalf("Refresh does not follow it again: %v", err)
	}
}

// A page shows the error of a read that its Thread shared with others beside the
// last pipeline, until GitLab works again. Changed settings for GitLab end each
// wait.
func TestGitLabReadsThatFail(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("ci_fix_loop")
	id, sha := p.thread("work")
	defer p.open(id)()
	p.pipeline(1, sha, "work", "running")
	p.run(time.Minute)
	shows := func() GitLabPipelineState {
		state, err := p.m.gitLabState(t.Context(), id, false)
		noErr(t, err)
		return state
	}
	p.git.answers(http.StatusBadGateway, nil)
	p.run(3 * time.Minute)
	if state := shows(); state.Error == "" || state.Pipeline == nil || state.WaitsUntil == nil {
		t.Fatalf("while GitLab is down: %+v", state)
	}
	p.git.answers(0, nil)
	p.run(5 * time.Minute)
	if state := shows(); state.Error != "" || state.Pipeline == nil || state.Pipeline.Status != "running" {
		t.Fatalf("GitLab is back: %+v", state)
	}
	p.git.answers(http.StatusForbidden, nil)
	p.run(20 * time.Minute)
	p.git.answers(0, nil)
	if asked := p.run(10 * time.Minute); len(asked) != 0 || shows().Error == "" {
		t.Fatalf("after a refusal: %q, %+v", asked, shows())
	}
	p.m.gitLabForget()
	if asked := p.run(time.Minute); len(asked) == 0 || shows().Pipeline == nil {
		t.Fatalf("after the settings changed: %q, %+v", asked, shows())
	}
}

// What GitLab refuses is asked again after an hour, and not each minute.
func TestGitLabReadsAfterARefusal(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("ci_fix_loop")
	id, sha := p.thread("work")
	p.pipeline(1, sha, "work", "running")
	p.git.answers(http.StatusForbidden, nil)
	if asked := p.run(3 * time.Hour); len(asked) > 4 {
		t.Fatalf("asked = %q", asked)
	}
	p.git.answers(0, nil)
	p.run(90 * time.Minute)
	if state, err := p.m.gitLabState(t.Context(), id, false); err != nil || state.Pipeline == nil {
		t.Fatalf("with access again: %+v, %v", state, err)
	}
}

func (p *paced) request(iid int64, sha, branch string, change func(*codehosttest.MergeRequest)) {
	p.git.mu.Lock()
	defer p.git.mu.Unlock()
	for i := range p.git.requests {
		if p.git.requests[i].IID == iid {
			change(&p.git.requests[i])
			return
		}
	}
	mr := codehosttest.MergeRequest{IID: iid, SHA: sha, State: "opened", SourceBranch: branch, TargetBranch: "main", Source: 42, Target: 42, Status: "mergeable", UpdatedAt: p.git.now, WebURL: fmt.Sprintf("https://gitlab.example.com/group/repo/-/merge_requests/%d", iid)}
	if change != nil {
		change(&mr)
	}
	p.git.requests = append(p.git.requests, mr)
}

// The review loop asks once for all the requests of a project, each five
// minutes, and reads one only when it changed. GitLab can leave the date as it
// is for a comment within a minute of the last change.
func TestGitLabReadsOfReviewComments(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("review_feedback")
	ids := map[string]string{}
	for i := range 3 {
		name := fmt.Sprintf("work-%d", i)
		id, sha := p.thread(name)
		ids[name] = id
		p.request(int64(i+1), sha, name, nil)
	}
	lists := "/merge_requests by updated_at"
	p.run(10 * time.Minute)
	asked := p.run(time.Hour)
	if n := len(times(asked, lists)); n < 9 || n > 12 || len(asked) > n+3 {
		t.Fatalf("%d lists of %d questions: %q", n, len(asked), asked)
	}
	p.git.mu.Lock()
	p.git.unsolved[2] = true
	p.git.mu.Unlock()
	p.request(2, "", "", func(mr *codehosttest.MergeRequest) { mr.Notes, mr.UpdatedAt = 1, p.git.now })
	asked = p.run(13 * time.Minute)
	if len(times(asked, "/merge_requests/2/discussions")) == 0 || len(times(asked, "/merge_requests/1")) != 0 {
		t.Fatalf("after a comment: %q", asked)
	}
	if n := p.m.counted("review_rounds"); n != 1 {
		t.Fatalf("%d rounds", n)
	}
	// One more can come in the same minute, so that the date stays: it is read once
	// more five minutes later, and then no more.
	p.request(1, "", "", func(mr *codehosttest.MergeRequest) { mr.Notes, mr.UpdatedAt = 1, p.git.now })
	asked = p.run(time.Hour)
	if reads := times(asked, "/merge_requests/1/discussions"); len(reads) != 2 || reads[1]-reads[0] < gitLabAfterEnd {
		t.Fatalf("reads after a change: %s of %q", reads, asked)
	}
}

// What the loop could not read is read again: the comments of a request whose
// first read failed, and with "merge when green" the state of one that GitLab
// still checks, or whose merged result it still builds, which it gives no new
// date for.
func TestGitLabReadsAnUnreadRequestAgain(t *testing.T) {
	t.Parallel()
	for status, after := range map[int]time.Duration{http.StatusBadGateway: 20 * time.Minute, http.StatusForbidden: 70 * time.Minute} {
		p := newPaced(t)
		p.settings("review_feedback")
		_, sha := p.thread("work")
		p.request(1, sha, "work", nil)
		p.run(20 * time.Minute)
		p.git.mu.Lock()
		p.git.unsolved[1] = true
		p.git.answer = func(w http.ResponseWriter, what string) bool {
			if strings.HasSuffix(what, "/discussions") {
				w.WriteHeader(status)
				return true
			}
			return false
		}
		p.git.mu.Unlock()
		p.request(1, "", "", func(mr *codehosttest.MergeRequest) { mr.Notes, mr.UpdatedAt = 1, p.git.now })
		asked := p.run(20 * time.Minute)
		if n := len(times(asked, "/discussions")); n == 0 || n > 15 || p.m.counted("review_rounds") != 0 {
			t.Fatalf("%d: %d questions, %d rounds without the comments: %q", status, n, p.m.counted("review_rounds"), asked)
		}
		p.git.answers(0, nil)
		p.run(after)
		if n := p.m.counted("review_rounds"); n != 1 {
			t.Fatalf("%d: %d rounds, want 1", status, n)
		}
	}
	p := newPaced(t)
	p.settings("merge_when_green")
	for _, tc := range []struct {
		name        string
		first, then func(*codehosttest.MergeRequest)
	}{
		{"it is checked", func(mr *codehosttest.MergeRequest) { mr.Status = "checking" }, func(mr *codehosttest.MergeRequest) { mr.Status = "mergeable" }},
		{"its merged result is built", func(mr *codehosttest.MergeRequest) {
			mr.Pipeline = &codehosttest.Pipeline{ID: 9, SHA: strings.Repeat("e", 40), Ref: "refs/merge-requests/3/merge", Status: "running"}
		}, func(mr *codehosttest.MergeRequest) { mr.Pipeline.Status = "success" }},
	} {
		p.git.mu.Lock()
		p.git.requests, p.git.pipelines = nil, nil
		p.git.mu.Unlock()
		p.merged.Store(0)
		branch := strings.ReplaceAll(tc.name, " ", "-")
		_, sha := p.thread(branch)
		p.git.mu.Lock()
		p.git.parent = sha
		p.git.mu.Unlock()
		if tc.name == "it is checked" {
			p.pipeline(3, sha, branch, "success")
		}
		p.request(3, sha, branch, tc.first)
		p.run(12 * time.Minute)
		if n := p.merged.Load(); n != 0 {
			t.Fatalf("%s: %d merges", tc.name, n)
		}
		p.request(3, "", "", tc.then)
		p.run(6 * time.Minute)
		if n := p.merged.Load(); n != 1 {
			t.Fatalf("%s: %d merges, want 1", tc.name, n)
		}
	}
}

// With "merge when green", a request with an open review thread is read four
// times an hour: GitLab gives it no new date when the thread is resolved.
func TestGitLabMergesOnceTheReviewThreadsAreResolved(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("merge_when_green")
	_, sha := p.thread("work")
	p.pipeline(3, sha, "work", "success")
	p.git.mu.Lock()
	p.git.unsolved[3] = true
	p.git.mu.Unlock()
	p.request(3, sha, "work", func(mr *codehosttest.MergeRequest) { mr.Notes = 1 })
	p.run(30 * time.Minute)
	if n := len(times(p.run(time.Hour), "/discussions")); n < 3 || n > 4 || p.merged.Load() != 0 {
		t.Fatalf("%d reads in an hour, %d merges", n, p.merged.Load())
	}
	p.git.mu.Lock()
	p.git.unsolved[3] = false
	p.git.mu.Unlock()
	p.run(20 * time.Minute)
	if n := p.merged.Load(); n != 1 {
		t.Fatalf("%d merges, want 1", n)
	}
}

// A Thread that goes to another branch leaves the request of the last one.
func TestGitLabReadsTheRequestOfTheBranch(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("review_feedback")
	id, sha := p.thread("work")
	p.request(1, sha, "work", nil)
	p.run(10 * time.Minute)
	target, err := p.m.gitTarget(id)
	noErr(t, err)
	gitIn(t, target.workdir, "switch", "-q", "-c", "next")
	p.git.mu.Lock()
	p.git.unsolved[1] = true
	p.git.mu.Unlock()
	p.request(1, "", "", func(mr *codehosttest.MergeRequest) { mr.Notes, mr.UpdatedAt = 1, p.git.now })
	asked := p.run(time.Hour)
	if n := p.m.counted("review_rounds"); n != 0 || len(times(asked, "/merge_requests/1")) != 0 {
		t.Fatalf("%d rounds of another branch: %q", n, asked)
	}
	p.request(2, sha, "next", nil)
	if asked = p.run(10 * time.Minute); len(times(asked, "/merge_requests/2")) == 0 {
		t.Fatalf("the request of the branch is not read: %q", asked)
	}
}

// The hourly check of merged branches is one question for a project, and asks
// about the one branch whose request changed.
func TestGitLabReadsOfMergedBranches(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	var asks []hostAsk
	common := gitOutput(t, p.repo, "rev-parse", "--path-format=absolute", "--git-common-dir")
	for i := range 4 {
		name := fmt.Sprintf("work-%d", i)
		_, sha := p.thread(name)
		p.request(int64(i+1), sha, name, func(mr *codehosttest.MergeRequest) { mr.UpdatedAt = p.git.now.Add(-48 * time.Hour) })
		asks = append(asks, hostAsk{repo: common, dir: p.repo, branch: name, tip: sha})
	}
	ctx := codehost.ByItself(t.Context())
	if left := p.m.gitLabMerged(ctx, asks); len(left) != 0 {
		t.Fatalf("nothing changed: %+v", left)
	}
	if n := len(p.git.take()); n != 1 {
		t.Fatalf("%d questions", n)
	}
	p.git.later(time.Hour)
	p.request(3, "", "", func(mr *codehosttest.MergeRequest) { mr.State, mr.UpdatedAt = "merged", p.git.now })
	p.git.later(time.Minute)
	if left := p.m.gitLabMerged(ctx, asks); len(left) != 1 || left[0].branch != "work-2" {
		t.Fatalf("one was merged: %+v", left)
	}
	if n := len(p.git.take()); n != 1 {
		t.Fatalf("%d questions", n)
	}
	// The host was silent about one, and another got a commit since: ask.
	p.m.rememberHost(asks[0], hostAnswer{tip: asks[0].tip, at: p.clock(), failed: true})
	asks[1].tip = strings.Repeat("a", 40)
	p.git.later(time.Hour)
	left := p.m.gitLabMerged(ctx, asks)
	if len(left) != 3 || left[0].branch != "work-0" || left[1].branch != "work-1" || left[2].branch != "work-2" {
		t.Fatalf("left = %+v", left)
	}
	p.git.answers(http.StatusForbidden, nil)
	p.git.later(time.Hour)
	if left := p.m.gitLabMerged(ctx, asks); len(left) != len(asks) {
		t.Fatalf("without the list each is asked: %+v", left)
	}
}

// A Thread where nothing happened for a day costs the review loop nothing, and
// says so once. Opening it starts another day.
func TestGitLabReviewCommentsStopAfterADay(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("review_feedback")
	id, sha := p.thread("work")
	p.pipeline(1, sha, "work", "success")
	p.request(1, sha, "work", nil)
	p.run(time.Hour)
	p.git.later(23 * time.Hour)
	p.run(10 * time.Minute)
	if asked := p.run(2 * time.Hour); len(asked) != 0 {
		t.Fatalf("on the second day: %q", asked)
	}
	d, err := p.m.Detail(id)
	noErr(t, err)
	said := 0
	for _, item := range d.Items {
		said += strings.Count(item.Text, "Nothing changed on merge request !1 for 24 hours.")
	}
	if said != 1 {
		t.Fatalf("said %d times: %+v", said, d.Items)
	}
	leave := p.open(id)
	asked := p.run(time.Minute)
	leave()
	if asked = append(asked, p.run(time.Hour)...); len(times(asked, "/merge_requests/1")) != 0 || len(times(asked, "/merge_requests by updated_at")) == 0 {
		t.Fatalf("opened again: %q", asked)
	}
}

// Where more requests are open than one page has, a Thread whose request
// is not in it asks once for its own branch, and then goes by the list again.
func TestGitLabReadsOfABusyProject(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("review_feedback")
	_, sha := p.thread("work")
	now := p.clock()
	p.request(1, sha, "work", func(mr *codehosttest.MergeRequest) { mr.UpdatedAt = now.Add(-10 * time.Hour) })
	for i := range codehosttest.PageSize + 50 {
		p.request(int64(i+10), "", "other", func(mr *codehosttest.MergeRequest) { mr.UpdatedAt = now.Add(-time.Duration(i+1) * time.Minute) })
	}
	asked := p.run(30 * time.Minute)
	own, lists := len(times(asked, "/merge_requests by source_branch")), len(times(asked, "/merge_requests by updated_at"))
	if own != 1 || lists > 8 || len(times(asked, "/merge_requests/1")) != 2 {
		t.Fatalf("%d own questions, %d lists: %q", own, lists, asked)
	}
	p.request(1, "", "", func(mr *codehosttest.MergeRequest) { mr.UpdatedAt = p.git.now })
	asked = p.run(10 * time.Minute)
	if n := len(times(asked, "/merge_requests/1")); n == 0 || len(times(asked, "/merge_requests by source_branch")) != 0 {
		t.Fatalf("after a change: %q", asked)
	}
	p.request(1, "", "", func(mr *codehosttest.MergeRequest) { mr.State, mr.UpdatedAt = "merged", p.git.now })
	p.run(5 * time.Minute)
	if asked = p.run(time.Hour); len(times(asked, "/merge_requests/1")) != 0 {
		t.Fatalf("after the merge: %q", asked)
	}
}

// A full page of requests is not all of them, also when GitLab gives them no date: the
// request that uam follows stays.
func TestGitLabRequestThatIsNotOnThePageStays(t *testing.T) {
	t.Parallel()
	for rows, want := range map[int]int64{codehosttest.PageSize: 1, codehosttest.PageSize - 1: 0} {
		gate := gitLabClientFake(t, map[string]codehosttest.Answer{"projects/group%2Fsub%2Frepo/merge_requests?changed": {Body: "[" + strings.Repeat(`{"iid":7,"source_branch":"other"},`, rows-1) + `{"iid":8,"source_branch":"other"}]`}})
		now := time.Now()
		r := gitLabReviewed{branch: "work", iid: 1, asked: now, gitLabWatch: gitLabWatch{next: now.Add(time.Hour)}}
		if req, err := r.read(t.Context(), gate.Repo, false, now); req != nil || err != nil || r.iid != want {
			t.Errorf("%d rows: follows %d, %v, want %d", rows, r.iid, err, want)
		}
	}
}

// Where one page does not have all that changed, uam asks for each due commit alone, in
// the project that the page was read for: with the last request of the hour, too, after
// GitLab refused the one before.
func TestGitLabReadsOfTheLastRequest(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("ci_fix_loop")
	p.thread("one")
	p.thread("two")
	for i := range 120 {
		p.pipeline(int64(i+100), strings.Repeat("a", 40), "other", "success")
	}
	gate, ok := p.m.gitLabRepo(t.Context(), p.repo)
	if !ok {
		t.Fatal("no GitLab")
	}
	const left = 3 // what changed, and each commit
	for range 120 - left {
		noErr(t, gate.Get(codehost.ByItself(t.Context()), "user", new(any), codehost.Ask{}))
	}
	p.git.take()
	refused := false
	p.git.mu.Lock()
	p.git.answer = func(w http.ResponseWriter, what string) bool {
		if what != "/pipelines by sha" || refused {
			return false
		}
		refused = true
		w.WriteHeader(http.StatusForbidden)
		return true
	}
	p.git.mu.Unlock()
	asked := p.run(2 * gitLabTick)
	if want := []string{"10s/pipelines by updated_after", "10s/pipelines by sha", "10s/pipelines by sha"}; !slices.Equal(asked, want) {
		t.Fatalf("asked %q, want %q", asked, want)
	}
}

// A lost connection is no opening: only a page that shows the Thread anew has it
// read again. What a page asks for stays in uam's own limit. A page that is
// hidden asks nothing, and shown again it starts another day.
func TestGitLabReadsForAPageThatStays(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	id, sha := p.thread("work")
	p.pipeline(1, sha, "work", "success")
	whole := func(asked []string) int { return len(times(asked, "/repository/commits/")) }
	cut := p.connect("tab", id)
	p.run(10 * time.Minute)
	for range 5 {
		cut()
		cut = p.connect("tab", id)
		if asked := p.run(2 * time.Minute); len(asked) != 0 {
			t.Fatalf("the same page connects again: %q", asked)
		}
	}
	defer func() { cut() }()
	p.pipeline(1, sha, "work", "running")
	defer p.open(id)() // which reads it
	p.run(time.Minute)
	p.m.SetViewing("page-1", "")
	p.m.SetViewing("tab", "")
	p.run(10 * time.Second)
	if asked := p.run(3 * time.Hour); len(asked) != 0 {
		t.Fatalf("hidden: %q", asked)
	}
	p.m.SetViewing("tab", id)
	// The pipeline runs for three hours now, so it is asked for less often.
	if asked := p.run(10 * time.Minute); whole(asked) != 1 || len(times(asked, "/pipelines by updated_after")) != 2 {
		t.Fatalf("shown again: %q", asked)
	}
	// It stops after a day, and another page starts it again.
	p.git.later(23*time.Hour + 50*time.Minute)
	p.run(10 * time.Minute)
	if asked := p.run(time.Hour); len(asked) != 0 {
		t.Fatalf("on the second day: %q", asked)
	}
	defer p.open(id)()
	if asked := p.run(10 * time.Minute); whole(asked) != 1 || len(times(asked, "/pipelines by updated_after")) == 0 {
		t.Fatalf("a second page: %q", asked)
	}
	gate, _ := p.m.gitLabOrigin(t.Context(), id)
	spendBudget(t, gate)
	p.git.take()
	defer p.open(id)()
	if asked := p.run(10 * time.Minute); len(asked) != 0 {
		t.Fatalf("past the limit: %q", asked)
	}
	state, err := p.m.gitLabState(t.Context(), id, false)
	if err != nil || state.Pipeline == nil || state.CheckedAt == nil || state.WaitsUntil == nil || !state.WaitsUntil.After(p.clock()) {
		t.Fatalf("the page shows %+v, %v", state, err)
	}
	if state, err = p.m.gitLabState(t.Context(), id, true); err != nil || !state.CheckedAt.Equal(p.clock()) {
		t.Fatalf("Refresh waits: %+v, %v", state, err)
	}
}

// A question that all Threads of a project share fails once for all of them, and
// is one again after the wait. An error of one Thread's own question is not the
// others'.
func TestGitLabReadsAfterASharedError(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("ci_fix_loop")
	ids, leave := make([]string, 5), make([]func(), 5)
	for i := range ids {
		name := fmt.Sprintf("work-%d", i)
		var sha string
		ids[i], sha = p.thread(name)
		leave[i] = p.open(ids[i])
		p.pipeline(int64(i+1), sha, name, "running")
	}
	p.run(5 * time.Minute)
	p.git.answers(http.StatusBadGateway, nil)
	p.run(6 * time.Minute)
	p.git.answers(0, nil)
	if asked := p.run(5 * time.Minute); len(asked) == 0 || len(asked) > len(times(asked, "/pipelines by updated_after"))+1 {
		t.Fatalf("after the error: %q", asked)
	}
	for _, leave := range leave {
		leave()
	}
	p.git.mu.Lock()
	p.git.pipelines = p.git.pipelines[1:]
	for i := range codehosttest.PageSize {
		at := p.git.now.UTC().Format(time.RFC3339)
		p.git.pipelines = append(p.git.pipelines, codehosttest.Pipeline{ID: int64(100 + i), SHA: strings.Repeat("b", 40), Ref: "other", Status: "running", UpdatedAt: at, ProjectID: 42})
	}
	p.git.answer = func(w http.ResponseWriter, what string) bool {
		if what == "/pipelines by sha" {
			w.WriteHeader(http.StatusForbidden)
			return true
		}
		return false
	}
	for i := 1; i < 4; i++ { // these are in the list, before the others
		p.git.pipelines[i].Status, p.git.pipelines[i].UpdatedAt = "success", p.git.now.UTC().Format(time.RFC3339)
	}
	p.git.pipelines = append(p.git.pipelines[4:], p.git.pipelines[1:4]...)
	p.git.mu.Unlock()
	p.run(6 * time.Minute)
	bad := 0
	for _, id := range ids {
		state, err := p.m.gitLabState(t.Context(), id, false)
		noErr(t, err)
		if state.Error != "" {
			bad++
		} else if state.Pipeline == nil {
			t.Errorf("%s has no pipeline: %+v", id, state)
		}
	}
	if bad == 0 || bad > 2 {
		t.Fatalf("%d Threads have an error", bad)
	}
}

// An answer that was asked for before the last Refresh does not take its place.
func TestGitLabKeepsTheNewestAnswer(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	id, sha := p.thread("work")
	p.pipeline(1, sha, "work", "running")
	defer p.open(id)()
	p.run(time.Minute)
	key, rec, gate, state, err := p.m.gitLabSelection(t.Context(), id)
	noErr(t, err)
	old, _ := p.m.cachedGitLabState(key, state)
	asked := p.clock()
	p.git.later(5 * time.Second)
	p.pipeline(1, sha, "work", "success")
	_, err = p.m.gitLabState(t.Context(), id, true)
	noErr(t, err)
	p.m.gitLabMoved(codehost.ByItself(t.Context()), gitLabDue{id: id, key: key, rec: rec, gate: gate, state: old, follow: gitLabFollow{seen: asked}}, codehost.Moves{All: true}, asked, nil)
	if state, err := p.m.gitLabState(t.Context(), id, false); err != nil || state.Pipeline.Status != "success" || len(state.Jobs) != 1 {
		t.Fatalf("the page shows %+v, %v", state, err)
	}
	p.m.gitlab.mu.Lock()
	defer p.m.gitlab.mu.Unlock()
	if f := p.m.gitlab.follow[id]; !f.over {
		t.Fatalf("the ended pipeline is followed as one that runs: %+v", f)
	}
}

// While uam starts, its first questions are spread over two minutes. A push in
// that time waits for none of it.
func TestGitLabReadsAreSpreadAtTheStart(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("ci_fix_loop", "review_feedback")
	const n = 12
	for i := range n {
		name := fmt.Sprintf("work-%d", i)
		_, sha := p.thread(name)
		p.request(int64(i+1), sha, name, nil)
	}
	p.git.later(time.Hour)
	p.m.gitlab.mu.Lock()
	p.m.gitlab.start, p.m.gitlab.follow = p.clock(), nil
	p.m.gitlab.mu.Unlock()
	p.git.later(time.Second)
	_, sha := p.thread("new")
	p.pipeline(1, sha, "new", "running")
	asked := p.run(2*time.Minute + gitLabTick)
	if first := times(asked, "/pipelines by updated_after"); len(first) == 0 || len(first) > 4 || first[0] > 5*time.Second+gitLabTick {
		t.Fatalf("the new push waits: %s", first)
	}
	for _, what := range []string{"/pipelines by sha", "/merge_requests/"} {
		first := times(asked, what)
		if len(first) != n || slices.Max(first)-slices.Min(first) < 20*time.Second {
			t.Errorf("%d questions %s at %s", len(first), what, first)
		}
	}
}

// A pipeline that ended before uam saw the push of its commit is found.
func TestGitLabFindsAPipelineOlderThanThePush(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("ci_fix_loop")
	id, sha := p.thread("work")
	p.pipeline(1, sha, "work", "failed")
	p.git.later(time.Hour)
	p.push("work", sha+"~1")
	p.push("work", sha) // as a fetch of what another machine pushed
	p.run(6 * time.Minute)
	if state, err := p.m.gitLabState(t.Context(), id, false); err != nil || state.Pipeline == nil {
		t.Fatalf("the pipeline is not found: %+v, %v", state, err)
	}
}

// A click on Refresh does not wait for what uam asks by itself.
func TestGitLabRefreshWaitsForNobody(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	id, sha := p.thread("work")
	other, _ := p.thread("other")
	p.pipeline(1, sha, "work", "running")
	p.run(time.Minute)
	api := p.m.testClient(t)
	next, asks, hold := api.transport, make(chan struct{}, 1), make(chan struct{})
	api.transport = codehosttest.RoundTrip(func(r *http.Request) (*http.Response, error) {
		if codehost.IsByItself(r.Context()) {
			select {
			case asks <- struct{}{}:
			default:
			}
			<-hold
		}
		return next.RoundTrip(r)
	})
	background := make(chan struct{})
	go func() {
		defer close(background)
		_, _ = p.m.gitLabState(codehost.ByItself(t.Context()), other, true)
	}()
	<-asks // a request of uam's own is on its way
	clicked := make(chan error)
	go func() {
		_, err := p.m.gitLabState(t.Context(), id, true)
		clicked <- err
	}()
	select {
	case err := <-clicked:
		noErr(t, err)
	case <-time.After(10 * time.Second):
		t.Error("the click waits")
	}
	close(hold)
	<-background
}

// spendBudget has uam ask gate's GitLab by itself until it may not any more.
func spendBudget(t *testing.T, gate codehost.Repo) {
	t.Helper()
	for range 200 {
		var waits *codehost.WaitError
		var user struct{}
		if errors.As(gate.Get(codehost.ByItself(t.Context()), "user", &user, codehost.Ask{}), &waits) {
			return
		}
	}
	t.Fatal("uam has no limit")
}

// hour lets an hour pass, and counts what GitLab heard.
func (p *paced) hour() int {
	p.t.Helper()
	return len(p.run(time.Hour))
}

// A read without Refresh asks no server. A project that GitLab does not show is
// looked for a few times, and one whose host said to wait not before that, for
// whichever project.
func TestGitLabReadsOfAProjectThatIsNotThere(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name  string
		most  int
		other bool // it is no GitLab
	}{{"not on this GitLab", 4, false}, {"no GitLab", 1, true}} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			p := newPaced(t)
			p.settings("ci_fix_loop", "review_feedback", "merge_when_green")
			p.git.answers(http.StatusNotFound, nil)
			p.git.mu.Lock()
			p.git.foreign = tc.other
			p.git.mu.Unlock()
			p.m.host.Forget()
			id, _ := p.thread("work")
			defer p.open(id)()
			for range 20 {
				if _, err := p.m.gitLabState(t.Context(), id, false); err != nil {
					t.Fatal(err)
				}
			}
			if asked := p.git.take(); len(asked) != 0 {
				t.Fatalf("a read of what is known asks: %v", asked)
			}
			n := p.hour()
			t.Logf("%d requests in an hour", n)
			if n == 0 && !tc.other || n > tc.most { // it was asked when the project was added
				t.Fatalf("%d questions in the first hour, want at most %d", n, tc.most)
			}
			if n := p.hour(); n > 0 {
				t.Fatalf("%d questions in the second hour", n)
			}
			if state, err := p.m.gitLabState(t.Context(), id, false); err != nil || state.Error == "" {
				t.Fatalf("the page shows no error: %+v, %v", state, err)
			}
			p.git.answers(0, nil)
			if state, err := p.m.gitLabState(t.Context(), id, true); err != nil || state.Error != "" {
				t.Fatalf("Refresh does not look again: %+v, %v", state, err)
			}
		})
	}
	p := newPaced(t)
	p.settings("ci_fix_loop")
	p.thread("work")
	p.git.answers(http.StatusTooManyRequests, map[string]string{"Retry-After": "1800"})
	if n := len(p.run(10 * time.Minute)); n != 1 {
		t.Fatalf("%d questions with a Retry-After", n)
	}
	other := branchRepo(t)
	gitIn(t, other, "remote", "add", "origin", "https://gitlab.example.com/group/other.git")
	s, err := p.m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, p.m, other), Name: "other"})
	noErr(t, err)
	sha := gitOutput(t, other, "rev-parse", "HEAD")
	noErr(t, p.m.recordGitLabCommit(t.Context(), s.ID, sha, "main"))
	gitAt(t, p.clock(), other, "update-ref", "--create-reflog", "refs/remotes/origin/main", sha)
	defer p.open(s.ID)()
	if asked := p.run(10 * time.Minute); len(asked) != 0 {
		t.Fatalf("another project of the host asks: %q", asked)
	}
}

// While a backup keeps an investigation from starting, the pipeline is read again
// once a minute and not at each look, and the investigation starts after it.
func TestGitLabInvestigationWaitsForABackup(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("gitlab_auto_investigate")
	off := false
	_, err := p.m.UpdateSettings(SettingsPatch{TitleModel: map[string]string{"fake": "b"}, SuggestReplies: &off})
	noErr(t, err)
	_, sha := p.thread("work")
	p.pipeline(1, sha, "work", "failed")
	p.m.mu.Lock()
	p.m.backups.hold = make(chan struct{})
	p.m.mu.Unlock()
	threads := func() int {
		p.m.mu.Lock()
		defer p.m.mu.Unlock()
		return len(p.m.sessions)
	}
	asked := p.run(10 * time.Minute)
	if reads := times(asked, "/pipelines/1/jobs"); len(reads) < 8 || len(reads) > 11 || threads() != 1 {
		t.Fatalf("%d threads, reads = %s", threads(), reads)
	}
	p.m.mu.Lock()
	p.m.backups.hold = nil
	p.m.mu.Unlock()
	p.run(2 * time.Minute)
	if n := threads(); n != 2 {
		t.Fatalf("%d threads after the backup", n)
	}
}

// Threads that one question was for are read together again: time goes on while
// uam works through them.
func TestGitLabReadsStayTogether(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	var calls atomic.Int64
	p.m.now = func() time.Time { return p.clock().Add(time.Duration(calls.Add(1)) * time.Microsecond) }
	p.settings("ci_fix_loop")
	for i := range 5 {
		name := fmt.Sprintf("work-%d", i)
		_, sha := p.thread(name)
		p.pipeline(int64(i+1), sha, name, "running")
	}
	p.run(10 * time.Minute)
	if got := times(p.run(time.Hour), "/pipelines by updated_after"); len(got) < 10 || len(got) > 13 {
		t.Fatalf("%d questions for five running pipelines in an hour: %s", len(got), got)
	}
}

// What twenty Threads of one project cost in the hour after their pushes, five
// each without a pipeline, with one that ended, one that runs, and put away.
func TestGitLabRequestsOfAnHour(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name     string
		switches []string
		page     bool
		most     int
	}{
		{"nothing is on", nil, false, 0},
		{"a page is open", nil, true, 25},
		{"failed pipelines", []string{"ci_fix_loop"}, false, 25},
		{"every loop", []string{"ci_fix_loop", "review_feedback", "merge_when_green"}, false, 75},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			p := newPaced(t)
			p.settings(tc.switches...)
			var shown string
			for i := range 20 {
				name := fmt.Sprintf("work-%d", i)
				id, sha := p.thread(name)
				if i >= 5 {
					p.pipeline(int64(i), sha, name, map[bool]string{true: "running", false: "success"}[i >= 10 && i < 15])
					p.request(int64(i), sha, name, func(mr *codehosttest.MergeRequest) { mr.Status = "not_approved" })
				}
				if i >= 15 {
					p.m.mu.Lock()
					p.m.sessions[id].stage = StageSettled
					p.m.mu.Unlock()
				}
				if i == 12 {
					shown = id
				}
			}
			if tc.page {
				defer p.open(shown)()
			}
			asked := p.run(time.Hour)
			t.Logf("%d requests", len(asked))
			if len(asked) > tc.most {
				t.Fatalf("%d requests, want at most %d: %q", len(asked), tc.most, asked)
			}
		})
	}
}

// Session stats count what GitLab was asked, and what had to wait.
func TestGitLabBudgetCounts(t *testing.T) {
	t.Parallel()
	p := newPaced(t)
	p.settings("ci_fix_loop")
	_, sha := p.thread("work")
	p.pipeline(1, sha, "work", "running")
	asked, waited := p.m.counted("gitlab_requests"), p.m.counted("gitlab_requests_waited")
	if n := len(p.run(10 * time.Minute)); n == 0 || p.m.counted("gitlab_requests")-asked != n || p.m.counted("gitlab_requests_waited") != waited {
		t.Fatalf("%d questions, counted %d and %d", n, p.m.counted("gitlab_requests")-asked, p.m.counted("gitlab_requests_waited")-waited)
	}
	p.git.answers(http.StatusTooManyRequests, map[string]string{"Retry-After": "1200"})
	if n := len(p.run(18 * time.Minute)); n != 1 || p.m.counted("gitlab_requests_waited") > waited+1 {
		t.Fatalf("%d questions while GitLab holds uam, %d waited", n, p.m.counted("gitlab_requests_waited")-waited)
	}
}
