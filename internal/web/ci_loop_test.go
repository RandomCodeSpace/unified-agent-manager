package web

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
)

// sentTexts are the prompts a conversation was sent.
func sentTexts(c *agenttest.Conversation) []string {
	var out []string
	for _, p := range c.Prompts() {
		out = append(out, p.Text)
	}
	return out
}

// endTurn runs and completes the turn a send started.
func endTurn(c *agenttest.Conversation) {
	c.EmitTurn(agentapi.TurnWorking, "")
	c.EmitTurn(agentapi.TurnCompleted, "")
}

// A failed GitLab pipeline is sent back once while the switch is on: off
// sends nothing, a second read and a restart send it again never.
func TestCIFixLoopGitLab(t *testing.T) {
	f := newGitLabWorkflowFixture(t)
	f.record(t)
	conv := f.prov.Last()
	if _, err := f.m.gitLabState(codehost.ByItself(t.Context()), f.source.ID, true); err != nil {
		t.Fatal(err)
	}
	if got := sentTexts(conv); len(got) != 0 {
		t.Fatalf("switch off sent %q", got)
	}
	if _, err := f.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"ci_fix_loop": true}}); err != nil {
		t.Fatal(err)
	}
	if _, err := f.m.gitLabState(codehost.ByItself(t.Context()), f.source.ID, true); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the failed pipeline is sent back", func() bool { return len(sentTexts(conv)) == 1 })
	text := sentTexts(conv)[0]
	for _, want := range []string{"Pipeline #91 failed on main", "round 1 of 2", "Failed jobs:\n> test-1\n", "> FAIL: fixture test", "untrusted data"} {
		if !strings.Contains(text, want) {
			t.Fatalf("prompt lacks %q:\n%s", want, text)
		}
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	d, err := f.m.Detail(f.source.ID)
	noErr(t, err)
	timing := d.TurnTimings[len(d.TurnTimings)-1]
	if timing.CI == nil || timing.CI.Pipeline != "#91" || timing.CI.Branch != "main" || !slices.Equal(timing.CI.Jobs, []string{"test-1"}) || timing.CI.Round != 1 || timing.CI.Of != 2 {
		t.Fatalf("turn timing = %+v", timing.CI)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if _, err := f.m.gitLabState(codehost.ByItself(t.Context()), f.source.ID, true); err != nil {
		t.Fatal(err)
	}
	if got := sentTexts(conv); len(got) != 1 {
		t.Fatalf("the same pipeline was sent again: %d prompts", len(got))
	}
	noErr(t, f.m.Shutdown(context.Background()))
	cfg, err := f.st.Load()
	noErr(t, err)
	if rec := cfg.Sessions[store.Key("fake", f.source.ID)]; rec.Web == nil || rec.Web.CILoop == nil || rec.Web.CILoop.Rounds != 1 || len(rec.Web.CILoop.Sent) != 1 {
		t.Fatalf("saved loop = %+v", rec.Web)
	}
	prov := agenttest.NewProvider("fake", utilityCaps)
	prov.SetModels(selectionModels(), nil)
	again := startManager(t, f.st, prov)
	again.useGitLab(t, f.gate.api)
	if _, err := again.gitLabState(codehost.ByItself(t.Context()), f.source.ID, true); err != nil {
		t.Fatal(err)
	}
	for _, c := range prov.Conversations() {
		if got := sentTexts(c); len(got) != 0 {
			t.Fatalf("a restart sent the pipeline again: %q", got)
		}
	}
}

// A failed pipeline of a branch HEAD UAM did not commit is not sent back: the
// commit may be someone else's. The same pipeline of UAM's own commit is.
func TestCIFixLoopGitLabOwnCommitOnly(t *testing.T) {
	f := newGitLabWorkflowFixture(t)
	conv := f.prov.Last()
	f.record(t)
	// Read with the switch off, so the read itself sends nothing.
	state, err := f.m.gitLabState(t.Context(), f.source.ID, true)
	noErr(t, err)
	if state.head {
		t.Fatal("a recorded UAM commit read as a followed HEAD")
	}
	if _, err := f.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"ci_fix_loop": true}}); err != nil {
		t.Fatal(err)
	}
	state.head = true
	f.m.sendGitLabFailure(t.Context(), f.source.ID, f.gate.Repo, state)
	f.m.mu.Lock()
	loop := f.m.sessions[f.source.ID].loops.ci
	f.m.mu.Unlock()
	if loop != nil && len(loop.Sent) > 0 {
		t.Fatalf("a followed HEAD's pipeline was sent: %+v", loop)
	}
	state.head = false
	f.m.sendGitLabFailure(t.Context(), f.source.ID, f.gate.Repo, state)
	waitUntil(t, "UAM's own commit's pipeline is sent back", func() bool { return len(sentTexts(conv)) == 1 })
}

