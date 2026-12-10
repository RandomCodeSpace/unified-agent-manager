package web

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// The rarely used uam tools are sent with every request until Settings
// turns on-demand loading on; then a Thread opened afterwards marks exactly
// those tools for the provider's tool search.
func TestUAMToolsOnDemandSetting(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	prov := agenttest.NewProvider("fake", allCaps)
	m := startManager(t, st, prov)
	onDemand := func(conv *agenttest.Conversation) []string {
		var names []string
		for _, tool := range conv.Request().Tools {
			if tool.OnDemand {
				names = append(names, tool.Name)
			}
		}
		return names
	}
	_, conv := createSession(t, m, prov)
	if got := onDemand(conv); m.Settings().UAMToolsOnDemand || got != nil {
		t.Fatalf("default = %v, on demand %v", m.Settings().UAMToolsOnDemand, got)
	}
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m}
	patch := func(body string, want int) string {
		t.Helper()
		w := ts.do(http.MethodPatch, "/api/settings", body, withCookie(ts))
		if w.Code != want {
			t.Fatalf("PATCH %s = %d %s, want %d", body, w.Code, w.Body, want)
		}
		return strings.TrimSpace(w.Body.String())
	}
	for _, body := range []string{`{"uam_tools_on_demand":null}`, `{"uam_tools_on_demand":"true"}`} {
		if got := patch(body, http.StatusBadRequest); !strings.Contains(got, "uam_tools_on_demand must be true or false") {
			t.Fatalf("PATCH %s = %s", body, got)
		}
	}
	if got := patch(`{"uam_tools_on_demand":false}`, http.StatusOK); strings.Contains(got, "uam_tools_on_demand") {
		t.Fatalf("PATCH uam_tools_on_demand false = %s", got)
	}
	if got := patch(`{"uam_tools_on_demand":true}`, http.StatusOK); !strings.Contains(got, `"uam_tools_on_demand":true`) {
		t.Fatalf("PATCH uam_tools_on_demand true = %s", got)
	}
	if cfg, err := st.Load(); err != nil || !cfg.WebSettings.UAMToolsOnDemand {
		t.Fatalf("turned on: stored %v, %v", cfg.WebSettings.UAMToolsOnDemand, err)
	}
	_, conv = createSession(t, m, prov)
	if got := onDemand(conv); !slices.Equal(got, []string{createTaskToolName, publishToolName, formToolName, surfaceToolName}) {
		t.Fatalf("on: on demand %v of %v", got, toolNames(conv.Request().Tools))
	}
	// A mind map run's prompt calls uam_mindmap by name, so it is never deferred.
	if onDemandTools[mindMapToolName] {
		t.Fatal("uam_mindmap is deferred")
	}
	// The tools' own definitions are untouched for the next Thread.
	if createTaskTool.OnDemand || formTool.OnDemand {
		t.Fatal("the setting changed the shared tool definitions")
	}
	noErr(t, m.Shutdown(context.Background()))
	if !startManager(t, st, agenttest.NewProvider("fake", allCaps)).Settings().UAMToolsOnDemand {
		t.Fatal("the setting was lost across a restart")
	}
}
