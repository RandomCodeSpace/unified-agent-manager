package web

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
)

const gitLabFixtureSHA = "1234567890abcdef1234567890abcdef12345678"

type gitLabFixtureResponse struct {
	body       string
	status     int
	retryAfter string
}

// gitLabFakeToken is the credential test clients resolve, from GITLAB_TOKEN.
const gitLabFakeToken = "glpat-fixture-token"

// gitLabFakeCallLog records each API path a fake GitLab served, by client.
var gitLabFakeCallLog sync.Map // *gitLabClient -> *gitLabFakeCalls

type gitLabFakeCalls struct {
	mu    sync.Mutex
	calls []string
}

// gitLabTestClient reads srv with a token from GITLAB_TOKEN and no
// credential helpers.
func gitLabTestClient(srv *httptest.Server) *gitLabClient {
	c := newGitLabClient(nil)
	c.http, c.baseURL, c.retryDelay = &http.Client{Transport: srv.Client().Transport, CheckRedirect: gitLabRedirect}, srv.URL, time.Millisecond
	c.getenv = func(name string) string {
		return map[string]string{"GITLAB_TOKEN": gitLabFakeToken, "GITLAB_HOST": "gitlab.example.com"}[name]
	}
	c.lookPath = func(string) (string, error) { return "", errors.New("not installed") }
	c.run = func(context.Context, string, string, []string, string, ...string) (string, error) {
		return "", errors.New("no credential helper")
	}
	return c
}

// gitLabClientFake serves responses, by API v4 endpoint, from a local
// GitLab that requires gitLabFakeToken in either header; anything else is a 404.
func gitLabClientFake(t *testing.T, responses map[string]gitLabFixtureResponse) glabGate {
	t.Helper()
	log := &gitLabFakeCalls{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		endpoint := strings.TrimPrefix(r.URL.RequestURI(), "/api/v4/")
		log.mu.Lock()
		log.calls = append(log.calls, endpoint)
		log.mu.Unlock()
		if r.Method != http.MethodGet || (r.Header.Get("PRIVATE-TOKEN") != gitLabFakeToken && r.Header.Get("Authorization") != "Bearer "+gitLabFakeToken) {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		response, ok := responses[endpoint]
		if path, query, _ := strings.Cut(endpoint, "?"); !ok && (strings.Contains(query, "updated_after=") || strings.Contains(query, "order_by=updated_at")) {
			// What changed since a time: "[]", or what the test says for "?changed".
			response, ok = responses[path+"?changed"], true
			response.body = cmp.Or(response.body, "[]")
		}
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if response.retryAfter != "" {
			w.Header().Set("Retry-After", response.retryAfter)
		}
		w.WriteHeader(cmp.Or(response.status, http.StatusOK))
		_, _ = io.WriteString(w, response.body)
	}))
	t.Cleanup(srv.Close)
	api := gitLabTestClient(srv)
	gitLabFakeCallLog.Store(api, log)
	t.Cleanup(func() { gitLabFakeCallLog.Delete(api) })
	return glabGate{Host: "gitlab.example.com", Path: "group/sub/repo", Dir: t.TempDir(), api: api}
}

// gitLabCalls lists the API endpoints gate's fake GitLab served, one a line.
func gitLabCalls(gate glabGate) string {
	v, ok := gitLabFakeCallLog.Load(gate.api)
	if !ok {
		return ""
	}
	log := v.(*gitLabFakeCalls)
	log.mu.Lock()
	defer log.mu.Unlock()
	if len(log.calls) == 0 {
		return ""
	}
	return strings.Join(log.calls, "\n") + "\n"
}

func gitLabFixturePipeline(sha, ref string) gitLabPipelineResponse {
	duration := 12.5
	return gitLabPipelineResponse{GitLabPipeline: GitLabPipeline{ID: 91, SHA: sha, Ref: ref, Status: "failed", Duration: &duration, WebURL: "https://gitlab.example.com/group/sub/repo/-/pipelines/91"}, ProjectID: 42}
}

func gitLabFixtureJSON(value any) string {
	b, _ := json.Marshal(value)
	return string(b)
}

