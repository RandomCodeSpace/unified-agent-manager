package web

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
	"strconv"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
)

const (
	gitLabPageSize   = 100
	gitLabMaxItems   = 200
	gitLabTraceLimit = 64 << 10
)

type GitLabPipeline struct {
	ID        int64    `json:"id"`
	Status    string   `json:"status"`
	SHA       string   `json:"sha"`
	Ref       string   `json:"ref"`
	WebURL    string   `json:"web_url"`
	Duration  *float64 `json:"duration,omitempty"`
	CreatedAt string   `json:"created_at"`
	UpdatedAt string   `json:"updated_at"`
}

type GitLabJob struct {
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
	// once UAM read the job (gitlab_failure.go).
	FailureKind   string `json:"failure_kind,omitempty"`
	FailureDetail string `json:"failure_detail,omitempty"`
}

type GitLabMergeRequest struct {
	IID    int64  `json:"iid"`
	Title  string `json:"title"`
	State  string `json:"state"`
	Draft  bool   `json:"draft"`
	WebURL string `json:"web_url"`
}

type GitLabJobTrace struct {
	Text      string `json:"text"`
	Truncated bool   `json:"truncated"`
}

type gitLabSnapshot struct {
	ProjectID     int64
	Origin        GitLabOrigin
	Pipeline      *GitLabPipeline
	Jobs          []GitLabJob
	MergeRequests []GitLabMergeRequest
}

// Never expose response bodies or transport errors here: they can echo tokens.
type gitLabAPIError struct {
	StatusCode int
	RetryAfter time.Duration
	Other      bool // the answer is not a GitLab's
}

func (e *gitLabAPIError) Error() string {
	switch e.StatusCode {
	case http.StatusUnauthorized:
		return "GitLab authentication expired. Check GitLab access in Settings."
	case http.StatusForbidden:
		return "GitLab access was denied. Check the account's project permissions."
	case http.StatusNotFound:
		return "The GitLab resource is unavailable or the account cannot access it."
	case http.StatusTooManyRequests:
		return "GitLab is rate limiting requests. Try again later."
	case 0:
		return "GitLab could not be reached. Check its address and the network."
	}
	if e.StatusCode >= 300 && e.StatusCode < 400 {
		return errGitLabPage.Error()
	}
	return fmt.Sprintf("GitLab could not complete the request (status %d). Try again later.", e.StatusCode)
}

var (
	// errGitLabPage is a web page in place of data, such as the sign-in page of
	// a proxy in front of GitLab.
	errGitLabPage = errors.New("GitLab answered with a web page, not with data. A sign-in page or a proxy can be in front of it")
	errGitLabSlow = fmt.Errorf("GitLab did not answer within %d seconds. Try again later", glabTimeout/time.Second)
)

// gitLabSlow is err, or errGitLabSlow when the limit of one read ended it and
// not the caller.
func gitLabSlow(caller, limit context.Context, err error) error {
	if caller.Err() == nil && errors.Is(limit.Err(), context.DeadlineExceeded) {
		return errGitLabSlow
	}
	return err
}

type gitLabPipelineResponse struct {
	GitLabPipeline
	ProjectID int64 `json:"project_id"`
}

// readGitLabPipeline only considers the exact commit and branch supplied by the
// caller. A newer pipeline on a different commit never becomes eligible.
func readGitLabPipeline(ctx context.Context, gate glabGate, sha, branch string) (gitLabSnapshot, error) {
	return readGitLabPipelineSelection(ctx, gate, sha, branch, 0, 0)
}

// readGitLabPipelineAt follows a registered investigation's exact event even
// when GitLab has since created a newer pipeline for the same commit.
func readGitLabPipelineAt(ctx context.Context, gate glabGate, sha, branch string, projectID, pipelineID int64) (gitLabSnapshot, error) {
	if projectID <= 0 || pipelineID <= 0 {
		return gitLabSnapshot{}, errors.New("GitLab requires a valid project and pipeline")
	}
	return readGitLabPipelineSelection(ctx, gate, sha, branch, projectID, pipelineID)
}

