package codehost

import (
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
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

// A branch whose latest pipeline failed: uam shows the failed status and
// which job, in which stage, failed and why; the job that passed stays passed.
func TestGlabFailedPipeline(t *testing.T) {
	t.Parallel()
	branch := "feat/failing"
	pipeline := codehosttest.Failed(codehosttest.SHA, branch)
	responses := codehosttest.Answers(branch)
	responses["projects/42/pipelines/91/jobs?include_retried=false&per_page=100&page=1"] = codehosttest.Answer{Body: codehosttest.JSON([]any{
		map[string]any{"id": 1, "name": "compile", "stage": "build", "status": "success", "pipeline": pipeline},
		map[string]any{"id": 2, "name": "unit", "stage": "test", "status": "failed", "failure_reason": "script_failure", "pipeline": pipeline},
	})}
	got, err := gitLabClientFake(t, responses).Pipeline(t.Context(), codehosttest.SHA, branch)
	if err != nil {
		t.Fatal(err)
	}
	if got.Pipeline == nil || got.Pipeline.ID != 91 || got.Pipeline.Status != "failed" {
		t.Fatalf("pipeline = %+v", got.Pipeline)
	}
	var failed []Job
	for _, job := range got.Jobs {
		if job.Status == "failed" {
			failed = append(failed, job)
		}
	}
	if len(got.Jobs) != 2 || len(failed) != 1 || failed[0].Name != "unit" || failed[0].Stage != "test" || failed[0].FailureReason != "script_failure" {
		t.Fatalf("jobs = %+v", got.Jobs)
	}
}

func TestGitLabClientExactCommitAndBranch(t *testing.T) {
	t.Parallel()
	branch := "feat/a&other=value"
	responses := codehosttest.Answers(branch)
	responses["projects/42/repository/commits/"+codehosttest.SHA+"/merge_requests?per_page=100&page=1"] = codehosttest.Answer{Body: codehosttest.JSON([]any{
		map[string]any{"iid": 7, "source_branch": branch, "source_project_id": 42, "title": "\x1b[31mDraft: feature\x1b[0m", "draft": true, "state": "opened", "web_url": "https://gitlab.example.com/group/sub/repo/-/merge_requests/7"},
		map[string]any{"iid": 8, "source_branch": "other", "source_project_id": 42},
		map[string]any{"iid": 9, "source_branch": branch, "source_project_id": 43},
	})}
	gate := gitLabClientFake(t, responses)
	got, err := gate.Pipeline(t.Context(), codehosttest.SHA, branch)
	if err != nil {
		t.Fatal(err)
	}
	if got.ProjectID != 42 || got.Pipeline == nil || got.Pipeline.ID != 91 || got.Pipeline.SHA != codehosttest.SHA || got.Pipeline.Ref != branch || got.Pipeline.Duration == nil || *got.Pipeline.Duration != 12.5 {
		t.Fatalf("wrong pipeline: %+v", got)
	}
	if len(got.Jobs) != 1 || len(got.MergeRequests) != 1 || got.MergeRequests[0].IID != 7 || got.MergeRequests[0].Title != "Draft: feature" {
		t.Fatalf("wrong context: %+v", got)
	}
	data := gitLabCalls(gate)
	if !strings.Contains(data, "ref=feat%2Fa%26other%3Dvalue") || !strings.Contains(data, "sha="+codehosttest.SHA) {
		t.Fatalf("missing exact escaped filters: %s", data)
	}
}

func TestGitLabClientRejectsDifferentPipeline(t *testing.T) {
	t.Parallel()
	for _, field := range []string{"sha", "ref", "project", "id"} {
		t.Run(field, func(t *testing.T) {
			t.Parallel()
			responses := codehosttest.Answers("main")
			pipeline := codehosttest.Failed(codehosttest.SHA, "main")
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
			responses["projects/42/pipelines/91"] = codehosttest.Answer{Body: codehosttest.JSON(pipeline)}
			gate := gitLabClientFake(t, responses)
			got, err := gate.Pipeline(t.Context(), codehosttest.SHA, "main")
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
		responses := make(map[string]codehosttest.Answer)
		for endpoint, r := range codehosttest.Answers("work") {
			r.Body = strings.ReplaceAll(r.Body, `"ref":"work"`, `"ref":"`+ref+`"`)
			responses[endpoint] = r
		}
		got, err := gitLabClientFake(t, responses).Pipeline(t.Context(), codehosttest.SHA, "work")
		if (err == nil && got.Pipeline != nil && got.Pipeline.Ref == ref && len(got.Jobs) == 1) != want {
			t.Errorf("%s: snapshot = %+v, %v", ref, got, err)
		}
	}
}

func TestGitLabClientNoPipeline(t *testing.T) {
	t.Parallel()
	responses := codehosttest.Answers("main")
	for endpoint := range responses {
		if strings.Contains(endpoint, "/pipelines?") {
			responses[endpoint] = codehosttest.Answer{Body: "[]"}
		}
	}
	got, err := gitLabClientFake(t, responses).Pipeline(t.Context(), codehosttest.SHA, "main")
	if err != nil || got.ProjectID != 42 || got.Pipeline != nil {
		t.Fatalf("no pipeline: %+v, %v", got, err)
	}
}

func TestGitLabClientPinnedInvestigationPipeline(t *testing.T) {
	t.Parallel()
	responses := codehosttest.Answers("main")
	newer := codehosttest.Failed(codehosttest.SHA, "main")
	newer.ID = 92
	for endpoint := range responses {
		if strings.Contains(endpoint, "/pipelines?") {
			responses[endpoint] = codehosttest.Answer{Body: codehosttest.JSON([]codehosttest.Pipeline{newer})}
		}
	}
	gate := gitLabClientFake(t, responses)
	got, err := gate.PipelineAt(t.Context(), codehosttest.SHA, "main", 42, 91)
	if err != nil || got.Pipeline == nil || got.Pipeline.ID != 91 || len(got.Jobs) != 1 {
		t.Fatalf("investigation did not retain its exact pipeline: %+v, %v", got, err)
	}
	if strings.Contains(gitLabCalls(gate), "/pipelines?") {
		t.Fatal("pinned investigation selected the latest pipeline")
	}
	if _, err := gate.PipelineAt(t.Context(), codehosttest.SHA, "main", 43, 91); err == nil {
		t.Fatal("pinned pipeline accepted a different numeric project behind the origin")
	}
	responses["projects/42/pipelines/91"] = codehosttest.Answer{Body: codehosttest.JSON(newer)}
	if _, err := gitLabClientFake(t, responses).PipelineAt(t.Context(), codehosttest.SHA, "main", 42, 91); err == nil {
		t.Fatal("pinned pipeline accepted a different pipeline in the detail response")
	}
}

func TestGitLabClientMergeRequestsWithoutPipeline(t *testing.T) {
	t.Parallel()
	for _, denied := range []bool{false, true} {
		t.Run(strconv.FormatBool(denied), func(t *testing.T) {
			t.Parallel()
			responses := codehosttest.Answers("main")
			for endpoint := range responses {
				if strings.Contains(endpoint, "/pipelines?") {
					responses[endpoint] = codehosttest.Answer{Body: `[]`}
				}
			}
			mr := codehosttest.Answer{Body: codehosttest.JSON([]any{
				map[string]any{"iid": 7, "source_branch": "main", "source_project_id": 42, "title": "Review without CI", "state": "opened", "web_url": "https://gitlab.example.com/group/sub/repo/-/merge_requests/7"},
			})}
			if denied {
				mr = codehosttest.Answer{Status: http.StatusForbidden, Body: `{}`}
			}
			responses["projects/42/repository/commits/"+codehosttest.SHA+"/merge_requests?per_page=100&page=1"] = mr
			got, err := gitLabClientFake(t, responses).Pipeline(t.Context(), codehosttest.SHA, "main")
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
			responses := codehosttest.Answers("main")
			for page := 1; page <= 3; page++ {
				start := (page-1)*100 + 1
				endpoint := fmt.Sprintf("projects/42/pipelines/91/jobs?include_retried=false&per_page=100&page=%d", page)
				responses[endpoint] = codehosttest.Answer{Body: codehosttest.Jobs("main", start, min(max(count-start+1, 0), 100))}
			}
			gate := gitLabClientFake(t, responses)
			got, err := gate.Pipeline(t.Context(), codehosttest.SHA, "main")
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
			gate := gitLabClientFake(t, map[string]codehosttest.Answer{
				"projects/group%2Fsub%2Frepo": {Status: code, Body: `{"message":"credential-secret-never-display"}`, RetryAfter: "30"},
			})
			_, err := gate.Pipeline(t.Context(), codehosttest.SHA, "main")
			var apiErr *Error
			if !errors.As(err, &apiErr) || apiErr.StatusCode != code || apiErr.RetryAfter != 30*time.Second || strings.Contains(err.Error(), "secret") {
				t.Fatalf("unsafe or wrong error: %v", err)
			}
		})
	}
	t.Run("oversized", func(t *testing.T) {
		gate := gitLabClientFake(t, map[string]codehosttest.Answer{
			"projects/group%2Fsub%2Frepo": {Body: strings.Repeat("credential-secret-never-display", 40000)},
		})
		_, err := gate.Pipeline(t.Context(), codehosttest.SHA, "main")
		if err == nil || strings.Contains(err.Error(), "secret") {
			t.Fatalf("oversized response error=%v", err)
		}
	})
	t.Run("canceled", func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		_, err := gitLabClientFake(t, codehosttest.Answers("main")).Pipeline(ctx, codehosttest.SHA, "main")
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
		"a sign-in page": {html(http.StatusOK), ErrPage.Error()},
		"a way to another server": {func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "https://login.example.com/", http.StatusFound)
		}, ErrPage.Error()},
		"no server behind the proxy": {html(http.StatusBadGateway), "GitLab could not complete the request (status 502). Try again later."},
		"data that is no JSON":       {func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, "{") }, "GitLab returned an invalid or oversized response"},
		"nothing": {func(http.ResponseWriter, *http.Request) { panic(http.ErrAbortHandler) },
			"GitLab could not be reached. Check its address and the network."},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			srv := httptest.NewServer(tc.answer)
			t.Cleanup(srv.Close)
			gate := Repo{Host: "gitlab.example.com", Path: "group/sub/repo", Dir: t.TempDir(), c: gitLabTestClient(srv)}
			if _, err := gate.Pipeline(t.Context(), codehosttest.SHA, "main"); err == nil || err.Error() != tc.want {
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
		{t.Context(), late, errSlow}, {late, late, other}, {t.Context(), t.Context(), other},
	} {
		if got := slow(tc.caller, tc.limit, other); !errors.Is(got, tc.want) {
			t.Errorf("slow = %v, want %v", got, tc.want)
		}
	}
}

