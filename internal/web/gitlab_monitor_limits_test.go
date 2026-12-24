package web

import (
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

func gitLabLimitsTask(t *testing.T, responses func(string) map[string]codehosttest.Answer) (*gitTask, glabGate, *codehosttest.Clock, string) {
	t.Helper()
	repo := branchRepo(t)
	gitIn(t, repo, "remote", "add", "origin", "https://gitlab.example.com/group/sub/repo.git")
	sha := gitOutput(t, repo, "rev-parse", "HEAD")
	gate := gitLabClientFake(t, responses(sha))
	clock := codehosttest.NewClock(time.Date(2026, 3, 2, 9, 0, 0, 0, time.UTC))
	gate.api.now = clock.Now
	g := newGitTask(t, repo)
	g.m.now = clock.Now
	g.m.useGitLab(t, gate.api)
	if err := g.m.recordGitLabCommit(t.Context(), g.id, sha, "main"); err != nil {
		t.Fatal(err)
	}
	return g, gate, clock, sha
}

func gitLabLimitsCalls(t *testing.T, gate glabGate) int {
	t.Helper()
	return strings.Count(gitLabCalls(gate), "\n")
}

func TestGitLabMonitorHonorsRetryAfter(t *testing.T) {
	g, gate, clock, _ := gitLabLimitsTask(t, func(string) map[string]codehosttest.Answer {
		return map[string]codehosttest.Answer{
			"projects/group%2Fsub%2Frepo": {Status: http.StatusTooManyRequests, RetryAfter: "600", Body: `{"message":"slow down"}`},
		}
	})
	first, err := g.m.gitLabState(t.Context(), g.id, true)
	if err != nil || !strings.Contains(first.Error, "rate limiting") {
		t.Fatalf("first rate limit: %+v, %v", first, err)
	}
	// The question for its address had that answer, so its pipeline was not asked for.
	if got := gitLabLimitsCalls(t, gate); got != 1 {
		t.Fatalf("requests=%d, want 1", got)
	}
	if remaining := gate.Waits().Sub(clock.Now()); remaining < 10*time.Minute || remaining > 11*time.Minute {
		t.Fatalf("Retry-After not respected: remaining=%v", remaining)
	}
	if _, err := g.m.gitLabState(t.Context(), g.id, true); err != nil {
		t.Fatal(err)
	}
	if got := gitLabLimitsCalls(t, gate); got != 1 {
		t.Fatalf("request repeated during backoff: %d", got)
	}
	// Another Task on the same host must share the server's backoff.
	otherRepo := branchRepo(t)
	gitIn(t, otherRepo, "remote", "add", "origin", "https://gitlab.example.com/group/another.git")
	other, err := g.m.Create(CreateRequest{Provider: g.prov.Name(), ProjectID: addProject(t, g.m, otherRepo), Name: "other task"})
	if err != nil {
		t.Fatal(err)
	}
	if err := g.m.recordGitLabCommit(t.Context(), other.ID, gitOutput(t, otherRepo, "rev-parse", "HEAD"), "main"); err != nil {
		t.Fatal(err)
	}
	// Adding the Project read its web address once.
	calls := gitLabLimitsCalls(t, gate)
	second, err := g.m.gitLabState(t.Context(), other.ID, true)
	if err != nil || !strings.Contains(second.Error, "rate limiting") || gitLabLimitsCalls(t, gate) != calls {
		t.Fatalf("host backoff bypassed: %+v, %v", second, err)
	}
	clock.Later(11*time.Minute + time.Second)
	if _, err := g.m.gitLabState(t.Context(), g.id, true); err != nil {
		t.Fatal(err)
	}
	if got := gitLabLimitsCalls(t, gate); got != calls+1 {
		t.Fatalf("request did not resume after backoff expired: %d", got)
	}
}

func TestGitLabMonitorBacksOffFailedAutomaticCreation(t *testing.T) {
	g, gate, clock, sha := gitLabLimitsTask(t, func(sha string) map[string]codehosttest.Answer {
		responses := make(map[string]codehosttest.Answer)
		for endpoint, response := range codehosttest.Answers("main") {
			response.Body = strings.ReplaceAll(response.Body, codehosttest.SHA, sha)
			responses[strings.ReplaceAll(endpoint, codehosttest.SHA, sha)] = response
		}
		responses["projects/42/jobs/1/trace"] = codehosttest.Answer{Body: "test fixture failed\n"}
		return responses
	})
	if w := g.ts.do(http.MethodPatch, "/api/settings", `{"gitlab_auto_investigate":true}`, withCookie(g.ts)); w.Code != http.StatusOK {
		t.Fatalf("enable Auto: %d %s", w.Code, w.Body)
	}
	g.prov.SetOpenError(errors.New("fixture provider unavailable"))
	before := len(g.prov.Opens())
	first, err := g.m.gitLabState(t.Context(), g.id, true)
	if err != nil || !strings.Contains(first.Error, "fixture provider unavailable") || len(g.prov.Opens()) != before+1 {
		t.Fatalf("expected failed creation: %+v, %v, opens=%d", first, err, len(g.prov.Opens()))
	}
	key := gitLabCommitKey(gate.Host, gate.Path, sha)
	g.m.gitlab.work.Lock()
	until := g.m.gitlab.retryAt[key]
	g.m.gitlab.work.Unlock()
	if remaining := until.Sub(clock.Now()); remaining != 5*time.Minute {
		t.Fatalf("failed creation backoff=%v", remaining)
	}
	if _, err := g.m.gitLabState(t.Context(), g.id, true); err != nil {
		t.Fatal(err)
	}
	if got := len(g.prov.Opens()); got != before+1 {
		t.Fatalf("provider reopened during creation backoff: %d", got)
	}
	clock.Later(5*time.Minute + time.Second)
	if _, err := g.m.gitLabState(t.Context(), g.id, true); err != nil {
		t.Fatal(err)
	}
	if got := len(g.prov.Opens()); got != before+2 {
		t.Fatalf("provider did not reopen after creation backoff expired: %d", got)
	}
	// Retried creation must keep the reserved event-to-task association.
	cfg, err := g.m.store.Load()
	if err != nil {
		t.Fatal(err)
	}
	if receipts := cfg.WebGitLab[key].Investigations; len(receipts) != 1 || receipts[gitLabEventKey(42, 91)].TaskID == "" || receipts[gitLabEventKey(42, 91)].Registered {
		t.Fatalf("wrong pending reservation: %+v", receipts)
	}
}