func readGitLabPipelineSelection(ctx context.Context, gate glabGate, sha, branch string, projectID, pipelineID int64) (gitLabSnapshot, error) {
	result := gitLabSnapshot{Jobs: []GitLabJob{}, MergeRequests: []GitLabMergeRequest{}}
	if !gitLabValidGate(gate) || !gitLabValidSHA(sha) || branch == "" || strings.ContainsAny(branch, "\x00\r\n") {
		return result, errors.New("GitLab requires a valid repository, full commit SHA, and branch")
	}
	project, err := readGitLabOrigin(ctx, gate)
	if err != nil {
		return result, err
	}
	if projectID > 0 && project.ID != projectID {
		return result, errGitLabOther
	}
	if gate.Web == "" {
		// Links GitLab returns may be on the project's own web host.
		gate.Web = glabWebURL(gate, project.WebURL)
	}
	result.ProjectID = project.ID
	result.Origin = GitLabOrigin{Host: gate.Host, Path: gate.Path, WebURL: gate.webURL()}
	base := "projects/" + strconv.FormatInt(project.ID, 10)
	var pipeline gitLabPipelineResponse
	if pipelineID == 0 {
		newest, err := gitLabNewest(ctx, gate, project, sha, branch)
		if err != nil {
			return result, err
		}
		if newest == nil {
			result.MergeRequests, err = gitLabReadMergeRequests(ctx, gate, base, sha, branch, project.ID)
			return result, err
		}
		pipeline, pipelineID = *newest, newest.ID
	}
	// The list has all but how long it took, which only one that ended has.
	if pipeline.ID == 0 || gitLabEnded(pipeline.Status) {
		pipeline = gitLabPipelineResponse{}
		if _, err := gitLabGetJSON(ctx, gate, base+"/pipelines/"+strconv.FormatInt(pipelineID, 10), &pipeline); err != nil {
			return result, err
		}
	}
	if pipeline.ID != pipelineID || !gitLabMatchingPipeline(pipeline, project.ID, sha, branch) {
		return result, errGitLabPipelineScope
	}
	pipeline.WebURL = gitLabSafeURL(gate, pipeline.WebURL)
	result.Pipeline = &pipeline.GitLabPipeline
	jobs, err := gitLabReadJobs(ctx, gate, base, pipeline)
	if err != nil {
		return result, err
	}
	result.Jobs = jobs
	result.MergeRequests, err = gitLabReadMergeRequests(ctx, gate, base, sha, branch, project.ID)
	return result, err
}

var (
	errGitLabOther         = errors.New("GitLab returned a different project than the repository origin")
	errGitLabPipelineScope = errors.New("GitLab returned a pipeline outside the requested commit and branch")
)

// gitLabOwn is the project of an origin, as GitLab has it.
type gitLabOwn struct {
	ID                int64  `json:"id"`
	PathWithNamespace string `json:"path_with_namespace"`
	WebURL            string `json:"web_url"`
	Builds            string `json:"builds_access_level"`
	DefaultBranch     string `json:"default_branch"`
}

func readGitLabOrigin(ctx context.Context, gate glabGate) (gitLabOwn, error) {
	var project gitLabOwn
	if err := gitLabGetShared(ctx, gate, gitLabProject(gate), gitLabKeep(ctx), &project); err != nil {
		return project, err
	}
	if project.ID <= 0 || !strings.EqualFold(project.PathWithNamespace, gate.Path) {
		return project, errGitLabOther
	}
	return project, nil
}

// gitLabNewest is the newest pipeline of the commit sha on branch, nil for none.
func gitLabNewest(ctx context.Context, gate glabGate, project gitLabOwn, sha, branch string) (*gitLabPipelineResponse, error) {
	if project.Builds == "disabled" {
		return nil, nil // CI/CD is off: GitLab answers 403 to the question
	}
	query := url.Values{"sha": {sha}, "ref": {branch}, "order_by": {"id"}, "sort": {"desc"}, "per_page": {"1"}, "page": {"1"}}
	var pipelines []gitLabPipelineResponse
	if _, err := gitLabGetJSON(ctx, gate, fmt.Sprintf("projects/%d/pipelines?%s", project.ID, query.Encode()), &pipelines); err != nil || len(pipelines) == 0 {
		return nil, err
	}
	// GitLab orders the exact SHA/ref query by descending ID. Reject responses
	// outside the requested scope instead of silently investigating another ref.
	if len(pipelines) != 1 || !gitLabMatchingPipeline(pipelines[0], project.ID, sha, branch) {
		return nil, errGitLabPipelineScope
	}
	return &pipelines[0], nil
}

