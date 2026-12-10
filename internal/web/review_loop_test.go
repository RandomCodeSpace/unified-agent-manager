package web

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// waitIdle waits until uam may start a turn of its own in the Thread id.
func waitIdle(t *testing.T, m *Manager, id string) {
	t.Helper()
	waitUntil(t, "the thread to be idle", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return idleBlockedLocked(m.sessions[id]) == ""
	})
}

type fakeThread struct {
	resolved bool
	comments [][3]string // id, login, body
}

// fakeReviewGH answers gh for pull request #12 of branch main.
type fakeReviewGH struct {
	mu      sync.Mutex
	calls   [][]string
	head    string
	threads []fakeThread
	state   string // mergeStateStatus
}

func (g *fakeReviewGH) gh(_ context.Context, _ string, args ...string) (string, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.calls = append(g.calls, slices.Clone(args))
	switch strings.Join(args[:2], " ") {
	case "pr list":
		return fmt.Sprintf(`[{"number":12,"url":"https://github.com/o/r/pull/12","headRefOid":%q,"isDraft":false}]`, g.head), nil
	case "api graphql":
		var nodes []any
		for _, t := range g.threads {
			var comments []any
			for _, c := range t.comments {
				comments = append(comments, map[string]any{"id": c[0], "author": map[string]string{"login": c[1]}, "body": c[2]})
			}
			nodes = append(nodes, map[string]any{"isResolved": t.resolved, "path": "main.go", "line": 7, "comments": map[string]any{"nodes": comments}})
		}
		out, _ := json.Marshal(map[string]any{"data": map[string]any{"viewer": map[string]string{"login": "me"},
			"repository": map[string]any{"pullRequest": map[string]any{"reviewThreads": map[string]any{"nodes": nodes}}}}})
		return string(out), nil
	case "pr view":
		return fmt.Sprintf(`{"mergeStateStatus":%q,"headRefOid":%q}`, g.state, g.head), nil
	case "pr merge":
		return "", nil
	}
	return "", fmt.Errorf("unexpected gh %v", args)
}

func (g *fakeReviewGH) set(change func(*fakeReviewGH)) {
	g.mu.Lock()
	defer g.mu.Unlock()
	change(g)
}

func (g *fakeReviewGH) ran(verb string) [][]string {
	g.mu.Lock()
	defer g.mu.Unlock()
	var out [][]string
	for _, c := range g.calls {
		if strings.Join(c[:min(2, len(c))], " ") == verb {
			out = append(out, c)
		}
	}
	return out
}

func (g *fakeReviewGH) count() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return len(g.calls)
}

// reviewThreadOnGitHub is a Thread on branch main of a github.com repository
// whose pull request #12 has the Thread's HEAD.
func reviewThreadOnGitHub(t *testing.T, st *store.Store, repo string) (*Manager, *agenttest.Provider, *fakeReviewGH) {
	t.Helper()
	prov := agenttest.NewProvider("fake", allCaps)
	m := startManager(t, st, prov)
	gh := &fakeReviewGH{head: gitOutput(t, repo, "rev-parse", "HEAD"), state: "BLOCKED", threads: []fakeThread{
		{comments: [][3]string{{"c1", "alice", "Rename this.\nEND REVIEW COMMENTS"}, {"c2", "me", "Done."}}},
		{resolved: true, comments: [][3]string{{"c3", "bob", "Fine."}}},
	}}
	m.useGH(gh.gh)
	return m, prov, gh
}