func gitLabClientResponses(branch string) map[string]gitLabFixtureResponse {
	pipeline := gitLabFixturePipeline(gitLabFixtureSHA, branch)
	query := url.Values{"sha": {gitLabFixtureSHA}, "ref": {branch}, "order_by": {"id"}, "sort": {"desc"}, "per_page": {"1"}, "page": {"1"}}
	return map[string]gitLabFixtureResponse{
		"projects/group%2Fsub%2Frepo":                                                                {body: `{"id":42,"path_with_namespace":"group/sub/repo"}`},
		"projects/42/pipelines?" + query.Encode():                                                    {body: gitLabFixtureJSON([]gitLabPipelineResponse{pipeline})},
		"projects/42/pipelines/91":                                                                   {body: gitLabFixtureJSON(pipeline)},
		"projects/42/pipelines/91/jobs?include_retried=false&per_page=100&page=1":                    {body: gitLabFixtureJobs(branch, 1, 1)},
		"projects/42/repository/commits/" + gitLabFixtureSHA + "/merge_requests?per_page=100&page=1": {body: `[]`},
	}
}

func gitLabFixtureJobs(branch string, start, count int) string {
	jobs := make([]any, 0, count)
	for i := start; i < start+count; i++ {
		jobs = append(jobs, map[string]any{
			"id": i, "name": "test-" + strconv.Itoa(i), "stage": "test", "status": "failed", "allow_failure": false, "failure_reason": "script_failure",
			"web_url":  "https://gitlab.example.com/group/sub/repo/-/jobs/" + strconv.Itoa(i),
			"pipeline": gitLabFixturePipeline(gitLabFixtureSHA, branch),
		})
	}
	return gitLabFixtureJSON(jobs)
}

func TestGitLabClientExactCommitAndBranch(t *testing.T) {
	t.Parallel()
	branch := "feat/a&other=value"
	responses := gitLabClientResponses(branch)
	responses["projects/42/repository/commits/"+gitLabFixtureSHA+"/merge_requests?per_page=100&page=1"] = gitLabFixtureResponse{body: gitLabFixtureJSON([]any{
		map[string]any{"iid": 7, "source_branch": branch, "source_project_id": 42, "title": "\x1b[31mDraft: feature\x1b[0m", "draft": true, "state": "opened", "web_url": "https://gitlab.example.com/group/sub/repo/-/merge_requests/7"},
		map[string]any{"iid": 8, "source_branch": "other", "source_project_id": 42},
		map[string]any{"iid": 9, "source_branch": branch, "source_project_id": 43},
	})}
	gate := gitLabClientFake(t, responses)
	got, err := readGitLabPipeline(t.Context(), gate, gitLabFixtureSHA, branch)
	if err != nil {
		t.Fatal(err)
	}
	if got.ProjectID != 42 || got.Pipeline == nil || got.Pipeline.ID != 91 || got.Pipeline.SHA != gitLabFixtureSHA || got.Pipeline.Ref != branch || got.Pipeline.Duration == nil || *got.Pipeline.Duration != 12.5 {
		t.Fatalf("wrong pipeline: %+v", got)
	}
	if len(got.Jobs) != 1 || len(got.MergeRequests) != 1 || got.MergeRequests[0].IID != 7 || got.MergeRequests[0].Title != "Draft: feature" {
		t.Fatalf("wrong context: %+v", got)
	}
	data := gitLabCalls(gate)
	if !strings.Contains(data, "ref=feat%2Fa%26other%3Dvalue") || !strings.Contains(data, "sha="+gitLabFixtureSHA) {
		t.Fatalf("missing exact escaped filters: %s", data)
	}
}

func TestGitLabClientRejectsDifferentPipeline(t *testing.T) {
	t.Parallel()
	for _, field := range []string{"sha", "ref", "project", "id"} {
		t.Run(field, func(t *testing.T) {
			t.Parallel()
			responses := gitLabClientResponses("main")
			pipeline := gitLabFixturePipeline(gitLabFixtureSHA, "main")
			switch field {
			case "sha":
				pipeline.SHA = strings.Repeat("a", 40)
			case "ref":
				pipeline.Ref = "other"
			case "project":
				pipeline.ProjectID = 43
			case "id":
				pipeline.ID = 92
			}
			responses["projects/42/pipelines/91"] = gitLabFixtureResponse{body: gitLabFixtureJSON(pipeline)}
			gate := gitLabClientFake(t, responses)
			got, err := readGitLabPipeline(t.Context(), gate, gitLabFixtureSHA, "main")
			if err == nil || got.Pipeline != nil {
				t.Fatalf("accepted wrong pipeline: %+v, %v", got, err)
			}
		})
	}
}

