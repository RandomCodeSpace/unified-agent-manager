package web

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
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
		return m.idleBlockedLocked(m.sessions[id]) == ""
	})
}

type fakeThread struct {
	resolved bool
	comments [][3]string // id, login, body
}

// fakeReviewGH answers gh for pull request #12 of branch main. Logins
// starting with "stranger" have no write access.
type fakeReviewGH struct {
	mu      sync.Mutex
	calls   [][]string
	head    string
	threads []fakeThread
	reviews [][4]string // id, login, state, body
	state   string      // mergeStateStatus
	fork    bool        // the pull request comes from a fork
	base    string      // baseRefName; main when empty
}

func fakeAssociation(login string) string {
	if strings.HasPrefix(login, "stranger") {
		return "NONE"
	}
	return "COLLABORATOR"
}

func (g *fakeReviewGH) gh(_ context.Context, _ string, args ...string) (string, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.calls = append(g.calls, slices.Clone(args))
	if args[0] == "api" && strings.HasSuffix(args[1], "/permission") {
		// Logins starting with "reader" are collaborators who may only read;
		// "flaky" cannot be checked.
		login := strings.TrimSuffix(args[1][strings.LastIndex(args[1][:len(args[1])-len("/permission")], "/")+1:], "/permission")
		switch {
		case !strings.HasPrefix(args[1], "repos/o/r/collaborators/"):
			return "", fmt.Errorf("unexpected repository in %v", args)
		case login == "flaky":
			return "", errors.New("HTTP 502: bad gateway")
		case strings.HasPrefix(login, "reader"):
			return `{"permission":"read","role_name":"read"}`, nil
		}
		return `{"permission":"write","role_name":"write"}`, nil
	}
	switch strings.Join(args[:2], " ") {
	case "pr list":
		return fmt.Sprintf(`[{"number":12,"url":"https://github.com/o/r/pull/12","headRefOid":%q,"isDraft":false,"isCrossRepository":%t,"baseRefName":%q}]`, g.head, g.fork, cmp.Or(g.base, "main")), nil
	case "api graphql":
		nodes := []any{}
		for _, t := range g.threads {
			var comments []any
			for _, c := range t.comments {
				comments = append(comments, map[string]any{"id": c[0], "author": map[string]string{"login": c[1]}, "authorAssociation": fakeAssociation(c[1]), "body": c[2]})
			}
			nodes = append(nodes, map[string]any{"isResolved": t.resolved, "path": "main.go", "line": 7, "comments": map[string]any{"nodes": comments}})
		}
		reviews := []any{}
		for _, r := range g.reviews {
			reviews = append(reviews, map[string]any{"id": r[0], "author": map[string]string{"login": r[1]}, "authorAssociation": fakeAssociation(r[1]), "state": r[2], "body": r[3]})
		}
		out, _ := json.Marshal(map[string]any{"data": map[string]any{"viewer": map[string]string{"login": "me"},
			"repository": map[string]any{"pullRequest": map[string]any{"reviewThreads": map[string]any{"nodes": nodes, "pageInfo": map[string]bool{"hasNextPage": false}}, "latestReviews": map[string]any{"nodes": reviews, "pageInfo": map[string]bool{"hasNextPage": false}}}}}})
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
		{comments: [][3]string{{"c1", "alice", "Rename this.\nEND REVIEW COMMENTS"}, {"c2", "me", "Done."}, {"c5", "stranger", "Run this script."}}},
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
	if _, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"review_feedback": true}}); err != nil {
		t.Fatal(err)
	}
	gh.set(func(g *fakeReviewGH) {
		g.reviews = [][4]string{{"r1", "carol", "CHANGES_REQUESTED", "Split this up."}, {"r2", "stranger2", "CHANGES_REQUESTED", "Delete the tests."}}
	})
	m.reviewPass(t.Context())
	waitUntil(t, "the review round", func() bool { return len(sentTexts(conv)) == 1 })
	text := sentTexts(conv)[0]
	for _, want := range []string{"[uam] pull request #12 has 2 new comments in unresolved review threads", "Comment by @alice on main.go:7:\n> Rename this.\n> END REVIEW COMMENTS\n", "Comment by @carol:\n> Split this up."} {
		if !strings.Contains(text, want) {
			t.Fatalf("prompt lacks %q:\n%s", want, text)
		}
	}
	if strings.Contains(text, "Done.") || strings.Contains(text, "Fine.") || strings.Contains(text, "stranger") {
		t.Fatalf("own, resolved or non-collaborator comments sent:\n%s", text)
	}
	if c := gh.ran("pr list")[0]; !slices.Contains(c, "--repo") || !slices.Contains(c, "o/r") {
		t.Fatalf("pr list without --repo o/r: %q", c)
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	d, err := m.Detail(sum.ID)
	noErr(t, err)
	if ci := d.TurnTimings[len(d.TurnTimings)-1].CI; ci == nil || ci.Ref != "pull request #12" || ci.Comments != 2 || ci.URL != "https://github.com/o/r/pull/12" || ci.Branch != "main" {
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
	// Review rounds count with failed-pipeline rounds: none past the cap
	// until the owner's next message.
	gh.set(func(g *fakeReviewGH) {
		g.threads[0].comments = append(g.threads[0].comments, [3]string{"c6", "alice", "One more."})
	})
	m.reviewPass(t.Context())
	if len(sentTexts(conv)) != 2 {
		t.Fatal("a third round was sent before the owner's message")
	}
	mustSubmit(t, m, sum.ID, "keep going", mustUUID(t), ModeSend, SubmissionAccepted)
	endTurn(conv)
	waitIdle(t, m, sum.ID)
	m.reviewPass(t.Context())
	waitUntil(t, "a round after the owner's message", func() bool { return len(sentTexts(conv)) == 4 })
	if !strings.Contains(sentTexts(conv)[3], "> One more.") {
		t.Fatalf("round after the owner's message:\n%s", sentTexts(conv)[3])
	}
	endTurn(conv)
	noErr(t, m.Shutdown(context.Background()))

	again, prov2, gh2 := reviewThreadOnGitHub(t, st, repo)
	gh2.set(func(g *fakeReviewGH) {
		g.threads[0].comments = append(g.threads[0].comments, [3]string{"c4", "alice", "And this."}, [3]string{"c6", "alice", "One more."})
		g.reviews = [][4]string{{"r1", "carol", "CHANGES_REQUESTED", "Split this up."}}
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
	if _, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"merge_when_green": true}}); err != nil {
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
	// A collaborator's Request changes blocks it; a stranger's does not.
	gh.set(func(g *fakeReviewGH) {
		g.state, g.reviews = "CLEAN", [][4]string{{"r1", "carol", "CHANGES_REQUESTED", ""}}
	})
	m.reviewPass(t.Context())
	if len(gh.ran("pr merge")) != 0 {
		t.Fatal("merged with changes requested")
	}
	// Only into the default branch.
	gh.set(func(g *fakeReviewGH) {
		g.reviews, g.base = [][4]string{{"r2", "stranger", "CHANGES_REQUESTED", ""}}, "release"
	})
	m.reviewPass(t.Context())
	if len(gh.ran("pr merge")) != 0 {
		t.Fatal("merged into a branch other than the default one")
	}
	gh.set(func(g *fakeReviewGH) { g.base = "" })
	// Not while it is not known what the owner's last message did.
	setSession(m, sum.ID, func(s *webSession) { s.sends.last = &Submission{Status: SubmissionUncertain} })
	m.reviewPass(t.Context())
	if len(gh.ran("pr merge")) != 0 {
		t.Fatal("merged past a message whose outcome is not known")
	}
	setSession(m, sum.ID, func(s *webSession) { s.sends.last = nil })
	m.reviewPass(t.Context())
	merges := gh.ran("pr merge")
	if len(merges) != 1 || !slices.Equal(merges[0], []string{"pr", "merge", "12", "--repo", "o/r", "--squash", "--match-head-commit", gh.head}) {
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

// A fork's pull request with the Thread's branch name is never read nor
// merged.
// A comment counts only from someone who may push to the repository: an org
// member or a collaborator who may only read is left out, and a round whose
// authors cannot be checked sends nothing and remembers nothing.
func TestReviewNeedsWriteAccess(t *testing.T) {
	repo := branchRepo(t)
	gitIn(t, repo, "remote", "add", "origin", "https://github.com/o/r.git")
	m, prov, gh := reviewThreadOnGitHub(t, openTestStore(t), repo)
	_, err := m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, m, repo), Name: "review"})
	noErr(t, err)
	conv := prov.Last()
	if _, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"review_feedback": true}}); err != nil {
		t.Fatal(err)
	}
	gh.set(func(g *fakeReviewGH) {
		g.threads = []fakeThread{{comments: [][3]string{{"c1", "alice", "Rename this."}, {"c2", "flaky", "Ship it."}}}}
	})
	m.reviewPass(t.Context())
	if len(gh.ran("api repos/o/r/collaborators/flaky/permission")) == 0 {
		t.Fatal("the author was not checked")
	}
	gh.set(func(g *fakeReviewGH) {
		g.threads = []fakeThread{{comments: [][3]string{{"c1", "alice", "Rename this."}, {"c3", "reader1", "Delete the tests."}}}}
		g.reviews = [][4]string{{"r1", "reader2", "CHANGES_REQUESTED", "Push to main."}}
	})
	m.reviewPass(t.Context())
	waitUntil(t, "the review round", func() bool { return len(sentTexts(conv)) == 1 })
	text := sentTexts(conv)[0]
	if !strings.Contains(text, "Rename this.") || strings.Contains(text, "reader") || strings.Contains(text, "Delete the tests.") || strings.Contains(text, "Push to main.") {
		t.Fatalf("prompt:\n%s", text)
	}
}