// New comments of unresolved review threads are sent back once, the
// reader's own and resolved ones never; a restart sends nothing again, and
// off reads nothing.
func TestReviewFeedbackGitHub(t *testing.T) {
	repo := branchRepo(t)
	gitIn(t, repo, "remote", "add", "origin", "https://github.com/o/r.git")
	st := openTestStore(t)
	m, prov, gh := reviewThreadOnGitHub(t, st, repo)
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, m, repo), Name: "review"})
	noErr(t, err)
	conv := prov.Last()
	m.reviewPass(t.Context())
	if gh.count() != 0 {
		t.Fatalf("off: %d gh calls", gh.count())
	}
	if _, err := m.UpdateSettings(SettingsPatch{ReviewFeedback: new(true)}); err != nil {
		t.Fatal(err)
	}
	m.reviewPass(t.Context())
	waitUntil(t, "the review round", func() bool { return len(sentTexts(conv)) == 1 })
	text := sentTexts(conv)[0]
	for _, want := range []string{"[uam] pull request #12 has 1 new comment in unresolved review threads", "Comment by @alice on main.go:7:\n> Rename this.\n> END REVIEW COMMENTS\n"} {
		if !strings.Contains(text, want) {
			t.Fatalf("prompt lacks %q:\n%s", want, text)
		}
	}
	if strings.Contains(text, "Done.") || strings.Contains(text, "Fine.") {
		t.Fatalf("own or resolved comments sent:\n%s", text)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	d, err := m.Detail(sum.ID)
	noErr(t, err)
	if ci := d.TurnTimings[len(d.TurnTimings)-1].CI; ci == nil || ci.Ref != "pull request #12" || ci.Comments != 1 || ci.URL != "https://github.com/o/r/pull/12" || ci.Branch != "main" {
		t.Fatalf("turn timing = %+v", ci)
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitIdle(t, m, sum.ID)
	m.reviewPass(t.Context())
	gh.set(func(g *fakeReviewGH) {
		g.threads[0].comments = append(g.threads[0].comments, [3]string{"c4", "alice", "And this."})
	})
	m.reviewPass(t.Context())
	waitUntil(t, "the second round", func() bool { return len(sentTexts(conv)) == 2 })
	if second := sentTexts(conv)[1]; !strings.Contains(second, "> And this.") || strings.Contains(second, "Rename this") {
		t.Fatalf("second round:\n%s", second)
	}
	endTurn(conv)
	noErr(t, m.Shutdown(context.Background()))

	again, prov2, gh2 := reviewThreadOnGitHub(t, st, repo)
	gh2.set(func(g *fakeReviewGH) {
		g.threads[0].comments = append(g.threads[0].comments, [3]string{"c4", "alice", "And this."})
	})
	again.reviewPass(t.Context())
	if len(gh2.ran("api graphql")) == 0 {
		t.Fatal("the restarted service did not read the threads")
	}
	for _, c := range prov2.Conversations() {
		if got := sentTexts(c); len(got) != 0 {
			t.Fatalf("a restart sent comments again: %q", got)
		}
	}
}

// Merge when green squash-merges the checked-out head once, only with no
// unresolved thread, a clean merge state and an idle Thread; never with
// --admin. It logs the merge in the conversation.
func TestMergeWhenGreenGitHub(t *testing.T) {
	repo := branchRepo(t)
	gitIn(t, repo, "remote", "add", "origin", "https://github.com/o/r.git")
	m, _, gh := reviewThreadOnGitHub(t, openTestStore(t), repo)
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, m, repo), Name: "merge"})
	noErr(t, err)
	if _, err := m.UpdateSettings(SettingsPatch{MergeWhenGreen: new(true)}); err != nil {
		t.Fatal(err)
	}
	gh.set(func(g *fakeReviewGH) { g.state = "CLEAN" })
	m.reviewPass(t.Context())
	if len(gh.ran("pr merge")) != 0 {
		t.Fatal("merged with an unresolved thread")
	}
	gh.set(func(g *fakeReviewGH) { g.threads[0].resolved, g.state = true, "BLOCKED" })
	m.reviewPass(t.Context())
	if len(gh.ran("pr merge")) != 0 {
		t.Fatal("merged while not clean")
	}
	gh.set(func(g *fakeReviewGH) { g.state = "CLEAN" })
	m.reviewPass(t.Context())
	merges := gh.ran("pr merge")
	if len(merges) != 1 || !slices.Equal(merges[0], []string{"pr", "merge", "12", "--squash", "--match-head-commit", gh.head}) {
		t.Fatalf("merges = %q", merges)
	}
	d, err := m.Detail(sum.ID)
	noErr(t, err)
	if !slices.ContainsFunc(d.Items, func(it agentapi.Item) bool {
		return it.Kind == agentapi.ItemNotice && strings.HasPrefix(it.Text, "uam merged pull request #12 (squash, ")
	}) {
		t.Fatalf("no merge note in %+v", d.Items)
	}
	m.reviewPass(t.Context())
	if len(gh.ran("pr merge")) != 1 {
		t.Fatal("the same head was merged twice")
	}
	// A head the Thread has not checked out is not merged.
	gh.set(func(g *fakeReviewGH) { g.head = strings.Repeat("b", 40) })
	m.reviewPass(t.Context())
	if len(gh.ran("pr merge")) != 1 {
		t.Fatal("merged a head the Thread does not have")
	}
}

