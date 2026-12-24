package codehost

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

const (
	pageSize    = 100
	maxItems    = 200
	jobLogLimit = 64 << 10
)

// Pipeline is a pipeline as the page gets it.
type Pipeline struct {
	ID        int64    `json:"id"`
	Status    string   `json:"status"`
	SHA       string   `json:"sha"`
	Ref       string   `json:"ref"`
	WebURL    string   `json:"web_url"`
	Duration  *float64 `json:"duration,omitempty"`
	CreatedAt string   `json:"created_at"`
	UpdatedAt string   `json:"updated_at"`
	// ProjectID is only for the service.
	ProjectID int64 `json:"-"`
}

// UnmarshalJSON reads a pipeline as GitLab gives it, with its project.
func (p *Pipeline) UnmarshalJSON(data []byte) error {
	type shown Pipeline
	all := struct {
		*shown
		ProjectID int64 `json:"project_id"`
	}{shown: (*shown)(p)}
	err := json.Unmarshal(data, &all)
	p.ProjectID = all.ProjectID
	return err
}

// Ended reports whether nothing changes p until somebody does something: it has
// ended, or waits for a person or a date.
func (p *Pipeline) Ended() bool {
	return slices.Contains([]string{"success", "failed", "canceled", "skipped", "manual", "scheduled"}, p.Status)
}

// Job is a job of a pipeline, as the page gets it.
type Job struct {
	ID           int64    `json:"id"`
	Name         string   `json:"name"`
	Stage        string   `json:"stage"`
	Status       string   `json:"status"`
	AllowFailure bool     `json:"allow_failure"`
	WebURL       string   `json:"web_url"`
	Duration     *float64 `json:"duration,omitempty"`
	// FailureReason is GitLab's reason a failed job failed, such as
	// script_failure or runner_system_failure.
	FailureReason string `json:"failure_reason,omitempty"`
	// FailureKind labels what a failed job failed on, such as "Tests
	// failed", and FailureDetail adds a count or "not your change"; set
	// once UAM read the job (Label).
	FailureKind   string `json:"failure_kind,omitempty"`
	FailureDetail string `json:"failure_detail,omitempty"`
}

// MergeRequest is a request that has the commit of a pipeline.
type MergeRequest struct {
	IID    int64  `json:"iid"`
	Title  string `json:"title"`
	State  string `json:"state"`
	Draft  bool   `json:"draft"`
	WebURL string `json:"web_url"`
}

// JobLog is the end of a job's log, without credentials.
type JobLog struct {
	Text      string `json:"text"`
	Truncated bool   `json:"truncated"`
}

// Snapshot is what GitLab has for one commit on a branch: the newest pipeline, nil
// for none, with its jobs, and the merge requests.
type Snapshot struct {
	ProjectID int64
	// WebURL is the project's web address.
	WebURL        string
	Pipeline      *Pipeline
	Jobs          []Job
	MergeRequests []MergeRequest
}

// Pipeline reads the newest pipeline of the exact commit sha on branch. A newer one
// of another commit never counts.
func (r Repo) Pipeline(ctx context.Context, sha, branch string) (Snapshot, error) {
	return r.snapshot(ctx, sha, branch, 0, 0)
}

// PipelineAt is Pipeline for the pipeline pipelineID of the project projectID, also
// when GitLab has a newer one for the same commit.
func (r Repo) PipelineAt(ctx context.Context, sha, branch string, projectID, pipelineID int64) (Snapshot, error) {
	if projectID <= 0 || pipelineID <= 0 {
		return Snapshot{}, errors.New("GitLab requires a valid project and pipeline")
	}
	return r.snapshot(ctx, sha, branch, projectID, pipelineID)
}

func (r Repo) snapshot(ctx context.Context, sha, branch string, projectID, pipelineID int64) (Snapshot, error) {
	result := Snapshot{Jobs: []Job{}, MergeRequests: []MergeRequest{}}
	if !r.valid() || !validSHA(sha) || branch == "" || strings.ContainsAny(branch, "\x00\r\n") {
		return result, errors.New("GitLab requires a valid repository, full commit SHA, and branch")
	}
	project, err := r.project(ctx)
	if err != nil {
		return result, err
	}
	if projectID > 0 && project.ID != projectID {
		return result, errOther
	}
	if r.Web == "" {
		// Links GitLab returns may be on the project's own web host.
		r.Web = webURLOf(r, project.WebURL)
	}
	result.ProjectID = project.ID
	result.WebURL = r.URL()
	base := "projects/" + strconv.FormatInt(project.ID, 10)
	var pipeline Pipeline
	if pipelineID == 0 {
		newest, err := r.newest(ctx, project, sha, branch)
		if err != nil {
			return result, err
		}
		if newest == nil {
			result.MergeRequests, err = r.mergeRequests(ctx, base, sha, branch, project.ID)
			return result, err
		}
		pipeline, pipelineID = *newest, newest.ID
	}
	// The list has all but how long it took, which only one that ended has.
	if pipeline.ID == 0 || pipeline.Ended() {
		pipeline = Pipeline{}
		if err := r.Get(ctx, base+"/pipelines/"+strconv.FormatInt(pipelineID, 10), &pipeline, Ask{}); err != nil {
			return result, err
		}
	}
	if pipeline.ID != pipelineID || !matchingPipeline(pipeline, project.ID, sha, branch) {
		return result, errPipelineScope
	}
	pipeline.WebURL = r.safeURL(pipeline.WebURL)
	result.Pipeline = &pipeline
	jobs, err := r.jobs(ctx, base, pipeline)
	if err != nil {
		return result, err
	}
	result.Jobs = jobs
	result.MergeRequests, err = r.mergeRequests(ctx, base, sha, branch, project.ID)
	return result, err
}