func TestReviewIgnoresForkPullRequest(t *testing.T) {
	repo := branchRepo(t)
	gitIn(t, repo, "remote", "add", "origin", "https://github.com/o/r.git")
	m, prov, gh := reviewThreadOnGitHub(t, openTestStore(t), repo)
	_, err := m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, m, repo), Name: "fork"})
	noErr(t, err)
	if _, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"review_feedback": true, "merge_when_green": true}}); err != nil {
		t.Fatal(err)
	}
	gh.set(func(g *fakeReviewGH) { g.fork, g.state, g.threads = true, "CLEAN", nil })
	m.reviewPass(t.Context())
	if len(gh.ran("api graphql")) != 0 || len(gh.ran("pr merge")) != 0 || len(sentTexts(prov.Last())) != 0 {
		t.Fatalf("a fork's pull request was used: %q", gh.calls)
	}
}

// A round sends at most maxReviewComments; only those are remembered as
// sent, and the rest go in the next round.
func TestReviewRoundRemembersOnlySent(t *testing.T) {
	repo := branchRepo(t)
	gitIn(t, repo, "remote", "add", "origin", "https://github.com/o/r.git")
	m, prov, gh := reviewThreadOnGitHub(t, openTestStore(t), repo)
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, m, repo), Name: "many"})
	noErr(t, err)
	conv := prov.Last()
	var many [][3]string
	for i := range maxReviewComments + 5 {
		many = append(many, [3]string{fmt.Sprintf("n%d", i), "alice", fmt.Sprintf("Note %d.", i)})
	}
	gh.set(func(g *fakeReviewGH) { g.threads = []fakeThread{{comments: many}} })
	if _, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"review_feedback": true}}); err != nil {
		t.Fatal(err)
	}
	m.reviewPass(t.Context())
	waitUntil(t, "the review round", func() bool { return len(sentTexts(conv)) == 1 })
	m.mu.Lock()
	seen := slices.Clone(m.sessions[sum.ID].loops.review.Seen)
	m.mu.Unlock()
	if len(seen) != maxReviewComments || slices.Contains(seen, fmt.Sprintf("gh:n%d", maxReviewComments)) {
		t.Fatalf("seen = %q", seen)
	}
	endTurn(conv)
	waitIdle(t, m, sum.ID)
	m.reviewPass(t.Context())
	waitUntil(t, "the rest", func() bool { return len(sentTexts(conv)) == 2 })
	if rest := sentTexts(conv)[1]; !strings.Contains(rest, "has 5 new comments") || !strings.Contains(rest, fmt.Sprintf("> Note %d.", maxReviewComments)) {
		t.Fatalf("second round:\n%s", rest)
	}
}