// GitLab has no page of a commit that was not pushed. That is no fault to show.
func TestGitLabClientCommitNotPushed(t *testing.T) {
	t.Parallel()
	responses := codehosttest.Answers("work")
	for endpoint := range responses {
		switch {
		case strings.HasPrefix(endpoint, "projects/42/pipelines?"):
			responses[endpoint] = codehosttest.Answer{Body: "[]"}
		case strings.Contains(endpoint, "/repository/commits/"):
			responses[endpoint] = codehosttest.Answer{Status: http.StatusNotFound, Body: `{"message":"404 Commit Not Found"}`}
		}
	}
	got, err := gitLabClientFake(t, responses).Pipeline(t.Context(), codehosttest.SHA, "work")
	if err != nil || got.Pipeline != nil || len(got.MergeRequests) != 0 {
		t.Fatalf("snapshot = %+v, %v", got, err)
	}
}

// A project with CI/CD off refuses the question for its pipelines. It has none,
// and its requests show.
func TestGitLabClientWithoutCICD(t *testing.T) {
	t.Parallel()
	responses := codehosttest.Answers("work")
	for endpoint, response := range responses {
		switch {
		case endpoint == "projects/group%2Fsub%2Frepo":
			response.Body = strings.Replace(response.Body, "{", `{"builds_access_level":"disabled",`, 1)
			responses[endpoint] = response
		case strings.HasPrefix(endpoint, "projects/42/pipelines?"):
			responses[endpoint] = codehosttest.Answer{Status: http.StatusForbidden, Body: `{"message":"403 Forbidden"}`}
		case strings.Contains(endpoint, "/repository/commits/"):
			responses[endpoint] = codehosttest.Answer{Body: `[{"iid":7,"source_branch":"work","source_project_id":42,"title":"Work","state":"opened","web_url":"https://gitlab.example.com/group/sub/repo/-/merge_requests/7"}]`}
		}
	}
	got, err := gitLabClientFake(t, responses).Pipeline(t.Context(), codehosttest.SHA, "work")
	if err != nil || got.Pipeline != nil || len(got.MergeRequests) != 1 {
		t.Fatalf("snapshot = %+v, %v", got, err)
	}
}

