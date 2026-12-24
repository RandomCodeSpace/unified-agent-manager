package web

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

var glabStatusFixture = map[string]string{
	"api/v4/user":                        `{"id":7,"username":"alex","name":"Alex Morgan","email":"private@example.test","token":"glpat-private"}`,
	"api/v4/personal_access_tokens/self": `{"id":4,"scopes":["api","read_repository"],"expires_at":"2027-01-31","token":"glpat-private"}`,
	"api/v4/projects/group%2Fsub%2Frepo": `{"id":12,"permissions":{"project_access":{"access_level":20},"group_access":{"access_level":40}}}`,
}

// glabStatusClient serves routes (path under the host, body) to
// codehosttest.Token; other paths are 404s with a body naming a secret. The
// default instance is GITLAB_HOST=gitlab.example.test.
func glabStatusClient(t *testing.T, routes map[string]string) *gitLabClient {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("PRIVATE-TOKEN") != codehosttest.Token && r.Header.Get("Authorization") != "Bearer "+codehosttest.Token {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		body, ok := routes[strings.TrimPrefix(r.URL.RequestURI(), "/")]
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			_, _ = io.WriteString(w, `{"message":"glpat-private diagnostic"}`)
			return
		}
		_, _ = io.WriteString(w, body)
	}))
	t.Cleanup(srv.Close)
	c := gitLabTestClient(srv)
	getenv := c.getenv
	c.getenv = func(name string) string {
		if name == "GITLAB_HOST" {
			return "gitlab.example.test"
		}
		return getenv(name)
	}
	return c
}

func glabStatusManager(t *testing.T, api *gitLabClient) *Manager {
	t.Helper()
	m := NewManager(openTestStore(t), nil)
	m.useGitLab(t, api)
	return m
}

func TestGlabStatusDefaultAndProject(t *testing.T) {
	t.Parallel()
	m := glabStatusManager(t, glabStatusClient(t, glabStatusFixture))
	for _, dir := range []string{"", glabTestRepo(t, "git@gitlab.example.test:group/sub/repo.git")} {
		got := m.checkGlabStatus(t.Context(), dir)
		if got.Installed || got.AuthSource != "env" || !got.Authenticated || got.Hostname != "gitlab.example.test" || got.Username != "alex" || got.CheckedAt.IsZero() {
			t.Fatalf("status = %+v", got)
		}
		if got.Token == nil || len(got.Token.Scopes) != 2 || got.Token.ExpiresAt == nil || *got.Token.ExpiresAt != "2027-01-31" {
			t.Fatalf("token metadata = %+v", got.Token)
		}
		if dir != "" && (got.Project == nil || !got.Project.Readable || got.Project.Path != "group/sub/repo" || got.Project.AccessLevel != 40) {
			t.Fatalf("project = %+v", got.Project)
		}
		b, err := json.Marshal(got)
		if err != nil || strings.Contains(string(b), "private") || strings.Contains(string(b), codehosttest.Token) {
			t.Fatal("status returned private fields or could not be encoded")
		}
	}
}

func TestGlabStatusUnknownMetadataAndProjectAccess(t *testing.T) {
	t.Parallel()
	m := glabStatusManager(t, glabStatusClient(t, map[string]string{"api/v4/user": `{"id":7,"username":"alex"}`}))
	got := m.checkGlabStatus(t.Context(), glabTestRepo(t, "https://gitlab.example.test/group/repo.git"))
	if !got.Authenticated || got.Token != nil || got.Project == nil || got.Project.Readable || got.Project.AccessLevel != 0 {
		t.Fatalf("unknown access must stay unknown: %+v", got)
	}
	b, _ := json.Marshal(got)
	if strings.Contains(string(b), "private") {
		t.Fatal("GitLab diagnostic escaped into status")
	}
}

func TestGlabStatusOAuthMetadata(t *testing.T) {
	t.Parallel()
	for _, owner := range []string{"7", "8"} {
		t.Run(owner, func(t *testing.T) {
			t.Parallel()
			m := glabStatusManager(t, glabStatusClient(t, map[string]string{
				"api/v4/user":      `{"id":7,"username":"alex"}`,
				"oauth/token/info": `{"resource_owner_id":` + owner + `,"scope":["api","write_repository"],"expires_in":7200}`,
			}))
			got := m.checkGlabStatus(t.Context(), "")
			if !got.Authenticated {
				t.Fatal("OAuth account not recognized")
			}
			if owner != "7" {
				if got.Token != nil {
					t.Fatal("returned another account's token metadata")
				}
				return
			}
			if got.Token == nil || len(got.Token.Scopes) != 2 || got.Token.ExpiresAt == nil {
				t.Fatalf("OAuth metadata = %+v", got.Token)
			}
			expires, err := time.Parse(time.RFC3339, *got.Token.ExpiresAt)
			if err != nil || time.Until(expires) < 119*time.Minute || time.Until(expires) > 121*time.Minute {
				t.Fatalf("OAuth expiry = %v, %v", expires, err)
			}
		})
	}
}