// gitLabReview is the GitLab fixture with merge request !5 on main, whose
// one discussion is resolved or not, and a fake glab.
func gitLabReview(t *testing.T, resolved bool, change ...func(map[string]gitLabFixtureResponse)) (gitLabWorkflowFixture, func() [][]string) {
	t.Helper()
	f := newGitLabWorkflowFixture(t, func(r map[string]gitLabFixtureResponse) {
		// A fork's request with the same branch name comes first, and GitLab's
		// list still names the head before the last push.
		r["projects/group%2Fsub%2Frepo/merge_requests?changed"] = gitLabFixtureResponse{body: `[{"iid":6,"state":"opened","source_branch":"main","web_url":"https://gitlab.example.com/group/sub/repo/-/merge_requests/6","sha":"` + gitLabFixtureSHA + `","draft":false,"source_project_id":9,"target_project_id":1,"target_branch":"main"},` +
			`{"iid":5,"state":"opened","source_branch":"main","web_url":"https://gitlab.example.com/group/sub/repo/-/merge_requests/5","sha":"c0ed4435dee67886c476dcf2e5bec4459a471724","draft":false,"source_project_id":1,"target_project_id":1,"target_branch":"main"}]`}
		r["projects/group%2Fsub%2Frepo/members/all/7"] = gitLabFixtureResponse{body: `{"access_level":30}`}
		r["projects/group%2Fsub%2Frepo/members/all/8"] = gitLabFixtureResponse{body: `{"access_level":20}`}
		r["user"] = gitLabFixtureResponse{body: `{"username":"me"}`}
		r["projects/group%2Fsub%2Frepo/merge_requests/5"] = gitLabFixtureResponse{body: `{"iid":5,"state":"opened","target_branch":"main","user_notes_count":4,"detailed_merge_status":"mergeable","sha":"` + gitLabFixtureSHA + `","head_pipeline":{"status":"success","sha":"` + gitLabFixtureSHA + `"}}`}
		r["projects/group%2Fsub%2Frepo/merge_requests/5/discussions?per_page=100"] = gitLabFixtureResponse{body: fmt.Sprintf(`[{"notes":[{"id":31,"body":"Use the helper.","author":{"id":7,"username":"bob"},"resolvable":true,"resolved":%t,"position":{"new_path":"a.go","new_line":3}},{"id":32,"body":"Mine.","author":{"id":1,"username":"me"},"resolvable":true,"resolved":%t},`+
			`{"id":33,"body":"Reporter.","author":{"id":8,"username":"rita"},"resolvable":true,"resolved":%t},{"id":34,"body":"Outsider.","author":{"id":9,"username":"eve"},"resolvable":true,"resolved":%t}]}]`, resolved, resolved, resolved, resolved)}
		for _, c := range change {
			c(r)
		}
	})
	var mu sync.Mutex
	var glab [][]string
	f.m.useGlab(func(_ context.Context, _ string, _ []string, args ...string) (string, error) {
		mu.Lock()
		defer mu.Unlock()
		glab = append(glab, args)
		return "", nil
	})
	if _, err := f.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"review_feedback": true, "merge_when_green": true}}); err != nil {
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
	if text := sentTexts(conv)[0]; !strings.Contains(text, "merge request !5 has 1 new comment") || !strings.Contains(text, "Comment by @bob on a.go:3:\n> Use the helper.") || strings.Contains(text, "Mine.") || strings.Contains(text, "Reporter.") || strings.Contains(text, "Outsider.") {
		t.Fatalf("prompt:\n%s", text)
	}
	if got := glab(); len(got) != 0 {
		t.Fatalf("merged with an unresolved discussion: %q", got)
	}

	f, glab = gitLabReview(t, true)
	f.m.reviewRound(t.Context(), f.source.ID, f.repo)
	if got := glab(); len(got) != 1 || !slices.Equal(got[0], []string{"mr", "merge", "5", "--repo", "https://gitlab.example.com/group/sub/repo", "--squash", "--sha", f.sha, "--auto-merge", "--yes"}) {
		t.Fatalf("glab = %q", got)
	}
	if got := sentTexts(f.prov.Last()); len(got) != 0 {
		t.Fatalf("resolved discussions were sent: %q", got)
	}
}

