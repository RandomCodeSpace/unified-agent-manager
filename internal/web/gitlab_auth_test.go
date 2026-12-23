package web

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// TestMain keeps every test of the package away from the machine's GitLab
// credentials: no token in the environment and no git credential helper.
func TestMain(m *testing.M) {
	for _, name := range []string{"GITLAB_TOKEN", "GL_TOKEN", "GITLAB_HOST"} {
		_ = os.Unsetenv(name)
	}
	_ = os.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	_ = os.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	// On a Mac the temporary folder is a link, and uam names real paths.
	if dir, err := filepath.EvalSymlinks(os.TempDir()); err == nil {
		_ = os.Setenv("TMPDIR", dir)
	}
	startSaveRetry = 50 * time.Millisecond
	// A test runs the passes itself: one of the loops' own would come in
	// between on a machine that is slow enough.
	gitLabFirstPass, gitHubFirstPass = time.Hour, time.Hour
	_, _ = nullable()
	os.Exit(m.Run())
}

// fakeCredentials stands in for git credential and glab: fill hands out
// tokens[n], advancing after each reject.
type fakeCredentials struct {
	mu      sync.Mutex
	tokens  []string
	n       int
	fills   int
	rejects []string
	helper  string
	glab    string
}

func (f *fakeCredentials) run(_ context.Context, _, stdin string, env []string, _ string, args ...string) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if strings.Join(env, " ") != strings.Join(gitCredentialEnv, " ") && args[0] != "config" && args[0] != "auth" {
		return "", errors.New("credential helper could prompt")
	}
	switch strings.Join(args, " ") {
	case "credential fill":
		f.fills++
		if f.n >= len(f.tokens) {
			return "", errors.New("no credential")
		}
		return "protocol=https\nhost=gitlab.example.com\nusername=oauth2\npassword=" + f.tokens[f.n] + "\n", nil
	case "credential reject":
		f.rejects = append(f.rejects, stdin)
		f.n++
		return "", nil
	case "config --get-all credential.helper":
		return f.helper, nil
	case "config get token --host gitlab.example.com":
		return f.glab, nil
	}
	return "", errors.New("unexpected helper call: " + strings.Join(args, " "))
}

func (f *fakeCredentials) counts() (fills, rejects int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.fills, len(f.rejects)
}

// authClient reads srv with only the credentials of creds and env.
func authClient(srv *httptest.Server, creds *fakeCredentials, env map[string]string, hosts ...store.WebGitLabHost) *gitLabClient {
	c := gitLabTestClient(srv)
	c.run = creds.run
	c.getenv = func(name string) string {
		if v, ok := env[name]; ok || name != "GITLAB_HOST" {
			return v
		}
		return "gitlab.example.com"
	}
	c.lookPath = func(string) (string, error) {
		if creds.glab == "" {
			return "", errors.New("not installed")
		}
		return "/usr/bin/glab", nil
	}
	c.hosts = func() []store.WebGitLabHost { return hosts }
	return c
}

// acceptServer accepts only the given Authorization or PRIVATE-TOKEN
// header values on /api/v4/user, counting every request.
func acceptServer(t *testing.T, requests *atomic.Int32, accept func(r *http.Request) bool) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if !accept(r) {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, `{"message":"401 Unauthorized"}`)
			return
		}
		_, _ = io.WriteString(w, `{"id":7}`)
	}))
	t.Cleanup(srv.Close)
	return srv
}

var authGate = glabGate{Host: "gitlab.example.com", Path: "group/repo"}

func authRead(ctx context.Context, c *gitLabClient) error {
	gate := authGate
	gate.api = c
	var user struct{ ID int64 }
	_, err := gitLabGetJSON(ctx, gate, "user", &user)
	return err
}

