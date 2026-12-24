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

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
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

func TestGlabStatusOfTheRightGitLab(t *testing.T) {
	t.Parallel()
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
	// The port of the default host is asked too, with glab's sign-in for it.
	t.Run("port", func(t *testing.T) {
		t.Parallel()
		api := glabStatusClient(t, glabStatusFixture)
		api.getenv = func(string) string { return "" }
		tools(map[string]string{"glab config get host": "gitlab.example.test:8443\n", "glab config get user --host gitlab.example.test:8443": "alex\n", "glab config get token --host gitlab.example.test:8443": codehosttest.Token + "\n"})(api)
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
	t.Run("github", func(t *testing.T) {
		t.Parallel()
		api := glabStatusClient(t, glabStatusFixture)
		got := glabStatusManager(t, api).checkGlabStatus(t.Context(), glabTestRepo(t, "https://github.com/group/repo.git"))
		if got.Hostname != "" || got.Authenticated || !strings.Contains(got.Message, "origin") {
			t.Fatalf("status = %+v", got)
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