// gitLabMoves are the pipelines of a project that changed in some time.
type gitLabMoves struct {
	project gitLabOwn
	rows    []gitLabPipelineResponse
	// since is what was asked for, and all is false when there were more than one
	// page of them.
	since time.Time
	all   bool
}

// readGitLabMoves asks once for the pipelines of gate's project that changed
// after since, for all its Threads.
func readGitLabMoves(ctx context.Context, gate glabGate, since time.Time) (gitLabMoves, error) {
	project, err := readGitLabOrigin(ctx, gate)
	moves := gitLabMoves{project: project, since: since, all: true}
	if err != nil || project.Builds == "disabled" {
		return moves, err
	}
	query := url.Values{"updated_after": {gitLabSince(gate, since)}, "order_by": {"updated_at"}, "sort": {"desc"}, "per_page": {strconv.Itoa(gitLabPageSize)}}
	_, err = gitLabGetJSON(ctx, gate, fmt.Sprintf("projects/%d/pipelines?%s", project.ID, query.Encode()), &moves.rows)
	moves.all = len(moves.rows) < gitLabPageSize
	return moves, err
}

// gitLabSince is since on the server's clock, with some room for what it writes
// a moment later.
func gitLabSince(gate glabGate, since time.Time) string {
	return gate.client().clock(gate, since).Add(-gitLabRoom).UTC().Format(time.RFC3339)
}

// newest is the newest pipeline of the commit sha on branch among the ones that
// changed, nil for none.
func (g gitLabMoves) newest(sha, branch string) *gitLabPipelineResponse {
	var newest *gitLabPipelineResponse
	for i, p := range g.rows {
		if gitLabMatchingPipeline(p, g.project.ID, sha, branch) && (newest == nil || p.ID > newest.ID) {
			newest = &g.rows[i]
		}
	}
	return newest
}

// gitLabMatchingPipeline reports whether p is of the exact commit and branch. A
// project can run its pipelines for merge requests only: GitLab answers with
// them when it is asked for the source branch, and names the request as their
// ref.
func gitLabMatchingPipeline(p gitLabPipelineResponse, projectID int64, sha, branch string) bool {
	return p.ID > 0 && p.ProjectID == projectID && p.SHA == sha && (p.Ref == branch || gitLabRequestRef.MatchString(p.Ref))
}

var gitLabRequestRef = regexp.MustCompile(`^refs/merge-requests/[0-9]+/head$`)

func gitLabReadJobs(ctx context.Context, gate glabGate, base string, pipeline gitLabPipelineResponse) ([]GitLabJob, error) {
	jobs := make([]GitLabJob, 0)
	seen := make(map[int64]bool)
	for page := 1; page <= gitLabMaxItems/gitLabPageSize+1; page++ {
		var batch []struct {
			GitLabJob
			Pipeline gitLabPipelineResponse `json:"pipeline"`
		}
		endpoint := fmt.Sprintf("%s/pipelines/%d/jobs?include_retried=false&per_page=%d&page=%d", base, pipeline.ID, gitLabPageSize, page)
		if _, err := gitLabGetJSON(ctx, gate, endpoint, &batch); err != nil {
			return nil, err
		}
		if len(batch) > gitLabPageSize || len(jobs)+len(batch) > gitLabMaxItems {
			return nil, errors.New("this GitLab pipeline has more than 200 jobs. Open it in GitLab for the complete job list")
		}
		for _, job := range batch {
			if job.ID <= 0 || seen[job.ID] || job.Pipeline.ID != pipeline.ID || !gitLabMatchingPipeline(job.Pipeline, pipeline.ProjectID, pipeline.SHA, pipeline.Ref) {
				return nil, errors.New("GitLab returned inconsistent pipeline jobs")
			}
			seen[job.ID] = true
			job.Name = displaytext.Sanitize(job.Name)
			job.Stage = displaytext.Sanitize(job.Stage)
			job.FailureReason = displaytext.Sanitize(job.FailureReason)
			job.FailureKind, job.FailureDetail = "", ""
			job.WebURL = gitLabSafeURL(gate, job.WebURL)
			jobs = append(jobs, job.GitLabJob)
		}
		if len(batch) < gitLabPageSize {
			return jobs, nil
		}
	}
	return jobs, nil
}