func TestGitLabAuthChainOrderAndPinnedSource(t *testing.T) {
	t.Parallel()
	var requests atomic.Int32
	srv := acceptServer(t, &requests, func(*http.Request) bool { return true })
	pat := store.WebGitLabHost{Host: "gitlab.example.com", Token: "glpat-saved"}
	creds := &fakeCredentials{tokens: []string{"gcm-oauth"}, glab: "glab-oauth"}
	env := map[string]string{"GL_TOKEN": "glpat-env"}
	for _, tc := range []struct {
		name  string
		hosts []store.WebGitLabHost
		env   map[string]string
		creds *fakeCredentials
		want  string
		token string
	}{
		{"pat first", []store.WebGitLabHost{pat}, env, creds, gitLabAuthPAT, "glpat-saved"},
		{"env next", nil, env, creds, gitLabAuthEnv, "glpat-env"},
		{"gcm next", nil, nil, creds, gitLabAuthGCM, "gcm-oauth"},
		{"glab last", nil, nil, &fakeCredentials{glab: "glab-oauth"}, gitLabAuthGlab, "glab-oauth"},
		{"none", nil, nil, &fakeCredentials{}, gitLabAuthNone, ""},
		{"pinned glab", []store.WebGitLabHost{{Host: "gitlab.example.com", AuthSource: "glab", Token: "glpat-saved"}}, env, creds, gitLabAuthGlab, "glab-oauth"},
		{"pinned env", []store.WebGitLabHost{{Host: "gitlab.example.com", AuthSource: "env", Token: "glpat-saved"}}, env, creds, gitLabAuthEnv, "glpat-env"},
		{"pinned pat without one", []store.WebGitLabHost{{Host: "gitlab.example.com", AuthSource: "pat"}}, env, creds, gitLabAuthNone, ""},
		{"other host's pat", []store.WebGitLabHost{{Host: "gitlab.other.com", Token: "glpat-other"}}, nil, &fakeCredentials{}, gitLabAuthNone, ""},
		// The environment's token goes only to GITLAB_HOST or a configured host.
		{"env of another instance", nil, map[string]string{"GITLAB_TOKEN": "glpat-env", "GITLAB_HOST": "gitlab.other.com"}, &fakeCredentials{}, gitLabAuthNone, ""},
		{"env defaults to gitlab.com", nil, map[string]string{"GITLAB_TOKEN": "glpat-env", "GITLAB_HOST": ""}, &fakeCredentials{}, gitLabAuthNone, ""},
		{"env on a configured host", []store.WebGitLabHost{{Host: "gitlab.example.com"}}, map[string]string{"GITLAB_TOKEN": "glpat-env", "GITLAB_HOST": "gitlab.other.com"}, &fakeCredentials{}, gitLabAuthEnv, "glpat-env"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			c := authClient(srv, tc.creds, tc.env, tc.hosts...)
			if got := c.source(t.Context(), glabGate{Host: "gitlab.example.com"}); got != tc.want {
				t.Fatalf("source = %q, want %q", got, tc.want)
			}
			tok, err := c.token(t.Context(), glabGate{Host: "gitlab.example.com"}, nil)
			if tc.token == "" {
				if !errors.Is(err, errGitLabNoCredentials) {
					t.Fatalf("token err = %v", err)
				}
				return
			}
			if err != nil || tok.token != tc.token {
				t.Fatalf("token = %+v, %v", tok, err)
			}
		})
	}
}

func TestGitLabAuthHeaderStyleAndFallback(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, token string
		accept      func(*http.Request) bool
		requests    int32
	}{
		{"pat as private token", "glpat-abc", func(r *http.Request) bool {
			return r.Header.Get("PRIVATE-TOKEN") == "glpat-abc" && r.Header.Get("Authorization") == ""
		}, 1},
		{"oauth as bearer", "oauth-abc", func(r *http.Request) bool {
			return r.Header.Get("Authorization") == "Bearer oauth-abc" && r.Header.Get("PRIVATE-TOKEN") == ""
		}, 1},
		{"pat falls back to bearer", "glpat-abc", func(r *http.Request) bool { return r.Header.Get("Authorization") == "Bearer glpat-abc" }, 2},
		{"legacy pat falls back to private token", "abc123legacy", func(r *http.Request) bool { return r.Header.Get("PRIVATE-TOKEN") == "abc123legacy" }, 2},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var requests atomic.Int32
			c := authClient(acceptServer(t, &requests, tc.accept), &fakeCredentials{}, map[string]string{"GITLAB_TOKEN": tc.token})
			if err := authRead(t.Context(), c); err != nil || requests.Load() != tc.requests {
				t.Fatalf("read = %v after %d requests", err, requests.Load())
			}
		})
	}
}

