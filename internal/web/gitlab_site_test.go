package web

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

// glabConfigClient reads srv with a glab whose configuration is config, by host
// and key. As glab does, it answers a key that is not set with an empty line.
func glabConfigClient(srv *httptest.Server, config map[string]map[string]string, runs *atomic.Int32) *gitLabClient {
	c := gitLabTestClient(srv)
	c.getenv = func(string) string { return "" }
	c.lookPath = func(string) (string, error) { return "/usr/bin/glab", nil }
	c.run = func(_ context.Context, _, _ string, _ []string, _ string, args ...string) (string, error) {
		runs.Add(1)
		if len(args) != 5 || args[0] != "config" || args[1] != "get" || args[3] != "--host" {
			return "", errors.New("unexpected call: " + strings.Join(args, " "))
		}
		if v := config[args[4]][args[2]]; v != "" || args[2] != "api_protocol" {
			return v + "\n", nil
		}
		return "https\n", nil
	}
	return c
}

// A remote does not always say where its GitLab is: an SSH one has no web port,
// and GitLab can be below a folder. glab's configuration does, and it names the
// host by which glab has the sign-in.
func TestGitLabSite(t *testing.T) {
	t.Parallel()
	const host, port = "gitlab.example.com", "gitlab.example.com:8443"
	type config = map[string]map[string]string
	for name, tc := range map[string]struct {
		remote                 string
		config                 config
		path, glab, base, repo string
	}{
		"https on a port, signed in with it": {"https://" + port + "/team/sub/app.git", config{port: {"user": "dev", "token": "glpat-x"}},
			"team/sub/app", port, "https://" + port, "https://" + port + "/team/sub/app"},
		"https on a port, signed in without it": {"https://" + port + "/team/sub/app.git", config{host: {"user": "dev", "api_host": port}},
			"team/sub/app", host, "https://" + port, "https://" + host + "/team/sub/app"},
		"https on a port, not signed in": {"https://" + port + "/team/sub/app.git", nil,
			"team/sub/app", port, "https://" + port, "https://" + port + "/team/sub/app"},
		"ssh, the web on a port": {"ssh://git@" + host + ":2222/team/sub/app.git", config{host: {"user": "dev", "api_host": port}},
			"team/sub/app", host, "https://" + port, "https://" + host + "/team/sub/app"},
		"ssh, all of it usual": {"git@" + host + ":team/sub/app.git", config{host: {"user": "dev"}},
			"team/sub/app", host, "https://" + host, "https://" + host + "/team/sub/app"},
		"https below a folder": {"https://" + port + "/gitlab/team/sub/app.git", config{port: {"user": "dev", "subfolder": "gitlab"}},
			"team/sub/app", port, "https://" + port + "/gitlab", "https://" + port + "/team/sub/app"},
		"ssh, the web below a folder": {"git@" + host + ":gitlab/app.git", config{host: {"user": "dev", "subfolder": "gitlab"}},
			"gitlab/app", host, "https://" + host + "/gitlab", "https://" + host + "/gitlab/app"},
		"never in clear": {"git@" + host + ":team/app.git", config{host: {"user": "dev", "api_host": host + ":8080", "api_protocol": "http"}},
			"team/app", host, "https://" + host + ":8080", "https://" + host + "/team/app"},
		"in clear on this machine": {"git@localhost:team/app.git", config{"localhost": {"user": "dev", "api_host": "localhost:8080", "api_protocol": "http"}},
			"team/app", "localhost", "http://localhost:8080", "https://localhost/team/app"},
		"no address": {"git@" + host + ":team/app.git", config{host: {"api_host": "user@evil.example/x"}},
			"team/app", host, "https://" + host, "https://" + host + "/team/app"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			srv := httptest.NewServer(http.NotFoundHandler())
			t.Cleanup(srv.Close)
			var runs atomic.Int32
			g := glabGovernor{api: glabConfigClient(srv, tc.config, &runs)}
			dir := glabTestRepo(t, tc.remote)
			gate, ok := g.origin(t.Context(), dir)
			if !ok || gate.Path != tc.path || gate.glabHost() != tc.glab || gate.base != tc.base || gate.repoArg() != tc.repo {
				t.Fatalf("origin = %+v, %v (glab host %s, --repo %s)", gate, ok, gate.glabHost(), gate.repoArg())
			}
			if strings.HasPrefix(tc.base, "https") && gate.webURL() != tc.base+"/"+tc.path {
				t.Fatalf("web address = %s", gate.webURL())
			}
			read := runs.Load()
			if _, ok := g.origin(t.Context(), dir); !ok || runs.Load() != read {
				t.Fatalf("glab ran again: %d after %d", runs.Load(), read)
			}
			g.client().forgetSites()
			if _, ok := g.origin(t.Context(), dir); !ok || runs.Load() == read {
				t.Fatal("glab was not asked again")
			}
		})
	}
}

