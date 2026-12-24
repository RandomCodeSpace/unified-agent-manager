package web

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// gitIdentity points git's global configuration at a file holding a name
// and an email, and returns that file.
func gitIdentity(t *testing.T) string {
	t.Helper()
	cfg := filepath.Join(t.TempDir(), "gitconfig")
	noErr(t, os.WriteFile(cfg, []byte("[user]\n\tname = Owner\n\temail = owner@example.com\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n"), 0o600))
	t.Setenv("GIT_CONFIG_GLOBAL", cfg)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	return cfg
}

// gitTask is a Task in a repository whose Utility model is "b".
type gitTask struct {
	t    *testing.T
	ts   *testServer
	m    *Manager
	prov *agenttest.Provider
	repo string
	id   string
}

func newGitTask(t *testing.T, repo string) *gitTask {
	t.Helper()
	prov := agenttest.NewProvider("fake", utilityCaps)
	prov.SetModels(selectionModels(), nil)
	m := startManager(t, openTestStore(t), prov)
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	g := &gitTask{t: t, ts: &testServer{srv: srv, m: m, prov: prov}, m: m, prov: prov, repo: repo}
	if w := g.ts.do(http.MethodPatch, "/api/settings", `{"title_model":{"fake":"b"}}`, withCookie(g.ts)); w.Code != http.StatusOK {
		t.Fatalf("settings = %d %s", w.Code, w.Body)
	}
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, repo), Name: "Fix the parser"})
	noErr(t, err)
	g.id = sum.ID
	return g
}

// init asks for a repository in the Task's Project folder and decodes the reply.
func (g *gitTask) init(want int) map[string]any {
	g.t.Helper()
	w := g.ts.do(http.MethodPost, "/api/sessions/"+g.id+"/git/init", "", withCookie(g.ts))
	if w.Code != want {
		g.t.Fatalf("init = %d %s, want %d", w.Code, w.Body, want)
	}
	var reply map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &reply)
	return reply
}

// busy is why write actions in the Task's repository wait now.
func (g *gitTask) busy() string { return g.m.repoBusy(g.repo) }

// revert sends a whole-file revert of path and decodes the reply.
func (g *gitTask) revert(path string, want int) map[string]any {
	g.t.Helper()
	w := g.ts.do(http.MethodPost, "/api/sessions/"+g.id+"/changes/revert", `{"path":"`+path+`"}`, withCookie(g.ts))
	if w.Code != want {
		g.t.Fatalf("revert %s = %d %s, want %d", path, w.Code, w.Body, want)
	}
	var reply map[string]any
	_ = json.Unmarshal(w.Body.Bytes(), &reply)
	return reply
}

// setSession changes the Task id under the Manager's lock.
func setSession(m *Manager, id string, f func(*webSession)) {
	m.mu.Lock()
	defer m.mu.Unlock()
	f(m.sessions[id])
}

// While any Task in the repository is mid-turn, write actions are refused
// and the state says why.
func TestGitWritesWaitForTasksMidTurn(t *testing.T) {
	t.Parallel()
	repo := gitRepoFixture(t)
	g := newGitTask(t, repo)
	// A Task in a subdirectory of the same repository.
	other, err := g.m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, g.m, filepath.Join(repo, "sub")), Name: "Write docs"})
	noErr(t, err)
	setSession(g.m, other.ID, func(s *webSession) { s.base = StateWorking })
	if busy := g.busy(); busy != "“Write docs” is still working in this repository. Wait for it to finish." {
		t.Fatalf("busy = %q", busy)
	}
	setEdits(g.m, g.id, true, "tracked.txt")
	if reply := g.revert("tracked.txt", http.StatusConflict); reply["code"] != codeGitBusy {
		t.Fatalf("revert while busy = %v", reply)
	}
	// More busy Threads are counted after the first name.
	var more []string
	for i, want := range []string{
		"“Write docs” and 1 other thread are still working in this repository. Wait for them to finish.",
		"“Write docs” and 2 other threads are still working in this repository. Wait for them to finish.",
	} {
		s, err := g.m.Create(CreateRequest{Provider: "fake", ProjectID: other.ProjectID, Name: fmt.Sprintf("Zeta %d", i)})
		noErr(t, err)
		more = append(more, s.ID)
		setSession(g.m, s.ID, func(s *webSession) { s.base = StateWorking })
		if busy := g.busy(); busy != want {
			t.Fatalf("busy with %d more = %q", i+1, busy)
		}
	}
	for _, id := range append(more, other.ID) {
		setSession(g.m, id, func(s *webSession) { s.base = StateIdle })
	}
	if busy := g.busy(); busy != "" {
		t.Fatalf("busy after the turn = %q", busy)
	}
	g.revert("tracked.txt", http.StatusOK)
}