// An expired one-hour GCM token: concurrent 401s reject it once, fetch one
// fresh token, and each request is retried once with it.
func TestGitLabAuthExpiredGCMTokenRefreshesOnce(t *testing.T) {
	t.Parallel()
	var requests atomic.Int32
	srv := acceptServer(t, &requests, func(r *http.Request) bool { return r.Header.Get("Authorization") == "Bearer fresh-oauth" })
	creds := &fakeCredentials{tokens: []string{"stale-oauth", "fresh-oauth"}, helper: "manager\n"}
	c := authClient(srv, creds, nil)
	if _, err := c.token(t.Context(), glabGate{Host: "gitlab.example.com"}, nil); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	errs := make(chan error, 8)
	for range 8 {
		wg.Go(func() { errs <- authRead(t.Context(), c) })
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("request after refresh: %v", err)
		}
	}
	fills, rejects := creds.counts()
	if fills != 2 || rejects != 1 {
		t.Fatalf("fills=%d rejects=%d, want one refresh", fills, rejects)
	}
	if got := creds.rejects[0]; got != "protocol=https\nhost=gitlab.example.com\nusername=oauth2\npassword=stale-oauth\n\n" {
		t.Fatalf("reject input = %q", got)
	}
	if tok, _ := c.token(t.Context(), glabGate{Host: "gitlab.example.com"}, nil); tok.token != "fresh-oauth" || tok.source != gitLabAuthGCM {
		t.Fatalf("cached token = %+v", tok)
	}
}

// A refused token is retried at most once with a fresh one, and the error
// names no token.
func TestGitLabAuthRetriesOnceAndNeverLeaks(t *testing.T) {
	t.Parallel()
	var requests atomic.Int32
	srv := acceptServer(t, &requests, func(*http.Request) bool { return false })
	creds := &fakeCredentials{tokens: []string{"oauth-one", "oauth-two", "oauth-three"}, helper: "manager"}
	err := authRead(t.Context(), authClient(srv, creds, nil))
	var apiErr *gitLabAPIError
	if !errors.As(err, &apiErr) || apiErr.StatusCode != http.StatusUnauthorized {
		t.Fatalf("err = %v", err)
	}
	if requests.Load() != 3 {
		t.Fatalf("requests = %d, want the token, its other header and one fresh token", requests.Load())
	}
	if _, rejects := creds.counts(); rejects != 1 {
		t.Fatalf("rejects = %d", rejects)
	}
	if strings.Contains(err.Error(), "oauth-") {
		t.Fatalf("error leaks a token: %v", err)
	}
	// Without GCM as the helper a refused credential is never rejected: a
	// store helper would lose the owner's saved password.
	other := &fakeCredentials{tokens: []string{"saved-password"}, helper: "store"}
	if err := authRead(t.Context(), authClient(srv, other, nil)); err == nil || strings.Contains(err.Error(), "saved-password") {
		t.Fatalf("err = %v", err)
	}
	if _, rejects := other.counts(); rejects != 0 {
		t.Fatal("a non-GCM credential was rejected")
	}
	// No credential at all names none either.
	if err := authRead(t.Context(), authClient(srv, &fakeCredentials{}, nil)); !errors.Is(err, errGitLabNoCredentials) {
		t.Fatalf("err = %v", err)
	}
}

func TestGitLabAuthForgetDuringResolution(t *testing.T) {
	t.Parallel()
	const host = "example.test"
	var c *gitLabClient
	calls := 0
	c = newGitLabClient(func() []store.WebGitLabHost {
		calls++
		token := "new"
		if calls == 1 {
			token = "old"
			c.forget()
		}
		return []store.WebGitLabHost{{Host: host, AuthSource: gitLabAuthPAT, Token: token}}
	})
	first, err := c.token(t.Context(), glabGate{Host: host}, nil)
	noErr(t, err)
	got, err := c.token(t.Context(), glabGate{Host: host}, nil)
	noErr(t, err)
	if first.token != "new" || got != first || calls != 2 {
		t.Fatal("lookup reused a token resolved before the settings change")
	}
}