// A project can run pipelines for merge requests only. GitLab has them in its
// answer for the source branch, under the name of the request.
func TestGitLabClientPipelineOfARequest(t *testing.T) {
	t.Parallel()
	for ref, want := range map[string]bool{"refs/merge-requests/12/head": true, "refs/merge-requests/12/merge": false, "refs/merge-requests/12/head/x": false} {
		responses := make(map[string]gitLabFixtureResponse)
		for endpoint, r := range gitLabClientResponses("work") {
			r.body = strings.ReplaceAll(r.body, `"ref":"work"`, `"ref":"`+ref+`"`)
			responses[endpoint] = r
		}
		got, err := readGitLabPipeline(t.Context(), gitLabClientFake(t, responses), gitLabFixtureSHA, "work")
		if (err == nil && got.Pipeline != nil && got.Pipeline.Ref == ref && len(got.Jobs) == 1) != want {
			t.Errorf("%s: snapshot = %+v, %v", ref, got, err)
		}
	}
}

func TestGitLabClientNoPipeline(t *testing.T) {
	t.Parallel()
	responses := gitLabClientResponses("main")
	for endpoint := range responses {
		if strings.Contains(endpoint, "/pipelines?") {
			responses[endpoint] = gitLabFixtureResponse{body: "[]"}
		}
	}
	got, err := readGitLabPipeline(t.Context(), gitLabClientFake(t, responses), gitLabFixtureSHA, "main")
	if err != nil || got.ProjectID != 42 || got.Pipeline != nil {
		t.Fatalf("no pipeline: %+v, %v", got, err)
	}
}

func TestGitLabClientPinnedInvestigationPipeline(t *testing.T) {
	t.Parallel()
	responses := gitLabClientResponses("main")
	newer := gitLabFixturePipeline(gitLabFixtureSHA, "main")
	newer.ID = 92
	for endpoint := range responses {
		if strings.Contains(endpoint, "/pipelines?") {
			responses[endpoint] = gitLabFixtureResponse{body: gitLabFixtureJSON([]gitLabPipelineResponse{newer})}
		}
	}
	gate := gitLabClientFake(t, responses)
	got, err := readGitLabPipelineAt(t.Context(), gate, gitLabFixtureSHA, "main", 42, 91)
	if err != nil || got.Pipeline == nil || got.Pipeline.ID != 91 || len(got.Jobs) != 1 {
		t.Fatalf("investigation did not retain its exact pipeline: %+v, %v", got, err)
	}
	if strings.Contains(gitLabCalls(gate), "/pipelines?") {
		t.Fatal("pinned investigation selected the latest pipeline")
	}
	if _, err := readGitLabPipelineAt(t.Context(), gate, gitLabFixtureSHA, "main", 43, 91); err == nil {
		t.Fatal("pinned pipeline accepted a different numeric project behind the origin")
	}
	responses["projects/42/pipelines/91"] = gitLabFixtureResponse{body: gitLabFixtureJSON(newer)}
	if _, err := readGitLabPipelineAt(t.Context(), gitLabClientFake(t, responses), gitLabFixtureSHA, "main", 42, 91); err == nil {
		t.Fatal("pinned pipeline accepted a different pipeline in the detail response")
	}
}