var (
	errOther         = errors.New("GitLab returned a different project than the repository origin")
	errPipelineScope = errors.New("GitLab returned a pipeline outside the requested commit and branch")
)

// ownProject is the project of an origin, as GitLab has it.
type ownProject struct {
	ID                int64  `json:"id"`
	PathWithNamespace string `json:"path_with_namespace"`
	WebURL            string `json:"web_url"`
	Builds            string `json:"builds_access_level"`
	DefaultBranch     string `json:"default_branch"`
}

func (r Repo) project(ctx context.Context) (ownProject, error) {
	var project ownProject
	if err := r.Get(ctx, r.endpoint(), &project, Ask{Rarely: true, Refused: true}); err != nil {
		return project, err
	}
	if project.ID <= 0 || !strings.EqualFold(project.PathWithNamespace, r.Path) {
		return project, errOther
	}
	return project, nil
}

// defaultBranch is the default branch of r's project on GitLab.
func (r Repo) defaultBranch(ctx context.Context) (string, error) {
	project, err := r.project(ctx)
	if err == nil && project.DefaultBranch == "" {
		err = errOther
	}
	return project.DefaultBranch, err
}

func (r Repo) newest(ctx context.Context, project ownProject, sha, branch string) (*Pipeline, error) {
	if project.Builds == "disabled" {
		return nil, nil // CI/CD is off: GitLab answers 403 to the question
	}
	query := url.Values{"sha": {sha}, "ref": {branch}, "order_by": {"id"}, "sort": {"desc"}, "per_page": {"1"}, "page": {"1"}}
	var pipelines []Pipeline
	if err := r.Get(ctx, fmt.Sprintf("projects/%d/pipelines?%s", project.ID, query.Encode()), &pipelines, Ask{}); err != nil || len(pipelines) == 0 {
		return nil, err
	}
	// GitLab orders the exact SHA/ref query by descending ID. Reject responses
	// outside the requested scope instead of silently investigating another ref.
	if len(pipelines) != 1 || !matchingPipeline(pipelines[0], project.ID, sha, branch) {
		return nil, errPipelineScope
	}
	return &pipelines[0], nil
}

// Moves are the pipelines of a project that changed in some time.
type Moves struct {
	// Since is what was asked for, and All is false when there were more than one
	// page of them.
	Since time.Time
	All   bool

	project ownProject
	rows    []Pipeline
}

// Moves asks once for the pipelines of r's project that changed after since, for
// all its Threads.
func (r Repo) Moves(ctx context.Context, since time.Time) (Moves, error) {
	project, err := r.project(ctx)
	moves := Moves{Since: since, All: true, project: project}
	if err != nil || project.Builds == "disabled" {
		return moves, err
	}
	query := url.Values{"updated_after": {r.Since(since).UTC().Format(time.RFC3339)}, "order_by": {"updated_at"}, "sort": {"desc"}, "per_page": {strconv.Itoa(pageSize)}}
	err = r.Get(ctx, fmt.Sprintf("projects/%d/pipelines?%s", project.ID, query.Encode()), &moves.rows, Ask{})
	moves.All = len(moves.rows) < pageSize
	return moves, err
}

// Newest is the newest pipeline of the commit sha on branch among the ones that
// changed, nil for none. r is the asker's own Repo: only its web address counts for the
// link.
func (m Moves) Newest(r Repo, sha, branch string) *Pipeline {
	var newest *Pipeline
	for _, p := range m.rows {
		if matchingPipeline(p, m.project.ID, sha, branch) && (newest == nil || p.ID > newest.ID) {
			newest = &p
		}
	}
	if newest != nil {
		newest.WebURL = r.safeURL(newest.WebURL)
	}
	return newest
}

// NewestAlone asks r for the newest pipeline of the commit sha on branch, which m does
// not say, nil for none. It takes the project that m was read for, and reads it only
// for the zero Moves.
func (m Moves) NewestAlone(ctx context.Context, r Repo, sha, branch string) (*Pipeline, error) {
	project := m.project
	if project.ID == 0 {
		var err error
		if project, err = r.project(ctx); err != nil {
			return nil, err
		}
	}
	p, err := r.newest(ctx, project, sha, branch)
	if p != nil {
		p.WebURL = r.safeURL(p.WebURL)
	}
	return p, err
}