func TestGitInitOnlyOutsideARepository(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	g := newGitTask(t, dir)
	g.m.refreshBranches(t.Context(), true)
	if p := userProjects(g.m.Projects())[0]; p.NoGit != noGitRepository {
		t.Fatalf("project outside git = %+v", p)
	}
	g.init(http.StatusNoContent)
	if p := userProjects(g.m.Projects())[0]; p.NoGit != "" {
		t.Fatalf("project after init = %+v", p)
	}
	if reply := g.init(http.StatusConflict); !strings.Contains(reply["error"].(string), "already in a Git repository") {
		t.Fatalf("second init = %v", reply)
	}
}

// A set-up git cannot do, or one while a Task works in the folder, is refused
// and says why.
func TestGitInitRefusals(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	g := newGitTask(t, dir)
	if err := g.m.GitInit(t.Context(), "missing"); statusOf(err) != http.StatusNotFound {
		t.Fatalf("missing thread = %v", err)
	}
	setSession(g.m, g.id, func(s *webSession) { s.base = StateWorking })
	if reply := g.init(http.StatusConflict); reply["code"] != codeGitBusy {
		t.Fatalf("init while busy = %v", reply)
	}
	setSession(g.m, g.id, func(s *webSession) { s.base = StateIdle })
	if os.Geteuid() == 0 {
		t.Skip("root writes to a read-only folder")
	}
	noErr(t, os.Chmod(dir, 0o500))
	t.Cleanup(func() { _ = os.Chmod(dir, 0o700) })
	if reply := g.init(http.StatusConflict); !strings.Contains(fmt.Sprint(reply["error"]), "git init failed") {
		t.Fatalf("init in a read-only folder = %v", reply)
	}
}

// setEdits records paths as the Task's edits, as its edit tools would.
func setEdits(m *Manager, id string, known bool, paths ...string) {
	setSession(m, id, func(s *webSession) {
		s.files.edits, s.files.editsKnown = map[string]time.Time{}, known
		for _, p := range paths {
			s.files.edits[p] = time.Now()
		}
	})
}

// Whose files are whose comes from the Tasks' edit records, which outlive
// their transcripts: an evicted transcript neither hides another Task's files
// nor this Task's own.
func TestTaskFilesFromEditRecords(t *testing.T) {
	t.Parallel()
	repo := gitRepoFixture(t)
	writeRepoFile(t, repo, "theirs.txt", "b\n")
	g := newGitTask(t, repo)
	other, err := g.m.Create(CreateRequest{Provider: "fake", ProjectID: userProjects(g.m.Projects())[0].ID})
	noErr(t, err)
	setEdits(g.m, g.id, true, filepath.Join(repo, "tracked.txt"))
	setEdits(g.m, other.ID, true, "theirs.txt")
	setSession(g.m, other.ID, func(s *webSession) { s.items.all = nil })
	target, err := g.m.gitTarget(g.id)
	noErr(t, err)
	mine, others := g.m.taskFiles(target.session, repo)
	if len(mine) != 1 || !mine["tracked.txt"] || len(others) != 1 || !others["theirs.txt"] {
		t.Fatalf("mine = %v, others = %v", mine, others)
	}
}