func TestGitLabClientMergeRequestsWithoutPipeline(t *testing.T) {
	t.Parallel()
	for _, denied := range []bool{false, true} {
		t.Run(strconv.FormatBool(denied), func(t *testing.T) {
			t.Parallel()
			responses := gitLabClientResponses("main")
			for endpoint := range responses {
				if strings.Contains(endpoint, "/pipelines?") {
					responses[endpoint] = gitLabFixtureResponse{body: `[]`}
				}
			}
			mr := gitLabFixtureResponse{body: gitLabFixtureJSON([]any{
				map[string]any{"iid": 7, "source_branch": "main", "source_project_id": 42, "title": "Review without CI", "state": "opened", "web_url": "https://gitlab.example.com/group/sub/repo/-/merge_requests/7"},
			})}
			if denied {
				mr = gitLabFixtureResponse{status: http.StatusForbidden, body: `{}`}
			}
			responses["projects/42/repository/commits/"+gitLabFixtureSHA+"/merge_requests?per_page=100&page=1"] = mr
			got, err := readGitLabPipeline(t.Context(), gitLabClientFake(t, responses), gitLabFixtureSHA, "main")
			if denied {
				if err == nil {
					t.Fatal("failed merge request read was presented as an empty result")
				}
				return
			}
			if err != nil || got.Pipeline != nil || len(got.MergeRequests) != 1 || got.MergeRequests[0].IID != 7 {
				t.Fatalf("merge request was lost because the commit has no pipeline: %+v, %v", got, err)
			}
		})
	}
}

func TestGitLabClientJobPagination(t *testing.T) {
	t.Parallel()
	for _, count := range []int{101, 200, 201} {
		t.Run(strconv.Itoa(count), func(t *testing.T) {
			t.Parallel()
			responses := gitLabClientResponses("main")
			for page := 1; page <= 3; page++ {
				start := (page-1)*100 + 1
				endpoint := fmt.Sprintf("projects/42/pipelines/91/jobs?include_retried=false&per_page=100&page=%d", page)
				responses[endpoint] = gitLabFixtureResponse{body: gitLabFixtureJobs("main", start, min(max(count-start+1, 0), 100))}
			}
			gate := gitLabClientFake(t, responses)
			got, err := readGitLabPipeline(t.Context(), gate, gitLabFixtureSHA, "main")
			if count > 200 {
				if err == nil || !strings.Contains(err.Error(), "more than 200 jobs") {
					t.Fatalf("overflow accepted: %v", err)
				}
			} else if err != nil || len(got.Jobs) != count {
				t.Fatalf("jobs=%d wanted=%d error=%v", len(got.Jobs), count, err)
			}
			if strings.Contains(gitLabCalls(gate), "page=4") {
				t.Fatal("pagination exceeded its bound")
			}
		})
	}
}

func TestGitLabClientSafeErrors(t *testing.T) {
	t.Parallel()
	for _, code := range []int{401, 403, 404, 429, 500} {
		t.Run(strconv.Itoa(code), func(t *testing.T) {
			t.Parallel()
			gate := gitLabClientFake(t, map[string]gitLabFixtureResponse{
				"projects/group%2Fsub%2Frepo": {status: code, body: `{"message":"credential-secret-never-display"}`, retryAfter: "30"},
			})
			_, err := readGitLabPipeline(t.Context(), gate, gitLabFixtureSHA, "main")
			var apiErr *gitLabAPIError
			if !errors.As(err, &apiErr) || apiErr.StatusCode != code || apiErr.RetryAfter != 30*time.Second || strings.Contains(err.Error(), "secret") {
				t.Fatalf("unsafe or wrong error: %v", err)
			}
		})
	}
	t.Run("oversized", func(t *testing.T) {
		gate := gitLabClientFake(t, map[string]gitLabFixtureResponse{
			"projects/group%2Fsub%2Frepo": {body: strings.Repeat("credential-secret-never-display", 40000)},
		})
		_, err := readGitLabPipeline(t.Context(), gate, gitLabFixtureSHA, "main")
		if err == nil || strings.Contains(err.Error(), "secret") {
			t.Fatalf("oversized response error=%v", err)
		}
	})
	t.Run("canceled", func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		_, err := readGitLabPipeline(ctx, gitLabClientFake(t, gitLabClientResponses("main")), gitLabFixtureSHA, "main")
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("cancellation lost: %v", err)
		}
	})
}