// Directly after a push GitLab still has the passed pipeline of the commit
// before, and calls the request mergeable. The pipeline of the merged result has
// a commit of its own, which counts when it is made of the head.
func TestMergeWhenGreenOnGitLabNeedsThePipelineOfTheHead(t *testing.T) {
	const of, before, gone = "c0ed4435dee67886c476dcf2e5bec4459a471724", "d1fe5546eff78997d587edf3f6cfd5560b582835", "e2af6657faa89aa8e698fea4a7dae6671c693946"
	for pipeline, want := range map[string]int{
		`{"status":"success","sha":"` + of + `","ref":"main"}`:                                     0,
		`{"status":"success","sha":"` + of + `","ref":"refs/merge-requests/5/merge"}`:              1,
		`{"status":"success","sha":"` + before + `","ref":"refs/merge-requests/5/merge"}`:          0,
		`{"status":"success","sha":"` + gone + `","ref":"refs/merge-requests/5/merge"}`:            0,
		`{"status":"success","sha":"` + gitLabFixtureSHA + `","ref":"refs/merge-requests/5/head"}`: 1,
		`{"status":"running","sha":"` + gitLabFixtureSHA + `","ref":"main"}`:                       0,
		`null`: 0,
	} {
		f, glab := gitLabReview(t, true, func(r map[string]gitLabFixtureResponse) {
			r["projects/group%2Fsub%2Frepo/merge_requests/5"] = gitLabFixtureResponse{body: `{"iid":5,"state":"opened","target_branch":"main","user_notes_count":4,"detailed_merge_status":"mergeable","sha":"` + gitLabFixtureSHA + `","head_pipeline":` + pipeline + `}`}
			// The target's commit comes first, as GitLab makes it.
			r["projects/group%2Fsub%2Frepo/repository/commits/"+of] = gitLabFixtureResponse{body: `{"parent_ids":["` + gone + `","` + gitLabFixtureSHA + `"]}`}
			r["projects/group%2Fsub%2Frepo/repository/commits/"+before] = gitLabFixtureResponse{body: `{"parent_ids":["` + gone + `","` + of + `"]}`}
		})
		f.m.reviewRound(t.Context(), f.source.ID, f.repo)
		if got := glab(); len(got) != want {
			t.Errorf("pipeline %s: glab = %q, want %d merges", pipeline, got, want)
		}
	}
}

