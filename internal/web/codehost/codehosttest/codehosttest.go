// Package codehosttest is a GitLab for tests: a local server with one project, what
// it answers, and a clock that only the test moves.
package codehosttest

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

const (
	// Host has the project Path, with the ID 42, whose pipeline 91 is of the commit SHA.
	Host = "gitlab.example.com"
	Path = "group/sub/repo"
	SHA  = "1234567890abcdef1234567890abcdef12345678"
	// Token is the only one that GitLab accepts.
	Token = "glpat-fixture-token"

	// PageSize is the longest page that GitLab gives.
	PageSize = 100
)

// Answer is what GitLab says to a question: with the status 200 for none.
type Answer struct {
	Body       string
	Status     int
	RetryAfter string
}

// GitLab gives answers by the address below its API. Another question is a 404.
type GitLab struct {
	*httptest.Server
	mu    sync.Mutex
	calls []string
}

// New is a GitLab with answers. It wants Token in either header.
func New(t testing.TB, answers map[string]Answer) *GitLab {
	t.Helper()
	g := &GitLab{}
	g.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		endpoint := strings.TrimPrefix(r.URL.RequestURI(), "/api/v4/")
		g.mu.Lock()
		g.calls = append(g.calls, endpoint)
		g.mu.Unlock()
		if r.Method != http.MethodGet || (r.Header.Get("PRIVATE-TOKEN") != Token && r.Header.Get("Authorization") != "Bearer "+Token) {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		answer, ok := answers[endpoint]
		if path, query, _ := strings.Cut(endpoint, "?"); !ok && (strings.Contains(query, "updated_after=") || strings.Contains(query, "order_by=updated_at")) {
			// What changed since a time: "[]", or what the test says for "?changed".
			answer, ok = answers[path+"?changed"], true
			answer.Body = cmp.Or(answer.Body, "[]")
		}
		if !ok {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if answer.RetryAfter != "" {
			w.Header().Set("Retry-After", answer.RetryAfter)
		}
		w.WriteHeader(cmp.Or(answer.Status, http.StatusOK))
		_, _ = io.WriteString(w, answer.Body)
	}))
	t.Cleanup(g.Close)
	return g
}

// Calls are the questions so far, one a line.
func (g *GitLab) Calls() string {
	g.mu.Lock()
	defer g.mu.Unlock()
	if len(g.calls) == 0 {
		return ""
	}
	return strings.Join(g.calls, "\n") + "\n"
}

// RoundTrip is a function that answers the requests of a client.
type RoundTrip func(*http.Request) (*http.Response, error)