func TestGlabStatusUnavailable(t *testing.T) {
	t.Parallel()
	t.Run("no-credentials", func(t *testing.T) {
		t.Parallel()
		api := glabStatusClient(t, glabStatusFixture)
		api.getenv = func(name string) string { return map[string]string{"GITLAB_HOST": "gitlab.example.test"}[name] }
		got := glabStatusManager(t, api).checkGlabStatus(t.Context(), "")
		if got.Installed || got.Authenticated || got.AuthSource != codehost.SourceNone || got.Hostname != "gitlab.example.test" || !strings.Contains(got.Message, "No GitLab credentials") {
			t.Fatalf("status = %+v", got)
		}
	})
	t.Run("authentication", func(t *testing.T) {
		t.Parallel()
		api := glabStatusClient(t, glabStatusFixture)
		api.getenv = func(name string) string {
			return map[string]string{"GITLAB_HOST": "gitlab.example.test", "GITLAB_TOKEN": "glpat-wrong-private"}[name]
		}
		got := glabStatusManager(t, api).checkGlabStatus(t.Context(), "")
		if got.Authenticated || got.Username != "" || !strings.Contains(got.Message, "did not accept") || strings.Contains(got.Message, "private") {
			t.Fatalf("status = %+v", got)
		}
	})
	t.Run("invalid-default", func(t *testing.T) {
		t.Parallel()
		api := glabStatusClient(t, glabStatusFixture)
		api.getenv = func(name string) string {
			return map[string]string{"GITLAB_HOST": "https://token@gitlab.example.test/?secret=value", "GITLAB_TOKEN": codehosttest.Token}[name]
		}
		got := glabStatusManager(t, api).checkGlabStatus(t.Context(), "")
		if got.Hostname != "" || got.Authenticated || !strings.Contains(got.Message, "No GitLab instance") {
			t.Fatalf("status = %+v", got)
		}
	})
	t.Run("glab-default", func(t *testing.T) {
		t.Parallel()
		api := glabStatusClient(t, glabStatusFixture)
		getenv := api.getenv
		api.getenv = func(name string) string {
			if name == "GITLAB_HOST" {
				return ""
			}
			return getenv(name)
		}
		api.lookPath = func(string) (string, error) { return "/usr/bin/glab", nil }
		// The environment's token reaches glab's default only as a configured host.
		api.hosts = func() []store.WebGitLabHost { return []store.WebGitLabHost{{Host: "gitlab.example.test"}} }
		api.run = func(_ context.Context, _, _ string, _ []string, _ string, args ...string) (string, error) {
			if strings.Join(args, " ") == "config get host" {
				return "gitlab.example.test\n", nil
			}
			return "", errors.New("unexpected glab call")
		}
		got := glabStatusManager(t, api).checkGlabStatus(t.Context(), "")
		if !got.Installed || !got.Authenticated || got.Hostname != "gitlab.example.test" {
			t.Fatalf("status = %+v", got)
		}
	})
	// Outside a project, a host with a port is asked on it, with glab's sign-in
	// for it.
	t.Run("port", func(t *testing.T) {
		t.Parallel()
		api := glabStatusClient(t, glabStatusFixture)
		api.getenv = func(string) string { return "" }
		api.lookPath = func(string) (string, error) { return "/usr/bin/glab", nil }
		api.run = func(_ context.Context, _, _ string, _ []string, _ string, args ...string) (string, error) {
			return map[string]string{
				"config get host": "gitlab.example.test:8443\n",
				"config get user --host gitlab.example.test:8443":  "alex\n",
				"config get token --host gitlab.example.test:8443": codehosttest.Token + "\n",
			}[strings.Join(args, " ")], nil
		}
		got := glabStatusManager(t, api).checkGlabStatus(t.Context(), "")
		if !got.Authenticated || got.Hostname != "gitlab.example.test:8443" || got.AuthSource != "glab" {
			t.Fatalf("status = %+v", got)
		}
	})
	// A project that was found by the settings glab had before is looked for again.
	t.Run("new settings", func(t *testing.T) {
		t.Parallel()
		m := glabStatusManager(t, glabStatusClient(t, glabStatusFixture))
		gate, err := m.host.Repo(t.Context(), glabTestRepo(t, "git@gitlab.example.test:group/sub/repo.git"))
		noErr(t, err)
		if _, err := gate.Find(t.Context()); err != nil || gate.Known().ID != 12 {
			t.Fatalf("found = %+v, %v", gate.Known(), err)
		}
		m.checkGlabStatus(t.Context(), "")
		if got := gate.Known(); got.ID != 0 {
			t.Fatalf("kept %+v", got)
		}
	})
	// Without a sign-in for the port the message names the command for it.
	t.Run("port without sign-in", func(t *testing.T) {
		t.Parallel()
		api := glabStatusClient(t, glabStatusFixture)
		api.getenv = func(name string) string { return map[string]string{"GITLAB_HOST": "gitlab.example.test:8443"}[name] }
		tools(map[string]string{"glab config get user --host gitlab.example.test": "alex\n", "glab config get token --host gitlab.example.test": codehosttest.Token + "\n"})(api)
		if got := glabStatusManager(t, api).checkGlabStatus(t.Context(), ""); got.Authenticated || !strings.Contains(got.Message, "glab auth login --hostname gitlab.example.test:8443 ") {
			t.Fatalf("status = %+v", got)
		}
	})
	// Two projects on two ports of a host: the one asked about is checked.
	t.Run("project on the port", func(t *testing.T) {
		t.Parallel()
		api := glabStatusClient(t, glabStatusFixture)
		m := glabStatusManager(t, api)
		m.projects = map[string]*Project{}
		for id, remote := range map[string]string{"a": "https://gitlab.example.test:9443/group/repo.git", "b": "https://gitlab.example.test:8443/group/repo.git"} {
			m.projects[id] = &Project{ID: id, Dir: glabTestRepo(t, remote)}
		}
		if gate, ok := m.gitLabProjectForHost(t.Context(), "gitlab.example.test:8443"); !ok || gate.URL() != "https://gitlab.example.test:8443/group/repo" {
			t.Errorf("project = %+v", gate)
		}
		if gate, ok := m.gitLabProjectForHost(t.Context(), "gitlab.example.test"); ok {
			t.Errorf("a project on another port = %+v", gate)
		}
	})
	// What is not about the credential is not said of it.
	t.Run("no-answer", func(t *testing.T) {
		t.Parallel()
		for status, want := range map[int]string{
			http.StatusBadGateway: "GitLab could not complete the request (status 502). Try again later.",
			http.StatusOK:         codehost.ErrPage.Error() + ".",
			http.StatusForbidden:  "GitLab did not accept the credential.",
		} {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("Content-Type", "text/html")
				w.WriteHeader(status)
				_, _ = io.WriteString(w, "<html></html>")
			}))
			t.Cleanup(srv.Close)
			if got := glabStatusManager(t, gitLabTestClient(srv)).checkGlabStatus(t.Context(), ""); got.Authenticated || !strings.HasPrefix(got.Message, want) {
				t.Errorf("%d: status = %+v", status, got)
			}
		}
	})
	t.Run("github", func(t *testing.T) {
		t.Parallel()
		api := glabStatusClient(t, glabStatusFixture)
		got := glabStatusManager(t, api).checkGlabStatus(t.Context(), glabTestRepo(t, "https://github.com/group/repo.git"))
		if got.Hostname != "" || got.Authenticated || !strings.Contains(got.Message, "origin") {
			t.Fatalf("status = %+v", got)
		}
	})
	t.Run("cancelled", func(t *testing.T) {
		t.Parallel()
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		if got := glabStatusManager(t, glabStatusClient(t, glabStatusFixture)).checkGlabStatus(ctx, ""); got.Authenticated {
			t.Fatal("cancelled check claimed authentication")
		}
	})
}

func TestGlabStatusRoute(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{Assets: fstest.MapFS{"index.html": {Data: []byte("test")}}})
	ts.m.useGitLab(t, glabStatusClient(t, glabStatusFixture))
	if w := ts.do(http.MethodGet, "/api/glab", ""); w.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated route = %d", w.Code)
	}
	if w := ts.do(http.MethodGet, "/api/glab?project_id=missing", "", withCookie(ts)); w.Code != http.StatusNotFound {
		t.Fatalf("missing project = %d", w.Code)
	}
	p, err := ts.m.AddProject(glabTestRepo(t, "https://gitlab.example.test/group/sub/repo.git"), "GitLab fixture")
	if err != nil {
		t.Fatal(err)
	}
	w := ts.do(http.MethodGet, "/api/glab?project_id="+p.ID, "", withCookie(ts))
	if w.Code != http.StatusOK || w.Header().Get("Cache-Control") != "no-store" || !strings.Contains(w.Body.String(), `"access_level":40`) || !strings.Contains(w.Body.String(), `"auth_source":"env"`) {
		t.Fatalf("project route = %d %s", w.Code, w.Body)
	}
}
