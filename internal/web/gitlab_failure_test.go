package web

import (
	"context"
	"strconv"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// gitLabFailureJobs serves failed jobs of the fixture pipeline: id, name and
// GitLab failure reason each.
func gitLabFailureJobsFixture(jobs ...[3]string) func(map[string]gitLabFixtureResponse) {
	return func(responses map[string]gitLabFixtureResponse) {
		list := make([]any, 0, len(jobs))
		for _, j := range jobs {
			id, _ := strconv.Atoi(j[0])
			list = append(list, map[string]any{"id": id, "name": j[1], "stage": "verify", "status": "failed", "failure_reason": j[2],
				"web_url": "https://gitlab.example.com/group/sub/repo/-/jobs/" + j[0], "pipeline": gitLabFixturePipeline(gitLabFixtureSHA, "main")})
		}
		responses["projects/42/pipelines/91/jobs?include_retried=false&per_page=100&page=1"] = gitLabFixtureResponse{body: gitLabFixtureJSON(list)}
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
		func(responses map[string]gitLabFixtureResponse) {
			responses["projects/42/jobs/1/trace"] = gitLabFixtureResponse{body: "EARLY-MARKER\n" + strings.Repeat("noise line\n", 2000) + "mypy: 3 problems in src/app.py\n"}
			responses["projects/42/jobs/5/trace"] = gitLabFixtureResponse{body: "something odd happened\n"}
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

func TestGitLabFailureOfTraceTails(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ name, tail, kind, detail string }{
		{"go tests", "=== RUN   TestA\n--- FAIL: TestA (0.00s)\n    --- FAIL: TestA/sub (0.00s)\n--- FAIL: TestB (0.01s)\nFAIL\nFAIL\texample.com/pkg\t0.2s\n", "tests", "2 tests"},
		{"vitest", " Test Files  1 failed (1)\n      Tests  1 failed | 12 passed (13)\n", "tests", "1 test"},
		{"pytest", "==== 1 failed, 4 passed in 0.31s ====\n", "tests", "1 test"},
		{"go build", "# example.com/pkg\npkg/a.go:12:3: undefined: foo\nFAIL\texample.com/pkg [build failed]\n", "build", ""},
		{"go timeout", "panic: test timed out after 10m0s\nrunning tests:\n\tTestSlow (10m0s)\nFAIL\texample.com/pkg\t600.1s\n", "timeout", ""},
		{"runner timeout", "ERROR: Job failed: execution took longer than 1h0m0s seconds\n", "timeout", ""},
		{"oom", "Killed\nERROR: Job failed: exit code 137\n", "infra", ""},
		{"disk", "write /builds/x: no space left on device\n", "infra", ""},
		{"image", "Error response from daemon: pull access denied for private/image\n", "infra", ""},
		{"evicted", `ERROR: Job failed (system failure): pod "runner-7k2-build" was evicted`, "infra", ""},
		{"auth", "remote: HTTP Basic: Access denied\nfatal: Authentication failed for 'https://gitlab.example.com/x.git/'\n", "auth", ""},
		{"lint", "$ golangci-lint run ./...\npkg/a.go:3:1: exported func Foo should have comment (revive)\n", "lint", ""},
		{"typecheck", "src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\n", "typecheck", ""},
		{"unknown", "something odd happened\nERROR: Job failed: exit code 1\n", "", ""},
		// Runners that stamp each line put a timestamp and a stream mark before it.
		{"stamped go tests", "2026-12-15T05:13:32.905536Z 01O --- FAIL: TestGreet (0.00s)\n2026-12-15T05:13:32.905537Z 01O --- FAIL: TestFarewell (0.00s)\n2026-12-15T05:13:32.905538Z 01O FAIL\n2026-12-15T05:13:33.333453Z 00O ERROR: Job failed: exit code 1\n", "tests", "2 tests"},
		{"stamped pytest", "2026-12-15T05:13:32.905536Z 01E+==== 1 failed, 4 passed in 0.31s ====\n", "tests", "1 test"},
		{"a date is not a runner stamp", "2026-12-15 --- FAIL: TestA (0.00s)\n", "", ""},
	} {
		got := gitLabFailureOf(tc.tail)
		if got.Kind != tc.kind || got.Detail != tc.detail {
			t.Errorf("%s: %+v, want %q %q", tc.name, got, tc.kind, tc.detail)
		}
	}
}

func TestGitLabFailedJobIsLabelledOnceAndKeptInTheReceipt(t *testing.T) {
	t.Parallel()
	f := newGitLabWorkflowFixture(t, gitLabFailureJobsFixture([3]string{"1", "test", "script_failure"}, [3]string{"3", "build", "runner_system_failure"}),
		func(responses map[string]gitLabFixtureResponse) {
			// The secret stands in for a runner token a log can carry: it must never reach the label.
			responses["projects/42/jobs/1/trace"] = gitLabFixtureResponse{body: "token glrt-secret\n--- FAIL: TestA (0.00s)\n--- FAIL: TestB (0.00s)\nFAIL\texample.com/pkg\t0.1s\n"}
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
