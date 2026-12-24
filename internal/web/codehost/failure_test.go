package codehost

import (
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

// GitLab's own reason counts first, and the log is read only without one.
func TestJobFailure(t *testing.T) {
	t.Parallel()
	gate := gitLabClientFake(t, map[string]codehosttest.Answer{
		"projects/42/jobs/1/trace": {Body: "--- FAIL: TestA (0.00s)\n--- FAIL: TestB (0.01s)\nFAIL\n"},
		"projects/42/jobs/2/trace": {Body: "==== 1 failed, 4 passed in 0.31s ====\n"},
		"projects/42/jobs/3/trace": {Body: "something odd happened\n"},
	})
	for _, tc := range []struct {
		job           Job
		want          store.WebGitLabFailure
		label, detail string
		read          bool
	}{
		{Job{ID: 1, FailureReason: "script_failure"}, store.WebGitLabFailure{Kind: "tests", Detail: "2 tests"}, "Tests failed", "2 tests", true},
		{Job{ID: 2}, store.WebGitLabFailure{Kind: "tests", Detail: "1 test"}, "Tests failed", "1 test", true},
		{Job{ID: 3}, store.WebGitLabFailure{}, "", "", true},
		{Job{ID: 4, FailureReason: "stuck_or_timeout_failure"}, store.WebGitLabFailure{Kind: "timeout"}, "Timed out", "", false},
		{Job{ID: 5, FailureReason: "runner_system_failure"}, store.WebGitLabFailure{Kind: "infra"}, "Runner failure", "not your change", false},
	} {
		got, tail, err := gate.JobFailure(t.Context(), 42, tc.job)
		if err != nil || got != tc.want || (tail != "") != tc.read {
			t.Errorf("%d = %+v, %q, %v", tc.job.ID, got, tail, err)
		}
		if tc.job.Label(got); tc.job.FailureKind != tc.label || tc.job.FailureDetail != tc.detail {
			t.Errorf("%d is labelled %q %q", tc.job.ID, tc.job.FailureKind, tc.job.FailureDetail)
		}
	}
	if _, _, err := gate.JobFailure(t.Context(), 42, Job{ID: 6}); err == nil {
		t.Error("a log that is not there was read")
	}
}

func TestInfraOnly(t *testing.T) {
	t.Parallel()
	infra, test := Job{Status: "failed", FailureReason: "api_failure"}, Job{Status: "failed", FailureReason: "script_failure"}
	allowed := test
	allowed.AllowFailure = true
	for _, tc := range []struct {
		jobs []Job
		want bool
	}{{nil, false}, {[]Job{infra}, true}, {[]Job{infra, allowed, {Status: "success"}}, true}, {[]Job{infra, test}, false}, {[]Job{allowed}, false}} {
		if got := InfraOnly(tc.jobs); got != tc.want {
			t.Errorf("%+v = %v", tc.jobs, got)
		}
	}
}
