package codehost

import (
	"context"
	"fmt"
	"slices"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// What a failed job failed on ("Tests failed · 2 tests") is read from GitLab's
// failure reason or the end of its log. Only the kind and a count are kept: job
// logs can carry runner tokens.

// JobFailure is what the failed job failed on, with an empty Kind when nothing is
// recognised. It trusts GitLab's own runner failure reasons and reads the job log
// only for the rest; tail is the log's end when it was read.
func (r Repo) JobFailure(ctx context.Context, projectID int64, job Job) (failure store.WebGitLabFailure, tail string, err error) {
	if job.FailureReason == "stuck_or_timeout_failure" {
		return store.WebGitLabFailure{Kind: "timeout"}, "", nil
	}
	if slices.Contains(infraReasons, job.FailureReason) {
		return store.WebGitLabFailure{Kind: "infra"}, "", nil
	}
	trace, err := r.JobLog(ctx, projectID, job.ID)
	if err != nil {
		return store.WebGitLabFailure{}, "", err
	}
	found := feature.FailureOf(trace.Text)
	failure.Kind = found.Kind
	if found.Tests > 0 {
		failure.Detail = fmt.Sprintf("%d %s", found.Tests, feature.Plural(found.Tests, "test", "tests"))
	}
	return failure, trace.Text, nil
}

// Label names what job failed on from f.
func (job *Job) Label(f store.WebGitLabFailure) {
	job.FailureKind, job.FailureDetail = feature.Failure{Kind: f.Kind}.Label(), ""
	if f.Kind == "infra" {
		job.FailureDetail = "not your change"
	} else if job.FailureKind != "" {
		job.FailureDetail = f.Detail
	}
}

// infraReasons are GitLab failure reasons that blame the runner or
// GitLab itself, not the commit.
var infraReasons = []string{"runner_system_failure", "stuck_or_timeout_failure", "api_failure", "scheduler_failure", "data_integrity_failure"}

// InfraOnly reports whether every failed job that fails the pipeline
// failed on infrastructure, so there is nothing in the commit to investigate.
func InfraOnly(jobs []Job) bool {
	infra := false
	for _, job := range jobs {
		if job.Status != "failed" || job.AllowFailure {
			continue
		}
		if !slices.Contains(infraReasons, job.FailureReason) {
			return false
		}
		infra = true
	}
	return infra
}