func gitLabReadMergeRequests(ctx context.Context, gate glabGate, base, sha, branch string, projectID int64) ([]GitLabMergeRequest, error) {
	mrs := make([]GitLabMergeRequest, 0)
	count := 0
	for page := 1; page <= gitLabMaxItems/gitLabPageSize+1; page++ {
		var batch []struct {
			GitLabMergeRequest
			SourceBranch    string `json:"source_branch"`
			SourceProjectID int64  `json:"source_project_id"`
		}
		endpoint := fmt.Sprintf("%s/repository/commits/%s/merge_requests?per_page=%d&page=%d", base, sha, gitLabPageSize, page)
		_, err := gitLabGetJSON(ctx, gate, endpoint, &batch)
		var refused *gitLabAPIError
		if errors.As(err, &refused) && refused.StatusCode == http.StatusNotFound {
			return mrs, nil // the project was read, so it is the commit: not pushed yet
		}
		if err != nil {
			return nil, err
		}
		count += len(batch)
		if len(batch) > gitLabPageSize || count > gitLabMaxItems {
			return nil, errors.New("this commit has more than 200 GitLab merge requests. Open it in GitLab for the complete list")
		}
		for _, mr := range batch {
			if mr.SourceBranch != branch || mr.SourceProjectID != projectID || mr.IID <= 0 {
				continue
			}
			mr.Title = displaytext.Sanitize(mr.Title)
			mr.WebURL = gitLabSafeURL(gate, mr.WebURL)
			mrs = append(mrs, mr.GitLabMergeRequest)
		}
		if len(batch) < gitLabPageSize {
			return mrs, nil
		}
	}
	return mrs, nil
}

// gitLabGetJSON reads an API v4 endpoint into into, its body bounded.
func gitLabGetJSON(caller context.Context, gate glabGate, endpoint string, into any) (http.Header, error) {
	ctx, cancel := context.WithTimeout(caller, glabTimeout)
	defer cancel()
	resp, err := gate.client().get(ctx, gate, "api/v4/"+endpoint)
	if err != nil {
		return nil, gitLabSlow(caller, ctx, err)
	}
	defer func() { _ = resp.Body.Close() }()
	if json.NewDecoder(io.LimitReader(resp.Body, gitLabResponseLimit)).Decode(into) != nil {
		if strings.HasPrefix(resp.Header.Get("Content-Type"), "text/html") {
			return nil, errGitLabPage
		}
		return nil, gitLabSlow(caller, ctx, errors.New("GitLab returned an invalid or oversized response"))
	}
	return resp.Header, nil
}

// gitLabKnownFor is how long an answer that hardly changes is kept for uam's own
// requests, and gitLabKnownNow for the owner's click.
const (
	gitLabKnownFor = 24 * time.Hour
	gitLabKnownNow = 10 * time.Minute
	gitLabRoom     = time.Minute
	// gitLabRefusedFor is how long uam goes by a refusal: it stays so until
	// somebody changes it.
	gitLabRefusedFor = time.Hour
)

type gitLabKnown struct {
	body json.RawMessage
	at   time.Time
}

// gitLabRefused is what GitLab answered with err at at (gitLabGetShared).
type gitLabRefused struct {
	err error
	at  time.Time
}

// gitLabGetKnown is gitLabGetJSON for what each pass asks and what hardly
// changes: the project of an origin, and the account.
func gitLabGetKnown(ctx context.Context, gate glabGate, endpoint string, into any) error {
	return gitLabGetKept(ctx, gate, endpoint, gitLabKeep(ctx), into)
}

func gitLabKeep(ctx context.Context) time.Duration {
	if isByItself(ctx) {
		return gitLabKnownFor
	}
	return gitLabKnownNow
}