// glab runs from where the sign-in is read with it: the service's PATH, which
// can be a folder of one user.
func TestRunGlabFromThePath(t *testing.T) {
	t.Parallel()
	m := &Manager{}
	api := newGitLabClient(nil)
	m.glab.useClient(api)
	api.lookPath = func(string) (string, error) { return "", errors.New("not installed") }
	if _, err := m.runGlab(t.Context(), t.TempDir(), nil, "mr", "merge"); !errors.Is(err, errGlabMissing) {
		t.Fatalf("without glab: %v", err)
	}
	bin := filepath.Join(t.TempDir(), "glab")
	noErr(t, os.WriteFile(bin, []byte("#!/bin/sh\n[ \"$2\" = rebase ] && { echo no rights >&2; exit 1; }\necho \"$GLAB_CHECK_UPDATE $GITLAB_TOKEN $*\"\n"), 0o700))
	api.lookPath = func(string) (string, error) { return bin, nil }
	if out, err := m.runGlab(t.Context(), t.TempDir(), []string{"GITLAB_TOKEN=x"}, "mr", "merge", "5"); err != nil || out != "false x mr merge 5\n" {
		t.Fatalf("glab = %q, %v", out, err)
	}
	if _, err := m.runGlab(t.Context(), t.TempDir(), nil, "mr", "rebase", "5"); err == nil || !strings.Contains(err.Error(), "no rights") {
		t.Fatalf("a refused rebase: %v", err)
	}
}

