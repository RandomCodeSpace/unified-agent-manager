package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
)

func gitRepoFixture(t testing.TB) string {
	t.Helper()
	git, err := execpath.Resolve("git")
	if err != nil {
		t.Skip("git is not installed")
	}
	dir := t.TempDir()
	run := func(args ...string) {
		t.Helper()
		cmd := exec.Command(git, append([]string{"-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"}, args...)...)
		// The history predates the Threads the tests start, edits dated back included.
		cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1", "GIT_COMMITTER_DATE=@"+strconv.FormatInt(time.Now().Add(-24*time.Hour).Unix(), 10))
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	write := func(name, text string) {
		t.Helper()
		path := filepath.Join(dir, name)
		noErr(t, os.MkdirAll(filepath.Dir(path), 0o755))
		noErr(t, os.WriteFile(path, []byte(text), 0o644))
	}
	run("init", "-q")
	writeGitIdentity(t, dir)
	write("tracked.txt", "one\ntwo\n")
	write("unchanged.txt", "same\n")
	run("add", ".")
	run("commit", "-q", "-m", "init")
	write("tracked.txt", "one\nthree\nfour\n")
	write("sub/new file.txt", "a\nb\nc\n")
	return dir
}

func TestWorkspaceChangesListAndDiffOnlyStatusPaths(t *testing.T) {
	t.Parallel()
	repo := gitRepoFixture(t)
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	sum, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, ts.m, filepath.Join(repo, "sub"))})
	noErr(t, err)
	w := ts.do(http.MethodGet, "/api/sessions/"+sum.ID+"/changes?scope=workspace", "", auth)
	var changes Changes
	if err := json.Unmarshal(w.Body.Bytes(), &changes); err != nil || w.Code != http.StatusOK {
		t.Fatalf("changes = %d %s", w.Code, w.Body)
	}
	if !changes.Supported || changes.Scope != ScopeWorkspace || !strings.Contains(changes.Label, "Whole working tree") ||
		!strings.Contains(changes.Label, "not made by this session") {
		t.Fatalf("changes header = %+v", changes)
	}
	files := map[string]ChangedFile{}
	for _, f := range changes.Files {
		files[f.Path] = f
	}
	if f := files["tracked.txt"]; f.Status != "modified" || f.Additions != 2 || f.Deletions != 1 {
		t.Fatalf("tracked change = %+v (all %+v)", f, changes.Files)
	}
	if f := files["sub/new file.txt"]; f.Status != "untracked" || f.Additions != 3 {
		t.Fatalf("untracked change = %+v", f)
	}
	if _, listed := files["unchanged.txt"]; listed || len(files) != 2 {
		t.Fatalf("unexpected files %+v", changes.Files)
	}

	fileDiff := func(path string) (*agentapi.FileDiff, int) {
		w := ts.do(http.MethodGet, "/api/sessions/"+sum.ID+"/changes/file?scope=workspace&path="+url.QueryEscape(path), "", auth)
		if w.Code != http.StatusOK {
			return nil, w.Code
		}
		var d agentapi.FileDiff
		noErr(t, json.Unmarshal(w.Body.Bytes(), &d))
		return &d, w.Code
	}
	if d, code := fileDiff("tracked.txt"); code != http.StatusOK || !strings.Contains(d.Patch, "+three") || !strings.Contains(d.Patch, "-two") || d.Additions != 2 || d.Deletions != 1 {
		t.Fatalf("tracked diff = %d %+v", code, d)
	}
	if d, code := fileDiff("sub/new file.txt"); code != http.StatusOK || !strings.Contains(d.Patch, "+c") || d.Additions != 3 {
		t.Fatalf("untracked diff = %d %+v", code, d)
	}
	for _, bad := range []string{"unchanged.txt", "../../etc/passwd", "/etc/passwd", "--output=/tmp/x", ""} {
		if _, code := fileDiff(bad); code != http.StatusBadRequest {
			t.Fatalf("path %q = %d, want 400", bad, code)
		}
	}
	ts.want(t, http.StatusBadRequest, http.MethodGet, "/api/sessions/"+sum.ID+"/changes?scope=everything", "", auth)
}

func TestWorkspaceChangesOutsideGit(t *testing.T) {
	t.Parallel()
	if _, err := execpath.Resolve("git"); err != nil {
		t.Skip("git is not installed")
	}
	ts := newTestServer(t, ServerConfig{})
	sum, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, ts.m, t.TempDir())})
	noErr(t, err)
	w := ts.do(http.MethodGet, "/api/sessions/"+sum.ID+"/changes?scope=workspace", "", withCookie(ts))
	var changes Changes
	if err := json.Unmarshal(w.Body.Bytes(), &changes); err != nil || changes.Supported || !strings.Contains(changes.Reason, "not in a Git working tree") {
		t.Fatalf("non-git changes = %d %s", w.Code, w.Body)
	}
	// The Thread's own read says there is no repository, so the header can
	// drop Changes where the Project does not say so (No Project's folders).
	for _, scope := range []string{ScopeWorkspace, ScopeTask} {
		if out, err := ts.m.Changes(t.Context(), sum.ID, scope); err != nil || out.NoGit != noGitRepository {
			t.Fatalf("%s changes = %+v, %v; want no_git %q", scope, out, err, noGitRepository)
		}
	}
}