// The project of an origin and the account are the same at each pass: they are
// asked once in a while, and again after the settings changed.
func TestGitLabClientKeepsWhatHardlyChanges(t *testing.T) {
	t.Parallel()
	gate := gitLabClientFake(t, codehosttest.Answers("main"))
	now := time.Now()
	gate.c.now = func() time.Time { return now }
	read := func() int {
		t.Helper()
		before := strings.Count(gitLabCalls(gate), "projects/group%2Fsub%2Frepo\n")
		if _, err := gate.Pipeline(t.Context(), codehosttest.SHA, "main"); err != nil {
			t.Fatal(err)
		}
		return strings.Count(gitLabCalls(gate), "projects/group%2Fsub%2Frepo\n") - before
	}
	if first, second := read(), read(); first != 1 || second != 0 {
		t.Fatalf("the project was asked %d and %d times", first, second)
	}
	now = now.Add(keepClick)
	if again := read(); again != 1 {
		t.Fatalf("the project was asked %d times later", again)
	}
	gate.c.now = func() time.Time { return now.Add(keepOwn - time.Second) }
	before := gitLabCalls(gate)
	if _, err := gate.project(ByItself(t.Context())); err != nil || gitLabCalls(gate) != before {
		t.Fatalf("uam asked for the project again within a day by itself: %v", err)
	}
	gate.c.Forget()
	if again := read(); again != 1 {
		t.Fatalf("the project was asked %d times after a change", again)
	}
	var number int
	if err := gate.Get(t.Context(), "projects/group%2Fsub%2Frepo", &number, Ask{Rarely: true}); err == nil {
		t.Fatal("an object was read as a number")
	}
}