// matchingPipeline reports whether p is of the exact commit and branch. A
// project can run its pipelines for merge requests only: GitLab answers with
// them when it is asked for the source branch, and names the request as their
// ref.
func matchingPipeline(p Pipeline, projectID int64, sha, branch string) bool {
	return p.ID > 0 && p.ProjectID == projectID && p.SHA == sha && (p.Ref == branch || requestRef.MatchString(p.Ref))
}

var requestRef = regexp.MustCompile(`^refs/merge-requests/[0-9]+/head$`)

func (r Repo) jobs(ctx context.Context, base string, pipeline Pipeline) ([]Job, error) {
	jobs := make([]Job, 0)
	seen := make(map[int64]bool)
	for page := 1; page <= maxItems/pageSize+1; page++ {
		var batch []struct {
			Job
			Pipeline Pipeline `json:"pipeline"`
		}
		endpoint := fmt.Sprintf("%s/pipelines/%d/jobs?include_retried=false&per_page=%d&page=%d", base, pipeline.ID, pageSize, page)
		if err := r.Get(ctx, endpoint, &batch, Ask{}); err != nil {
			return nil, err
		}
		if len(batch) > pageSize || len(jobs)+len(batch) > maxItems {
			return nil, errors.New("this GitLab pipeline has more than 200 jobs. Open it in GitLab for the complete job list")
		}
		for _, job := range batch {
			if job.ID <= 0 || seen[job.ID] || job.Pipeline.ID != pipeline.ID || !matchingPipeline(job.Pipeline, pipeline.ProjectID, pipeline.SHA, pipeline.Ref) {
				return nil, errors.New("GitLab returned inconsistent pipeline jobs")
			}
			seen[job.ID] = true
			job.Name = displaytext.Sanitize(job.Name)
			job.Stage = displaytext.Sanitize(job.Stage)
			job.FailureReason = displaytext.Sanitize(job.FailureReason)
			job.FailureKind, job.FailureDetail = "", ""
			job.WebURL = r.safeURL(job.WebURL)
			jobs = append(jobs, job.Job)
		}
		if len(batch) < pageSize {
			return jobs, nil
		}
	}
	return jobs, nil
}

func (r Repo) mergeRequests(ctx context.Context, base, sha, branch string, projectID int64) ([]MergeRequest, error) {
	mrs := make([]MergeRequest, 0)
	count := 0
	for page := 1; page <= maxItems/pageSize+1; page++ {
		var batch []struct {
			MergeRequest
			SourceBranch    string `json:"source_branch"`
			SourceProjectID int64  `json:"source_project_id"`
		}
		endpoint := fmt.Sprintf("%s/repository/commits/%s/merge_requests?per_page=%d&page=%d", base, sha, pageSize, page)
		err := r.Get(ctx, endpoint, &batch, Ask{})
		var refused *Error
		if errors.As(err, &refused) && refused.StatusCode == http.StatusNotFound {
			return mrs, nil // the project was read, so it is the commit: not pushed yet
		}
		if err != nil {
			return nil, err
		}
		count += len(batch)
		if len(batch) > pageSize || count > maxItems {
			return nil, errors.New("this commit has more than 200 GitLab merge requests. Open it in GitLab for the complete list")
		}
		for _, mr := range batch {
			if mr.SourceBranch != branch || mr.SourceProjectID != projectID || mr.IID <= 0 {
				continue
			}
			mr.Title = displaytext.Sanitize(mr.Title)
			mr.WebURL = r.safeURL(mr.WebURL)
			mrs = append(mrs, mr.MergeRequest)
		}
		if len(batch) < pageSize {
			return mrs, nil
		}
	}
	return mrs, nil
}

func validSHA(sha string) bool {
	if len(sha) != 40 && len(sha) != 64 {
		return false
	}
	_, err := hex.DecodeString(sha)
	return err == nil
}

// JobLog reads the last jobLogLimit bytes of the log of a job.
func (r Repo) JobLog(caller context.Context, projectID, jobID int64) (JobLog, error) {
	if !r.valid() || projectID <= 0 || jobID <= 0 {
		return JobLog{}, errors.New("GitLab requires a valid project and job")
	}
	ctx, cancel := context.WithTimeout(caller, Timeout)
	defer cancel()
	resp, err := r.c.get(ctx, r, fmt.Sprintf("api/v4/projects/%d/jobs/%d/trace", projectID, jobID))
	if err != nil {
		return JobLog{}, slow(caller, ctx, err)
	}
	defer func() { _ = resp.Body.Close() }()
	tail := feature.Tail{Limit: jobLogLimit}
	n, err := io.Copy(&tail, resp.Body)
	if err != nil {
		if caller.Err() != nil {
			return JobLog{}, caller.Err()
		}
		return JobLog{}, slow(caller, ctx, errors.New("GitLab job log could not be read"))
	}
	return JobLog{Text: feature.RedactLog(displaytext.SanitizeText(tail.String())), Truncated: n > jobLogLimit}, nil
}