func TestSessionScopeChanges(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	sum, conv := createSession(t, ts.m, ts.prov)
	conv.SetDiff([]agentapi.FileDiff{{Path: "main.go", Status: "modified", Additions: 1, Deletions: 1, Before: "a\n", After: "b\n"}}, nil)
	w := ts.do(http.MethodGet, "/api/sessions/"+sum.ID+"/changes?scope=session", "", auth)
	var changes Changes
	if err := json.Unmarshal(w.Body.Bytes(), &changes); err != nil || !changes.Supported || changes.Label != sessionLabel ||
		len(changes.Files) != 1 || changes.Files[0].Path != "main.go" {
		t.Fatalf("session changes = %d %s", w.Code, w.Body)
	}
	if w := ts.do(http.MethodGet, "/api/sessions/"+sum.ID+"/changes/file?scope=session&path=main.go", "", auth); w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"after":"b\n"`) {
		t.Fatalf("session file diff = %d %s", w.Code, w.Body)
	}
	ts.want(t, http.StatusBadRequest, http.MethodGet, "/api/sessions/"+sum.ID+"/changes/file?scope=session&path=other.go", "", auth)
	conv.SetDiff(nil, errors.New("server gone"))
	ts.want(t, http.StatusBadGateway, http.MethodGet, "/api/sessions/"+sum.ID+"/changes?scope=session", "", auth)

	noDiff := agenttest.NewProvider("nodiff", agentapi.Capabilities{History: true})
	m := startManager(t, openTestStore(t), noDiff)
	created, err := m.Create(CreateRequest{Provider: "nodiff", ProjectID: addProject(t, m, t.TempDir())})
	noErr(t, err)
	out, err := m.Changes(t.Context(), created.ID, ScopeSession)
	if err != nil || out.Supported || !strings.Contains(out.Reason, "does not record file changes") || out.Label != sessionLabel {
		t.Fatalf("unsupported session diff = %+v, %v", out, err)
	}
}

func TestCountLinesSkipsLinksAndSpecialFiles(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	noErr(t, err)
	defer func() { _ = root.Close() }()
	fifo := filepath.Join(dir, "fifo")
	if err := syscall.Mkfifo(fifo, 0o600); err != nil {
		t.Skipf("mkfifo: %v", err)
	}
	link := filepath.Join(dir, "link")
	noErr(t, os.Symlink(fifo, link))
	regular := filepath.Join(dir, "file")
	noErr(t, os.WriteFile(regular, []byte("a\nb\n"), 0o600))
	done := make(chan [2]int, 1)
	go func() {
		a, _, _ := countLines(root, "link", 1<<20)
		b, _, _ := countLines(root, "fifo", 1<<20)
		done <- [2]int{a, b}
	}()
	select {
	case got := <-done:
		if got != [2]int{0, 0} {
			t.Fatalf("link/fifo counted %v lines, want none", got)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("countLines blocked on a FIFO")
	}
	if n, _, _ := countLines(root, "file", 1<<20); n != 2 {
		t.Fatalf("regular file lines = %d, want 2", n)
	}
}

func TestCountLinesRejectsChangedParentSymlink(t *testing.T) {
	t.Parallel()
	dir, outside := t.TempDir(), t.TempDir()
	root, err := os.OpenRoot(dir)
	noErr(t, err)
	defer func() { _ = root.Close() }()
	parent := filepath.Join(dir, "new")
	noErr(t, os.Mkdir(parent, 0o700))
	noErr(t, os.WriteFile(filepath.Join(parent, "file"), []byte("inside\n"), 0o600))
	noErr(t, os.WriteFile(filepath.Join(outside, "file"), []byte("private\ncontents\n"), 0o600))
	// Git listed new/file before a concurrent writer replaced its parent.
	noErr(t, os.Rename(parent, parent+"-old"))
	noErr(t, os.Symlink(outside, parent))
	const budget = 1024
	if n, left, _ := countLines(root, "new/file", budget); n != 0 || left != budget {
		t.Fatalf("read outside repository: lines=%d, remaining budget=%d", n, left)
	}
}

func TestWorkspaceDiffTreatsGitReportedNamesAsPaths(t *testing.T) {
	t.Parallel()
	repo := gitRepoFixture(t)
	for _, name := range []string{"--output=should-not-exist", "$(touch should-not-exist)", "semi; touch should-not-exist"} {
		t.Run(name, func(t *testing.T) {
			noErr(t, os.WriteFile(filepath.Join(repo, name), []byte("literal-data\n"), 0o600))
			diff, err := workspaceFileDiff(t.Context(), repo, name)
			noErr(t, err)
			if diff.Path != name || !strings.Contains(diff.Patch, "+literal-data\n") {
				t.Fatalf("filename was not treated literally: %+v", diff)
			}
			if _, err := os.Stat(filepath.Join(repo, "should-not-exist")); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("filename triggered command or option processing: %v", err)
			}
		})
	}
}

// A changed tracked file whose name reads as a pattern is diffed alone.
func TestWorkspaceDiffOfATrackedFileIsLiteral(t *testing.T) {
	t.Parallel()
	repo := gitRepoFixture(t)
	for _, name := range []string{"*", "[ab].ts", "a.ts", ":(glob)*"} {
		noErr(t, os.WriteFile(filepath.Join(repo, name), []byte("old\n"), 0o600))
	}
	gitIn(t, repo, "add", "--", ".")
	gitIn(t, repo, "commit", "-q", "-m", "patterns")
	for _, name := range []string{"*", "[ab].ts", "a.ts", ":(glob)*"} {
		noErr(t, os.WriteFile(filepath.Join(repo, name), []byte("new "+name+"\n"), 0o600))
	}
	for _, name := range []string{"*", "[ab].ts", ":(glob)*"} {
		diff, err := workspaceFileDiff(t.Context(), repo, name)
		noErr(t, err)
		if strings.Count(diff.Patch, "diff --git ") != 1 || !strings.Contains(diff.Patch, "+new "+name+"\n") {
			t.Fatalf("%s: diff = %q", name, diff.Patch)
		}
	}
}

// gitIn runs git in dir without the user's configuration.
func gitIn(t *testing.T, dir string, args ...string) {
	t.Helper()
	gitOutput(t, dir, args...)
}

// gitOutput runs git in dir without the user's configuration and returns
// its trimmed standard output.
func gitOutput(t *testing.T, dir string, args ...string) string {
	t.Helper()
	git, err := execpath.Resolve("git")
	if err != nil {
		t.Skip("git is not installed")
	}
	cmd := exec.Command(git, append([]string{"-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "gc.auto=0"}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1")
	var stderr strings.Builder
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, stderr.String())
	}
	return strings.TrimSpace(string(out))
}

func writeGitIdentity(t testing.TB, dir string) {
	t.Helper()
	f, err := os.OpenFile(filepath.Join(dir, ".git", "config"), os.O_WRONLY|os.O_APPEND, 0o600)
	noErr(t, err)
	_, err = f.WriteString("[user]\n\tname = Owner\n\temail = owner@example.com\n[commit]\n\tgpgsign = false\n")
	closeErr := f.Close()
	noErr(t, err)
	noErr(t, closeErr)
}

// branchRepo is a repository with one commit on branch main.
func branchRepo(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	gitIn(t, dir, "init", "-q", "-b", "main")
	writeGitIdentity(t, dir)
	gitIn(t, dir, "commit", "-q", "--allow-empty", "-m", "init")
	return dir
}

func TestProjectBranchFromGit(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	repo := branchRepo(t)
	gitIn(t, repo, "switch", "-q", "-c", "feature/x")
	sub := filepath.Join(repo, "sub")
	noErr(t, os.Mkdir(sub, 0o755))
	linked := filepath.Join(t.TempDir(), "linked")
	gitIn(t, repo, "worktree", "add", "-q", "-b", "topic", linked)
	if info, err := os.Lstat(filepath.Join(linked, ".git")); err != nil || !info.Mode().IsRegular() {
		t.Fatalf("linked worktree .git should be a file: %v, %v", info, err)
	}
	detached := branchRepo(t)
	gitIn(t, detached, "switch", "-q", "--detach")
	// HEAD naming a ref outside refs/heads is no branch either.
	remoteHead := branchRepo(t)
	gitIn(t, remoteHead, "symbolic-ref", "HEAD", "refs/remotes/origin/main")
	plain := t.TempDir()
	want := map[string]string{repo: "feature/x", sub: "feature/x", linked: "topic", detached: "", remoteHead: "", plain: ""}
	for dir, branch := range want {
		// Only a folder outside any work tree is marked; a detached HEAD is still git.
		if p, err := m.AddProject(dir, ""); err != nil || p.Branch != branch || (p.NoGit == noGitRepository) != (dir == plain) {
			t.Fatalf("AddProject(%s) = %+v, %v; want branch %q", dir, p, err, branch)
		}
	}
	_, snapRaw, err := m.Subscribe("")
	noErr(t, err)
	var listed []struct {
		Dir    string  `json:"dir"`
		Branch *string `json:"branch"`
		NoGit  *string `json:"no_git"`
	}
	decodeField(t, parseFrame(t, snapRaw), "projects", &listed)
	if len(listed) != len(want)+1 { // and No Project
		t.Fatalf("snapshot projects = %+v", listed)
	}
	for _, p := range listed {
		switch branch := want[p.Dir]; {
		case branch == "" && p.Branch != nil:
			t.Fatalf("%s lists branch %q, want none", p.Dir, *p.Branch)
		case branch != "" && (p.Branch == nil || *p.Branch != branch):
			t.Fatalf("%s lists branch %v, want %q", p.Dir, p.Branch, branch)
		case (p.NoGit != nil) != (p.Dir == plain):
			t.Fatalf("%s lists no_git %v", p.Dir, p.NoGit)
		}
	}
}

func TestProjectDefaultBranchFollowsOriginHead(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	dir := t.TempDir()
	gitIn(t, dir, "init", "-q", "-b", "work")
	project := addProject(t, m, dir)
	if p := userProjects(m.Projects())[0]; p.DefaultBranch != "" {
		t.Fatalf("no origin: default_branch = %q, want none", p.DefaultBranch)
	}
	sub, _, err := m.Subscribe("")
	noErr(t, err)
	// What a clone records: origin's HEAD names its default branch, whatever is checked out here.
	gitIn(t, dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")
	m.refreshBranches(t.Context(), true, project)
	var announced Project
	decodeField(t, frameOf(t, sub, "project"), "project", &announced)
	if announced.DefaultBranch != "trunk" || announced.Branch != "work" {
		t.Fatalf("project frame = %+v, want default_branch trunk on branch work", announced)
	}
}

// A Project says when Copilot's worktreeBaseRef starts a new worktree given
// no base from origin's default branch (worktreeSource), so a draft can name
// that branch rather than the folder's.
func TestProjectWorktreeFromDefaultFollowsCopilotSettings(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	m.copilotHome = t.TempDir()
	dir := t.TempDir()
	gitIn(t, dir, "init", "-q", "-b", "work")
	gitIn(t, dir, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")
	writeRepoFile(t, dir, ".github/copilot/settings.json", `{"worktreeBaseRef":"defaultBranch"}`)
	type wire struct {
		DefaultBranch       string `json:"default_branch"`
		WorktreeFromDefault bool   `json:"worktree_from_default"`
		WorktreeFromHead    bool   `json:"worktree_from_head"`
	}
	p, err := m.AddProject(dir, "")
	noErr(t, err)
	raw, err := json.Marshal(p)
	noErr(t, err)
	var added wire
	noErr(t, json.Unmarshal(raw, &added))
	if added != (wire{"trunk", true, false}) {
		t.Fatalf("added project = %s, want worktree_from_default on default_branch trunk", raw)
	}
	sub, _, err := m.Subscribe("")
	noErr(t, err)
	writeRepoFile(t, dir, ".github/copilot/settings.json", `{"worktreeBaseRef":"head"}`)
	m.refreshBranches(t.Context(), true, p.ID)
	var announced wire
	decodeField(t, frameOf(t, sub, "project"), "project", &announced)
	if announced != (wire{"trunk", false, true}) {
		t.Fatalf("project frame after worktreeBaseRef head = %+v", announced)
	}
}

// A folder in no repository never starts worktrees from the default branch,
// whatever Copilot's user settings say.
func TestWorktreeFromDefaultIsFalseOutsideARepository(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	m.copilotHome = t.TempDir()
	noErr(t, os.WriteFile(filepath.Join(m.copilotHome, "settings.json"), []byte(`{"worktreeBaseRef":"defaultBranch"}`), 0o600))
	if m.worktreeBaseRef(t.Context(), t.TempDir()) != "" {
		t.Fatal("a folder outside any repository reads as starting worktrees from the default branch")
	}
}

func TestProjectNoGitClearsOnceInitialised(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	dir := t.TempDir()
	project := addProject(t, m, dir)
	if p := userProjects(m.Projects())[0]; p.NoGit != noGitRepository {
		t.Fatalf("plain folder = %+v, want no_git %q", p, noGitRepository)
	}
	sub, _, err := m.Subscribe("")
	noErr(t, err)
	gitIn(t, dir, "init", "-q", "-b", "main")
	m.refreshBranches(t.Context(), true, project)
	var announced Project
	decodeField(t, frameOf(t, sub, "project"), "project", &announced)
	if announced.NoGit != "" || announced.Branch != "main" {
		t.Fatalf("project frame after git init = %+v", announced)
	}
}

func TestProjectBranchRereadAtTurnEndChangesAndListing(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	repo := branchRepo(t)
	project := addProject(t, m, repo)
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: project})
	noErr(t, err)
	conv := prov.Last()
	sub, _, err := m.Subscribe("")
	noErr(t, err)
	expect := func(branch string) {
		t.Helper()
		var announced Project
		decodeField(t, frameOf(t, sub, "project"), "project", &announced)
		if announced.ID != project || announced.Branch != branch {
			t.Fatalf("project frame = %+v, want branch %q", announced, branch)
		}
	}

	gitIn(t, repo, "switch", "-q", "-c", "agent-work")
	conv.EmitTurn(agentapi.TurnCompleted, "")
	expect("agent-work")

	gitIn(t, repo, "switch", "-q", "--detach")
	if _, err := m.Changes(t.Context(), sum.ID, ScopeWorkspace); err != nil {
		t.Fatal(err)
	}
	expect("")

	// Listing reuses a fresh read and re-reads a stale one.
	gitIn(t, repo, "switch", "-q", "main")
	m.mu.Lock()
	m.branchAt[project] = time.Now()
	m.mu.Unlock()
	if got := userProjects(m.Projects())[0].Branch; got != "" {
		t.Fatalf("listing re-read a fresh branch: %q", got)
	}
	m.mu.Lock()
	m.branchAt[project] = time.Time{}
	m.mu.Unlock()
	if got := userProjects(m.Projects())[0].Branch; got != "main" {
		t.Fatalf("listing kept a stale branch: %q", got)
	}
	expect("main")
}

// taskInDir starts a Task in dir and returns its manager and ID.
func taskInDir(t *testing.T, dir string) (*Manager, string) {
	t.Helper()
	m, prov, _ := newTestManager(t)
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: addProject(t, m, dir)})
	noErr(t, err)
	return m, sum.ID
}

// writeRepoFile writes text to dir/name, creating parent directories.
func writeRepoFile(t *testing.T, dir, name, text string) {
	t.Helper()
	path := filepath.Join(dir, name)
	noErr(t, os.MkdirAll(filepath.Dir(path), 0o755))
	noErr(t, os.WriteFile(path, []byte(text), 0o644))
}

// listWorkspace lists the workspace changes of a Task by path.
func listWorkspace(t *testing.T, m *Manager, id string) (Changes, map[string]ChangedFile) {
	t.Helper()
	out, err := m.Changes(t.Context(), id, ScopeWorkspace)
	noErr(t, err)
	files := map[string]ChangedFile{}
	for _, f := range out.Files {
		files[f.Path] = f
	}
	return out, files
}

// Unknown sessions and scopes are refused before any diff is read.
func TestChangesRefuseUnknownSessionAndScope(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	ctx := t.Context()
	cases := []struct {
		name string
		call func() error
		want int
	}{
		{"workspace list", func() error { _, err := m.Changes(ctx, "missing", ScopeWorkspace); return err }, http.StatusNotFound},
		{"session list", func() error { _, err := m.Changes(ctx, "missing", ScopeSession); return err }, http.StatusNotFound},
		{"workspace file", func() error { _, err := m.FileChange(ctx, "missing", ScopeWorkspace, "a.go"); return err }, http.StatusNotFound},
		{"session file", func() error { _, err := m.FileChange(ctx, "missing", ScopeSession, "a.go"); return err }, http.StatusNotFound},
		{"file scope", func() error { _, err := m.FileChange(ctx, sum.ID, "everything", "a.go"); return err }, http.StatusBadRequest},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if err := tc.call(); statusOf(err) != tc.want {
				t.Fatalf("error = %v (status %d), want %d", err, statusOf(err), tc.want)
			}
		})
	}
}

// The session view explains when the provider cannot list changes, caps a
// huge list and falls back to the task scope for a conversation that is not
// open.
func TestSessionScopeUnsupportedCappedAndClosed(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	ctx := t.Context()

	many := make([]agentapi.FileDiff, maxChangedFiles+1)
	for i := range many {
		many[i] = agentapi.FileDiff{Path: fmt.Sprintf("f%04d.go", i), Status: "added", Additions: 1}
	}
	conv.SetDiff(many, nil)
	out, err := m.Changes(ctx, sum.ID, ScopeSession)
	if err != nil || !out.Supported || len(out.Files) != maxChangedFiles || out.Reason != "showing the first 1000 changed files" {
		t.Fatalf("capped changes = %d files, %q, %v", len(out.Files), out.Reason, err)
	}
	if _, err := m.FileChange(ctx, sum.ID, ScopeSession, fmt.Sprintf("f%04d.go", maxChangedFiles)); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("file past the cap = %v, want 400", err)
	}

	conv.SetDiff(nil, agentapi.ErrUnsupported)
	out, err = m.Changes(ctx, sum.ID, ScopeSession)
	if err != nil || out.Supported || out.Reason != "the provider does not record file changes for this conversation" || len(out.Files) != 0 {
		t.Fatalf("unsupported changes = %+v, %v", out, err)
	}
	if _, err := m.FileChange(ctx, sum.ID, ScopeSession, "f0000.go"); statusOf(err) != http.StatusConflict ||
		!strings.Contains(err.Error(), "does not record file changes") {
		t.Fatalf("unsupported file change = %v, want 409 with the reason", err)
	}

	if _, err := m.Close(sum.ID); err != nil {
		t.Fatal(err)
	}
	if out, err := m.Changes(ctx, sum.ID, ScopeSession); err != nil || out.Scope != ScopeTask || out.Label != closedSessionLabel {
		t.Fatalf("closed conversation changes = %+v, %v, want the task scope fallback", out, err)
	}
}

// Git failures surface as errors or reasons, never as a clean tree.
func TestWorkspaceChangesGitFailures(t *testing.T) {
	if _, err := execpath.Resolve("git"); err != nil {
		t.Skip("git is not installed")
	}
	t.Run("request cancelled", func(t *testing.T) {
		m, id := taskInDir(t, gitRepoFixture(t))
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		if _, err := m.Changes(ctx, id, ScopeWorkspace); statusOf(err) != http.StatusGatewayTimeout {
			t.Fatalf("Changes = %v, want 504", err)
		}
		if _, err := m.FileChange(ctx, id, ScopeWorkspace, "tracked.txt"); statusOf(err) != http.StatusGatewayTimeout {
			t.Fatalf("FileChange = %v, want 504", err)
		}
	})
	t.Run("folder removed", func(t *testing.T) {
		dir := filepath.Join(t.TempDir(), "gone")
		noErr(t, os.Mkdir(dir, 0o755))
		m, id := taskInDir(t, dir)
		noErr(t, os.Remove(dir))
		out, err := m.Changes(t.Context(), id, ScopeWorkspace)
		if err != nil || out.Supported || !strings.HasPrefix(out.Reason, "git could not read this directory: fatal: cannot change to") {
			t.Fatalf("removed folder changes = %+v, %v", out, err)
		}
		if _, err := m.FileChange(t.Context(), id, ScopeWorkspace, "a.txt"); statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), "git could not read") {
			t.Fatalf("removed folder file = %v, want 409 with the reason", err)
		}
	})
	t.Run("corrupt index", func(t *testing.T) {
		repo := gitRepoFixture(t)
		m, id := taskInDir(t, repo)
		noErr(t, os.WriteFile(filepath.Join(repo, ".git", "index"), []byte(strings.Repeat("garbage!", 8)), 0o644))
		// git explains a bad index over two stderr lines; only the first is shown.
		if _, err := m.Changes(t.Context(), id, ScopeWorkspace); statusOf(err) != http.StatusBadGateway ||
			!strings.HasPrefix(err.Error(), "git status failed: ") || strings.Contains(err.Error(), "\n") {
			t.Fatalf("corrupt index changes = %v, want 502", err)
		}
		if _, err := m.FileChange(t.Context(), id, ScopeWorkspace, "tracked.txt"); statusOf(err) != http.StatusBadGateway {
			t.Fatalf("corrupt index file = %v, want 502", err)
		}
	})
	t.Run("missing object", func(t *testing.T) {
		repo := gitRepoFixture(t)
		blob := gitOutput(t, repo, "rev-parse", "HEAD:tracked.txt")
		noErr(t, os.Remove(filepath.Join(repo, ".git", "objects", blob[:2], blob[2:])))
		m, id := taskInDir(t, repo)
		// Status needs no blob, so the file is still listed, without counts.
		_, files := listWorkspace(t, m, id)
		if f := files["tracked.txt"]; f.Status != "modified" || f.Additions != 0 || f.Deletions != 0 {
			t.Fatalf("tracked change without its blob = %+v", f)
		}
		if f := files["sub/new file.txt"]; f.Additions != 3 {
			t.Fatalf("untracked change = %+v", f)
		}
		if _, err := m.FileChange(t.Context(), id, ScopeWorkspace, "tracked.txt"); statusOf(err) != http.StatusBadGateway ||
			!strings.HasPrefix(err.Error(), "git diff failed: ") {
			t.Fatalf("diff without its blob = %v, want 502", err)
		}
	})
	t.Run("tree not listable", func(t *testing.T) {
		if os.Geteuid() == 0 {
			t.Skip("root lists any directory")
		}
		repo := gitRepoFixture(t)
		m, id := taskInDir(t, repo)
		noErr(t, os.Chmod(repo, 0o100))
		t.Cleanup(func() { _ = os.Chmod(repo, 0o755) })
		if _, err := m.Changes(t.Context(), id, ScopeWorkspace); statusOf(err) != http.StatusBadGateway ||
			!strings.Contains(err.Error(), "could not open working tree") {
			t.Fatalf("unlistable tree = %v, want 502", err)
		}
	})
}

// Before the first commit every listed file is counted from disk and diffed
// against nothing.
func TestWorkspaceChangesBeforeFirstCommit(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	gitIn(t, dir, "init", "-q")
	writeRepoFile(t, dir, "staged.txt", "x\ny")
	writeRepoFile(t, dir, "blob.bin", "a\x00b\n")
	gitIn(t, dir, "add", "staged.txt")
	m, id := taskInDir(t, dir)
	out, files := listWorkspace(t, m, id)
	if !out.Supported || len(files) != 2 {
		t.Fatalf("changes = %+v", out)
	}
	if f := files["staged.txt"]; f.Status != "added" || f.Additions != 2 {
		t.Fatalf("staged file without trailing newline = %+v", f)
	}
	if f := files["blob.bin"]; f.Status != "untracked" || f.Additions != 0 {
		t.Fatalf("binary file = %+v", f)
	}
	d, err := m.FileChange(t.Context(), id, ScopeWorkspace, "staged.txt")
	if err != nil || d.Status != "added" || d.Additions != 2 || !strings.Contains(d.Patch, "+y") {
		t.Fatalf("staged diff = %+v, %v", d, err)
	}
}

// Renames list the new path once, deletions count removed lines, and binary
// files are listed without counts.
func TestWorkspaceChangesRenamesDeletionsAndBinaries(t *testing.T) {
	t.Parallel()
	dir := branchRepo(t)
	writeRepoFile(t, dir, "from.txt", "a\n")
	writeRepoFile(t, dir, "moved.txt", "l1\nl2\nl3\nl4\n")
	writeRepoFile(t, dir, "doomed.txt", "b\nc\n")
	writeRepoFile(t, dir, "data.bin", "\x00\x01")
	gitIn(t, dir, "add", ".")
	gitIn(t, dir, "commit", "-q", "-m", "files")
	gitIn(t, dir, "mv", "from.txt", "to.txt")
	gitIn(t, dir, "mv", "moved.txt", "moved2.txt")
	writeRepoFile(t, dir, "moved2.txt", "l1\nl2\nl3\nl4\nl5\n")
	noErr(t, os.Remove(filepath.Join(dir, "doomed.txt")))
	writeRepoFile(t, dir, "data.bin", "\x00\x02")
	m, id := taskInDir(t, dir)
	out, files := listWorkspace(t, m, id)
	if len(out.Files) != 4 {
		t.Fatalf("changes = %+v", out.Files)
	}
	// A rename is counted against the path it came from, not as a new file.
	if f := files["to.txt"]; f.Status != "renamed" || f.OldPath != "from.txt" || f.Additions != 0 || f.Deletions != 0 {
		t.Fatalf("renamed file = %+v", f)
	}
	if f := files["moved2.txt"]; f.Status != "renamed" || f.OldPath != "moved.txt" || f.Additions != 1 || f.Deletions != 0 {
		t.Fatalf("renamed and edited file = %+v", f)
	}
	for path, want := range map[string]string{"to.txt": "similarity index 100%\nrename from from.txt\nrename to to.txt\n", "moved2.txt": "rename from moved.txt\nrename to moved2.txt\n"} {
		diff, err := m.FileChange(t.Context(), id, ScopeWorkspace, path)
		noErr(t, err)
		if diff.OldPath != files[path].OldPath || !strings.Contains(diff.Patch, want) || strings.Contains(diff.Patch, "new file mode") {
			t.Fatalf("diff of %s = %+v", path, diff)
		}
	}
	if diff, _ := m.FileChange(t.Context(), id, ScopeWorkspace, "moved2.txt"); diff.Additions != 1 || diff.Deletions != 0 {
		t.Fatalf("renamed and edited diff = %+v", diff)
	}
	if f := files["doomed.txt"]; f.Status != "deleted" || f.Deletions != 2 || f.Additions != 0 {
		t.Fatalf("deleted file = %+v", f)
	}
	// A binary change says so, in the listing and in its diff, rather than
	// reading as a change with no text.
	if f := files["data.bin"]; f.Status != "modified" || f.Additions != 0 || f.Deletions != 0 || !f.Binary {
		t.Fatalf("binary file = %+v", f)
	}
	if diff, err := m.FileChange(t.Context(), id, ScopeWorkspace, "data.bin"); err != nil || !diff.Binary {
		t.Fatalf("binary diff = %+v, %v", diff, err)
	}
	writeRepoFile(t, dir, "new.bin", "\x00\x03")
	if diff, err := m.FileChange(t.Context(), id, ScopeWorkspace, "new.bin"); err != nil || !diff.Binary {
		t.Fatalf("untracked binary diff = %+v, %v", diff, err)
	}
	writeRepoFile(t, dir, "new.txt", "x\n")
	if _, files := listWorkspace(t, m, id); !files["new.bin"].Binary || files["new.txt"].Binary || files["new.txt"].Additions != 1 {
		t.Fatalf("untracked files = %+v, %+v", files["new.bin"], files["new.txt"])
	}
	if diff, _ := m.FileChange(t.Context(), id, ScopeWorkspace, "moved2.txt"); diff.Binary {
		t.Fatalf("text diff marked binary = %+v", diff)
	}
}

// A huge working tree change set is cut to the first maxChangedFiles files.
func TestWorkspaceChangesCapsFileCount(t *testing.T) {
	t.Parallel()
	dir := branchRepo(t)
	for i := range maxChangedFiles + 1 {
		writeRepoFile(t, dir, fmt.Sprintf("f%04d.txt", i), "x\n")
	}
	m, id := taskInDir(t, dir)
	out, _ := listWorkspace(t, m, id)
	if !out.Supported || len(out.Files) != maxChangedFiles || out.Reason != "showing the first 1000 changed files" {
		t.Fatalf("capped changes = %d files, %q", len(out.Files), out.Reason)
	}
}

// parseStatus names each porcelain XY code, keeps the original path of a
// staged rename and skips that of other renames and copies.
func TestParseStatusNamesEveryCode(t *testing.T) {
	t.Parallel()
	out := "UU both\x00AA added-both\x00DD deleted-both\x00R  new\x00old\x00 C copy\x00orig\x00A  add\x00 D del\x00M  mod\x00?? loose\x00x\x00"
	want := []statusEntry{
		{path: "both", status: "conflicted", x: 'U', y: 'U'},
		{path: "added-both", status: "conflicted", x: 'A', y: 'A'},
		{path: "deleted-both", status: "conflicted", x: 'D', y: 'D'},
		{path: "new", orig: "old", status: "renamed", x: 'R', y: ' '},
		{path: "copy", status: "copied", x: ' ', y: 'C'},
		{path: "add", status: "added", x: 'A', y: ' '},
		{path: "del", status: "deleted", x: ' ', y: 'D'},
		{path: "mod", status: "modified", x: 'M', y: ' '},
		{path: "loose", status: "untracked", x: '?', y: '?', untracked: true},
	}
	if got := parseStatus([]byte(out)); !slices.Equal(got, want) {
		t.Fatalf("parseStatus = %+v\nwant %+v", got, want)
	}
}

// countLines counts text only: binary data, unreadable files and a spent
// budget add no lines.
func TestCountLinesTextOnlyWithinBudget(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	noErr(t, err)
	defer func() { _ = root.Close() }()
	writeRepoFile(t, dir, "text", "a\nb")
	writeRepoFile(t, dir, "binary", "a\x00b\n")
	cases := []struct {
		name, path          string
		budget, lines, left int
		binary              bool
	}{
		{"last line without newline", "text", 100, 2, 97, false},
		{"binary", "binary", 100, 0, 96, true},
		{"budget spent", "text", 0, 0, 0, false},
	}
	for _, tc := range cases {
		if lines, left, binary := countLines(root, tc.path, tc.budget); lines != tc.lines || left != tc.left || binary != tc.binary {
			t.Errorf("%s: countLines = %d lines, %d left, binary %t; want %d, %d, %t", tc.name, lines, left, binary, tc.lines, tc.left, tc.binary)
		}
	}
	if os.Geteuid() != 0 {
		writeRepoFile(t, dir, "locked", "a\n")
		noErr(t, os.Chmod(filepath.Join(dir, "locked"), 0))
		if lines, left, _ := countLines(root, "locked", 100); lines != 0 || left != 100 {
			t.Errorf("unreadable: countLines = %d lines, %d left; want 0, 100", lines, left)
		}
	}
}

// A git binary that cannot run is a gateway error.
func TestRunGitReportsUnrunnableBinary(t *testing.T) {
	t.Parallel()
	_, _, _, err := runGit(t.Context(), filepath.Join(t.TempDir(), "git"), t.TempDir(), 64, "status")
	if statusOf(err) != http.StatusBadGateway || !strings.HasPrefix(err.Error(), "git failed: ") {
		t.Fatalf("runGit = %v, want 502", err)
	}
}

// firstNonEmpty picks the first set value, or none.
// A Thread's relative paths name files of this repository only when its
// folder is inside it; absolute paths inside it count from anywhere.
func TestRepoPathsOutsideRepository(t *testing.T) {
	t.Parallel()
	top, err := filepath.EvalSymlinks(t.TempDir())
	noErr(t, err)
	noErr(t, os.Mkdir(filepath.Join(top, "sub"), 0o755))
	elsewhere := newRepoPaths(top, t.TempDir())
	if names := elsewhere.written("README.md"); names != nil {
		t.Fatalf("relative path from another folder mapped to %q", names)
	}
	if names := elsewhere.of(filepath.Join(top, "README.md")); !slices.Equal(names, []string{"README.md"}) {
		t.Fatalf("absolute path in the repository = %q", names)
	}
	inside := newRepoPaths(top, filepath.Join(top, "sub"))
	if names := inside.of("README.md"); !slices.Equal(names, []string{"sub/README.md"}) {
		t.Fatalf("relative path from a folder inside = %q", names)
	}
}

func TestFirstNonEmpty(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		in   []string
		want string
	}{
		{[]string{"Copilot", "copilot"}, "Copilot"},
		{[]string{"", "copilot"}, "copilot"},
		{[]string{"", ""}, ""},
		{nil, ""},
	} {
		if got := firstNonEmpty(tc.in...); got != tc.want {
			t.Errorf("firstNonEmpty(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestTaskChangesKeepCommittedEdits(t *testing.T) {
	t.Parallel()
	dir := gitRepoFixture(t)
	prov := agenttest.NewProvider("native", agentapi.Capabilities{History: true})
	m := startManager(t, openTestStore(t), prov)
	sum, err := m.Create(CreateRequest{Provider: "native", ProjectID: addProject(t, m, dir)})
	noErr(t, err)
	conv := prov.Last()
	conv.EmitItem(toolEdit("e1", "edit", "tracked.txt", agentapi.ToolCompleted, time.Now()))
	conv.EmitItem(toolEdit("e2", "create", filepath.Join(dir, "sub/new file.txt"), agentapi.ToolCompleted, time.Now()))
	// The Thread commits its edit in the second in which it started, which is
	// all that Git keeps of the time.
	commit := exec.Command("git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-am", "agent")
	commit.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1", "GIT_COMMITTER_DATE=@"+strconv.FormatInt(sum.CreatedAt.Unix(), 10))
	if out, err := commit.CombinedOutput(); err != nil {
		t.Fatalf("commit: %v\n%s", err, out)
	}
	byPath := func() map[string]ChangedFile {
		t.Helper()
		got, err := m.Changes(t.Context(), sum.ID, ScopeTask)
		noErr(t, err)
		files := map[string]ChangedFile{}
		for _, f := range got.Files {
			files[f.Path] = f
		}
		return files
	}
	files := byPath()
	if f := files["tracked.txt"]; f.Committed != committedAll || f.Additions != 2 || f.Deletions != 1 {
		t.Fatalf("committed file = %+v, want committed +2 -1", f)
	}
	if got, _ := m.Changes(t.Context(), sum.ID, ScopeTask); len(got.Commits) != 1 || got.Commits[0].Subject != "agent" || got.Commits[0].Files != 1 {
		t.Fatalf("commits = %+v, want the Thread's one commit of one file", got.Commits)
	}
	if f, ok := files["sub/new file.txt"]; !ok || f.Committed != "" {
		t.Fatalf("uncommitted file = %+v (%v), want listed without a mark", f, ok)
	}
	noErr(t, os.WriteFile(filepath.Join(dir, "tracked.txt"), []byte("one\nthree\nfour\nfive\n"), 0o644))
	if f := byPath()["tracked.txt"]; f.Committed != committedPart || f.Additions != 3 || f.Deletions != 1 {
		t.Fatalf("partly committed file = %+v, want partly +3 -1", f)
	}
	diff, err := m.FileChange(t.Context(), sum.ID, ScopeTask, "tracked.txt")
	if err != nil || !strings.Contains(diff.Patch, "-two\n+three\n+four\n+five\n") {
		t.Fatalf("diff = %q, %v; want the change since the Thread started", diff.Patch, err)
	}
	noErr(t, m.RevertChange(t.Context(), sum.ID, "tracked.txt", "", "", ""))
	if data, _ := os.ReadFile(filepath.Join(dir, "tracked.txt")); string(data) != "one\ntwo\n" {
		t.Fatalf("reverted file = %q, want it as the Thread found it", data)
	}
	if f, ok := byPath()["tracked.txt"]; ok {
		t.Fatalf("reverted file still listed: %+v", f)
	}
}

// A worktree Thread whose worktree was removed (settling removes it) says so
// and names its branch, where git could only say the folder is missing.
func TestChangesOfARemovedWorktreeNameItsBranch(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, repo, "main")
	noErr(t, os.RemoveAll(sum.Worktree.Path))
	branch := sum.Worktree.Branch
	for _, tc := range []struct {
		stage, want string
	}{
		{StageActive, "This thread's worktree was removed. It worked on branch " + branch + ". Send a message to restore the worktree."},
		{StageSettled, "This thread's worktree was removed. It worked on branch " + branch + ". Reopen the thread and send a message to restore the worktree."},
		{StageArchived, "This thread's worktree was removed. It worked on branch " + branch + ". Unarchive the thread and send a message to restore the worktree."},
	} {
		ts.m.mu.Lock()
		ts.m.sessions[sum.ID].stage = tc.stage
		ts.m.mu.Unlock()
		for _, scope := range []string{ScopeTask, ScopeWorkspace} {
			out, err := ts.m.Changes(t.Context(), sum.ID, scope)
			if err != nil || out.Supported || out.Reason != tc.want {
				t.Fatalf("%q %s changes = %+v, %v; want the reason %q", tc.stage, scope, out, err, tc.want)
			}
		}
	}
}

// A rename the Thread committed lists as one renamed row, as it did before
// the commit; reverting that row brings the old path back and removes the
// new one. A row whose old path only session tracking lists is read-only.
func TestTaskChangesListACommittedRenameOnce(t *testing.T) {
	t.Parallel()
	for _, oldTracked := range []bool{false, true} {
		dir := gitRepoFixture(t)
		prov := agenttest.NewProvider("native", agentapi.Capabilities{History: true})
		m := startManager(t, openTestStore(t), prov)
		sum, err := m.Create(CreateRequest{Provider: "native", ProjectID: addProject(t, m, dir)})
		noErr(t, err)
		conv := prov.Last()
		if oldTracked {
			m.mu.Lock()
			m.sessions[sum.ID].files.nativePaths = []string{"unchanged.txt"}
			m.mu.Unlock()
		} else {
			conv.EmitItem(toolEdit("e1", "edit", "unchanged.txt", agentapi.ToolCompleted, time.Now()))
		}
		conv.EmitItem(toolEdit("e2", "edit", "renamed.txt", agentapi.ToolCompleted, time.Now()))
		gitIn(t, dir, "mv", "unchanged.txt", "renamed.txt")
		commit := exec.Command("git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "rename")
		commit.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1", "GIT_COMMITTER_DATE=@"+strconv.FormatInt(time.Now().Add(time.Minute).Unix(), 10))
		if out, err := commit.CombinedOutput(); err != nil {
			t.Fatalf("commit: %v\n%s", err, out)
		}
		got, err := m.Changes(t.Context(), sum.ID, ScopeTask)
		noErr(t, err)
		if len(got.Files) != 1 || got.Counts == nil || got.Counts.Task != 1 {
			t.Fatalf("committed rename = %+v (counts %+v), want one row", got.Files, got.Counts)
		}
		f := got.Files[0]
		if f.Path != "renamed.txt" || f.OldPath != "unchanged.txt" || f.Status != "renamed" || f.Committed != committedAll ||
			f.Additions != 0 || f.Deletions != 0 || f.SessionTracked != oldTracked {
			t.Fatalf("committed rename row = %+v", f)
		}
		if sum, err := m.Summary(sum.ID); err != nil || sum.Diff == nil || sum.Diff.Files != 1 {
			t.Fatalf("thread total = %+v, %v; want one file", sum.Diff, err)
		}
		if oldTracked {
			continue
		}
		if err := m.RevertChange(t.Context(), sum.ID, f.Path, "@@ -0,0 +1 @@\n+same\n", "", f.OldPath); statusOf(err) != http.StatusBadRequest {
			t.Fatalf("hunk revert with an old path = %v, want 400", err)
		}
		// A writer may have used the old name since the review.
		writeRepoFile(t, dir, f.OldPath, "more work\n")
		if err := m.RevertChange(t.Context(), sum.ID, f.Path, "", f.Digest, f.OldPath); statusOf(err) != http.StatusConflict {
			t.Fatalf("old name in use = %v, want 409", err)
		}
		for name, want := range map[string]string{f.OldPath: "more work\n", f.Path: "same\n"} {
			if data, err := os.ReadFile(filepath.Join(dir, name)); err != nil || string(data) != want {
				t.Fatalf("%s = %q, %v", name, data, err)
			}
		}
		noErr(t, os.Rename(filepath.Join(dir, f.OldPath), filepath.Join(dir, "saved.txt")))
		noErr(t, m.RevertChange(t.Context(), sum.ID, f.Path, "", f.Digest, f.OldPath))
		if data, err := os.ReadFile(filepath.Join(dir, "unchanged.txt")); err != nil || string(data) != "same\n" {
			t.Fatalf("old path = %q, %v; want it back as it was", data, err)
		}
		if _, err := os.Stat(filepath.Join(dir, "renamed.txt")); !errors.Is(err, fs.ErrNotExist) {
			t.Fatalf("new path still there: %v", err)
		}
		// The old path is back on disk but not in HEAD: it stays listed, as a
		// reverted committed deletion is.
		if got, err := m.Changes(t.Context(), sum.ID, ScopeTask); err != nil || slices.ContainsFunc(got.Files, func(f ChangedFile) bool { return f.Path == "renamed.txt" }) {
			t.Fatalf("after revert = %+v, %v; want the renamed row gone", got.Files, err)
		}
	}
}

// gitText runs git with the package's read-only flags: a repository's own
// fsmonitor command never runs, and a failing command is an error.
func TestGitTextUsesTheReadOnlyGitFlags(t *testing.T) {
	repo := gitRepoFixture(t)
	marker := filepath.Join(t.TempDir(), "ran")
	script := filepath.Join(t.TempDir(), "monitor.sh")
	writeProgram(t, script, "#!/bin/sh\ntouch "+marker+"\n")
	gitIn(t, repo, "config", "core.fsmonitor", script)
	out, err := gitText(t.Context(), repo, "diff", "--name-only", "-z", "--")
	if err != nil || out != "tracked.txt\x00" {
		t.Fatalf("diff = %q, %v", out, err)
	}
	if _, err := os.Stat(marker); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("repository fsmonitor ran: %v", err)
	}
	if _, err := gitText(t.Context(), repo, "show-ref", "--verify", "--quiet", "refs/remotes/origin/none"); err == nil {
		t.Fatal("failing git command reported success")
	}
}