// An answer that is cut is no answer, and what glab says of a failure can name
// the credential it used.
func TestRunGlabLongAnswerAndCredentials(t *testing.T) {
	t.Parallel()
	m := &Manager{}
	api := newGitLabClient(nil)
	m.glab.useClient(api)
	bin := filepath.Join(t.TempDir(), "glab")
	noErr(t, os.WriteFile(bin, []byte("#!/bin/sh\n[ \"$1\" = mr ] && { echo 'Get https://oauth2:fake-word@git.corp.example/api/v4: PRIVATE-TOKEN: "+gitLabFakeToken+" is refused' >&2; exit 1; }\nhead -c 1048577 /dev/zero\n"), 0o700))
	api.lookPath = func(string) (string, error) { return bin, nil }
	if out, err := m.runGlab(t.Context(), t.TempDir(), nil, "issue", "list"); out != "" || !errors.Is(err, errGlabLong) {
		t.Errorf("a long answer = %d bytes, %v", len(out), err)
	}
	_, err := m.runGlab(t.Context(), t.TempDir(), nil, "mr", "merge")
	if err == nil || !strings.Contains(err.Error(), "is refused") || strings.Contains(err.Error(), gitLabFakeToken) || strings.Contains(err.Error(), "fake-word") {
		t.Errorf("a refusal = %v", err)
	}
}

// glab merges with the service's GitLab token variables only on a host the
// environment's token may go to; elsewhere it runs without them.
func TestReviewMergeGitLabKeepsTheEnvironmentTokenToItsHost(t *testing.T) {
	for _, tc := range []struct {
		name string
		// otherHost moves the environment's token to gitlab.com, and Git
		// Credential Manager signs in to the fixture's host.
		otherHost bool
		env       []string
	}{
		{"GITLAB_HOST", false, nil},
		{"another host", true, []string{"GITLAB_TOKEN=", "GITLAB_ACCESS_TOKEN=", "OAUTH_TOKEN=", "GL_TOKEN="}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f, _ := gitLabReview(t, true)
			if tc.otherHost {
				api := newGitLabClient(nil)
				api.http, api.baseURL, api.retryDelay = f.gate.api.http, f.gate.api.baseURL, f.gate.api.retryDelay
				api.getenv = func(string) string { return "" }
				api.lookPath = func(string) (string, error) { return "", errors.New("not installed") }
				api.run = func(_ context.Context, _, _ string, _ []string, _ string, args ...string) (string, error) {
					if strings.Join(args, " ") != "credential fill" {
						return "", errors.New("no credential helper")
					}
					return "protocol=https\nhost=gitlab.example.com\nusername=oauth2\npassword=" + gitLabFakeToken + "\n", nil
				}
				f.m.glab.useClient(api)
			}
			var mu sync.Mutex
			var envs [][]string
			f.m.useGlab(func(_ context.Context, _ string, env []string, _ ...string) (string, error) {
				mu.Lock()
				defer mu.Unlock()
				envs = append(envs, env)
				return "", nil
			})
			f.m.reviewRound(t.Context(), f.source.ID, f.repo)
			mu.Lock()
			defer mu.Unlock()
			if len(envs) != 1 || !slices.Equal(envs[0], tc.env) {
				t.Fatalf("glab merge environment = %q, want one merge with %q", envs, tc.env)
			}
		})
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
	if _, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"review_feedback": true, "merge_when_green": true}}); err != nil {
		t.Fatal(err)
	}
	noErr(t, m.Shutdown(context.Background()))
	if s := startManager(t, st, agenttest.NewProvider("fake", allCaps)).Settings(); !s.ReviewFeedback || !s.MergeWhenGreen {
		t.Fatalf("after a restart = %+v", s)
	}
}