func TestGitLabClientTraceTail(t *testing.T) {
	t.Parallel()
	for _, size := range []int{12, jobLogLimit, outputLimit * 2} {
		t.Run(strconv.Itoa(size), func(t *testing.T) {
			t.Parallel()
			body := "PREFIX" + strings.Repeat("x", size) + "\x1b[31mLAST FAILURE\x1b[0m\n\x00"
			gate := gitLabClientFake(t, map[string]codehosttest.Answer{
				"projects/42/jobs/3/trace": {Body: body},
			})
			got, err := gate.JobLog(t.Context(), 42, 3)
			if err != nil {
				t.Fatal(err)
			}
			start := max(len(body)-jobLogLimit, 0)
			if got.Text != displaytext.SanitizeText(body[start:]) || got.Truncated != (len(body) > jobLogLimit) || len(got.Text) > jobLogLimit {
				t.Fatalf("wrong tail: size=%d truncated=%v suffix=%q", len(got.Text), got.Truncated, got.Text[max(0, len(got.Text)-40):])
			}
		})
	}
}

func TestGitLabClientTraceRedactsCredentials(t *testing.T) {
	t.Parallel()
	gate := gitLabClientFake(t, map[string]codehosttest.Answer{
		"projects/42/jobs/3/trace": {Body: "\x1b[31mexport DEPLOY_TOKEN=hunter2\x1b[0m\n"},
	})
	got, err := gate.JobLog(t.Context(), 42, 3)
	if err != nil || strings.Contains(got.Text, "hunter2") || !strings.Contains(got.Text, "DEPLOY_TOKEN=[redacted]") {
		t.Fatalf("trace not redacted: %q err=%v", got.Text, err)
	}
}