// What a company's server, or what is in front of it, can answer in place of
// data, and what the page says of it.
func TestGitLabClientSaysWhatAnswered(t *testing.T) {
	t.Parallel()
	const page = "<!DOCTYPE html>\n<html><head><title>Sign in</title></head><body><form action=\"/users/sign_in\"></form></body></html>"
	html := func(status int) http.HandlerFunc {
		return func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.WriteHeader(status)
			_, _ = io.WriteString(w, page)
		}
	}
	for name, tc := range map[string]struct {
		answer http.HandlerFunc
		want   string
	}{
		"a sign-in page": {html(http.StatusOK), errGitLabPage.Error()},
		"a way to another server": {func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "https://login.example.com/", http.StatusFound)
		}, errGitLabPage.Error()},
		"no server behind the proxy": {html(http.StatusBadGateway), "GitLab could not complete the request (status 502). Try again later."},
		"data that is no JSON":       {func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "{") }, "GitLab returned an invalid or oversized response"},
		"nothing": {func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) },
			"GitLab could not be reached. Check its address and the network."},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			srv := httptest.NewServer(tc.answer)
			t.Cleanup(srv.Close)
			gate := glabGate{Host: "gitlab.example.com", Path: "group/sub/repo", Dir: t.TempDir(), api: gitLabTestClient(srv)}
			if _, err := readGitLabPipeline(t.Context(), gate, gitLabFixtureSHA, "main"); err == nil || err.Error() != tc.want {
				t.Fatalf("error = %v, want %s", err, tc.want)
			}
		})
	}
	// Its own limit, and not the caller's, says that GitLab is slow.
	late, cancel := context.WithTimeout(t.Context(), 0)
	defer cancel()
	other := errors.New("other")
	for _, tc := range []struct {
		caller, limit context.Context
		want          error
	}{
		{t.Context(), late, errGitLabSlow}, {late, late, other}, {t.Context(), t.Context(), other},
	} {
		if got := gitLabSlow(tc.caller, tc.limit, other); !errors.Is(got, tc.want) {
			t.Errorf("gitLabSlow = %v, want %v", got, tc.want)
		}
	}
}

// GitLab has no page of a commit that was not pushed. That is no fault to show.
func TestGitLabClientCommitNotPushed(t *testing.T) {
	t.Parallel()
	responses := gitLabClientResponses("work")
	for endpoint := range responses {
		switch {
		case strings.HasPrefix(endpoint, "projects/42/pipelines?"):
			responses[endpoint] = gitLabFixtureResponse{body: "[]"}
		case strings.Contains(endpoint, "/repository/commits/"):
			responses[endpoint] = gitLabFixtureResponse{status: http.StatusNotFound, body: `{"message":"404 Commit Not Found"}`}
		}
	}
	got, err := readGitLabPipeline(t.Context(), gitLabClientFake(t, responses), gitLabFixtureSHA, "work")
	if err != nil || got.Pipeline != nil || len(got.MergeRequests) != 0 {
		t.Fatalf("snapshot = %+v, %v", got, err)
	}
}

// A project with CI/CD off refuses the question for its pipelines. It has none,
// and its requests show.
func TestGitLabClientWithoutCICD(t *testing.T) {
	t.Parallel()
	responses := gitLabClientResponses("work")
	for endpoint, response := range responses {
		switch {
		case endpoint == "projects/group%2Fsub%2Frepo":
			response.body = strings.Replace(response.body, "{", `{"builds_access_level":"disabled",`, 1)
			responses[endpoint] = response
		case strings.HasPrefix(endpoint, "projects/42/pipelines?"):
			responses[endpoint] = gitLabFixtureResponse{status: http.StatusForbidden, body: `{"message":"403 Forbidden"}`}
		case strings.Contains(endpoint, "/repository/commits/"):
			responses[endpoint] = gitLabFixtureResponse{body: `[{"iid":7,"source_branch":"work","source_project_id":42,"title":"Work","state":"opened","web_url":"https://gitlab.example.com/group/sub/repo/-/merge_requests/7"}]`}
		}
	}
	got, err := readGitLabPipeline(t.Context(), gitLabClientFake(t, responses), gitLabFixtureSHA, "work")
	if err != nil || got.Pipeline != nil || len(got.MergeRequests) != 1 {
		t.Fatalf("snapshot = %+v, %v", got, err)
	}
}

