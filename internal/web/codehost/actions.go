package codehost

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// GitHub Actions, read with gh. A commit has one run for each workflow.

// Runs are the runs of one commit.
type Runs struct {
	// None is set when GitHub lists no run, as for a moment after a push, and Going
	// while one of them has not ended.
	None, Going bool
	// Failed are the ones that failed, of runs that have all ended.
	Failed []Run
}

// Run is one run of a workflow. URL is as GitHub gave it.
type Run struct {
	ID            int64
	Attempt       int
	Workflow, URL string
}

// gitHubRun is a run of `gh run list --json`.
type gitHubRun struct {
	ID         int64  `json:"databaseId"`
	Attempt    int    `json:"attempt"`
	Status     string `json:"status"`
	Conclusion string `json:"conclusion"`
	Workflow   string `json:"workflowName"`
	URL        string `json:"url"`
}

// maxName bounds the name of a workflow, a job or a check.
const maxName = 80

func cleanName(name string) string { return displaytext.Clip(displaytext.Sanitize(name), maxName) }

// failedRun are the ends of a run or a job that count as a failure.
var failedRun = []string{"failure", "timed_out", "startup_failure"}

// Runs reads the runs of the commit sha on branch, 20 of them at most.
func (r Repo) Runs(ctx context.Context, branch, sha string) (Runs, error) {
	if !r.GitHub() {
		return Runs{}, ErrNoHost
	}
	out, err := r.cli(ctx, "run", "list", "--repo", r.Path, "--branch", branch, "--commit", sha, "--limit", "20", "--json", "databaseId,attempt,status,conclusion,workflowName,url")
	if err != nil {
		return Runs{}, err
	}
	var rows []gitHubRun
	if err := json.Unmarshal([]byte(out), &rows); err != nil {
		return Runs{}, fmt.Errorf("gh run list: %w", err)
	}
	runs := Runs{None: len(rows) == 0}
	for _, row := range rows {
		if row.Status != "completed" {
			return Runs{Going: true}, nil
		}
		if slices.Contains(failedRun, row.Conclusion) {
			runs.Failed = append(runs.Failed, Run{ID: row.ID, Attempt: row.Attempt, Workflow: cleanName(row.Workflow), URL: row.URL})
		}
	}
	return runs, nil
}

// RunFailure reads the names of the failed jobs of run, or that of its workflow when
// they cannot be read, and with log also what the failed steps wrote, without
// credentials. err is why that log could not be read.
func (r Repo) RunFailure(ctx context.Context, run Run, log bool) (jobs []string, text string, err error) {
	jobs = r.failedJobs(ctx, run)
	if !log {
		return jobs, "", nil
	}
	text, err = r.cli(ctx, "run", "view", strconv.FormatInt(run.ID, 10), "--repo", r.Path, "--log-failed")
	if err != nil {
		return jobs, "", err
	}
	return jobs, feature.RedactLog(displaytext.SanitizeText(text)), nil
}

func (r Repo) failedJobs(ctx context.Context, run Run) []string {
	out, err := r.cli(ctx, "run", "view", strconv.FormatInt(run.ID, 10), "--repo", r.Path, "--json", "jobs")
	var view struct {
		Jobs []struct {
			Name       string `json:"name"`
			Conclusion string `json:"conclusion"`
		} `json:"jobs"`
	}
	var names []string
	if err == nil && json.Unmarshal([]byte(out), &view) == nil {
		for _, j := range view.Jobs {
			if slices.Contains(failedRun, j.Conclusion) {
				names = append(names, cleanName(j.Name))
			}
		}
	}
	if len(names) == 0 {
		names = append(names, run.Workflow)
	}
	return names
}