func TestGitLabAuthProactiveRefresh(t *testing.T) {
	t.Parallel()
	var requests atomic.Int32
	srv := acceptServer(t, &requests, func(*http.Request) bool { return true })
	creds := &fakeCredentials{tokens: []string{"oauth-one"}}
	c := authClient(srv, creds, nil)
	now := time.Date(2026, 12, 6, 9, 0, 0, 0, time.UTC)
	var mu sync.Mutex
	c.now = func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	advance := func(d time.Duration) { mu.Lock(); now = now.Add(d); mu.Unlock() }
	for range 3 {
		noErr(t, authRead(t.Context(), c))
	}
	if fills, _ := creds.counts(); fills != 1 {
		t.Fatalf("fills = %d while fresh", fills)
	}
	advance(gitLabTokenTTL - time.Minute)
	noErr(t, authRead(t.Context(), c))
	if fills, _ := creds.counts(); fills != 1 {
		t.Fatalf("fills = %d before the TTL", fills)
	}
	advance(2 * time.Minute)
	noErr(t, authRead(t.Context(), c))
	if fills, rejects := creds.counts(); fills != 2 || rejects != 0 {
		t.Fatalf("fills=%d rejects=%d after the TTL", fills, rejects)
	}
}

func TestGitLabAuthTransientRetriesAndRateLimit(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name     string
		statuses []int
		wantErr  int
		requests int32
	}{
		{"recovers", []int{503, 502, 200}, 0, 3},
		{"gives up", []int{504, 504, 504, 200}, 504, 3},
		{"rate limited", []int{429, 200}, 429, 1},
		{"not found", []int{404, 200}, 404, 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var requests atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				status := tc.statuses[min(int(requests.Add(1))-1, len(tc.statuses)-1)]
				w.Header().Set("Retry-After", "7")
				w.WriteHeader(status)
				_, _ = io.WriteString(w, `{"id":7}`)
			}))
			t.Cleanup(srv.Close)
			err := authRead(t.Context(), authClient(srv, &fakeCredentials{}, map[string]string{"GITLAB_TOKEN": "glpat-abc"}))
			var apiErr *gitLabAPIError
			switch {
			case tc.wantErr == 0 && err != nil:
				t.Fatal(err)
			case tc.wantErr != 0 && (!errors.As(err, &apiErr) || apiErr.StatusCode != tc.wantErr):
				t.Fatalf("err = %v", err)
			case tc.wantErr == 429 && apiErr.RetryAfter != 7*time.Second:
				t.Fatalf("retry after = %v", apiErr.RetryAfter)
			}
			if requests.Load() != tc.requests {
				t.Fatalf("requests = %d, want %d", requests.Load(), tc.requests)
			}
		})
	}
	t.Run("cancelled backoff", func(t *testing.T) {
		t.Parallel()
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusServiceUnavailable) }))
		t.Cleanup(srv.Close)
		c := authClient(srv, &fakeCredentials{}, map[string]string{"GITLAB_TOKEN": "glpat-abc"})
		c.retryDelay = time.Hour
		ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
		defer cancel()
		if err := authRead(ctx, c); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("err = %v", err)
		}
	})
}

// A redirect to another host never carries the token.
func TestGitLabAuthRedirectStaysOnHost(t *testing.T) {
	t.Parallel()
	var leaked atomic.Bool
	other := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		leaked.Store(r.Header.Get("PRIVATE-TOKEN") != "" || r.Header.Get("Authorization") != "")
	}))
	t.Cleanup(other.Close)
	srv := httptest.NewServer(http.RedirectHandler(other.URL+"/api/v4/user", http.StatusFound))
	t.Cleanup(srv.Close)
	err := authRead(t.Context(), authClient(srv, &fakeCredentials{}, map[string]string{"GITLAB_TOKEN": "glpat-abc"}))
	if err == nil || leaked.Load() {
		t.Fatalf("err=%v leaked=%v", err, leaked.Load())
	}
}

