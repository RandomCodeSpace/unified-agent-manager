package web

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/cards"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/charts"
)

// saveRawSettings puts keys into the stored web settings as an earlier
// version wrote them.
func saveRawSettings(t *testing.T, st *store.Store, keys string) {
	t.Helper()
	noErr(t, st.Update(func(cfg *store.Config) error { cfg.WebSettings.SendDefault = store.WebSendQueue; return nil }))
	data, err := os.ReadFile(st.Path())
	noErr(t, err)
	var file map[string]json.RawMessage
	noErr(t, json.Unmarshal(data, &file))
	settings := strings.TrimSpace(string(file["web_settings"]))
	file["web_settings"] = json.RawMessage(strings.TrimSuffix(settings, "}") + "," + keys + "}")
	data, err = json.Marshal(file)
	noErr(t, err)
	noErr(t, os.WriteFile(st.Path(), data, 0o600))
}

// The tool settings without a control have one fixed value: a file that
// still has the other value loads, every Thread gets the fixed one, PATCH
// refuses the names and the next save drops the keys.
func TestToolSettingsWithoutAControlAreFixed(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	saveRawSettings(t, st, `"tools_on_demand":false,"tool_programs":true,"repo_tool":true,"github_mcp":true,"check_digest":false,"uam_tools_on_demand":false`)
	prov := agenttest.NewProvider("fake", allCaps)
	m := startManager(t, st, prov)
	_, conv := createSession(t, m, prov)
	var onDemand []string
	for _, tool := range conv.Request().Tools {
		if tool.OnDemand {
			onDemand = append(onDemand, tool.Name)
		}
	}
	if !slices.Equal(onDemand, []string{createTaskToolName, addProjectToolName, charts.ToolName, publishToolName, cards.ToolName}) {
		t.Fatalf("on demand %v of %v", onDemand, toolNames(conv.Request().Tools))
	}
	// The tools' own definitions are untouched for the next Thread.
	if createTaskTool.OnDemand || cards.Tool.OnDemand {
		t.Fatal("opening a Thread changed the shared tool definitions")
	}
	if slices.Contains(toolNames(conv.Request().Tools), "uam_repo") {
		t.Fatal("the removed repository tool is offered")
	}
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m}
	for _, key := range []string{"tools_on_demand", "tool_programs", "repo_tool", "github_mcp", "check_digest", "uam_tools_on_demand", "worktrees_dir"} {
		if w := ts.do(http.MethodPatch, "/api/settings", `{"`+key+`":true}`, withCookie(ts)); w.Code != http.StatusBadRequest {
			t.Errorf("PATCH %s = %d %s", key, w.Code, w.Body)
		}
		if w := ts.do(http.MethodGet, "/api/settings", "", withCookie(ts)); strings.Contains(w.Body.String(), `"`+key+`"`) {
			t.Errorf("GET settings has %s: %s", key, w.Body)
		}
	}
	if w := ts.do(http.MethodPatch, "/api/settings", `{"send_default":"steer"}`, withCookie(ts)); w.Code != http.StatusOK {
		t.Fatalf("PATCH send_default = %d %s", w.Code, w.Body)
	}
	data, err := os.ReadFile(st.Path())
	noErr(t, err)
	for _, key := range []string{"tools_on_demand", "tool_programs", "repo_tool", "github_mcp", "check_digest"} {
		if strings.Contains(string(data), key) {
			t.Errorf("the saved file still has %s", key)
		}
	}
}

// A worktrees folder an earlier version saved is still listed, and a save of
// other settings keeps it.
func TestSavedWorktreesFolderStaysListed(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	dir, older := t.TempDir(), t.TempDir()
	saveRawSettings(t, st, `"worktrees_dir":"`+dir+`","worktree_roots":["`+older+`"]`)
	m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	send := store.WebSendSteer
	_, err := m.UpdateSettings(SettingsPatch{SendDefault: &send})
	noErr(t, err)
	for _, want := range []string{dir, older} {
		if roots := m.worktreeRoots(); !slices.Contains(roots, filepath.Clean(want)) {
			t.Fatalf("worktree roots %q miss %q", roots, want)
		}
	}
	cfg, err := st.Load()
	noErr(t, err)
	if cfg.WebSettings.WorktreesDir != dir || !slices.Equal(cfg.WebSettings.WorktreeRoots, []string{older}) {
		t.Fatalf("saved %q and %q", cfg.WebSettings.WorktreesDir, cfg.WebSettings.WorktreeRoots)
	}
}
