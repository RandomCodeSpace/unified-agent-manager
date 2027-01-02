package web

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The default has room to grow in Settings, and is kept as no text at all.
func TestAgentPromptSetting(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	ts.want(t, http.StatusBadRequest, http.MethodPatch, "/api/settings", `{"agent_prompt":"`+strings.Repeat("é", maxAgentPromptRunes+1)+`"}`, withCookie(ts))
	longer, err := json.Marshal(map[string]string{"agent_prompt": defaultAgentPrompt + "\n\n# More\n" + strings.Repeat("é", 4000)})
	noErr(t, err)
	if w := ts.do(http.MethodPatch, "/api/settings", string(longer), withCookie(ts)); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `# More`) {
		t.Fatalf("a longer text = %d %.200s", w.Code, w.Body)
	}
	same, err := json.Marshal(map[string]string{"agent_prompt": defaultAgentPrompt + "\n"})
	noErr(t, err)
	if w := ts.do(http.MethodPatch, "/api/settings", string(same), withCookie(ts)); w.Code != http.StatusOK || strings.Contains(w.Body.String(), `"agent_prompt"`) {
		t.Fatalf("the default = %d %.200s", w.Code, w.Body)
	}
}

// Settings starts the editor with the default; the browser's copy must match.
func TestAgentPromptDefaultMirroredInUI(t *testing.T) {
	t.Parallel()
	data, err := os.ReadFile(filepath.Join("..", "..", "web", "packages", "ui", "src", "api", "agent-prompt.ts"))
	if err != nil {
		t.Skip(err)
	}
	if !strings.Contains(strings.ReplaceAll(string(data), "\r\n", "\n"), "export const DEFAULT_AGENT_PROMPT = `"+strings.ReplaceAll(defaultAgentPrompt, "${", `\${`)+"`;") {
		t.Fatal("DEFAULT_AGENT_PROMPT in api/agent-prompt.ts differs from defaultAgentPrompt")
	}
}