func TestGitLabAPIBase(t *testing.T) {
	t.Parallel()
	for remote, want := range map[string]string{
		"https://gitlab.example.com/group/repo.git":      "https://gitlab.example.com",
		"https://GitLab.example.com:8443/group/repo.git": "https://gitlab.example.com:8443",
		"git@gitlab.example.com:group/repo.git":          "https://gitlab.example.com",
		"ssh://git@gitlab.example.com:2222/group/repo":   "https://gitlab.example.com",
		"http://gitlab.example.com/group/repo.git":       "https://gitlab.example.com",
		"http://127.0.0.1:8929/group/repo.git":           "http://127.0.0.1:8929",
		"http://localhost:8929/group/repo.git":           "http://localhost:8929",
		"ssh://git@[2001:db8::1]:2222/group/repo.git":    "https://[2001:db8::1]",
		"/srv/repo": "",
	} {
		if got := gitLabAPIBase(remote); got != want {
			t.Errorf("gitLabAPIBase(%q) = %q, want %q", remote, got, want)
		}
	}
}

func TestGitLabHostSettings(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	for _, body := range []string{
		`{"gitlab_hosts":null}`,
		`{"gitlab_hosts":[{"host":"https://user@gitlab.example.com/x"}]}`,
		`{"gitlab_hosts":[{"host":"gitlab.example.com","auth_source":"magic"}]}`,
		`{"gitlab_hosts":[{"host":"gitlab.example.com"},{"host":"GitLab.example.com"}]}`,
		`{"gitlab_hosts":[{"host":"gitlab.example.com","token":"two words"}]}`,
	} {
		if w := ts.do(http.MethodPatch, "/api/settings", body, auth); w.Code != http.StatusBadRequest {
			t.Fatalf("%s = %d %s", body, w.Code, w.Body)
		}
	}
	// A host with a port is one of its own; the usual port goes.
	if w := ts.do(http.MethodPatch, "/api/settings", `{"gitlab_hosts":[{"host":"gitlab.example.com:8443"},{"host":"gitlab.example.com:443"}]}`, auth); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `{"host":"gitlab.example.com:8443","token_present":false}`) || !strings.Contains(w.Body.String(), `{"host":"gitlab.example.com","token_present":false}`) {
		t.Fatalf("ports = %d %s", w.Code, w.Body)
	}
	w := ts.do(http.MethodPatch, "/api/settings", `{"gitlab_hosts":[{"host":" https://GitLab.Example.com/ ","auth_source":"pat","token":"glpat-secret-value"}]}`, auth)
	if w.Code != http.StatusOK || strings.Contains(w.Body.String(), "glpat-secret") || !strings.Contains(w.Body.String(), `"gitlab_hosts":[{"host":"gitlab.example.com","auth_source":"pat","token_present":true}]`) {
		t.Fatalf("save = %d %s", w.Code, w.Body)
	}
	if got := ts.m.glab.client().source(t.Context(), glabGate{Host: "gitlab.example.com"}); got != gitLabAuthPAT {
		t.Fatalf("source after save = %q", got)
	}
	if w := ts.do(http.MethodGet, "/api/settings", "", auth); strings.Contains(w.Body.String(), "glpat-secret") || !strings.Contains(w.Body.String(), `"token_present":true`) {
		t.Fatalf("get = %s", w.Body)
	}
	// An empty token keeps the saved one, also under another source.
	w = ts.do(http.MethodPatch, "/api/settings", `{"gitlab_hosts":[{"host":"gitlab.example.com","auth_source":"auto","token":""}]}`, auth)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"gitlab_hosts":[{"host":"gitlab.example.com","token_present":true}]`) {
		t.Fatalf("keep = %d %s", w.Code, w.Body)
	}
	cfg, err := ts.m.store.Load()
	if err != nil || len(cfg.WebSettings.GitLabHosts) != 1 || cfg.WebSettings.GitLabHosts[0].Token != "glpat-secret-value" {
		t.Fatalf("stored = %+v, %v", cfg.WebSettings.GitLabHosts, err)
	}
	w = ts.do(http.MethodPatch, "/api/settings", `{"gitlab_hosts":[{"host":"gitlab.example.com","clear_token":true}]}`, auth)
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"token_present":false`) {
		t.Fatalf("clear = %d %s", w.Code, w.Body)
	}
	if got := ts.m.glab.client().source(t.Context(), glabGate{Host: "gitlab.example.com"}); got == gitLabAuthPAT {
		t.Fatal("a cleared token was still used")
	}
	if w := ts.do(http.MethodPatch, "/api/settings", `{"gitlab_hosts":[]}`, auth); w.Code != http.StatusOK || strings.Contains(w.Body.String(), "gitlab_hosts") {
		t.Fatalf("remove = %d %s", w.Code, w.Body)
	}
}