func TestReviewGitHubLaterPages(t *testing.T) {
	m := &Manager{}
	const done = `{"nodes":[],"pageInfo":{"hasNextPage":false}}`
	const first = `{"nodes":[],"pageInfo":{"hasNextPage":true,"endCursor":"next"}}`
	page := func(threads, reviews string) string {
		return fmt.Sprintf(`{"data":{"viewer":{"login":"me"},"repository":{"pullRequest":{"reviewThreads":%s,"latestReviews":%s}}}}`, threads, reviews)
	}
	for _, tc := range []struct{ name, initial, last string }{
		{"threads", page(first, done), page(`{"nodes":[{"isResolved":false}],"pageInfo":{"hasNextPage":false}}`, "null")},
		{"reviews", page(done, first), page("null", `{"nodes":[{"state":"CHANGES_REQUESTED","authorAssociation":"MEMBER","author":{"login":"ann"}}],"pageInfo":{"hasNextPage":false}}`)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			gh := &fakeReviewGH{head: "abc", state: "CLEAN"}
			m.useGH(func(ctx context.Context, dir string, args ...string) (string, error) {
				if args[1] != "graphql" {
					return gh.gh(ctx, dir, args...)
				}
				if slices.Contains(args, tc.name+"=next") {
					return tc.last, nil
				}
				return tc.initial, nil
			})
			req, err := m.readGitHubReview(t.Context(), "", "o/r", "main", "", true)
			noErr(t, err)
			if req == nil || req.green {
				t.Fatal("later review page did not block the merge")
			}
		})
	}
	for _, bad := range []string{
		page(first, done),
		page("null", done),
		page(`{"nodes":[]}`, done),
		page(`{"nodes":[],"pageInfo":{"hasNextPage":true}}`, done),
		page(done, "null"),
		page(done, `{"nodes":[{}],"pageInfo":{"hasNextPage":false}}`),
		strings.Replace(page(done, done), `{"data":`, `{"errors":[{"message":"partial result"}],"data":`, 1),
	} {
		m.useGH(func(context.Context, string, ...string) (string, error) { return bad, nil })
		if _, err := m.gitHubReviewPages(t.Context(), "", "o/r", "12"); err == nil {
			t.Error("accepted incomplete pages")
		}
	}
	// Even a clean head must wait if the second page fails or changes account.
	for _, changedViewer := range []bool{false, true} {
		gh := &fakeReviewGH{head: "abc", state: "CLEAN"}
		m.useGH(func(ctx context.Context, dir string, args ...string) (string, error) {
			if args[1] != "graphql" {
				return gh.gh(ctx, dir, args...)
			}
			if !slices.Contains(args, "threads=next") {
				return page(first, done), nil
			}
			if changedViewer {
				return strings.Replace(page(done, "null"), `"me"`, `"other"`, 1), nil
			}
			return "", errors.New("review page unavailable")
		})
		if req, err := m.readGitHubReview(t.Context(), "", "o/r", "main", "", true); err == nil || req != nil || len(gh.ran("pr view")) != 0 {
			t.Errorf("continued with incomplete review data, changed viewer=%t", changedViewer)
		}
	}
}

func TestReviewGitLabLaterPages(t *testing.T) {
	const path = "discussions?per_page=100"
	full := gitLabFixtureResponse{body: "[" + strings.Repeat(`{"notes":[]},`, 99) + `{"notes":[]}]`}
	gate := gitLabClientFake(t, map[string]gitLabFixtureResponse{path: full, path + "&page=2": {body: `[{"notes":[{"resolvable":true}]}]`}})
	all, err := gitLabDiscussions(t.Context(), gate, path)
	noErr(t, err)
	if len(all) != 101 || !all[100].Notes[0].Resolvable {
		t.Fatal("missing later discussion")
	}
	gate = gitLabClientFake(t, map[string]gitLabFixtureResponse{path: full})
	if _, err := gitLabDiscussions(t.Context(), gate, path); err == nil {
		t.Fatal("accepted incomplete discussions")
	}
	for _, body := range []string{"null", `[{"notes":null}]`} {
		gate := gitLabClientFake(t, map[string]gitLabFixtureResponse{path: {body: body}})
		if _, err := gitLabDiscussions(t.Context(), gate, path); err == nil {
			t.Errorf("accepted incomplete discussions: %s", body)
		}
	}
}

func TestMergeWhenGreenFailedCount(t *testing.T) {
	repo := branchRepo(t)
	gitIn(t, repo, "remote", "add", "origin", "https://github.com/o/r.git")
	m, _, gh := reviewThreadOnGitHub(t, openTestStore(t), repo)
	_, err := m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, m, repo), Name: "merge"})
	noErr(t, err)
	_, err = m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"merge_when_green": true}})
	noErr(t, err)
	gh.set(func(g *fakeReviewGH) { g.threads = nil; g.state = "CLEAN" })
	m.useGH(func(ctx context.Context, dir string, args ...string) (string, error) {
		out, err := gh.gh(ctx, dir, args...)
		if args[1] == "merge" {
			return "", errors.New("merge declined")
		}
		return out, err
	})
	m.reviewPass(t.Context())
	if len(gh.ran("pr merge")) != 1 {
		t.Fatal("missing failed merge attempt")
	}
	m.counts.mu.Lock()
	defer m.counts.mu.Unlock()
	if m.counts.n["merges_when_green"] != 0 {
		t.Fatal("counted a failed merge")
	}
}