// The token of a host with a port is the one glab has under both, and the
// service's own goes to GITLAB_HOST with or without the port, never to another
// port of it.
func TestGitLabTokenOfAPort(t *testing.T) {
	t.Parallel()
	const port = "gitlab.example.com:8443"
	srv := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(srv.Close)
	var runs atomic.Int32
	c := glabConfigClient(srv, map[string]map[string]string{port: {"user": "dev", "token": "glpat-of-the-port"}}, &runs)
	if tok, err := c.token(t.Context(), glabGate{Host: "gitlab.example.com", glab: port}, nil); err != nil || tok.token != "glpat-of-the-port" || tok.source != gitLabAuthGlab {
		t.Fatalf("token = %+v, %v", tok, err)
	}
	for _, tc := range []struct {
		env, host string
		want      bool
	}{
		{port, port, true}, {"https://" + port + "/", port, true}, {port, "gitlab.example.com", true}, {"gitlab.example.com", port, true},
		{port, "gitlab.example.com:9443", false}, {port, "gitlab.com", false}, {"", "gitlab.com", true}, {"https://x@" + port, port, false},
	} {
		c.getenv = func(name string) string { return map[string]string{"GITLAB_HOST": tc.env}[name] }
		if got := c.envHost(tc.host); got != tc.want {
			t.Errorf("GITLAB_HOST=%q: the token may go to %s = %v", tc.env, tc.host, got)
		}
	}
}

// Once a day glab says on stderr that there is a new glab, and that is no part
// of the token it gives, nor a token when it has none. A glab from before the
// keyring gives it in auth status, on stderr too.
func TestGitLabTokenBesideANoticeOfGlab(t *testing.T) {
	t.Parallel()
	const notice = "[glab] Update available: v1.116.0 → v1.141.0. Release notes: https://gitlab.com/gitlab-org/cli/-/releases/v1.141.0"
	for name, tc := range map[string]struct{ get, status, want string }{
		"token":       {"echo glpat-of-glab", "exit 1", "glpat-of-glab"},
		"signed out":  {"echo", "echo '  X gitlab.example.com has not been authenticated with glab' >&2; exit 1", ""},
		"nothing":     {"true", "exit 1", ""},
		"auth status": {"true", "echo '  ✓ Token: glpat-of-status' >&2", "glpat-of-status"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			bin := filepath.Join(t.TempDir(), "glab")
			noErr(t, os.WriteFile(bin, []byte("#!/bin/sh\necho '"+notice+"' >&2\nif [ \"$1\" = config ]; then "+tc.get+"; else "+tc.status+"; fi\n"), 0o700))
			c := &gitLabClient{lookPath: func(string) (string, error) { return bin, nil }, run: runGitLabHelper, getenv: func(string) string { return "" }}
			if got := c.glabToken(t.Context(), "gitlab.example.com", t.TempDir()); got != tc.want {
				t.Fatalf("token = %q, want %q", got, tc.want)
			}
		})
	}
}
