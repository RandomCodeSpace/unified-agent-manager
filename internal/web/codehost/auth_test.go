package codehost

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
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

// authClient reads srv with only the credentials of creds and env.
func authClient(srv *httptest.Server, creds *codehosttest.Credentials, env map[string]string, hosts ...store.WebGitLabHost) *Client {
	c := gitLabTestClient(srv)
	c.helper = creds.Run
	c.getenv = func(name string) string {
		if v, ok := env[name]; ok || name != "GITLAB_HOST" {
			return v
		}
		return "gitlab.example.com"
	}
	c.lookPath = func(string) (string, error) {
		if creds.Glab == "" {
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

var authGate = Repo{Host: "gitlab.example.com", Path: "group/repo"}

func authRead(ctx context.Context, c *Client) error {
	gate := authGate
	gate.c = c
	var user struct{ ID int64 }
	err := gate.Get(ctx, "user", &user, Ask{})
	return err
}

func TestGitLabAuthChainOrderAndPinnedSource(t *testing.T) {
	t.Parallel()
	var requests atomic.Int32
	srv := acceptServer(t, &requests, func(*http.Request) bool { return true })
	pat := store.WebGitLabHost{Host: "gitlab.example.com", Token: "glpat-saved"}
	creds := (&codehosttest.Credentials{Glab: "glab-oauth"}).Give("gcm-oauth")
	env := map[string]string{"GL_TOKEN": "glpat-env"}
	for _, tc := range []struct {
		name  string
		hosts []store.WebGitLabHost
		env   map[string]string
		creds *codehosttest.Credentials
		want  string
		token string
	}{
		{"pat first", []store.WebGitLabHost{pat}, env, creds, sourcePAT, "glpat-saved"},
		{"env next", nil, env, creds, sourceEnv, "glpat-env"},
		{"gcm next", nil, nil, creds, sourceGCM, "gcm-oauth"},
		{"glab last", nil, nil, &codehosttest.Credentials{Glab: "glab-oauth"}, sourceGlab, "glab-oauth"},
		{"none", nil, nil, &codehosttest.Credentials{}, SourceNone, ""},
		{"pinned glab", []store.WebGitLabHost{{Host: "gitlab.example.com", AuthSource: "glab", Token: "glpat-saved"}}, env, creds, sourceGlab, "glab-oauth"},
		{"pinned env", []store.WebGitLabHost{{Host: "gitlab.example.com", AuthSource: "env", Token: "glpat-saved"}}, env, creds, sourceEnv, "glpat-env"},
		{"pinned pat without one", []store.WebGitLabHost{{Host: "gitlab.example.com", AuthSource: "pat"}}, env, creds, SourceNone, ""},
		{"other host's pat", []store.WebGitLabHost{{Host: "gitlab.other.com", Token: "glpat-other"}}, nil, &codehosttest.Credentials{}, SourceNone, ""},
		// The environment's token goes only to GITLAB_HOST or a configured host.
		{"env of another instance", nil, map[string]string{"GITLAB_TOKEN": "glpat-env", "GITLAB_HOST": "gitlab.other.com"}, &codehosttest.Credentials{}, SourceNone, ""},
		{"env defaults to gitlab.com", nil, map[string]string{"GITLAB_TOKEN": "glpat-env", "GITLAB_HOST": ""}, &codehosttest.Credentials{}, SourceNone, ""},
		{"env on a configured host", []store.WebGitLabHost{{Host: "gitlab.example.com"}}, map[string]string{"GITLAB_TOKEN": "glpat-env", "GITLAB_HOST": "gitlab.other.com"}, &codehosttest.Credentials{}, sourceEnv, "glpat-env"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			c := authClient(srv, tc.creds, tc.env, tc.hosts...)
			if got := (Repo{Host: "gitlab.example.com", c: c}).source(t.Context()); got != tc.want {
				t.Fatalf("source = %q, want %q", got, tc.want)
			}
			tok, err := c.token(t.Context(), Repo{Host: "gitlab.example.com"}, nil)
			if tc.token == "" {
				if !errors.Is(err, ErrNoCredentials) {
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
			c := authClient(acceptServer(t, &requests, tc.accept), &codehosttest.Credentials{}, map[string]string{"GITLAB_TOKEN": tc.token})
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
	creds := (&codehosttest.Credentials{Helper: "manager\n"}).Give("stale-oauth", "fresh-oauth")
	c := authClient(srv, creds, nil)
	if _, err := c.token(t.Context(), Repo{Host: "gitlab.example.com"}, nil); err != nil {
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
	fills, rejects := creds.Counts()
	if fills != 2 || len(rejects) != 1 {
		t.Fatalf("fills=%d rejects=%d, want one refresh", fills, len(rejects))
	}
	if got := rejects[0]; got != "protocol=https\nhost=gitlab.example.com\nusername=oauth2\npassword=stale-oauth\n\n" {
		t.Fatalf("reject input = %q", got)
	}
	if tok, _ := c.token(t.Context(), Repo{Host: "gitlab.example.com"}, nil); tok.token != "fresh-oauth" || tok.source != sourceGCM {
		t.Fatalf("cached token = %+v", tok)
	}
}

// A refused token is retried at most once with a fresh one, and the error
// names no token.
func TestGitLabAuthRetriesOnceAndNeverLeaks(t *testing.T) {
	t.Parallel()
	var requests atomic.Int32
	srv := acceptServer(t, &requests, func(*http.Request) bool { return false })
	creds := (&codehosttest.Credentials{Helper: "manager"}).Give("oauth-one", "oauth-two", "oauth-three")
	err := authRead(t.Context(), authClient(srv, creds, nil))
	var apiErr *Error
	if !errors.As(err, &apiErr) || apiErr.StatusCode != http.StatusUnauthorized {
		t.Fatalf("err = %v", err)
	}
	if requests.Load() != 3 {
		t.Fatalf("requests = %d, want the token, its other header and one fresh token", requests.Load())
	}
	if _, rejects := creds.Counts(); len(rejects) != 1 {
		t.Fatalf("rejects = %d", len(rejects))
	}
	if strings.Contains(err.Error(), "oauth-") {
		t.Fatalf("error leaks a token: %v", err)
	}
	// Without GCM as the helper a refused credential is never rejected: a
	// store helper would lose the owner's saved password.
	other := (&codehosttest.Credentials{Helper: "store"}).Give("saved-password")
	if err := authRead(t.Context(), authClient(srv, other, nil)); err == nil || strings.Contains(err.Error(), "saved-password") {
		t.Fatalf("err = %v", err)
	}
	if _, rejects := other.Counts(); len(rejects) != 0 {
		t.Fatal("a non-GCM credential was rejected")
	}
	// No credential at all names none either.
	if err := authRead(t.Context(), authClient(srv, &codehosttest.Credentials{}, nil)); !errors.Is(err, ErrNoCredentials) {
		t.Fatalf("err = %v", err)
	}
}

func TestGitLabAuthForgetDuringResolution(t *testing.T) {
	t.Parallel()
	const host = "example.test"
	var c *Client
	calls := 0
	c = New(Options{Hosts: func() []store.WebGitLabHost {
		calls++
		token := "new"
		if calls == 1 {
			token = "old"
			c.Forget()
		}
		return []store.WebGitLabHost{{Host: host, AuthSource: sourcePAT, Token: token}}
	}})
	first, err := c.token(t.Context(), Repo{Host: host}, nil)
	noErr(t, err)
	got, err := c.token(t.Context(), Repo{Host: host}, nil)
	noErr(t, err)
	if first.token != "new" || got != first || calls != 2 {
		t.Fatal("lookup reused a token resolved before the settings change")
	}
}

func TestGitLabAuthProactiveRefresh(t *testing.T) {
	t.Parallel()
	var requests atomic.Int32
	srv := acceptServer(t, &requests, func(*http.Request) bool { return true })
	creds := (&codehosttest.Credentials{}).Give("oauth-one")
	c := authClient(srv, creds, nil)
	now := time.Date(2026, 12, 6, 9, 0, 0, 0, time.UTC)
	var mu sync.Mutex
	c.now = func() time.Time { mu.Lock(); defer mu.Unlock(); return now }
	advance := func(d time.Duration) { mu.Lock(); now = now.Add(d); mu.Unlock() }
	for range 3 {
		noErr(t, authRead(t.Context(), c))
	}
	if fills, _ := creds.Counts(); fills != 1 {
		t.Fatalf("fills = %d while fresh", fills)
	}
	advance(tokenTTL - time.Minute)
	noErr(t, authRead(t.Context(), c))
	if fills, _ := creds.Counts(); fills != 1 {
		t.Fatalf("fills = %d before the TTL", fills)
	}
	advance(2 * time.Minute)
	noErr(t, authRead(t.Context(), c))
	if fills, rejects := creds.Counts(); fills != 2 || len(rejects) != 0 {
		t.Fatalf("fills=%d rejects=%d after the TTL", fills, len(rejects))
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
			err := authRead(t.Context(), authClient(srv, &codehosttest.Credentials{}, map[string]string{"GITLAB_TOKEN": "glpat-abc"}))
			var apiErr *Error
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
		c := authClient(srv, &codehosttest.Credentials{}, map[string]string{"GITLAB_TOKEN": "glpat-abc"})
		c.retryDelay = time.Hour
		ctx, cancel := context.WithTimeout(t.Context(), 50*time.Millisecond)
		defer cancel()
		if err := authRead(ctx, c); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("err = %v", err)
		}
	})
}

// A redirect to another host, or to the same one in clear, never carries the token.
func TestGitLabAuthRedirectStaysOnHost(t *testing.T) {
	t.Parallel()
	for name, to := range map[string]string{"host": "https://other.example", "scheme": "http://gitlab.example.com"} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			var leaked atomic.Bool
			other := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
				leaked.Store(r.Header.Get("PRIVATE-TOKEN") != "" || r.Header.Get("Authorization") != "")
			}))
			t.Cleanup(other.Close)
			srv := httptest.NewServer(http.RedirectHandler(to+"/api/v4/user", http.StatusFound))
			t.Cleanup(srv.Close)
			c := authClient(srv, &codehosttest.Credentials{}, map[string]string{"GITLAB_TOKEN": "glpat-abc"})
			first, second := codehosttest.To(srv), codehosttest.To(other)
			c.http.Transport = codehosttest.RoundTrip(func(r *http.Request) (*http.Response, error) {
				if strings.HasPrefix(r.URL.String(), to) {
					return second.RoundTrip(r)
				}
				return first.RoundTrip(r)
			})
			if err := authRead(t.Context(), c); err == nil || leaked.Load() {
				t.Fatalf("err=%v leaked=%v", err, leaked.Load())
			}
		})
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
		if got := apiBase(remote); got != want {
			t.Errorf("apiBase(%q) = %q, want %q", remote, got, want)
		}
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
	writeProgram(t, glab, script)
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
		{"another host", "git.other.example", nil, "", "config none none none none\nauth none none none none\n", SourceNone},
		{"GITLAB_HOST", "gitlab.example.com", nil, "glpat-service", passed, sourceEnv},
		{"host in Settings pinned to glab", "git.other.example", []store.WebGitLabHost{{Host: "git.other.example", AuthSource: sourceGlab}}, "glpat-service", passed, sourceGlab},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_ = os.Remove(calls)
			c := New(Options{Hosts: func() []store.WebGitLabHost { return tc.hosts }})
			c.lookPath = func(string) (string, error) { return glab, nil }
			c.helper = func(ctx context.Context, dir, stdin string, env []string, name string, args ...string) (string, error) {
				if name != glab {
					return "", errors.New("no credential helper")
				}
				return runHelper(ctx, dir, stdin, env, name, args...)
			}
			if got := c.glabToken(t.Context(), tc.host, ""); got != tc.token {
				t.Fatalf("glab token = %q, want %q", got, tc.token)
			}
			if got, err := os.ReadFile(calls); err != nil || string(got) != tc.calls {
				t.Fatalf("glab calls:\n%s\nwant:\n%s(%v)", got, tc.calls, err)
			}
			if got := (Repo{Host: tc.host, c: c}).source(t.Context()); got != tc.source {
				t.Fatalf("source = %q, want %q", got, tc.source)
			}
		})
	}
}

// Git's credential helpers know a server on a port of its own by that port.
func TestCredentialHelperHearsThePort(t *testing.T) {
	t.Parallel()
	for remote, want := range map[string]string{
		"https://git.example.com:8443/group/project.git":   "https\nhost=git.example.com:8443",
		"https://git.example.com/group/project.git":        "https\nhost=git.example.com",
		"ssh://git@git.example.com:2222/group/project.git": "https\nhost=git.example.com",
		"http://localhost:8080/group/project.git":          "http\nhost=localhost:8080",
	} {
		c := New(Options{})
		c.getenv = func(string) string { return "" }
		c.lookPath = notInstalled
		var asked string
		c.helper = func(_ context.Context, _, stdin string, _ []string, _ string, args ...string) (string, error) {
			asked = stdin
			return "username=me\npassword=glpat-x\n", nil
		}
		gate, ok := c.repoAt("", remote)
		if tok, err := c.token(t.Context(), gate, nil); !ok || err != nil || tok.token != "glpat-x" || asked != "protocol="+want+"\n\n" {
			t.Errorf("%s asked for %q: %+v, %v", remote, asked, tok, err)
		}
	}
}