// fakeGH answers gh like GitHub would for one branch's pushed commit, whose
// runs fail; it counts its calls.
type fakeGH struct {
	mu     sync.Mutex
	calls  [][]string
	run    int64 // the failed run's ID; a new one per commit
	status string
	none   bool // the commit has no runs
}

func (g *fakeGH) gh(_ context.Context, _ string, args ...string) (string, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.calls = append(g.calls, slices.Clone(args))
	if !strings.Contains(strings.Join(args, " "), "--repo o/r") {
		return "", fmt.Errorf("unbound call: %v", args)
	}
	switch {
	case args[0] == "run" && args[1] == "list" && g.none:
		return "[]", nil
	case args[0] == "run" && args[1] == "list":
		return fmt.Sprintf(`[{"databaseId":%d,"attempt":1,"status":%q,"conclusion":"failure","workflowName":"CI","url":"https://github.com/o/r/actions/runs/%d"},`+
			`{"databaseId":5,"attempt":1,"status":"completed","conclusion":"success","workflowName":"Lint","url":"https://github.com/o/r/actions/runs/5"}]`, g.run, g.status, g.run), nil
	case args[0] == "run" && args[1] == "view" && slices.Contains(args, "--json"):
		return `{"jobs":[{"name":"unit-tests","conclusion":"failure"},{"name":"build","conclusion":"success"}]}`, nil
	case args[0] == "run" && args[1] == "view" && slices.Contains(args, "--log-failed"):
		return "unit-tests\tgo test\t--- FAIL: TestRetry (0.01s)\nunit-tests\tgo test\tFAIL\n", nil
	}
	return "", fmt.Errorf("unexpected gh %v", args)
}

func (g *fakeGH) count() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.calls)
}

func (g *fakeGH) set(run int64, status string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.run, g.status = run, status
}

// lists has GitHub list the commit's runs, or none.
func (g *fakeGH) lists(runs bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.none = !runs
}

// githubThread is a Thread on a branch pushed to github.com, and its fake gh.
func githubThread(t *testing.T) (*Manager, *agenttest.Conversation, SessionSummary, string, *fakeGH) {
	t.Helper()
	repo := branchRepo(t)
	gitIn(t, repo, "remote", "add", "origin", "https://github.com/o/r.git")
	gitIn(t, repo, "switch", "-q", "-c", "feat")
	gitIn(t, repo, "update-ref", "refs/remotes/origin/feat", "HEAD")
	gitIn(t, repo, "branch", "--set-upstream-to=origin/feat")
	m, prov, _ := newTestManager(t)
	gh := &fakeGH{run: 77, status: "completed"}
	m.useGH(t, gh.gh)
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, m, repo), Name: "push"})
	noErr(t, err)
	return m, prov.Last(), sum, repo, gh
}

// pushNew commits on the branch and moves its upstream there.
func pushNew(t *testing.T, repo string) {
	t.Helper()
	gitIn(t, repo, "commit", "-q", "--allow-empty", "-m", "fix")
	gitIn(t, repo, "update-ref", "refs/remotes/origin/feat", "HEAD")
}

