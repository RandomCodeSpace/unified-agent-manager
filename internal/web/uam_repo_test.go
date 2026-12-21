package web

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// repoThread starts a Thread in dir with the repository tool on.
func repoThread(t *testing.T, m *Manager, prov *agenttest.Provider, dir string) (SessionSummary, *agenttest.Conversation) {
	t.Helper()
	on := true
	_, err := m.UpdateSettings(SettingsPatch{RepoTool: &on})
	noErr(t, err)
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, dir), Name: "task"})
	noErr(t, err)
	return sum, prov.Last()
}

func repoCallTool(t *testing.T, conv *agenttest.Conversation, args string) agentapi.HostToolResult {
	t.Helper()
	res, err := conv.CallTool(t.Context(), agentapi.HostToolCall{Name: repoToolName, Arguments: json.RawMessage(args)})
	noErr(t, err)
	return res
}

func repoJSONCall(t *testing.T, conv *agenttest.Conversation, args string) map[string]any {
	t.Helper()
	res := repoCallTool(t, conv, args)
	if res.Failed || !strings.HasPrefix(res.Text, uamDataPrefix) || len(res.Text) > repoMaxBytes {
		t.Fatalf("uam_repo %s: %d bytes, %+v", args, len(res.Text), res)
	}
	var out map[string]any
	noErr(t, json.Unmarshal([]byte(strings.TrimPrefix(res.Text, uamDataPrefix)), &out))
	return out
}

// The repository tool is off until Settings turns it on: only on is stored
// and returned, and a Thread opened afterwards gets the tool.
func TestRepoToolSetting(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	prov := agenttest.NewProvider("fake", allCaps)
	m := startManager(t, st, prov)
	_, conv := createSession(t, m, prov)
	if m.Settings().RepoTool || slices.Contains(toolNames(conv.Request().Tools), repoToolName) {
		t.Fatalf("default = %v, tools %v", m.Settings().RepoTool, toolNames(conv.Request().Tools))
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
	for _, body := range []string{`{"repo_tool":null}`, `{"repo_tool":"true"}`} {
		if got := patch(body, http.StatusBadRequest); !strings.Contains(got, "repo_tool must be true or false") {
			t.Fatalf("PATCH %s = %s", body, got)
		}
	}
	if got := patch(`{"repo_tool":false}`, http.StatusOK); strings.Contains(got, "repo_tool") {
		t.Fatalf("PATCH repo_tool false = %s", got)
	}
	if got := patch(`{"repo_tool":true}`, http.StatusOK); !strings.Contains(got, `"repo_tool":true`) {
		t.Fatalf("PATCH repo_tool true = %s", got)
	}
	if cfg, err := st.Load(); err != nil || !cfg.WebSettings.RepoTool {
		t.Fatalf("turned on: stored %v, %v", cfg.WebSettings.RepoTool, err)
	}
	_, conv = createSession(t, m, prov)
	if !slices.Contains(toolNames(conv.Request().Tools), repoToolName) {
		t.Fatalf("on: tools %v", toolNames(conv.Request().Tools))
	}
	// A Thread opened while it was on keeps the tool in its list; its calls
	// are refused once the setting is off.
	patch(`{"repo_tool":false}`, http.StatusOK)
	if res := repoCallTool(t, conv, `{"op":"checks"}`); !res.Failed || res.Text != "the owner turned the repository tool off with the saved repo_tool setting" {
		t.Fatalf("call after turning off = %+v", res)
	}
	patch(`{"repo_tool":true}`, http.StatusOK)
	noErr(t, m.Shutdown(context.Background()))
	if !startManager(t, st, agenttest.NewProvider("fake", allCaps)).Settings().RepoTool {
		t.Fatal("the setting was lost across a restart")
	}
}

// state reads the branch, the default branch's merge-base, the status, the
// diffstat, the commits and a sibling Thread's edit to a changed file.
func TestRepoState(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	repo := gitRepoFixture(t) // tracked.txt modified, sub/new file.txt untracked
	gitIn(t, repo, "update-ref", "refs/remotes/origin/main", "HEAD")
	gitIn(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	gitIn(t, repo, "checkout", "-q", "-b", "feature")
	gitIn(t, repo, "commit", "-q", "-m", "second", "--allow-empty")
	caller, conv := repoThread(t, m, prov, repo)
	sibling, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: caller.ProjectID, Name: "sibling"})
	noErr(t, err)
	edited := time.Now().Add(-time.Minute).UTC().Truncate(time.Second)
	setSession(m, sibling.ID, func(s *webSession) { s.edits = map[string]time.Time{"tracked.txt": edited} })

	other, _ := createSession(t, m, prov)
	setSession(m, other.ID, func(s *webSession) {
		s.edits = map[string]time.Time{filepath.Join(repo, "tracked.txt"): edited}
	})
	out := repoJSONCall(t, conv, `{"op":"state"}`)
	if out["branch"] != "feature" || out["default_branch"] != "main" || out["merge_base"] != out["since"] || out["commits_since"] != float64(1) {
		t.Fatalf("state head: %v", out)
	}
	if status, _ := json.Marshal(out["status"]); string(status) != `[" M tracked.txt","?? sub/"]` || out["status_count"] != float64(2) {
		t.Fatalf("status = %s", status)
	}
	if stat, _ := json.Marshal(out["diffstat"]); !strings.Contains(string(stat), "tracked.txt") || !strings.Contains(string(stat), "1 file changed") {
		t.Fatalf("diffstat = %s", stat)
	}
	if commits, _ := out["commits"].([]any); len(commits) != 2 || !strings.HasSuffix(commits[0].(string), " second") {
		t.Fatalf("commits = %v", out["commits"])
	}
	edits, _ := out["sibling_edits"].([]any)
	if len(edits) != 1 {
		t.Fatalf("sibling edits = %v", out["sibling_edits"])
	}
	if row := edits[0].(map[string]any); row["path"] != "tracked.txt" || row["thread"] != sibling.ID || row["name"] != "sibling" || row["last_edit"] != edited.Format(time.RFC3339) {
		t.Fatalf("sibling edit = %v", row)
	}
	_, err = m.SetMode(caller.ID, "yolo")
	noErr(t, err)
	res, err := conv.CallTool(t.Context(), agentapi.HostToolCall{Name: repoToolName, AgentID: "sub", Arguments: json.RawMessage(`{"op":"state"}`)})
	noErr(t, err)
	if res.Failed || !strings.Contains(res.Text, other.ID) {
		t.Fatalf("missing cross-project edit in Allow all: %+v", res)
	}
	// since moves the commit the changes are read from.
	if out := repoJSONCall(t, conv, `{"op":"state","args":{"since":"HEAD"}}`); out["commits_since"] != float64(0) || out["since"] == out["merge_base"] {
		t.Fatalf("state since HEAD: %v", out)
	}
}