// glab answers with the service's token variables for any host, so a glab
// call gets them only for a host the environment's token may go to:
// GITLAB_HOST or a host in Settings. Elsewhere glab runs without them.
func TestGitLabAuthGlabGetsTheEnvironmentTokenOnlyForItsHost(t *testing.T) {
	dir := t.TempDir()
	calls, glab := filepath.Join(dir, "calls"), filepath.Join(dir, "glab")
	// Like glab, the fake answers config get token from the token variables.
	script := "#!/bin/sh\n" +
		`echo "$1 ${GITLAB_TOKEN:-none} ${GITLAB_ACCESS_TOKEN:-none} ${OAUTH_TOKEN:-none} ${GL_TOKEN:-none}" >> '` + calls + "'\n" +
		`if [ "$1" = config ]; then echo "${GITLAB_TOKEN:-${GITLAB_ACCESS_TOKEN:-$OAUTH_TOKEN}}"; fi` + "\n"
	noErr(t, os.WriteFile(glab, []byte(script), 0o700))
	t.Setenv("GITLAB_HOST", "gitlab.example.com")
	t.Setenv("GITLAB_TOKEN", "glpat-service")
	t.Setenv("GITLAB_ACCESS_TOKEN", "access-service")
	t.Setenv("OAUTH_TOKEN", "oauth-service")
	t.Setenv("GL_TOKEN", "gl-service")
	const passed = "config glpat-service access-service oauth-service gl-service\n"
	for _, tc := range []struct {
		name, host string
		hosts      []store.WebGitLabHost
		token      string
		calls      string
		source     string
	}{
		{"another host", "git.other.example", nil, "", "config none none none none\nauth none none none none\n", gitLabAuthNone},
		{"GITLAB_HOST", "gitlab.example.com", nil, "glpat-service", passed, gitLabAuthEnv},
		{"host in Settings pinned to glab", "git.other.example", []store.WebGitLabHost{{Host: "git.other.example", AuthSource: gitLabAuthGlab}}, "glpat-service", passed, gitLabAuthGlab},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_ = os.Remove(calls)
			c := newGitLabClient(func() []store.WebGitLabHost { return tc.hosts })
			c.lookPath = func(string) (string, error) { return glab, nil }
			c.run = func(ctx context.Context, dir, stdin string, env []string, name string, args ...string) (string, error) {
				if name != glab {
					return "", errors.New("no credential helper")
				}
				return runGitLabHelper(ctx, dir, stdin, env, name, args...)
			}
			if got := c.glabToken(t.Context(), tc.host, ""); got != tc.token {
				t.Fatalf("glab token = %q, want %q", got, tc.token)
			}
			if got, err := os.ReadFile(calls); err != nil || string(got) != tc.calls {
				t.Fatalf("glab calls:\n%s\nwant:\n%s(%v)", got, tc.calls, err)
			}
			if got := c.source(t.Context(), glabGate{Host: tc.host}); got != tc.source {
				t.Fatalf("source = %q, want %q", got, tc.source)
			}
		})
	}
}