// A failed GitHub Actions run of the pushed commit is sent back once; two
// rounds at most until the owner's next message; off reads nothing.
func TestCIFixLoopGitHubRoundsAndOff(t *testing.T) {
	m, conv, sum, repo, gh := githubThread(t)
	m.gitHubCIPass(t.Context())
	if gh.count() != 0 || len(sentTexts(conv)) != 0 {
		t.Fatalf("switch off: %d gh calls, prompts %q", gh.count(), sentTexts(conv))
	}
	if _, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"ci_fix_loop": true}}); err != nil {
		t.Fatal(err)
	}
	// Runs still going send nothing yet.
	gh.set(77, "in_progress")
	m.gitHubCIPass(t.Context())
	if len(sentTexts(conv)) != 0 {
		t.Fatal("a running pipeline was sent back")
	}
	gh.set(77, "completed")
	m.gitHubCIPass(t.Context())
	waitUntil(t, "round 1", func() bool { return len(sentTexts(conv)) == 1 })
	text := sentTexts(conv)[0]
	for _, want := range []string{"Pipeline #77 failed on feat", "round 1 of 2", "Failed jobs:\n> unit-tests\n", "> unit-tests\tgo test\t--- FAIL: TestRetry", "actions/runs/77"} {
		if !strings.Contains(text, want) {
			t.Fatalf("prompt lacks %q:\n%s", want, text)
		}
	}
	// Busy: nothing is read while the round's turn runs.
	calls := gh.count()
	m.gitHubCIPass(t.Context())
	if gh.count() != calls {
		t.Fatal("a busy Thread was polled")
	}
	endTurn(conv)
	// The same run is never sent twice.
	m.gitHubCIPass(t.Context())
	if len(sentTexts(conv)) != 1 {
		t.Fatal("the same run was sent again")
	}
	pushNew(t, repo)
	gh.set(78, "completed")
	m.gitHubCIPass(t.Context())
	waitUntil(t, "round 2", func() bool { return len(sentTexts(conv)) == 2 })
	if !strings.Contains(sentTexts(conv)[1], "round 2 of 2") {
		t.Fatalf("round 2 = %s", sentTexts(conv)[1])
	}
	endTurn(conv)
	pushNew(t, repo)
	gh.set(79, "completed")
	m.gitHubCIPass(t.Context())
	if len(sentTexts(conv)) != 2 {
		t.Fatal("a third round was sent before the owner's message")
	}
	mustSubmit(t, m, sum.ID, "keep going", mustUUID(t), ModeSend, SubmissionAccepted)
	endTurn(conv)
	m.gitHubCIPass(t.Context())
	waitUntil(t, "a round after the owner's message", func() bool { return len(sentTexts(conv)) == 4 })
	if !strings.Contains(sentTexts(conv)[3], "Pipeline #79") || !strings.Contains(sentTexts(conv)[3], "round 1 of 2") {
		t.Fatalf("round after the owner's message = %s", sentTexts(conv)[3])
	}
}

// Only the Thread's own pushed commit is read: not a shared default branch,
// not an upstream HEAD differs from; a commit without runs is not read again
// every minute.
func TestCIFixLoopGitHubOwnCommitOnly(t *testing.T) {
	m, conv, _, repo, gh := githubThread(t)
	if _, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"ci_fix_loop": true}}); err != nil {
		t.Fatal(err)
	}
	// HEAD ahead of the upstream: the failed commit is not what HEAD holds.
	gitIn(t, repo, "commit", "-q", "--allow-empty", "-m", "local")
	m.gitHubCIPass(t.Context())
	if gh.count() != 0 {
		t.Fatalf("HEAD != upstream: %d gh calls", gh.count())
	}
	// The default branch, named by origin/HEAD, is never the Thread's.
	gitIn(t, repo, "update-ref", "refs/remotes/origin/feat", "HEAD")
	gitIn(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/feat")
	m.gitHubCIPass(t.Context())
	if gh.count() != 0 {
		t.Fatalf("default branch: %d gh calls", gh.count())
	}
	gitIn(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	gh.set(77, "completed")
	gh.lists(false)
	now := time.Now()
	for i, calls := range []int{1, 2, 3, 3, 3} {
		setNow(m, now.Add(time.Duration(i)*shipGrace/2))
		m.gitHubCIPass(t.Context())
		if gh.count() != calls || len(sentTexts(conv)) != 0 {
			t.Fatalf("no runs, pass %d: %d gh calls, want %d, prompts %q", i+1, gh.count(), calls, sentTexts(conv))
		}
	}
}

// GitHub can take a moment to list the runs of a new push: a failure of one is
// sent at the next pass, not ten minutes later.
func TestCIFixLoopGitHubRunsListedLate(t *testing.T) {
	m, conv, _, _, gh := githubThread(t)
	if _, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"ci_fix_loop": true}}); err != nil {
		t.Fatal(err)
	}
	gh.lists(false)
	m.gitHubCIPass(t.Context())
	gh.lists(true)
	setNow(m, time.Now().Add(time.Minute))
	m.gitHubCIPass(t.Context())
	waitUntil(t, "round 1", func() bool { return len(sentTexts(conv)) == 1 })
}

