package web

import (
	"context"
	"io"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

type roundTrip func(*http.Request) (*http.Response, error)

func (f roundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// A project that was not found is looked for again when GitLab says so.
func TestProjectIsLookedForAgainWhenGitLabSaysSo(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		answer http.Response
		want   time.Duration
	}{
		"a limit": {http.Response{StatusCode: http.StatusTooManyRequests, Header: http.Header{"Retry-After": {"600"}}}, 10 * time.Minute},
		"busy":    {http.Response{StatusCode: http.StatusInternalServerError}, gitLabBusyRetry},
		"refused": {http.Response{StatusCode: http.StatusForbidden}, gitLabWebRetry},
	} {
		c := newGitLabClient(func() []store.WebGitLabHost { return []store.WebGitLabHost{{Host: "own.example", Token: "glpat-own"}} })
		c.http.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
			answer := tc.answer
			answer.Body, answer.Request = io.NopCloser(strings.NewReader("")), r
			return &answer, nil
		})
		gate, _ := glabOriginFromRemote(t.TempDir(), "https://own.example/group/project.git")
		gate.api = c
		if _, retry := findGitLabProject(t.Context(), gate); retry != tc.want {
			t.Errorf("%s: again after %v, want %v", name, retry, tc.want)
		}
	}
}

// The search for the GitLab of an origin asks several hosts, each with its own
// token only, and glab gets the environment's token only for the host it is for.
func TestHostSearchKeepsEachTokenAtItsHost(t *testing.T) {
	t.Parallel()
	c := newGitLabClient(func() []store.WebGitLabHost {
		return []store.WebGitLabHost{{Host: "third.example", AuthSource: gitLabAuthPAT, Token: "glpat-third"}}
	})
	c.getenv = func(name string) string {
		return map[string]string{"GITLAB_TOKEN": "glpat-env", "GITLAB_HOST": "own.example"}[name]
	}
	sent := map[string][]string{}
	c.http.Transport = roundTrip(func(r *http.Request) (*http.Response, error) {
		sent[r.URL.Host] = append(sent[r.URL.Host], r.Header.Get("PRIVATE-TOKEN")+strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer "))
		return &http.Response{StatusCode: http.StatusNotFound, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("")), Request: r}, nil
	})
	c.lookPath = func(name string) (string, error) { return "/bin/" + name, nil }
	runs := map[string][]string{} // glab's arguments to its environment
	c.run = func(_ context.Context, _, _ string, env []string, name string, args ...string) (string, error) {
		if name == "/bin/glab" {
			runs[strings.Join(args, " ")] = env
		}
		return "", nil
	}
	gate, ok := glabOriginFromRemote(t.TempDir(), "git@git.other.example:team/app.git")
	gate.api = c
	if found, retry := findGitLabProject(t.Context(), gate); !ok || found.host != "" || retry != gitLabWebRetry {
		t.Fatalf("found = %+v, again after %v", found, retry)
	}
	for host, tokens := range sent {
		want := map[string]string{"own.example": "glpat-env", "third.example": "glpat-third"}[host]
		if want == "" || slices.ContainsFunc(tokens, func(token string) bool { return token != want }) {
			t.Errorf("%s got %q, want only %q", host, tokens, want)
		}
	}
	if len(sent) != 2 {
		t.Errorf("asked %v, want the two hosts with a token", sent)
	}
	_, _ = c.glabToken(t.Context(), "own.example", ""), c.glabToken(t.Context(), "git.other.example", "")
	for _, args := range []string{"config get host", "config get api_host --host own.example", "config get subfolder --host git.other.example", "auth status --hostname own.example --show-token"} {
		if runs[args] == nil {
			t.Errorf("glab %s did not run: %v", args, runs)
		}
	}
	for args, env := range runs {
		for _, name := range gitLabTokenVars {
			own := strings.Contains(args, "own.example") && strings.Contains(args, "token")
			if slices.Contains(env, name+"=") == own {
				t.Errorf("glab %s: %s taken away is %v, want %v", args, name, !own, own)
			}
		}
		if !slices.Contains(env, "GLAB_SEND_TELEMETRY=false") || !slices.Contains(env, "GLAB_CHECK_UPDATE=false") {
			t.Errorf("glab %s also reports the run: %q", args, env)
		}
	}
}
