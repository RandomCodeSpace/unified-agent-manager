package web

import (
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func glabTestGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	c := exec.Command("git", args...)
	c.Dir = dir
	b, err := c.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %s: %v", args, b, err)
	}
	return strings.TrimSpace(string(b))
}

func glabTestRepo(t *testing.T, remote string) string {
	t.Helper()
	dir := t.TempDir()
	glabTestGit(t, dir, "init", "-b", "main")
	glabTestGit(t, dir, "config", "user.email", "fixture@example.com")
	glabTestGit(t, dir, "config", "user.name", "Fixture")
	glabTestGit(t, dir, "remote", "add", "origin", remote)
	return dir
}

// A branch whose latest pipeline failed: uam shows the failed status and
// which job, in which stage, failed and why; the job that passed stays passed.
func TestGlabFailedPipeline(t *testing.T) {
	t.Parallel()
	branch := "feat/failing"
	pipeline := gitLabFixturePipeline(gitLabFixtureSHA, branch)
	responses := gitLabClientResponses(branch)
	responses["projects/42/pipelines/91/jobs?include_retried=false&per_page=100&page=1"] = gitLabFixtureResponse{body: gitLabFixtureJSON([]any{
		map[string]any{"id": 1, "name": "compile", "stage": "build", "status": "success", "pipeline": pipeline},
		map[string]any{"id": 2, "name": "unit", "stage": "test", "status": "failed", "failure_reason": "script_failure", "pipeline": pipeline},
	})}
	got, err := readGitLabPipeline(t.Context(), gitLabClientFake(t, responses), gitLabFixtureSHA, branch)
	if err != nil {
		t.Fatal(err)
	}
	if got.Pipeline == nil || got.Pipeline.ID != 91 || got.Pipeline.Status != "failed" {
		t.Fatalf("pipeline = %+v", got.Pipeline)
	}
	var failed []GitLabJob
	for _, job := range got.Jobs {
		if job.Status == "failed" {
			failed = append(failed, job)
		}
	}
	if len(got.Jobs) != 2 || len(failed) != 1 || failed[0].Name != "unit" || failed[0].Stage != "test" || failed[0].FailureReason != "script_failure" {
		t.Fatalf("jobs = %+v", got.Jobs)
	}
}

// glabGit runs git with the package's read-only flags: a repository's own
// fsmonitor command never runs, and a failing command is an error.
func TestGlabGitUsesTheReadOnlyGitFlags(t *testing.T) {
	repo := gitRepoFixture(t)
	marker := filepath.Join(t.TempDir(), "ran")
	script := filepath.Join(t.TempDir(), "monitor.sh")
	if err := os.WriteFile(script, []byte("#!/bin/sh\ntouch "+marker+"\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	gitIn(t, repo, "config", "core.fsmonitor", script)
	out, err := glabGit(t.Context(), repo, "diff", "--name-only", "-z", "--")
	if err != nil || out != "tracked.txt\x00" {
		t.Fatalf("diff = %q, %v", out, err)
	}
	if _, err := os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("repository fsmonitor ran: %v", err)
	}
	if _, err := glabGit(t.Context(), repo, "show-ref", "--verify", "--quiet", "refs/remotes/origin/none"); err == nil {
		t.Fatal("failing git command reported success")
	}
}

func TestGlabWebURL(t *testing.T) {
	t.Parallel()
	gate := glabGate{Host: "ssh.example.com", Path: "group/sub/repo"}
	for _, tc := range []struct{ name, raw, want string }{
		{"ssh host differs", "https://gitlab.example.com/group/sub/repo", "https://gitlab.example.com/group/sub/repo"},
		{"port", "https://gitlab.example.com:8443/group/sub/repo", "https://gitlab.example.com:8443/group/sub/repo"},
		{"sub-path", "https://example.com/gitlab/group/sub/repo/", "https://example.com/gitlab/group/sub/repo"},
		{"http", "http://gitlab.example.com/group/sub/repo", "http://gitlab.example.com/group/sub/repo"},
		{"case", "https://GitLab.Example.com/Group/Sub/Repo", "https://gitlab.example.com/group/sub/repo"},
		{"other project", "https://gitlab.example.com/group/other", ""},
		{"user", "https://user:secret@gitlab.example.com/group/sub/repo", ""},
		{"scheme", "javascript://gitlab.example.com/group/sub/repo", ""},
		{"no host", "https:///group/sub/repo", ""},
		{"query", "https://gitlab.example.com/group/sub/repo?x=1", ""},
		{"fragment", "https://gitlab.example.com/group/sub/repo#x", ""},
		{"empty", "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			if got := glabWebURL(gate, tc.raw); got != tc.want {
				t.Fatalf("glabWebURL = %q, want %q", got, tc.want)
			}
		})
	}
}