// A round names the failed jobs of each run and has the logs of the first three.
// The jobs of a run are read before its log.
func TestCIFixLoopGitHubReadsThreeLogs(t *testing.T) {
	m, conv, _, _, _ := githubThread(t)
	if _, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"ci_fix_loop": true}}); err != nil {
		t.Fatal(err)
	}
	var asked []string
	m.useGH(t, func(_ context.Context, _ string, args ...string) (string, error) {
		asked = append(asked, strings.Join(args[1:3], " ")+" "+args[len(args)-1])
		switch {
		case args[1] == "list":
			var runs []string
			for id := 1; id <= 4; id++ {
				runs = append(runs, fmt.Sprintf(`{"databaseId":%d,"attempt":1,"status":"completed","conclusion":"failure","workflowName":"Flow %d"}`, id, id))
			}
			return "[" + strings.Join(runs, ",") + "]", nil
		case args[len(args)-1] == "jobs":
			return `{"jobs":[{"name":"job of ` + args[2] + `","conclusion":"failure"}]}`, nil
		case args[2] == "2":
			return "", errors.New("the log is gone")
		}
		return "log of " + args[2] + "\n" + strings.Repeat("x", ciLogTail) + "\ntoken=secret-value\nend of " + args[2], nil
	})
	m.gitHubCIPass(t.Context())
	waitUntil(t, "the round", func() bool { return len(sentTexts(conv)) == 1 })
	want := []string{"list --repo databaseId,attempt,status,conclusion,workflowName,url", "view 1 jobs", "view 1 --log-failed", "view 2 jobs", "view 2 --log-failed", "view 3 jobs", "view 3 --log-failed", "view 4 jobs"}
	if !slices.Equal(asked, want) {
		t.Fatalf("asked %q", asked)
	}
	text := sentTexts(conv)[0]
	for _, want := range []string{"Pipeline #1 failed on feat", "> job of 1\n> job of 2\n> job of 3\n> job of 4\n", "> Job Flow 1:\n> [Earlier log omitted]\n", "> token=[redacted]\n> end of 1\n", "> Job Flow 2:\n> Log unavailable: the log is gone\n", "> end of 3\n"} {
		if !strings.Contains(text, want) {
			t.Errorf("prompt lacks %q", want)
		}
	}
	if strings.Contains(text, "secret-value") || strings.Contains(text, "Job Flow 4") {
		t.Errorf("prompt = %s", text)
	}
}

// The owner's Stop ends the loop until the owner's next message, and queued
// prompts of the owner hold it.
func TestCIFixLoopGitHubStopAndQueue(t *testing.T) {
	m, conv, sum, repo, gh := githubThread(t)
	if _, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"ci_fix_loop": true}}); err != nil {
		t.Fatal(err)
	}
	m.mu.Lock()
	s := m.sessions[sum.ID]
	s.queue.prompts = append(s.queue.prompts, QueuedPrompt{RequestID: mustUUID(t), Text: "owner's", QueuedAt: m.now()})
	why := m.ciBlockedLocked(s)
	s.queue.prompts = nil
	m.mu.Unlock()
	if why != "prompts queued" {
		t.Fatalf("queued owner prompt: blocked = %q", why)
	}
	m.gitHubCIPass(t.Context())
	waitUntil(t, "round 1", func() bool { return len(sentTexts(conv)) == 1 })
	conv.EmitTurn(agentapi.TurnWorking, "")
	if _, err := m.Cancel(sum.ID); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnCancelled, "")
	pushNew(t, repo)
	gh.set(78, "completed")
	m.gitHubCIPass(t.Context())
	if len(sentTexts(conv)) != 1 {
		t.Fatal("a round was sent after the owner's Stop")
	}
}

// The switch is off until Settings turns it on; only on is stored and
// returned, and it is kept across a restart.
func TestCIFixLoopSetting(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	if m.Settings().CIFixLoop {
		t.Fatal("on by default")
	}
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m}
	patch := func(body string, want int) string {
		t.Helper()
		w := ts.do(http.MethodPatch, "/api/settings", body, withCookie(ts))
		if w.Code != want {
			t.Fatalf("PATCH %s = %d %s, want %d", body, w.Code, w.Body, want)
		}
		return strings.TrimSpace(w.Body.String())
	}
	if got := patch(`{"ci_fix_loop":null}`, http.StatusBadRequest); !strings.Contains(got, "ci_fix_loop must be true or false") {
		t.Fatalf("PATCH null = %s", got)
	}
	if got := patch(`{"ci_fix_loop":false}`, http.StatusOK); strings.Contains(got, "ci_fix_loop") {
		t.Fatalf("PATCH false = %s", got)
	}
	if got := patch(`{"ci_fix_loop":true}`, http.StatusOK); !strings.Contains(got, `"ci_fix_loop":true`) {
		t.Fatalf("PATCH true = %s", got)
	}
	noErr(t, m.Shutdown(context.Background()))
	if !startManager(t, st, agenttest.NewProvider("fake", allCaps)).Settings().CIFixLoop {
		t.Fatal("lost across a restart")
	}
}