// gitLabGetShared is gitLabGetKept for what uam asks again and again, for several
// Threads or routines. What GitLab refused, as of a project that was deleted, uam
// asks again by itself only after gitLabRefusedFor.
func gitLabGetShared(ctx context.Context, gate glabGate, endpoint string, keep time.Duration, into any) error {
	c, key := gate.client(), gate.client().knownKey(gate, endpoint)
	c.mu.Lock()
	refused := c.refused[key]
	c.mu.Unlock()
	if refused.err != nil && isByItself(ctx) && c.now().Sub(refused.at) < gitLabRefusedFor {
		return refused.err
	}
	at := c.now()
	err := gitLabGetKept(ctx, gate, endpoint, keep, into)
	var answer *gitLabAPIError
	c.mu.Lock()
	defer c.mu.Unlock()
	if !errors.As(err, &answer) || passingError(err) {
		delete(c.refused, key)
		return err
	}
	if c.refused == nil || len(c.refused) > 1000 {
		c.refused = make(map[string]gitLabRefused)
	}
	c.refused[key] = gitLabRefused{err: err, at: at}
	return err
}

// forgetRefused has all that GitLab refused asked again: the owner looks.
func (c *gitLabClient) forgetRefused() {
	c.mu.Lock()
	defer c.mu.Unlock()
	clear(c.refused)
}

// seesProject notes that GitLab shows gate's project, whatever it said before.
func (c *gitLabClient) seesProject(gate glabGate) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.refused, c.knownKey(gate, gitLabProject(gate)))
}

func gitLabGetKept(ctx context.Context, gate glabGate, endpoint string, keep time.Duration, into any) error {
	c, key := gate.client(), gate.client().knownKey(gate, endpoint)
	c.mu.Lock()
	for c.reading[key] != nil { // somebody asks the same now
		other := c.reading[key]
		c.mu.Unlock()
		select {
		case <-other:
		case <-ctx.Done():
			return ctx.Err()
		}
		c.mu.Lock()
	}
	known, ok := c.known[key]
	if ok && c.now().Sub(known.at) < keep {
		c.mu.Unlock()
		return known.into(into)
	}
	if c.reading == nil {
		c.reading = make(map[string]chan struct{})
	}
	done := make(chan struct{})
	c.reading[key] = done
	c.mu.Unlock()
	known = gitLabKnown{at: c.now()}
	_, err := gitLabGetJSON(ctx, gate, endpoint, &known.body)
	if err == nil {
		err = known.into(into)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.reading, key)
	close(done)
	if err != nil {
		return err
	}
	if c.known == nil || len(c.known) > 1000 {
		c.known = make(map[string]gitLabKnown)
	}
	c.known[key] = known
	return nil
}

func (k gitLabKnown) into(into any) error {
	if json.Unmarshal(k.body, into) != nil {
		return errors.New("GitLab returned an invalid or oversized response")
	}
	return nil
}

func (c *gitLabClient) knownKey(gate glabGate, endpoint string) string {
	return gate.glabHost() + "\n" + c.gitLabBase(gate) + "\n" + endpoint
}

// forgetProject has gate's project read again: a request about it failed.
func (c *gitLabClient) forgetProject(gate glabGate) {
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.known, c.knownKey(gate, gitLabProject(gate)))
}

func gitLabResponseError(status int, headers http.Header) *gitLabAPIError {
	err := &gitLabAPIError{StatusCode: status, Other: headers.Get("X-Gitlab-Meta") == ""}
	if seconds, parseErr := strconv.Atoi(headers.Get("Retry-After")); parseErr == nil && seconds > 0 {
		err.RetryAfter = time.Duration(min(seconds, 3600)) * time.Second
	} else if at, parseErr := http.ParseTime(headers.Get("Retry-After")); parseErr == nil {
		err.RetryAfter = min(max(time.Until(at), 0), time.Hour)
	}
	return err
}

func gitLabValidGate(gate glabGate) bool {
	u, err := url.Parse("https://" + gate.Host)
	return err == nil && u.Hostname() != "" && u.User == nil && u.Path == "" && u.RawQuery == "" && u.Fragment == "" &&
		strings.Contains(gate.Path, "/") && !strings.ContainsAny(gate.Path, "\x00\r\n?#\\")
}

func gitLabValidSHA(sha string) bool {
	if len(sha) != 40 && len(sha) != 64 {
		return false
	}
	_, err := hex.DecodeString(sha)
	return err == nil
}