func TestGitLabClientTraceFailuresDoNotExposeOutput(t *testing.T) {
	t.Parallel()
	gate := gitLabClientFake(t, map[string]codehosttest.Answer{
		"projects/42/jobs/3/trace": {Status: 403, Body: "credential-secret-never-display"},
	})
	got, err := gate.JobLog(t.Context(), 42, 3)
	var apiErr *Error
	if !errors.As(err, &apiErr) || apiErr.StatusCode != 403 || got.Text != "" || strings.Contains(err.Error(), "secret") {
		t.Fatalf("failed trace=%+v error=%v", got, err)
	}
}

func TestGitLabClientSafeLinks(t *testing.T) {
	t.Parallel()
	remote := Repo{Host: "gitlab.example.com"}
	for _, raw := range []string{"javascript:alert(1)", "http://gitlab.example.com/path", "https://other.example/path", "https://user:secret@gitlab.example.com/path", "//gitlab.example.com/path", "https://gitlab.example.com:444/path"} {
		if got := remote.SafeURL(raw); got != "" {
			t.Fatalf("unsafe link accepted: %q", got)
		}
	}
	valid := "https://gitlab.example.com/group/repo/-/pipelines/91"
	if got := remote.SafeURL(valid); got != valid {
		t.Fatalf("valid link discarded: %q", got)
	}
	// So does the address of its API, when an SSH remote has no web port.
	port := Repo{Host: "gitlab.example.com", base: "https://gitlab.example.com:8443/gitlab"}
	for raw, want := range map[string]bool{
		"https://gitlab.example.com:8443/gitlab/group/repo/-/issues/3": true,
		"https://gitlab.example.com:9443/group/repo":                   false,
		"http://gitlab.example.com:8443/group/repo":                    false,
	} {
		if got := port.SafeURL(raw); (got != "") != want {
			t.Errorf("SafeURL(%q) = %q, want kept %v", raw, got, want)
		}
	}
	// The project's web address names the host links are on.
	web := Repo{Host: "ssh.example.com", Web: "http://web.example.com:8080/gitlab/group/repo"}
	for raw, want := range map[string]bool{
		"http://web.example.com:8080/gitlab/group/repo/-/pipelines/91": true,
		"https://ssh.example.com/group/repo/-/pipelines/91":            true,
		"https://web.example.com:8080/gitlab/group/repo":               false,
		"http://web.example.com/gitlab/group/repo":                     false,
		"http://user@web.example.com:8080/gitlab/group/repo":           false,
	} {
		if got := web.SafeURL(raw); (got != "") != want {
			t.Errorf("SafeURL(%q) = %q, want kept %v", raw, got, want)
		}
	}
}