// Background shell jobs still running, and a Task whose conversation is
// opening for a prompt, keep write actions waiting like a turn does.
func TestGitWritesWaitForBackgroundJobsAndStartingTasks(t *testing.T) {
	t.Parallel()
	repo := gitRepoFixture(t)
	g := newGitTask(t, repo)
	other, err := g.m.Create(CreateRequest{Provider: "fake", ProjectID: userProjects(g.m.Projects())[0].ID, Name: "Build it"})
	noErr(t, err)
	conv := g.prov.Last()
	conv.Emit(agentapi.Event{Kind: agentapi.EventBackgroundTasks, BackgroundTasks: &agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "sleep", Status: "running"}}}})
	if busy := g.busy(); !strings.Contains(busy, "“Build it” is still working") {
		t.Fatalf("busy with a background job = %q", busy)
	}
	setEdits(g.m, g.id, true, "tracked.txt")
	g.revert("tracked.txt", http.StatusConflict)
	conv.Emit(agentapi.Event{Kind: agentapi.EventBackgroundTasks, BackgroundTasks: &agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "sleep", Status: "completed"}}}})
	if busy := g.busy(); busy != "" {
		t.Fatalf("busy after the job = %q", busy)
	}
	setSession(g.m, other.ID, func(s *webSession) { s.opening = make(chan struct{}) })
	if g.busy() == "" {
		t.Fatal("not busy while a task is starting")
	}
	setSession(g.m, other.ID, func(s *webSession) { s.opening = nil })
}

// No turn starts in the repository while a git write action runs there: a
// prompt sent meanwhile waits for the action to end.
func TestGitWriteHoldsTurnStarts(t *testing.T) {
	t.Parallel()
	repo := gitRepoFixture(t)
	g := newGitTask(t, repo)
	other, err := g.m.Create(CreateRequest{Provider: "fake", ProjectID: userProjects(g.m.Projects())[0].ID})
	noErr(t, err)
	conv := g.prov.Last()
	// The repository's write lock, as a revert or a set-up holds it.
	end, err := g.m.beginWrite(repo)
	noErr(t, err)
	sent := make(chan error, 1)
	go func() {
		_, err := g.m.Submit(other.ID, PromptRequest{Text: "edit things", RequestID: mustUUID(t), Mode: ModeSend})
		sent <- err
	}()
	time.Sleep(300 * time.Millisecond)
	if n := len(conv.Sends()); n != 0 {
		t.Fatalf("a turn started mid-write: %d sends", n)
	}
	end()
	noErr(t, <-sent)
	if n := len(conv.Sends()); n != 1 {
		t.Fatalf("sends after the write = %d", n)
	}
}

// A Thread in another repository that edited files of the same names is no
// evidence about this repository's files.
func TestTaskFilesIgnoreEditsInOtherRepositories(t *testing.T) {
	t.Parallel()
	repo := gitRepoFixture(t)
	g := newGitTask(t, repo)
	elsewhere := gitRepoFixture(t)
	other, err := g.m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, g.m, elsewhere)})
	noErr(t, err)
	setEdits(g.m, g.id, true)
	setEdits(g.m, other.ID, true, "tracked.txt", filepath.Join(elsewhere, "sub/new file.txt"))
	target, err := g.m.gitTarget(g.id)
	noErr(t, err)
	if mine, others := g.m.taskFiles(target.session, repo); len(mine) != 0 || len(others) != 0 {
		t.Fatalf("files attributed from another repository: mine %v, others %v", mine, others)
	}
}

// A commit whose hook leaves a helper running, which holds git's output open,
// is made, and is no failure.
func TestACommitWhoseHookLeavesAHelperIsMade(t *testing.T) {
	gitIdentity(t)
	dir := t.TempDir()
	gitOutput(t, dir, "init", "-q")
	noErr(t, os.WriteFile(filepath.Join(dir, ".git", "hooks", "pre-commit"), []byte("#!/bin/sh\nsleep 20 &\necho $! >helper\n"), 0o755)) // #nosec G306 -- a hook runs.
	noErr(t, os.WriteFile(filepath.Join(dir, "a.txt"), []byte("a\n"), 0o600))
	gitOutput(t, dir, "add", "a.txt")
	_, err := runGitWrite(t.Context(), dir, nil, "commit", "-m", "with a helper")
	pid, readErr := os.ReadFile(filepath.Join(dir, "helper"))
	noErr(t, readErr)
	if id, _ := strconv.Atoi(strings.TrimSpace(string(pid))); id > 1 {
		_ = syscall.Kill(id, syscall.SIGKILL)
	}
	if err != nil {
		t.Errorf("commit = %v", err)
	}
	if subject := gitOutput(t, dir, "log", "-1", "--format=%s"); subject != "with a helper" {
		t.Errorf("last commit = %q", subject)
	}
}
