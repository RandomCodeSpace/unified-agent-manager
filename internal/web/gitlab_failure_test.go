package web

import (
	"context"
	"strconv"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

// gitLabFailureJobs serves failed jobs of the fixture pipeline: id, name and
// GitLab failure reason each.
func gitLabFailureJobsFixture(jobs ...[3]string) func(map[string]codehosttest.Answer) {
	return func(responses map[string]codehosttest.Answer) {
		list := make([]any, 0, len(jobs))
		for _, j := range jobs {
			id, _ := strconv.Atoi(j[0])
			list = append(list, map[string]any{"id": id, "name": j[1], "stage": "verify", "status": "failed", "failure_reason": j[2],
				"web_url": "https://gitlab.example.com/group/sub/repo/-/jobs/" + j[0], "pipeline": codehosttest.Failed(codehosttest.SHA, "main")})
		}
		responses["projects/42/pipelines/91/jobs?include_retried=false&per_page=100&page=1"] = codehosttest.Answer{Body: codehosttest.JSON(list)}
	}
}

func gitLabJobLabels(t *testing.T, f gitLabWorkflowFixture, refresh bool) map[int64]string {
	t.Helper()
	state, err := f.m.gitLabState(t.Context(), f.source.ID, refresh)
	if err != nil || state.Error != "" {
		t.Fatalf("state = %+v, %v", state, err)
	}
	out := make(map[int64]string)
	for _, job := range state.Jobs {
		out[job.ID] = job.FailureKind + "|" + job.FailureDetail
	}
	return out
}

func gitLabTraceReads(f gitLabWorkflowFixture) int {
	n := 0
	for call := range strings.SplitSeq(gitLabCalls(f.gate), "\n") {
		if strings.HasSuffix(call, "/trace") {
			n++
		}
	}
	return n
}

func TestGitLabFailureTheRegexesMissIsDecidedOnce(t *testing.T) {
	t.Parallel()
	f := newGitLabWorkflowFixture(t, gitLabFailureJobsFixture([3]string{"1", "odd", "script_failure"}, [3]string{"5", "vague", "script_failure"}, [3]string{"3", "build", "runner_system_failure"}),
		func(responses map[string]codehosttest.Answer) {
			responses["projects/42/jobs/1/trace"] = codehosttest.Answer{Body: "EARLY-MARKER\n" + strings.Repeat("noise line\n", 2000) + "mypy: 3 problems in src/app.py\n"}
			responses["projects/42/jobs/5/trace"] = codehosttest.Answer{Body: "something odd happened\n"}
		})
	f.record(t)
	f.prov.SetDecisionHook(func(_ context.Context, req agentapi.DecisionRequest) (agentapi.DecisionAnswer, error) {
		if strings.Contains(req.Input, "Job: odd") {
			return agentapi.DecisionAnswer{Choice: "typecheck"}, nil
		}
		return agentapi.DecisionAnswer{Abstained: true}, nil
	})
	// The decision runs in the background: the first read may not show it yet.
	if got := gitLabJobLabels(t, f, true); (got[1] != "|" && got[1] != "Type check failed|") || got[5] != "|" || got[3] != "Runner failure|not your change" {
		t.Fatalf("first read = %v", got)
	}
	f.m.titles.Wait()
	reqs := f.prov.DecisionRequests()
	if len(reqs) != 2 {
		t.Fatalf("decision calls = %d, want one per job the patterns missed", len(reqs))
	}
	for _, req := range reqs {
		if req.Purpose != "ci-failure-kind" || !strings.Contains(req.Input, `Stage: verify`) || strings.Contains(req.Input, "EARLY-MARKER") || len(req.Input) > 12<<10 {
			t.Fatalf("decision request = %q, %d evidence bytes", req.Purpose, len(req.Input))
		}
	}
	// The cached read shows the decision at once; an abstention shows nothing.
	if got := gitLabJobLabels(t, f, false); got[1] != "Type check failed|" || got[5] != "|" {
		t.Fatalf("decided labels = %v", got)
	}
	cfg, err := f.m.store.Load()
	if err != nil {
		t.Fatal(err)
	}
	failures := cfg.WebGitLab[gitLabCommitKey("gitlab.example.com", "group/sub/repo", f.sha)].Failures
	if failures[1] != (store.WebGitLabFailure{Kind: "typecheck"}) || len(failures) != 3 {
		t.Fatalf("receipt failures = %+v", failures)
	}
	if _, found := failures[5]; !found {
		t.Fatal("the abstention was not kept, so the job would be asked about again")
	}
	// A restart asks nothing again.
	f.m.gitlab.mu.Lock()
	f.m.gitlab.failures = nil
	f.m.gitlab.mu.Unlock()
	got := gitLabJobLabels(t, f, true)
	f.m.titles.Wait()
	if got[1] != "Type check failed|" || len(f.prov.DecisionRequests()) != 2 {
		t.Fatalf("after restart = %v, %d calls", got, len(f.prov.DecisionRequests()))
	}
}

func TestGitLabFailedJobIsLabelledOnceAndKeptInTheReceipt(t *testing.T) {
	t.Parallel()
	f := newGitLabWorkflowFixture(t, gitLabFailureJobsFixture([3]string{"1", "test", "script_failure"}, [3]string{"3", "build", "runner_system_failure"}),
		func(responses map[string]codehosttest.Answer) {
			// The secret stands in for a runner token a log can carry: it must never reach the label.
			responses["projects/42/jobs/1/trace"] = codehosttest.Answer{Body: "token glrt-secret\n--- FAIL: TestA (0.00s)\n--- FAIL: TestB (0.00s)\nFAIL\texample.com/pkg\t0.1s\n"}
		})
	f.record(t)
	check := func(got map[int64]string) {
		t.Helper()
		if got[1] != "Tests failed|2 tests" || got[3] != "Runner failure|not your change" {
			t.Fatalf("job labels = %v", got)
		}
		for _, label := range got {
			if strings.Contains(label, "secret") {
				t.Fatalf("log text reached the label: %v", got)
			}
		}
	}
	check(gitLabJobLabels(t, f, true))
	if n := gitLabTraceReads(f); n != 1 {
		t.Fatalf("job logs read %d times, want once (the runner failure needs none)", n)
	}
	cfg, err := f.m.store.Load()
	if err != nil {
		t.Fatal(err)
	}
	failures := cfg.WebGitLab[gitLabCommitKey("gitlab.example.com", "group/sub/repo", f.sha)].Failures
	if failures[1] != (store.WebGitLabFailure{Kind: "tests", Detail: "2 tests"}) || failures[3] != (store.WebGitLabFailure{Kind: "infra"}) {
		t.Fatalf("receipt failures = %+v", failures)
	}
	// Later reads, and a restart that forgets every read, answer from the receipt.
	check(gitLabJobLabels(t, f, true))
	f.m.gitlab.mu.Lock()
	f.m.gitlab.failures = nil
	f.m.gitlab.mu.Unlock()
	check(gitLabJobLabels(t, f, true))
	if n := gitLabTraceReads(f); n != 1 {
		t.Fatalf("job log read again: %d reads", n)
	}
}