// checks lists the check commands of the caller and of its Project's other
// Threads, newest first, with outcome, exit status, duration and counts.
func TestRepoChecks(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	caller, conv := repoThread(t, m, prov, t.TempDir())
	sibling, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: caller.ProjectID, Name: "sibling"})
	noErr(t, err)
	other := prov.Last()
	_, stranger := createSession(t, m, prov) // another Project
	t0 := time.Now().Add(-time.Hour)
	bash := func(conv *agenttest.Conversation, id string, at time.Duration, command, output string, exit int) {
		conv.EmitItem(agentapi.Item{ID: id, Kind: agentapi.ItemTool, Time: t0.Add(at), EndedAt: t0.Add(at + 1500*time.Millisecond),
			Tool: &agentapi.ToolCall{Name: "bash", Status: agentapi.ToolCompleted, Input: `{"command":"` + command + `"}`, Output: output, ExitCode: &exit}})
	}
	bash(conv, "old", time.Second, "go test ./...", goOK, 0)
	bash(conv, "ls", 2*time.Second, "ls", "", 0)
	bash(other, "new", 3*time.Second, "go test ./x", goFAIL, 1)
	bash(stranger, "far", 4*time.Second, "go vet ./...", "", 0)
	for _, id := range []string{caller.ID, sibling.ID} {
		waitUntil(t, "the check is noted", func() bool {
			m.mu.Lock()
			defer m.mu.Unlock()
			return len(m.sessions[id].activity) > 0
		})
	}
	out := repoJSONCall(t, conv, `{"op":"checks"}`)
	rows, _ := out["checks"].([]any)
	if len(rows) != 2 || out["checks_count"] != float64(2) {
		t.Fatalf("checks = %v", out)
	}
	first, second := rows[0].(map[string]any), rows[1].(map[string]any)
	if first["thread"] != sibling.ID || first["command"] != "go test ./x" || first["outcome"] != outcomeFail || first["exit"] != float64(1) || first["took_ms"] != float64(1500) || first["counts"] != "1 package failed, 1 test failed" {
		t.Fatalf("newest check = %v", first)
	}
	if _, theirs := second["thread"]; theirs || second["command"] != "go test ./..." || second["outcome"] != outcomePass || second["counts"] != "1 package ok" {
		t.Fatalf("own check = %v", second)
	}
}