// withWeb reads the web address once per origin remote URL, again when the
// remote changes, and falls back to the remote's address when GitLab
// refuses or the read fails, retrying after gitLabWebRetry.
func TestGlabWithWeb(t *testing.T) {
	t.Parallel()
	var reads atomic.Int32
	var web, token atomic.Value
	web.Store("")
	token.Store("")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("PRIVATE-TOKEN") != gitLabFakeToken {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		reads.Add(1)
		if web.Load() == "busy" {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_, _ = io.WriteString(w, `{"web_url":"`+web.Load().(string)+`"}`)
	}))
	t.Cleanup(srv.Close)
	api := gitLabTestClient(srv)
	api.getenv = func(name string) string {
		if name == "GITLAB_HOST" {
			return "ssh.example.com"
		}
		if name == "GITLAB_TOKEN" {
			return token.Load().(string)
		}
		return ""
	}
	set := func(tok, url string) {
		token.Store(tok)
		web.Store(url)
	}
	dir := glabTestRepo(t, "git@ssh.example.com:group/repo.git")
	g := glabGovernor{api: api}
	read := func() glabGate {
		t.Helper()
		gate, ok := g.origin(t.Context(), dir)
		if !ok {
			t.Fatal("no gate")
		}
		return g.withWeb(t.Context(), gate)
	}
	set("", "")
	if gate := read(); gate.Web != "" || gate.webURL() != "https://ssh.example.com/group/repo" || reads.Load() != 0 {
		t.Fatalf("signed out = %q %q, %d reads", gate.Web, gate.webURL(), reads.Load())
	}
	set(gitLabFakeToken, "https://gitlab.example.com:8443/gitlab/group/repo")
	if gate := read(); gate.Web != "" {
		t.Fatalf("signed-out result not kept for the retry delay: %q", gate.Web)
	}
	g.mu.Lock()
	for k, e := range g.webs {
		if time.Until(e.until) < gitLabWebRetry/2 {
			t.Fatalf("looked for again after %s", time.Until(e.until))
		}
		e.until = time.Time{}
		g.webs[k] = e
	}
	g.mu.Unlock()
	if gate := read(); gate.Web != "https://gitlab.example.com:8443/gitlab/group/repo" || reads.Load() != 1 {
		t.Fatalf("signed in = %q, %d reads", gate.Web, reads.Load())
	}
	set(gitLabFakeToken, "https://changed.example.com/group/repo")
	if gate := read(); gate.Web != "https://gitlab.example.com:8443/gitlab/group/repo" || reads.Load() != 1 {
		t.Fatalf("cached = %q, %d reads", gate.Web, reads.Load())
	}
	glabTestGit(t, dir, "remote", "set-url", "origin", "https://ssh.example.com/group/repo.git")
	if gate := read(); gate.Web != "https://changed.example.com/group/repo" || reads.Load() != 2 {
		t.Fatalf("after the remote changed = %q, %d reads", gate.Web, reads.Load())
	}
	glabTestGit(t, dir, "remote", "set-url", "origin", "https://ssh.example.com/group/repo")
	set(gitLabFakeToken, "https://other.example.com/group/elsewhere")
	if gate := read(); gate.Web != "" || gate.webURL() != "https://ssh.example.com/group/repo" || reads.Load() != 3 {
		t.Fatalf("bad web_url = %q %q, %d reads", gate.Web, gate.webURL(), reads.Load())
	}
	// A GitLab that is busy is asked again soon.
	glabTestGit(t, dir, "remote", "set-url", "origin", "https://ssh.example.com/group/busy")
	set(gitLabFakeToken, "busy")
	gate := read()
	g.mu.Lock()
	defer g.mu.Unlock()
	if left := time.Until(g.webs[gate.remote].until); gate.Web != "" || left > gitLabBusyRetry {
		t.Fatalf("busy = %q, looked for again after %s", gate.Web, left)
	}
}
