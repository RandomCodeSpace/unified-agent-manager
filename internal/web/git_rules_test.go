package web

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestGitRules(t *testing.T) {
	t.Parallel()
	rules, provider := Settings{}.gitRules()
	if provider || !strings.HasPrefix(rules, "Commit messages:\n"+defaultCommitPrompt+"\n\nPull and merge requests:\n"+defaultMRPrompt+"\n\n") || !strings.Contains(rules, "no Co-authored-by trailer") {
		t.Fatalf("defaults = %v %q", provider, rules)
	}
	rules, provider = Settings{CommitPrompt: "One line.", GitLabMRPrompt: "Two lines.", CoAuthor: store.WebCoAuthor{Enabled: true, Name: "Ada <ada@example.com>"}}.gitRules()
	if provider || !strings.HasPrefix(rules, "Commit messages:\nOne line.\n\nPull and merge requests:\nTwo lines.\n\n") || !strings.Contains(rules, `"Co-authored-by: Ada <ada@example.com>"`) {
		t.Fatalf("named = %v %q", provider, rules)
	}
	// Without a name the provider adds its own trailer.
	rules, provider = Settings{CoAuthor: store.WebCoAuthor{Enabled: true}}.gitRules()
	if !provider || strings.Contains(rules, "Co-authored-by") {
		t.Fatalf("provider's = %v %q", provider, rules)
	}
}

func TestGitRulesSettings(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	for _, body := range []string{`{"commit_prompt":null}`, `{"commit_prompt":3}`, `{"commit_prompt":"` + strings.Repeat("é", maxMRPromptRunes+1) + `"}`,
		`{"coauthor":null}`, `{"coauthor":"Ada"}`, `{"coauthor":{"enabled":true,"name":"Ada\nSigned-off-by: x"}}`, `{"coauthor":{"name":"` + strings.Repeat("a", maxCoAuthorRunes+1) + `"}}`} {
		if w := ts.do(http.MethodPatch, "/api/settings", body, withCookie(ts)); w.Code != http.StatusBadRequest {
			t.Fatalf("%.40s = %d %s", body, w.Code, w.Body)
		}
	}
	if w := ts.do(http.MethodPatch, "/api/settings", `{"commit_prompt":" One line. ","coauthor":{"enabled":true,"name":" Ada <ada@example.com> "}}`, withCookie(ts)); w.Code != http.StatusOK ||
		!strings.Contains(w.Body.String(), `"commit_prompt":"One line."`) || !strings.Contains(w.Body.String(), `"coauthor":{"enabled":true,"name":"Ada \u003cada@example.com\u003e"}`) {
		t.Fatalf("set = %d %s", w.Code, w.Body)
	}
	cfg, err := ts.m.store.Load()
	if err != nil || cfg.WebSettings.CommitPrompt != "One line." || cfg.WebSettings.CoAuthor != (store.WebCoAuthor{Enabled: true, Name: "Ada <ada@example.com>"}) {
		t.Fatalf("stored=%+v err=%v", cfg.WebSettings, err)
	}
	// The default itself, or nothing, puts the default back; off is omitted.
	quoted, err := json.Marshal(defaultCommitPrompt)
	if err != nil {
		t.Fatal(err)
	}
	for _, body := range []string{`{"commit_prompt":"","coauthor":{}}`, `{"commit_prompt":` + string(quoted) + `,"coauthor":{"enabled":false}}`} {
		if _, err := ts.m.UpdateSettings(SettingsPatch{CommitPrompt: new("One line."), CoAuthor: &store.WebCoAuthor{Enabled: true}}); err != nil {
			t.Fatal(err)
		}
		if w := ts.do(http.MethodPatch, "/api/settings", body, withCookie(ts)); w.Code != http.StatusOK || strings.Contains(w.Body.String(), `"commit_prompt":`) || strings.Contains(w.Body.String(), `"coauthor":`) {
			t.Fatalf("reset = %d %s", w.Code, w.Body)
		}
	}
}

// The browser shows the default as the instructions' placeholder; its copy must match.
func TestCommitPromptDefaultMirroredInUI(t *testing.T) {
	t.Parallel()
	data, err := os.ReadFile(filepath.Join("..", "..", "web", "packages", "ui", "src", "api", "types-platform.ts"))
	if err != nil {
		t.Skip(err)
	}
	if !strings.Contains(string(data), "export const DEFAULT_COMMIT_PROMPT = `"+defaultCommitPrompt+"`;") {
		t.Fatal("DEFAULT_COMMIT_PROMPT in api/types-platform.ts differs from defaultCommitPrompt")
	}
}

func TestMRPromptSetting(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	for _, body := range []string{`{"gitlab_mr_prompt":null}`, `{"gitlab_mr_prompt":3}`, `{"gitlab_mr_prompt":"` + strings.Repeat("é", maxMRPromptRunes+1) + `"}`} {
		if w := ts.do(http.MethodPatch, "/api/settings", body, withCookie(ts)); w.Code != http.StatusBadRequest {
			t.Fatalf("%.40s = %d %s", body, w.Code, w.Body)
		}
	}
	if w := ts.do(http.MethodPatch, "/api/settings", `{"gitlab_mr_prompt":"  `+strings.Repeat("é", maxMRPromptRunes)+`  "}`, withCookie(ts)); w.Code != http.StatusOK {
		t.Fatalf("longest prompt = %d %s", w.Code, w.Body)
	}
	if w := ts.do(http.MethodPatch, "/api/settings", `{"gitlab_mr_prompt":"Be brief."}`, withCookie(ts)); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"gitlab_mr_prompt":"Be brief."`) {
		t.Fatalf("set = %d %s", w.Code, w.Body)
	}
	cfg, err := ts.m.store.Load()
	if err != nil || cfg.WebSettings.GitLabMRPrompt != "Be brief." {
		t.Fatalf("stored=%q err=%v", cfg.WebSettings.GitLabMRPrompt, err)
	}
	// The default itself, or nothing, puts the default back.
	quoted, err := json.Marshal(defaultMRPrompt)
	if err != nil {
		t.Fatal(err)
	}
	for _, body := range []string{`{"gitlab_mr_prompt":""}`, `{"gitlab_mr_prompt":` + string(quoted) + `}`} {
		if _, err := ts.m.UpdateSettings(SettingsPatch{GitLabMRPrompt: new("Be brief.")}); err != nil {
			t.Fatal(err)
		}
		if w := ts.do(http.MethodPatch, "/api/settings", body, withCookie(ts)); w.Code != http.StatusOK || strings.Contains(w.Body.String(), `"gitlab_mr_prompt":`) {
			t.Fatalf("reset = %d %s", w.Code, w.Body)
		}
	}
}

// The browser shows the default as the prompt's placeholder; its copy must match.
func TestMRPromptDefaultMirroredInUI(t *testing.T) {
	t.Parallel()
	data, err := os.ReadFile(filepath.Join("..", "..", "web", "packages", "ui", "src", "api", "types-platform.ts"))
	if err != nil {
		t.Skip(err)
	}
	if !strings.Contains(strings.ReplaceAll(string(data), "\r\n", "\n"), "export const DEFAULT_MR_PROMPT = `"+defaultMRPrompt+"`;") {
		t.Fatal("DEFAULT_MR_PROMPT in api/types-platform.ts differs from defaultMRPrompt")
	}
}