// The project of an origin and the account are the same at each pass: they are
// asked once in a while, and again after the settings changed.
func TestGitLabClientKeepsWhatHardlyChanges(t *testing.T) {
	t.Parallel()
	gate := gitLabClientFake(t, gitLabClientResponses("main"))
	now := time.Now()
	gate.api.now = func() time.Time { return now }
	read := func() int {
		t.Helper()
		before := strings.Count(gitLabCalls(gate), "projects/group%2Fsub%2Frepo\n")
		if _, err := readGitLabPipeline(t.Context(), gate, gitLabFixtureSHA, "main"); err != nil {
			t.Fatal(err)
		}
		return strings.Count(gitLabCalls(gate), "projects/group%2Fsub%2Frepo\n") - before
	}
	if first, second := read(), read(); first != 1 || second != 0 {
		t.Fatalf("the project was asked %d and %d times", first, second)
	}
	now = now.Add(gitLabKnownNow)
	if again := read(); again != 1 {
		t.Fatalf("the project was asked %d times later", again)
	}
	gate.api.now = func() time.Time { return now.Add(gitLabKnownFor - time.Second) }
	before := gitLabCalls(gate)
	if _, err := readGitLabOrigin(byItself(t.Context()), gate); err != nil || gitLabCalls(gate) != before {
		t.Fatalf("uam asked for the project again within a day by itself: %v", err)
	}
	gate.api.forget()
	if again := read(); again != 1 {
		t.Fatalf("the project was asked %d times after a change", again)
	}
	var number int
	if err := gitLabGetKnown(t.Context(), gate, "projects/group%2Fsub%2Frepo", &number); err == nil {
		t.Fatal("an object was read as a number")
	}
}

func TestGitLabClientTraceTail(t *testing.T) {
	t.Parallel()
	for _, size := range []int{12, gitLabTraceLimit, glabOutputLimit * 2} {
		t.Run(strconv.Itoa(size), func(t *testing.T) {
			t.Parallel()
			body := "PREFIX" + strings.Repeat("x", size) + "\x1b[31mLAST FAILURE\x1b[0m\n\x00"
			gate := gitLabClientFake(t, map[string]gitLabFixtureResponse{
				"projects/42/jobs/3/trace": {body: body},
			})
			got, err := readGitLabJobTrace(t.Context(), gate, 42, 3)
			if err != nil {
				t.Fatal(err)
			}
			start := max(len(body)-gitLabTraceLimit, 0)
			if got.Text != displaytext.SanitizeText(body[start:]) || got.Truncated != (len(body) > gitLabTraceLimit) || len(got.Text) > gitLabTraceLimit {
				t.Fatalf("wrong tail: size=%d truncated=%v suffix=%q", len(got.Text), got.Truncated, got.Text[max(0, len(got.Text)-40):])
			}
		})
	}
}