// affected maps changed Go files to the packages whose tests depend on
// them, and other files to nothing.
func TestRepoAffected(t *testing.T) {
	t.Parallel()
	if _, err := exec.LookPath("go"); err != nil {
		t.Skip("go is not on PATH")
	}
	m, prov, _ := newTestManager(t)
	repo := gitRepoFixture(t)
	write := func(name, text string) {
		t.Helper()
		noErr(t, os.MkdirAll(filepath.Dir(filepath.Join(repo, name)), 0o755))
		noErr(t, os.WriteFile(filepath.Join(repo, name), []byte(text), 0o644))
	}
	write("go.mod", "module example.com/m\n\ngo 1.21\n")
	write("a/a.go", "package a\n\nfunc A() int { return 1 }\n")
	write("b/b.go", "package b\n\nimport \"example.com/m/a\"\n\nfunc B() int { return a.A() }\n")
	write("b/b_test.go", "package b\n\nimport \"testing\"\n\nfunc TestB(t *testing.T) { B() }\n")
	write("c/c.go", "package c\n")
	write("c/c_test.go", "package c\n\nimport \"testing\"\n\nfunc TestC(t *testing.T) {}\n")
	// d's test alone imports a.
	write("d/d.go", "package d\n")
	write("d/d_test.go", "package d_test\n\nimport (\n\t\"testing\"\n\n\t\"example.com/m/a\"\n)\n\nfunc TestD(t *testing.T) { a.A() }\n")
	gitIn(t, repo, "add", ".")
	gitIn(t, repo, "commit", "-q", "-m", "go")
	_, conv := repoThread(t, m, prov, repo)

	if out := repoJSONCall(t, conv, `{"op":"affected"}`); out["go"] != "no mapping: no Go file changed" || out["files_count"] != float64(0) {
		t.Fatalf("nothing changed: %v", out)
	}
	write("a/a.go", "package a\n\nfunc A() int { return 2 }\n")
	write("notes.md", "x\n")
	out := repoJSONCall(t, conv, `{"op":"affected"}`)
	if files, _ := json.Marshal(out["files"]); string(files) != `["a/a.go","notes.md"]` {
		t.Fatalf("files = %s", files)
	}
	if packages, _ := json.Marshal(out["packages"]); string(packages) != `["./a"]` || out["test"] != "go test ./b ./d" || out["test_packages"] != float64(2) {
		t.Fatalf("affected = %v", out)
	}
	// A module file changes every package.
	write("go.mod", "module example.com/m\n\ngo 1.22\n")
	if out := repoJSONCall(t, conv, `{"op":"affected"}`); out["test"] != "go test ./b ./c ./d" {
		t.Fatalf("go.mod changed: %v", out)
	}
}

// A go.mod the agent edited cannot switch go list to another toolchain:
// with the service's GOTOOLCHAIN=auto it would run go1.999.0 from the module
// cache, or try to download it.
func TestRepoGoListKeepsTheLocalToolchain(t *testing.T) {
	if _, err := exec.LookPath("go"); err != nil {
		t.Skip("go is not on PATH")
	}
	t.Setenv("GOTOOLCHAIN", "auto")
	root := t.TempDir()
	noErr(t, os.WriteFile(filepath.Join(root, "go.mod"), []byte("module example.com/m\n\ngo 1.999.0\n"), 0o644))
	noErr(t, os.WriteFile(filepath.Join(root, "a.go"), []byte("package m\n"), 0o644))
	_, err := goPackages(t.Context(), root)
	if err == nil || !strings.Contains(err.Error(), "GOTOOLCHAIN=local") {
		t.Fatalf("go list = %v, want it refused under GOTOOLCHAIN=local", err)
	}
}

// A bad call fails with the shape it should have had, and nothing reads
// outside a git work tree.
func TestRepoBadCalls(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	_, conv := repoThread(t, m, prov, gitRepoFixture(t))
	for args, want := range map[string]string{
		`{"op":"push"}`:                             "op must be state {since?}, checks {}, or affected {since?}",
		`{"op":"state","args":{"path":"/etc"}}`:     `state: invalid arguments: unknown field "path"; args: {"since"?: "commit, branch or tag"}`,
		`{"op":"state","args":{"since":"--all"}}`:   "since must name one commit, branch or tag of this repository",
		`{"op":"affected","args":{"since":"a..b"}}`: "since must name one commit, branch or tag of this repository",
		`{"op":"checks","args":{"since":"HEAD"}}`:   `checks: invalid arguments: unknown field "since"; args: {}`,
	} {
		if res := repoCallTool(t, conv, args); !res.Failed || !strings.Contains(res.Text, want) {
			t.Errorf("%s = %+v, want %q", args, res, want)
		}
	}
	_, plain := repoThread(t, m, prov, t.TempDir())
	if res := repoCallTool(t, plain, `{"op":"state"}`); !res.Failed || !strings.Contains(res.Text, "not in a git work tree") {
		t.Fatalf("outside git = %+v", res)
	}
}
