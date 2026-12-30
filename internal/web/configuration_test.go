package web

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func configurationManager(t *testing.T) *Manager {
	t.Helper()
	return &Manager{
		homeDir:     t.TempDir(),
		copilotHome: filepath.Join(t.TempDir(), ".copilot"),
		projects:    map[string]*Project{"project": {ID: "project", Dir: t.TempDir()}},
		settings:    Settings{Terminal: true},
	}
}

// UAM doesn't edit Copilot's agent, skill, hook or instruction files, so the
// service has no route that reads, drafts, installs or changes them.
func TestConfigurationFileRoutesAreGone(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{Assets: staticAssets()})
	ts.m.mu.Lock()
	ts.m.homeDir = t.TempDir()
	ts.m.copilotHome = filepath.Join(t.TempDir(), ".copilot")
	ts.m.mu.Unlock()
	for _, route := range []struct{ method, path, body string }{
		{http.MethodGet, "/api/configuration", ""},
		{http.MethodGet, "/api/configuration/agents/reviewer", ""},
		{http.MethodPost, "/api/configuration/agents/draft", `{"brief":"Review changes"}`},
		{http.MethodPost, "/api/configuration/skills/list", `{"source":"owner/skills"}`},
		{http.MethodPost, "/api/configuration/skills/install", `{"source":"owner/skills","skills":["review"]}`},
		{http.MethodPost, "/api/configuration/skills/global-disabled", `{"name":"review","disabled":true}`},
		{http.MethodPut, "/api/configuration/instructions/copilot-instructions", `{"content":"Be brief.","revision":""}`},
		{http.MethodDelete, "/api/configuration/agents/reviewer", `{"revision":"1"}`},
	} {
		if w := ts.do(route.method, route.path, route.body, withCookie(ts)); w.Code != http.StatusNotFound {
			t.Errorf("%s %s = %d, want %d", route.method, route.path, w.Code, http.StatusNotFound)
		}
	}
	for _, route := range registeredRoutes(t) {
		if _, path, _ := strings.Cut(route, " "); path == "/api/configuration" || strings.HasPrefix(path, "/api/configuration/") {
			t.Errorf("%s is registered", route)
		}
	}
	if entries, err := os.ReadDir(ts.m.copilotHome); err == nil && len(entries) > 0 {
		t.Errorf("a request wrote to the Copilot folder: %v", entries)
	}
}
