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
	"sync/atomic"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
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
		"https on a port, signed in on the usual one": {"https://" + port + "/team/sub/app.git", config{host: {"user": "dev"}},
			"team/sub/app", port, "https://" + port, "https://" + port + "/team/sub/app"},
		"https on another port than glab's": {"https://" + host + ":9999/team/sub/app.git", config{host: {"user": "dev", "api_host": port}},
			"team/sub/app", host + ":9999", "https://" + host + ":9999", "https://" + host + ":9999/team/sub/app"},
		"https on the usual port, by its number": {"https://" + host + ":443/team/sub/app.git", config{host: {"user": "dev"}},
			"team/sub/app", host, "https://" + host + ":443", "https://" + host + "/team/sub/app"},
		"in clear on a port of this machine": {"http://localhost:9999/team/app.git", config{"localhost": {"user": "dev"}},
			"team/app", "localhost:9999", "http://localhost:9999", "https://localhost:9999/team/app"},
		"in clear on this machine, signed in so": {"http://localhost/team/app.git", config{"localhost": {"user": "dev", "api_protocol": "http"}},
			"team/app", "localhost", "http://localhost", "https://localhost/team/app"},
		"in clear on this machine, not signed in so": {"http://localhost/team/app.git", config{"localhost": {"user": "dev"}},
			"team/app", "localhost:80", "http://localhost", "https://localhost:80/team/app"},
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
		"ssh on a port, a group named as the folder": {"ssh://git@" + host + ":2222/gitlab/team/app.git", config{host: {"user": "dev", "subfolder": "gitlab"}},
			"gitlab/team/app", host, "https://" + host + "/gitlab", "https://" + host + "/gitlab/team/app"},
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
// service's own goes to GITLAB_HOST as it is written, never to another port of it.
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
		{port, port, true}, {"https://" + port + "/", port, true}, {port, "gitlab.example.com", false}, {"gitlab.example.com", port, false}, {"gitlab.example.com:443", "gitlab.example.com", true},
		{port, "gitlab.example.com:9443", false}, {port, "gitlab.com", false}, {"", "gitlab.com", true}, {"https://x@" + port, port, false},
	} {
		c.getenv = func(name string) string { return map[string]string{"GITLAB_HOST": tc.env}[name] }
		if got := c.envHost(tc.host); got != tc.want {
			t.Errorf("GITLAB_HOST=%q: the token may go to %s = %v", tc.env, tc.host, got)
		}
	}
}

// A sign-in is for one host and port: no source gives the one of the usual port
// to a remote with another. The reason names the command that signs in there.
func TestGitLabSignInStaysOnItsPort(t *testing.T) {
	t.Parallel()
	const host = "gitlab.example.com"
	for name, setup := range map[string]func(c *gitLabClient, at string){
		"glab": func(c *gitLabClient, at string) {
			tools(map[string]string{"glab config get user --host " + at: "dev\n", "glab config get token --host " + at: gitLabFakeToken + "\n"})(c)
		},
		"a token in Settings": func(c *gitLabClient, at string) {
			c.hosts = func() []store.WebGitLabHost { return []store.WebGitLabHost{{Host: at, Token: gitLabFakeToken}} }
		},
		"the environment": func(c *gitLabClient, at string) {
			c.getenv = func(name string) string {
				return map[string]string{"GITLAB_HOST": at, "GITLAB_TOKEN": gitLabFakeToken}[name]
			}
		},
		"a credential helper": func(c *gitLabClient, at string) {
			c.run = func(_ context.Context, _, stdin string, _ []string, _ string, _ ...string) (string, error) {
				if stdin != "protocol=https\nhost="+at+"\n\n" {
					return "", errors.New("no credential")
				}
				return "username=me\npassword=" + gitLabFakeToken + "\n", nil
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			for _, tc := range []struct{ signedIn, remote, refused string }{
				{host, "https://" + host + "/team/app.git", ""},
				{host, "https://" + host + ":9999/team/app.git", host + ":9999"},
				{host + ":9999", "https://" + host + ":9999/team/app.git", ""},
				{host + ":9999", "https://" + host + ":8443/team/app.git", host + ":8443"},
				{host + ":9999", "git@" + host + ":team/app.git", host},
				{"localhost", "http://localhost:9999/team/app.git", "localhost:9999"},
			} {
				c := newGitLabClient(nil)
				var asked []string
				c.http = &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
					asked = append(asked, r.URL.Host)
					return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader("{}"))}, nil
				})}
				c.getenv = func(string) string { return "" }
				c.lookPath = func(string) (string, error) { return "", errors.New("not installed") }
				c.run = func(context.Context, string, string, []string, string, ...string) (string, error) {
					return "", errors.New("no credential")
				}
				setup(c, tc.signedIn)
				gate, _ := glabOriginFromRemote(t.TempDir(), tc.remote)
				gate.api = c
				var got any
				_, err := gitLabGetJSON(t.Context(), gate.placed(t.Context()), "user", &got)
				if tc.refused == "" {
					if err != nil || len(asked) != 1 {
						t.Errorf("signed in to %s, %s: %v, asked %q", tc.signedIn, tc.remote, err, asked)
					}
				} else if len(asked) > 0 || !errors.Is(err, errGitLabNoCredentials) || !strings.Contains(err.Error(), "glab auth login --hostname "+tc.refused+",") {
					t.Errorf("signed in to %s, %s: %v, asked %q", tc.signedIn, tc.remote, err, asked)
				}
			}
		})
	}
}