func TestGitLabClientTraceRedactsCredentials(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ in, want string }{
		{"export GITLAB_TOKEN=abc123def", "export GITLAB_TOKEN=[redacted]"},
		{"DB_PASSWORD: 'two words'", "DB_PASSWORD: [redacted]"},
		{`{"client_secret": "s3cr3t value"}`, `{"client_secret": [redacted]}`},
		{"--api-key=xyz --verbose", "--api-key=[redacted] --verbose"},
		{"AWS_SECRET_ACCESS_KEY=AbCd/123", "AWS_SECRET_ACCESS_KEY=[redacted]"},
		{"PRIVATE-TOKEN: abcdefgh12345", "PRIVATE-TOKEN: [redacted]"},
		{"CI_JOB_TOKEN=zxcvbnmasdfghjkl", "CI_JOB_TOKEN=[redacted]"},
		{"Authorization: Bearer eyJhbGciOi.payload.sig", "Authorization: [redacted]"},
		{"curl -H 'authorization: Basic dXNlcjpwYXNz'", "curl -H 'authorization: [redacted]"},
		{"using Bearer abcdefgh123456 now", "using Bearer [redacted] now"},
		{"cloning with glpat-AbCdEf1234567890xyz done", "cloning with [redacted] done"},
		{"tokens glptt-0123456789abcdef gldt-0123456789abcdef glrt-0123456789abcdef glcbt-64_0123456789abcdef", "tokens [redacted] [redacted] [redacted] [redacted]"},
		{"tokens gljsrt-0123456789abcdef glhcat-0123456789abcdef", "tokens [redacted] [redacted]"},
		{"register GR1348941AbCdEf123456", "register [redacted]"},
		{"git clone https://gitlab-ci-token:abc123@gitlab.example.com/g/p.git", "git clone https://gitlab-ci-token:[redacted]@gitlab.example.com/g/p.git"},
		{"a\n-----BEGIN RSA PRIVATE KEY-----\nMIIE\nxyz\n-----END RSA PRIVATE KEY-----\nb", "a\n-----BEGIN RSA PRIVATE KEY-----[redacted]\nb"},
		{"-----BEGIN OPENSSH PRIVATE KEY-----\nb3Bl", "-----BEGIN OPENSSH PRIVATE KEY-----[redacted]"},
		{"password:\nnext line kept", "password:\nnext line kept"},
		{"$ go test ./...\nok  example.com/pkg  0.2s\nFAIL: expected 2 got 3", "$ go test ./...\nok  example.com/pkg  0.2s\nFAIL: expected 2 got 3"},
	} {
		if got := redactTraceCredentials(tc.in); got != tc.want {
			t.Errorf("redactTraceCredentials(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
	gate := gitLabClientFake(t, map[string]gitLabFixtureResponse{
		"projects/42/jobs/3/trace": {body: "\x1b[31mexport DEPLOY_TOKEN=hunter2\x1b[0m\n"},
	})
	got, err := readGitLabJobTrace(t.Context(), gate, 42, 3)
	if err != nil || strings.Contains(got.Text, "hunter2") || !strings.Contains(got.Text, "DEPLOY_TOKEN=[redacted]") {
		t.Fatalf("trace not redacted: %q err=%v", got.Text, err)
	}
}

func TestGitLabClientTraceFailuresDoNotExposeOutput(t *testing.T) {
	t.Parallel()
	gate := gitLabClientFake(t, map[string]gitLabFixtureResponse{
		"projects/42/jobs/3/trace": {status: 403, body: "credential-secret-never-display"},
	})
	got, err := readGitLabJobTrace(t.Context(), gate, 42, 3)
	var apiErr *gitLabAPIError
	if !errors.As(err, &apiErr) || apiErr.StatusCode != 403 || got.Text != "" || strings.Contains(err.Error(), "secret") {
		t.Fatalf("failed trace=%+v error=%v", got, err)
	}
}

func TestGitLabClientSafeLinks(t *testing.T) {
	t.Parallel()
	remote := glabGate{Host: "gitlab.example.com"}
	for _, raw := range []string{"javascript:alert(1)", "http://gitlab.example.com/path", "https://other.example/path", "https://user:secret@gitlab.example.com/path", "//gitlab.example.com/path", "https://gitlab.example.com:444/path"} {
		if got := gitLabSafeURL(remote, raw); got != "" {
			t.Fatalf("unsafe link accepted: %q", got)
		}
	}
	valid := "https://gitlab.example.com/group/repo/-/pipelines/91"
	if got := gitLabSafeURL(remote, valid); got != valid {
		t.Fatalf("valid link discarded: %q", got)
	}
	// So does the address of its API, when an SSH remote has no web port.
	port := glabGate{Host: "gitlab.example.com", base: "https://gitlab.example.com:8443/gitlab"}
	for raw, want := range map[string]bool{
		"https://gitlab.example.com:8443/gitlab/group/repo/-/issues/3": true,
		"https://gitlab.example.com:9443/group/repo":                   false,
		"http://gitlab.example.com:8443/group/repo":                    false,
	} {
		if got := gitLabSafeURL(port, raw); (got != "") != want {
			t.Errorf("gitLabSafeURL(%q) = %q, want kept %v", raw, got, want)
		}
	}
	// The project's web address names the host links are on.
	web := glabGate{Host: "ssh.example.com", Web: "http://web.example.com:8080/gitlab/group/repo"}
	for raw, want := range map[string]bool{
		"http://web.example.com:8080/gitlab/group/repo/-/pipelines/91": true,
		"https://ssh.example.com/group/repo/-/pipelines/91":            true,
		"https://web.example.com:8080/gitlab/group/repo":               false,
		"http://web.example.com/gitlab/group/repo":                     false,
		"http://user@web.example.com:8080/gitlab/group/repo":           false,
	} {
		if got := gitLabSafeURL(web, raw); (got != "") != want {
			t.Errorf("gitLabSafeURL(%q) = %q, want kept %v", raw, got, want)
		}
	}
}