// RoundTrip is f(r).
func (f RoundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// To has each request go to srv, which sees the host that was asked.
func To(srv *httptest.Server) http.RoundTripper {
	at, _ := url.Parse(srv.URL)
	return RoundTrip(func(r *http.Request) (*http.Response, error) {
		r = r.Clone(r.Context())
		r.URL.Scheme, r.URL.Host = at.Scheme, at.Host
		return srv.Client().Transport.RoundTrip(r)
	})
}

// Pipeline is a pipeline as GitLab gives it.
type Pipeline struct {
	ID        int64    `json:"id"`
	ProjectID int64    `json:"project_id"`
	Status    string   `json:"status"`
	SHA       string   `json:"sha"`
	Ref       string   `json:"ref"`
	WebURL    string   `json:"web_url"`
	Duration  *float64 `json:"duration,omitempty"`
	CreatedAt string   `json:"created_at"`
	UpdatedAt string   `json:"updated_at"`
}

// MergeRequest is a merge request as GitLab gives it, in a list or by its number.
type MergeRequest struct {
	IID          int64     `json:"iid"`
	WebURL       string    `json:"web_url"`
	State        string    `json:"state"`
	SHA          string    `json:"sha"`
	Source       int64     `json:"source_project_id"`
	Target       int64     `json:"target_project_id"`
	SourceBranch string    `json:"source_branch"`
	TargetBranch string    `json:"target_branch"`
	Status       string    `json:"detailed_merge_status"`
	UpdatedAt    time.Time `json:"updated_at"`
	Notes        int       `json:"user_notes_count"`
	Pipeline     *Pipeline `json:"head_pipeline"`
}

// Failed is the pipeline 91, which failed, for the commit sha on the branch ref.
func Failed(sha, ref string) Pipeline {
	duration := 12.5
	return Pipeline{ID: 91, ProjectID: 42, SHA: sha, Ref: ref, Status: "failed", Duration: &duration, WebURL: "https://" + Host + "/" + Path + "/-/pipelines/91"}
}

// JSON is value as JSON.
func JSON(value any) string {
	b, _ := json.Marshal(value)
	return string(b)
}

// Answers are those of the project, whose newest pipeline of SHA on branch is
// Failed with one job. The commit is in no merge request.
func Answers(branch string) map[string]Answer {
	pipeline := Failed(SHA, branch)
	query := url.Values{"sha": {SHA}, "ref": {branch}, "order_by": {"id"}, "sort": {"desc"}, "per_page": {"1"}, "page": {"1"}}
	return map[string]Answer{
		"projects/group%2Fsub%2Frepo":                                                   {Body: `{"id":42,"path_with_namespace":"group/sub/repo"}`},
		"projects/42/pipelines?" + query.Encode():                                       {Body: JSON([]Pipeline{pipeline})},
		"projects/42/pipelines/91":                                                      {Body: JSON(pipeline)},
		"projects/42/pipelines/91/jobs?include_retried=false&per_page=100&page=1":       {Body: Jobs(branch, 1, 1)},
		"projects/42/repository/commits/" + SHA + "/merge_requests?per_page=100&page=1": {Body: `[]`},
	}
}

// Jobs are count failed jobs of Failed, the first with the ID start.
func Jobs(branch string, start, count int) string {
	jobs := make([]any, 0, count)
	for i := start; i < start+count; i++ {
		jobs = append(jobs, map[string]any{
			"id": i, "name": "test-" + strconv.Itoa(i), "stage": "test", "status": "failed", "allow_failure": false, "failure_reason": "script_failure",
			"web_url":  "https://" + Host + "/" + Path + "/-/jobs/" + strconv.Itoa(i),
			"pipeline": Failed(SHA, branch),
		})
	}
	return JSON(jobs)
}

// Issue is the issue iid of project, whose ID is id, with more in change. The account of
// the ID 7 has it.
func Issue(project string, id, iid int64, title string, change map[string]any) string {
	row := map[string]any{
		"iid": iid, "project_id": id, "title": title, "state": "opened", "labels": []string{"story", "sprint 52"},
		"updated_at": "2026-12-20T10:00:00.000Z", "description": "The words of " + title,
		"references": map[string]any{"full": project + "#" + strconv.FormatInt(iid, 10)}, "assignees": []any{map[string]any{"id": 7}},
	}
	maps.Copy(row, change)
	return JSON(row)
}

// Clock is a clock that only the test moves.
type Clock struct {
	mu sync.Mutex
	at time.Time
}

// NewClock is a Clock at at.
func NewClock(at time.Time) *Clock { return &Clock{at: at} }

// Now is the time on it.
func (c *Clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.at
}

// Later moves it by d.
func (c *Clock) Later(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.at = c.at.Add(d)
}

// Credentials stands in for git's credential helper and for glab. The helper gives
// one token after another, the next one after a reject.
type Credentials struct {
	// Helper is the name that git has for its credential helper, and Glab the token
	// that glab has for Host.
	Helper, Glab string

	mu      sync.Mutex
	tokens  []string
	n       int
	fills   int
	rejects []string
}

// Give has the helper give tokens, from the first one on.
func (c *Credentials) Give(tokens ...string) *Credentials {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.tokens, c.n = tokens, 0
	return c
}

// Run is the Helper of the options of a codehost.Client.
func (c *Credentials) Run(_ context.Context, _, stdin string, env []string, _ string, args ...string) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if strings.Join(env, " ") != strings.Join(feature.GitCredentialEnv, " ") && args[0] != "config" && args[0] != "auth" {
		return "", errors.New("credential helper could prompt")
	}
	switch strings.Join(args, " ") {
	case "credential fill":
		c.fills++
		if c.n >= len(c.tokens) {
			return "", errors.New("no credential")
		}
		return "protocol=https\nhost=" + Host + "\nusername=oauth2\npassword=" + c.tokens[c.n] + "\n", nil
	case "credential reject":
		c.rejects = append(c.rejects, stdin)
		c.n++
		return "", nil
	case "config --get-all credential.helper":
		return c.Helper, nil
	case "config get token --host " + Host:
		return c.Glab, nil
	}
	return "", errors.New("unexpected helper call: " + strings.Join(args, " "))
}

// Counts is how often the helper was asked for a token, and what it was told to
// reject.
func (c *Credentials) Counts() (fills int, rejects []string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.fills, slices.Clone(c.rejects)
}