// What changed in the project since a time is asked for once, on GitLab's clock, and
// has the newest pipeline of each commit.
func TestMovesOfAProject(t *testing.T) {
	t.Parallel()
	answers := codehosttest.Answers("main")
	older, newer, other := codehosttest.Failed(codehosttest.SHA, "main"), codehosttest.Failed(codehosttest.SHA, "main"), codehosttest.Failed(codehosttest.SHA, "other")
	older.ID, other.ID = 90, 95
	answers["projects/42/pipelines?changed"] = codehosttest.Answer{Body: codehosttest.JSON([]codehosttest.Pipeline{other, newer, older})}
	answers["projects/group%2Fsub%2Frepo"] = codehosttest.Answer{Body: `{"id":42,"path_with_namespace":"Group/Sub/Repo","default_branch":"main"}`}
	gate := gitLabClientFake(t, answers)
	since := newClock().Now()
	moves, err := gate.Moves(t.Context(), since)
	if err != nil || !moves.All || !moves.Since.Equal(since) {
		t.Fatalf("moves = %+v, %v", moves, err)
	}
	if p := moves.Newest(gate, codehosttest.SHA, "main"); p == nil || p.ID != 91 || p.WebURL == "" {
		t.Fatalf("newest = %+v", p)
	}
	asker := gate
	asker.Host, asker.base = "ssh.example.com", "https://ssh.example.com"
	if p := moves.Newest(asker, codehosttest.SHA, "main"); p == nil || p.WebURL != "" {
		t.Fatalf("an asker that does not know the web address got its link: %+v", p)
	}
	if p := moves.Newest(gate, strings.Repeat("a", 40), "main"); p != nil {
		t.Fatalf("newest of another commit = %+v", p)
	}
	if want := url.QueryEscape(gate.Since(since).Format(time.RFC3339)); !strings.Contains(gitLabCalls(gate), "updated_after="+want) || gate.Since(since).After(since) {
		t.Fatalf("not asked from %s: %s", want, gitLabCalls(gate))
	}
	if p, err := (Moves{}).NewestAlone(t.Context(), gate, codehosttest.SHA, "main"); err != nil || p == nil || p.ID != 91 {
		t.Fatalf("newest = %+v, %v", p, err)
	}
	// What the moves do not say is asked in the same project, without another read of it.
	gate.Forget()
	before := gitLabCalls(gate)
	if p, err := moves.NewestAlone(t.Context(), gate, codehosttest.SHA, "main"); err != nil || p == nil || p.ID != 91 {
		t.Fatalf("newest alone = %+v, %v", p, err)
	}
	if asked := strings.TrimPrefix(gitLabCalls(gate), before); strings.Count(asked, "\n") != 1 || !strings.Contains(asked, "projects/42/pipelines?") {
		t.Fatalf("asked %q", asked)
	}
	if branch, err := gate.DefaultBranch(t.Context()); err != nil || branch != "main" {
		t.Fatalf("default branch = %q, %v", branch, err)
	}
	// A project with CI/CD off has none, and is not asked.
	answers["projects/group%2Fsub%2Frepo"] = codehosttest.Answer{Body: `{"id":42,"path_with_namespace":"group/sub/repo","builds_access_level":"disabled"}`}
	gate = gitLabClientFake(t, answers)
	if moves, err := gate.Moves(t.Context(), since); err != nil || !moves.All || moves.Newest(gate, codehosttest.SHA, "main") != nil || strings.Contains(gitLabCalls(gate), "pipelines") {
		t.Fatalf("moves without CI/CD = %+v, %v", moves, err)
	}
	if branch, err := gate.DefaultBranch(t.Context()); err == nil {
		t.Fatalf("default branch = %q", branch)
	}
	// Another project behind the origin is an error everywhere.
	answers["projects/group%2Fsub%2Frepo"] = codehosttest.Answer{Body: `{"id":42,"path_with_namespace":"group/other"}`}
	gate = gitLabClientFake(t, answers)
	_, moved := gate.Moves(t.Context(), since)
	_, newest := (Moves{}).NewestAlone(t.Context(), gate, codehosttest.SHA, "main")
	if moved == nil || newest == nil {
		t.Fatalf("another project was read: %v, %v", moved, newest)
	}
}

// A Pipeline has its project from GitLab, and gives none to the page.
func TestPipelineHasItsProject(t *testing.T) {
	t.Parallel()
	var p Pipeline
	noErr(t, json.Unmarshal([]byte(`{"id":9,"status":"running","project_id":42}`), &p))
	out, err := json.Marshal(p)
	if err != nil || p.ID != 9 || p.ProjectID != 42 || strings.Contains(string(out), "42") {
		t.Fatalf("pipeline = %+v, for the page %s, %v", p, out, err)
	}
	if json.Unmarshal([]byte(`{"id":"nine"}`), &p) == nil {
		t.Fatal("a pipeline without a number was read")
	}
	for status, want := range map[string]bool{"running": false, "manual": true, "success": true} {
		if p.Status = status; p.Ended() != want {
			t.Errorf("%s ended = %v", status, p.Ended())
		}
	}
}