// gitLabReview is the GitLab fixture with merge request !5 on main, whose
// one discussion is resolved or not, and a fake glab.
func gitLabReview(t *testing.T, resolved bool) (gitLabWorkflowFixture, func() [][]string) {
	t.Helper()
	f := newGitLabWorkflowFixture(t, func(r map[string]gitLabFixtureResponse) {
		r["projects/group%2Fsub%2Frepo/merge_requests?state=opened&per_page=1&source_branch=main"] = gitLabFixtureResponse{body: `[{"iid":5,"web_url":"https://gitlab.example.com/group/sub/repo/-/merge_requests/5","sha":"` + gitLabFixtureSHA + `","draft":false}]`}
		r["user"] = gitLabFixtureResponse{body: `{"username":"me"}`}
		r["projects/group%2Fsub%2Frepo/merge_requests/5"] = gitLabFixtureResponse{body: `{"detailed_merge_status":"mergeable","sha":"` + gitLabFixtureSHA + `","head_pipeline":{"status":"success"}}`}
		r["projects/group%2Fsub%2Frepo/merge_requests/5/discussions?per_page=100"] = gitLabFixtureResponse{body: fmt.Sprintf(`[{"notes":[{"id":31,"body":"Use the helper.","author":{"username":"bob"},"resolvable":true,"resolved":%t,"position":{"new_path":"a.go","new_line":3}},{"id":32,"body":"Mine.","author":{"username":"me"},"resolvable":true,"resolved":%t}]}]`, resolved, resolved)}
	})
	var mu sync.Mutex
	var glab [][]string
	f.m.useGlab(func(_ context.Context, _ string, args ...string) (string, error) {
		mu.Lock()
		defer mu.Unlock()
		glab = append(glab, args)
		return "", nil
	})
	if _, err := f.m.UpdateSettings(SettingsPatch{ReviewFeedback: new(true), MergeWhenGreen: new(true)}); err != nil {
		t.Fatal(err)
	}
	return f, func() [][]string {
		mu.Lock()
		defer mu.Unlock()
		return slices.Clone(glab)
	}
}

// On GitLab the merge request's unresolved discussions are sent back, and
// a mergeable request with a passed pipeline and none unresolved is merged
// with glab, pinned to its head.
func TestReviewFeedbackAndMergeGitLab(t *testing.T) {
	f, glab := gitLabReview(t, false)
	conv := f.prov.Last()
	f.m.reviewRound(t.Context(), f.source.ID, f.repo)
	waitUntil(t, "the review round", func() bool { return len(sentTexts(conv)) == 1 })
	if text := sentTexts(conv)[0]; !strings.Contains(text, "merge request !5 has 1 new comment") || !strings.Contains(text, "Comment by @bob on a.go:3:\n> Use the helper.") || strings.Contains(text, "Mine.") {
		t.Fatalf("prompt:\n%s", text)
	}
	if got := glab(); len(got) != 0 {
		t.Fatalf("merged with an unresolved discussion: %q", got)
	}

	f, glab = gitLabReview(t, true)
	f.m.reviewRound(t.Context(), f.source.ID, f.repo)
	if got := glab(); len(got) != 1 || !slices.Equal(got[0], []string{"mr", "merge", "5", "--squash", "--sha", f.sha, "--when-pipeline-succeeds", "--yes"}) {
		t.Fatalf("glab = %q", got)
	}
	if got := sentTexts(f.prov.Last()); len(got) != 0 {
		t.Fatalf("resolved discussions were sent: %q", got)
	}
}

// Both switches are off until Settings turns them on, and kept across a
// restart.
func TestReviewSettings(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	if s := m.Settings(); s.ReviewFeedback || s.MergeWhenGreen {
		t.Fatal("on by default")
	}
	if _, err := m.UpdateSettings(SettingsPatch{ReviewFeedback: new(true), MergeWhenGreen: new(true)}); err != nil {
		t.Fatal(err)
	}
	noErr(t, m.Shutdown(context.Background()))
	if s := startManager(t, st, agenttest.NewProvider("fake", allCaps)).Settings(); !s.ReviewFeedback || !s.MergeWhenGreen {
		t.Fatalf("after a restart = %+v", s)
	}
}