// gitLabSafeURL keeps an address GitLab returned when it is on the
// project's web host (gate.Web's scheme and host), where its API is, or https
// on the remote's.
func gitLabSafeURL(gate glabGate, raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.User != nil {
		return ""
	}
	web, webErr := url.Parse(gate.Web)
	onWeb := gate.Web != "" && webErr == nil && u.Scheme == web.Scheme && strings.EqualFold(u.Host, web.Host)
	if base, err := url.Parse(gate.base); err == nil && gate.base != "" {
		onWeb = onWeb || u.Scheme == base.Scheme && strings.EqualFold(u.Host, base.Host)
	}
	if !onWeb && (u.Scheme != "https" || !strings.EqualFold(u.Host, gate.Host)) {
		return ""
	}
	return u.String()
}

// readGitLabJobTrace keeps the last gitLabTraceLimit bytes of a job log.
func readGitLabJobTrace(caller context.Context, gate glabGate, projectID, jobID int64) (GitLabJobTrace, error) {
	if !gitLabValidGate(gate) || projectID <= 0 || jobID <= 0 {
		return GitLabJobTrace{}, errors.New("GitLab requires a valid project and job")
	}
	ctx, cancel := context.WithTimeout(caller, glabTimeout)
	defer cancel()
	resp, err := gate.client().get(ctx, gate, fmt.Sprintf("api/v4/projects/%d/jobs/%d/trace", projectID, jobID))
	if err != nil {
		return GitLabJobTrace{}, gitLabSlow(caller, ctx, err)
	}
	defer func() { _ = resp.Body.Close() }()
	tail := tailBuffer{limit: gitLabTraceLimit}
	n, err := io.Copy(&tail, resp.Body)
	if err != nil {
		if caller.Err() != nil {
			return GitLabJobTrace{}, caller.Err()
		}
		return GitLabJobTrace{}, gitLabSlow(caller, ctx, errors.New("GitLab job log could not be read"))
	}
	return GitLabJobTrace{Text: redactTraceCredentials(displaytext.SanitizeText(tail.String())), Truncated: n > gitLabTraceLimit}, nil
}

// traceCredentialPatterns remove credentials a job script printed. GitLab
// masks only masked variables, and every trace reader shows the text or
// sends it to the Utility model. A match keeps groups 1 and 2 and replaces
// the text between them. A key after "/" is URL userinfo, handled last.
var traceCredentialPatterns = []*regexp.Regexp{
	privateKeyPattern,
	authorizationPattern,
	bearerPattern,
	regexp.MustCompile(`(?im)((?:^|[^A-Za-z0-9_./-])[A-Za-z0-9_.-]*(?:token|secret|password|passwd|api[_-]?key|private[_-]?key|access[_-]?key|credential)[A-Za-z0-9_.-]*["']?[ \t]*[:=][ \t]*)(?:"[^"\n]*"|'[^'\n]*'|\S+)`),
	gitLabTokenPattern,
	regexp.MustCompile(`()\bGR1348941[0-9A-Za-z_-]{8,}`),
	urlPasswordPattern,
}

// The credentials that look like nothing else, in a log or in code.
var (
	// An "=" cannot start the value: "authorization := read()" is code.
	authorizationPattern = regexp.MustCompile(`(?i)(\b(?:proxy-)?authorization[ \t]*[:=][ \t]*)(?:(?:bearer|basic|token)[ \t]+)?[^\s=]\S*`)
	bearerPattern        = regexp.MustCompile(`(?i)(\b(?:bearer|basic)[ \t]+)[A-Za-z0-9._~+/-]{8,}=*`)

	privateKeyPattern  = regexp.MustCompile(`(-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)(?s:.*?)(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|\z)`)
	gitLabTokenPattern = regexp.MustCompile(`()\b(?:glpat|glptt|gldt|glrt|glrtr|glcbt|gljsrt|glimt|glagent|gloas|glsoat|glffct|glft|glwt|glhcat)-[0-9A-Za-z_.-]{8,}`)
	urlPasswordPattern = regexp.MustCompile(`(\b[a-z][a-z0-9+.-]*://[^/\s:@]+:)[^/\s@]+(@)`)
)

func redactTraceCredentials(text string) string {
	return redactCredentials(text, traceCredentialPatterns)
}

func redactCredentials(text string, patterns []*regexp.Regexp) string {
	for _, pattern := range patterns {
		text = pattern.ReplaceAllString(text, "${1}"+redactedValue+"${2}")
	}
	return text
}
