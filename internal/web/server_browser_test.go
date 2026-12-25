package web

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/browser"
)

func TestServerBrowserSetting(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	project := addProject(t, m, t.TempDir())
	if m.Settings().ServerBrowser {
		t.Fatal("it is on by default")
	}
	_, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"server_browser": true}})
	noErr(t, err)
	sum, err := m.Create(CreateRequest{ProjectID: project, Provider: prov.Name()})
	noErr(t, err)
	conv := taskConv(t, prov, sum.ID)
	description := ""
	for _, tool := range conv.Request().Tools {
		if tool.Name == browser.ToolName {
			description = tool.Description
		}
	}
	if !strings.HasPrefix(description, "Use a Chrome on this server") {
		t.Fatalf("the tool says %q", description)
	}
	// The conversation has the browser on the server only. The owner's one, turned
	// on later instead of it, gets none of its calls.
	_, err = m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"server_browser": false, "my_browser": true}})
	noErr(t, err)
	res, err := conv.CallTool(t.Context(), agentapi.HostToolCall{Name: browser.ToolName, TaskID: sum.ID, CallID: mustUUID(t), Arguments: json.RawMessage(`{"steps":[{"do":"read"}]}`)})
	noErr(t, err)
	if !res.Failed || !strings.Contains(res.Text, "The browser on the server is turned off in Settings") {
		t.Fatalf("result = %+v", res)
	}
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m}
	if w := ts.do(http.MethodGet, "/api/server-browser", "", withCookie(ts)); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"runs":false`) {
		t.Errorf("state = %d %s", w.Code, w.Body)
	}
	if w := ts.do(http.MethodPost, "/api/server-browser/close", "", withCookie(ts)); w.Code != http.StatusNoContent {
		t.Errorf("close = %d %s", w.Code, w.Body)
	}
	c := core{m: m}
	c.SetServerBrowser(sum.ID, "Chrome", "Prices")
	if b := detail(t, m, sum.ID).SessionSummary; b.ServerBrowser != (ThreadBrowser{Name: "Chrome", Title: "Prices"}) || b.Browser != (ThreadBrowser{}) {
		t.Errorf("the summary has %+v and %+v", b.ServerBrowser, b.Browser)
	}
}