// An ssh remote does not say on which of the known GitLab hosts its project is.
// Each is asked at its own address and with its own token, also when glab has the
// same host twice.
func TestGitLabHostsKnownToGlabKeepTheirTokens(t *testing.T) {
	t.Parallel()
	const plain, port = "git.corp.example", "git.corp.example:8443"
	for name, tc := range map[string]struct {
		said map[string]string
		at   map[string]string // the token each address may get
		base string
	}{
		"two sign-ins": {map[string]string{
			"config get host": port, "config get user --host " + port: "dev", "config get token --host " + port: "glpat-of-the-port",
			"config get user --host " + plain: "dev", "config get token --host " + plain: "glpat-of-the-host", "config get api_host --host " + plain: "other.corp.example",
		}, map[string]string{port: "glpat-of-the-port", "other.corp.example": "glpat-of-the-host"}, "https://" + port},
		"a port and a subfolder": {map[string]string{
			"config get host": port, "config get user --host " + port: "dev", "config get token --host " + port: "glpat-of-the-port", "config get subfolder --host " + port: "gitlab",
		}, map[string]string{port + "/gitlab": "glpat-of-the-port"}, "https://" + port + "/gitlab"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			c := newGitLabClient(nil)
			c.getenv = func(string) string { return "" }
			said := map[string]string{}
			for k, v := range tc.said {
				said["glab "+k] = v + "\n"
			}
			tools(said)(c)
			c.http = &http.Client{Transport: roundTrip(func(r *http.Request) (*http.Response, error) {
				at, path, _ := strings.Cut(r.URL.Host+r.URL.EscapedPath(), "/api/v4/")
				if token := r.Header.Get("PRIVATE-TOKEN"); tc.at[at] != token {
					t.Errorf("%s got %q", at, token)
				}
				status, body := http.StatusNotFound, "{}"
				if "https://"+at == tc.base && path == "projects/group%2Fproject" {
					status, body = http.StatusOK, `{"id":4,"web_url":"`+tc.base+`/group/project","ssh_url_to_repo":"git@ssh.corp.example:group/project.git"}`
				}
				return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
			})}
			g := glabGovernor{api: c}
			gate, ok := g.origin(t.Context(), glabTestRepo(t, "git@ssh.corp.example:group/project.git"))
			if gate, _ = g.withWeb(t.Context(), gate); !ok || gate.base != tc.base || gate.glabHost() != port || gate.Web != tc.base+"/group/project" {
				t.Fatalf("found = %+v", gate)
			}
			// The commands of a Ship go by the same name.
			if gate.repoArg() != "https://"+port+"/group/project" {
				t.Fatalf("--repo %s", gate.repoArg())
			}
		})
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
