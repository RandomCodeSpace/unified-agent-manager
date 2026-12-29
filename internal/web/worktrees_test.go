package web

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// worktreeRepo is a repository on main with a committed README, guide and
// image, and a branch "feature" holding one more file.
func worktreeRepo(t *testing.T) string {
	t.Helper()
	repo := branchRepo(t)
	writeRepoFile(t, repo, "README.md", "# demo\n")
	writeRepoFile(t, repo, "docs/guide.md", "guide\n")
	noErr(t, os.WriteFile(filepath.Join(repo, "shot.png"), pngBytes(t), 0o644))
	gitIn(t, repo, "add", ".")
	gitIn(t, repo, "commit", "-q", "-m", "seed")
	gitIn(t, repo, "switch", "-q", "-c", "feature")
	writeRepoFile(t, repo, "feature-only.go", "package feature\n")
	gitIn(t, repo, "add", ".")
	gitIn(t, repo, "commit", "-q", "-m", "feature")
	gitIn(t, repo, "switch", "-q", "main")
	return repo
}

// useWorktreeRoot puts new worktrees in a temporary folder, as
// <root>/<repository folder name>/<branch slug>, by the Copilot CLI's
// worktreePathTemplate in a temporary COPILOT_HOME, and returns root.
func useWorktreeRoot(t *testing.T, m *Manager) string {
	t.Helper()
	root := t.TempDir()
	m.worktreeRoot = root
	home := t.TempDir()
	m.copilotHome = home
	settings, _ := json.Marshal(map[string]string{"worktreePathTemplate": root + "/{repo}/{branchSlug}"})
	noErr(t, os.WriteFile(filepath.Join(home, "settings.json"), settings, 0o600))
	return root
}

// worktreeThread starts a Thread of a Project at repo in a new worktree from
// base, with worktrees under a temporary root.
func worktreeThread(t *testing.T, ts *testServer, repo, base string) (SessionSummary, string) {
	t.Helper()
	useWorktreeRoot(t, ts.m)
	project := addProject(t, ts.m, repo)
	sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Place: &PlaceRequest{Mode: placeWorktree, Base: base}})
	noErr(t, err)
	return sum, project
}

func TestCreateInNewWorktree(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, repo, "feature")
	branch := sum.Worktree.Branch
	if !strings.HasPrefix(branch, "uam/thread-") || len(branch) != len("uam/thread-")+4 || sum.Branch != branch {
		t.Fatalf("branch = %q, summary branch %q", branch, sum.Branch)
	}
	want := filepath.Join(ts.m.worktreeRoot, filepath.Base(repo), strings.ReplaceAll(branch, "/", "-"))
	if sum.Worktree.Path != want || sum.Workdir != want {
		t.Fatalf("worktree = %+v, workdir %q, want %q", sum.Worktree, sum.Workdir, want)
	}
	if opens := ts.prov.Opens(); opens[len(opens)-1].Workdir != want {
		t.Fatalf("conversation opened in %q", opens[len(opens)-1].Workdir)
	}
	if _, err := os.Stat(filepath.Join(want, "feature-only.go")); err != nil {
		t.Fatalf("the worktree does not hold the base: %v", err)
	}
	if got := gitOutput(t, want, "symbolic-ref", "--short", "HEAD"); got != branch {
		t.Fatalf("worktree HEAD = %q", got)
	}
	// The Project's folder stays on its branch, and a new branch tracks nothing.
	if got := gitOutput(t, repo, "symbolic-ref", "--short", "HEAD"); got != "main" {
		t.Fatalf("project HEAD = %q", got)
	}
	if got := gitOutput(t, repo, "for-each-ref", "--format=%(upstream)", "refs/heads/"+branch); got != "" {
		t.Fatalf("upstream = %q", got)
	}
}

// A Project in a folder of its repository runs its worktree Thread in the
// same folder of the worktree.
func TestWorktreeThreadOfASubfolderProject(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, filepath.Join(repo, "docs"), "")
	if sum.Workdir != filepath.Join(sum.Worktree.Path, "docs") {
		t.Fatalf("workdir = %q, worktree %q", sum.Workdir, sum.Worktree.Path)
	}
	if _, err := os.Stat(filepath.Join(sum.Workdir, "guide.md")); err != nil {
		t.Fatal(err)
	}
}

// A Project folder can be a directory on one branch and a link on another.
func TestWorktreeKeepsTheProjectInside(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	gitIn(t, repo, "switch", "-q", "feature")
	gitIn(t, repo, "rm", "-q", "docs/guide.md")
	noErr(t, os.Symlink(worktreeRepo(t), filepath.Join(repo, "docs")))
	gitIn(t, repo, "add", "docs")
	gitIn(t, repo, "commit", "-qm", "project layout")
	gitIn(t, repo, "switch", "-q", "main")
	ts := newTestServer(t, ServerConfig{})
	useWorktreeRoot(t, ts.m)
	project := addProject(t, ts.m, filepath.Join(repo, "docs"))
	makeThread := func(base string) (SessionSummary, error) {
		return ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Place: &PlaceRequest{Mode: placeWorktree, Base: base}})
	}
	if _, err := makeThread("feature"); statusOf(err) != http.StatusConflict || len(ts.prov.Opens()) != 0 {
		t.Fatalf("link = %v, opened %d", err, len(ts.prov.Opens()))
	}
	sum, err := makeThread("main")
	noErr(t, err)
	if sum.Workdir != filepath.Join(sum.Worktree.Path, "docs") {
		t.Fatal("did not open the project folder in the worktree")
	}
	place := placeOf(ts.m, sum.ID)
	p := Project{ID: project, Dir: filepath.Join(repo, "docs")}
	noErr(t, os.Rename(sum.Workdir, sum.Workdir+"-old"))
	noErr(t, os.Symlink(repo, sum.Workdir))
	if release, err := ts.m.keepWorktree(t.Context(), p, sum.Workdir, &place); err == nil {
		release()
		t.Fatal("opened a linked folder again")
	}
	if err := ts.m.restoreWorktree(t.Context(), budgetSession(t, ts.m, sum.ID)); err == nil {
		t.Fatal("restored a linked folder")
	}
	// A removed checkout is made from the branch as it is now.
	gitIn(t, repo, "worktree", "remove", "--force", place.Worktree)
	if worktreeDirectory(place.Worktree, sum.Workdir) {
		t.Fatal("found the project in a removed worktree")
	}
	gitIn(t, repo, "branch", "-f", place.Branch, "feature")
	if err := ts.m.restoreWorktree(t.Context(), budgetSession(t, ts.m, sum.ID)); err == nil || worktreeGone(place.Worktree) {
		t.Fatalf("link on the updated branch = %v", err)
	}
}

// Every file-system route of a worktree Thread reads the worktree, not the
// Project's folder.
func TestWorktreeThreadFileRoutes(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, project := worktreeThread(t, ts, repo, "")
	wt := sum.Workdir
	writeRepoFile(t, wt, "wt-only.md", "only in the worktree\n")
	writeRepoFile(t, wt, "README.md", "# changed in the worktree\n")
	noErr(t, os.WriteFile(filepath.Join(wt, "wt.png"), pngBytes(t), 0o644))
	auth := withCookie(ts)
	get := func(target string, out any) {
		t.Helper()
		w := ts.do(http.MethodGet, target, "", auth)
		if w.Code != http.StatusOK {
			t.Fatalf("%s = %d %s", target, w.Code, w.Body)
		}
		if out != nil {
			noErr(t, json.Unmarshal(w.Body.Bytes(), out))
		}
	}
	base := "/api/sessions/" + sum.ID

	t.Run("search", func(t *testing.T) {
		var list FileList
		get(base+"/files?q=wt-only", &list)
		if len(list.Files) != 1 || list.Files[0].Path != "wt-only.md" {
			t.Fatalf("files = %+v", list)
		}
	})
	t.Run("tree", func(t *testing.T) {
		var list FileList
		get(base+"/files/tree", &list)
		status := map[string]string{}
		for _, f := range list.Files {
			status[f.Path] = f.Status
		}
		if status["wt-only.md"] != "untracked" || status["README.md"] != "modified" {
			t.Fatalf("tree = %+v", list.Files)
		}
	})
	t.Run("view and file key", func(t *testing.T) {
		view := authenticatedFileView(t, ts)
		w := view(http.MethodGet, viewURL(sum.ID, "wt-only.md"))
		if w.Code != http.StatusOK || w.Body.String() != "only in the worktree\n" {
			t.Fatalf("view = %d %q", w.Code, w.Body)
		}
	})
	t.Run("raw image", func(t *testing.T) {
		w := ts.do(http.MethodGet, base+"/files/raw?path=wt.png", "", auth)
		if w.Code != http.StatusOK || w.Header().Get("Content-Type") != "image/png" {
			t.Fatalf("raw = %d %s", w.Code, w.Header())
		}
		ts.want(t, http.StatusNotFound, http.MethodGet, base+"/files/raw?path="+filepath.Join(repo, "shot.png"), "", auth)
	})
	t.Run("markdown links", func(t *testing.T) {
		w := ts.do(http.MethodPost, base+"/files/resolve", `{"paths":["wt-only.md","`+filepath.Join(wt, "README.md")+`"]}`, auth)
		var got struct{ Files []resolvedFile }
		if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != http.StatusOK || len(got.Files) != 2 || !got.Files[0].Exists || !got.Files[1].Exists {
			t.Fatalf("resolve = %d %s", w.Code, w.Body)
		}
	})
	t.Run("changes", func(t *testing.T) {
		var out Changes
		get(base+"/changes?scope=workspace", &out)
		paths := map[string]string{}
		for _, f := range out.Files {
			paths[f.Path] = f.Status
		}
		if paths["README.md"] != "modified" || paths["wt-only.md"] != "untracked" || len(paths) != 3 {
			t.Fatalf("changes = %+v", out.Files)
		}
	})
	t.Run("terminal", func(t *testing.T) {
		setTerminal(t, ts.m, true)
		if res := runCommand(t, ts, project, map[string]string{"command": "true", "task_id": sum.ID}); res.start.Cwd != wt {
			t.Fatalf("terminal dir = %q, want %q", res.start.Cwd, wt)
		}
		other := addProject(t, ts.m, t.TempDir())
		ts.want(t, http.StatusNotFound, http.MethodPost, "/api/projects/"+other+"/terminal/run", `{"command":"true","task_id":"`+sum.ID+`"}`, auth)
	})
	// The Project's folder is untouched by all of it.
	if out := gitOutput(t, repo, "status", "--porcelain"); out != "" {
		t.Fatalf("project status = %q", out)
	}
}

// The @ picker of a draft Thread lists the chosen base, as the worktree made
// at the first send will hold it.
func TestProjectFilesListTheBase(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	project := addProject(t, ts.m, repo)
	auth := withCookie(ts)
	list := func(query string) (int, FileList) {
		w := ts.do(http.MethodGet, "/api/projects/"+project+"/files?"+query, "", auth)
		var out FileList
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	if code, out := list("q=feature-only"); code != http.StatusOK || len(out.Files) != 0 {
		t.Fatalf("checked-out list = %d %+v", code, out)
	}
	if code, out := list("q=feature-only&base=feature"); code != http.StatusOK || len(out.Files) != 1 || out.Files[0] != (FileEntry{Path: "feature-only.go", Type: "file"}) {
		t.Fatalf("base list = %d %+v", code, out)
	}
	if code, out := list("q=docs&base=feature"); code != http.StatusOK || len(out.Files) == 0 || out.Files[0] != (FileEntry{Path: "docs", Type: "directory"}) {
		t.Fatalf("base folders = %d %+v", code, out)
	}
	for _, bad := range []string{"base=missing", "base=-p"} {
		if code, _ := list(bad); code != http.StatusBadRequest {
			t.Fatalf("%s = %d", bad, code)
		}
	}
}

func TestProjectBranchesRoute(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	gitIn(t, repo, "update-ref", "refs/remotes/origin/main", "main")
	gitIn(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	ts := newTestServer(t, ServerConfig{})
	project := addProject(t, ts.m, repo)
	w := ts.do(http.MethodGet, "/api/projects/"+project+"/branches", "", withCookie(ts))
	var out BranchList
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != http.StatusOK {
		t.Fatalf("branches = %d %s", w.Code, w.Body)
	}
	got := map[string]bool{}
	for _, b := range out.Branches {
		got[b.Name] = b.Remote
		if b.UpdatedAt.IsZero() {
			t.Fatalf("no date: %+v", b)
		}
	}
	if len(got) != 3 || got["main"] || got["feature"] || !got["origin/main"] {
		t.Fatalf("branches = %+v", out.Branches)
	}
	ts.want(t, http.StatusNotFound, http.MethodGet, "/api/projects/missing/branches", "", withCookie(ts))
}

func TestCreateOnNewBranch(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	project := addProject(t, ts.m, repo)
	w := ts.do(http.MethodPost, "/api/sessions", `{"project_id":"`+project+`","provider":"fake","place":{"mode":"branch"}}`, withCookie(ts))
	var sum SessionSummary
	if err := json.Unmarshal(w.Body.Bytes(), &sum); err != nil || w.Code != http.StatusCreated {
		t.Fatalf("create = %d %s", w.Code, w.Body)
	}
	if sum.Workdir != repo || sum.Worktree != (WorktreeInfo{}) || !strings.HasPrefix(sum.Branch, "uam/") {
		t.Fatalf("summary = %+v", sum)
	}
	if got := gitOutput(t, repo, "symbolic-ref", "--short", "HEAD"); got != sum.Branch {
		t.Fatalf("project HEAD = %q, want %q", got, sum.Branch)
	}
	for _, body := range []string{
		`{"mode":"elsewhere"}`, `{"mode":"branch","base":"main"}`, `{"mode":"worktree","base":"--orphan"}`,
	} {
		w := ts.do(http.MethodPost, "/api/sessions", `{"project_id":"`+project+`","provider":"fake","place":`+body+`}`, withCookie(ts))
		if w.Code != http.StatusBadRequest {
			t.Fatalf("place %s = %d %s", body, w.Code, w.Body)
		}
	}
}

// A new branch switches the folder every Thread in it shares, so it waits
// for a Thread working there, and names it; a new worktree does not wait.
func TestNewBranchRefusedWhileAThreadWorksInTheFolder(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	useWorktreeRoot(t, ts.m)
	project := addProject(t, ts.m, repo)
	other, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "Write docs"})
	noErr(t, err)
	setSession(ts.m, other.ID, func(s *webSession) { s.base = StateWorking })
	w := ts.do(http.MethodPost, "/api/sessions", `{"project_id":"`+project+`","provider":"fake","place":{"mode":"branch"}}`, withCookie(ts))
	var reply struct {
		Error string   `json:"error"`
		Code  string   `json:"code"`
		Refs  []string `json:"refs"`
	}
	_ = json.Unmarshal(w.Body.Bytes(), &reply)
	if w.Code != http.StatusConflict || reply.Code != codeBranchBusy || len(reply.Refs) != 1 || reply.Refs[0] != other.ID || !strings.HasPrefix(reply.Error, "“Write docs” is working in this folder") {
		t.Fatalf("refusal = %d %s", w.Code, w.Body)
	}
	if got := gitOutput(t, repo, "symbolic-ref", "--short", "HEAD"); got != "main" {
		t.Fatalf("project HEAD = %q", got)
	}
	if n := len(ts.m.List()); n != 1 {
		t.Fatalf("sessions = %d", n)
	}
	if _, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Place: &PlaceRequest{Mode: placeWorktree}}); err != nil {
		t.Fatalf("worktree while busy: %v", err)
	}
}

// A Thread whose conversation does not open leaves no worktree or branch.
func TestFailedCreateTakesTheWorktreeBack(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	ts.prov.SetOpenError(context.DeadlineExceeded)
	if _, err := worktreeThreadErr(t, ts, repo); err == nil {
		t.Fatal("create succeeded")
	}
	if out := gitOutput(t, repo, "worktree", "list", "--porcelain"); strings.Count(out, "worktree ") != 1 {
		t.Fatalf("worktrees = %q", out)
	}
	if out := gitOutput(t, repo, "branch", "--list", "uam/*"); out != "" {
		t.Fatalf("branches = %q", out)
	}
}

func worktreeThreadErr(t *testing.T, ts *testServer, repo string) (SessionSummary, error) {
	useWorktreeRoot(t, ts.m)
	p, err := ts.m.AddProject(repo, "")
	if err != nil {
		return SessionSummary{}, err
	}
	return ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: p.ID, Place: &PlaceRequest{Mode: placeWorktree}})
}

// The branch is named once, from the Thread's name, when the worktree is
// made, and keeps that name: the Copilot CLI never renames a worktree's
// branch either.
func TestWorktreeBranchIsNamedOnceFromTheThread(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	useWorktreeRoot(t, ts.m)
	project := addProject(t, ts.m, repo)
	sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Name: "Fix the parser!", Place: &PlaceRequest{Mode: placeWorktree}})
	noErr(t, err)
	if sum.Branch != "uam/fix-parser" || sum.Worktree.Branch != sum.Branch || filepath.Base(sum.Worktree.Path) != "uam-fix-parser" {
		t.Fatalf("summary = %+v", sum)
	}
	if _, err := ts.m.Rename(sum.ID, "Something else"); err != nil {
		t.Fatal(err)
	}
	time.Sleep(100 * time.Millisecond)
	if got, _ := ts.m.Summary(sum.ID); got.Worktree.Branch != "uam/fix-parser" {
		t.Fatalf("renamed: %+v", got.Worktree)
	}
	if out := gitOutput(t, sum.Workdir, "symbolic-ref", "--short", "HEAD"); out != "uam/fix-parser" {
		t.Fatalf("HEAD = %q", out)
	}
	// A name a local or a remote branch has gets a number, so a push never
	// lands on an older branch.
	gitIn(t, repo, "update-ref", "refs/remotes/origin/uam/add-tests", "main")
	again, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Name: "Add tests", Place: &PlaceRequest{Mode: placeWorktree}})
	noErr(t, err)
	if b := again.Worktree.Branch; b != "uam/add-tests-2" {
		t.Fatalf("branch = %q", b)
	}
}

// The agent is told its branch, its base and how its work leaves, so it
// pushes its own branch without asking which.
func TestWorktreeThreadIsToldItsBranchAndBase(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := worktreeThread(t, ts, repo, "feature")
	opens := ts.prov.Opens()
	got := opens[len(opens)-1].Instructions
	for _, want := range []string{"git worktree", repo, sum.Worktree.Branch, "started from feature", "`git push -u origin HEAD`", "into feature", "do not ask which branch to push"} {
		if !strings.Contains(got, want) {
			t.Fatalf("instructions lack %q: %s", want, got)
		}
	}
}

// A worktree Thread is still one after a restart.
func TestWorktreeThreadSurvivesRestart(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	st := openTestStore(t)
	prov := agenttest.NewProvider("fake", allCaps)
	m := startManager(t, st, prov)
	useWorktreeRoot(t, m)
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, m, repo), Place: &PlaceRequest{Mode: placeWorktree, Base: "feature"}})
	noErr(t, err)
	noErr(t, m.Shutdown(context.Background()))
	again := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	got, err := again.Summary(sum.ID)
	noErr(t, err)
	if got.Workdir != sum.Workdir || got.Worktree != sum.Worktree {
		t.Fatalf("after restart = %+v / %+v, want %+v / %+v", got.Workdir, got.Worktree, sum.Workdir, sum.Worktree)
	}
	waitUntil(t, "branch", func() bool {
		again.refreshBranches(t.Context(), true)
		got, _ = again.Summary(sum.ID)
		return got.Branch == sum.Worktree.Branch
	})
	for _, dir := range again.RecentWorkdirs() {
		if dir == sum.Workdir {
			t.Fatal("a worktree is offered as a Project folder")
		}
	}
}

// A worktree from the remote fetches origin's copy of its base first; the
// default stays the local branch.
func TestWorktreeFromRemoteFetchesTheBase(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	origin := filepath.Join(t.TempDir(), "origin.git")
	gitIn(t, repo, "init", "-q", "--bare", origin)
	gitIn(t, repo, "remote", "add", "origin", origin)
	writeRepoFile(t, repo, "pushed.txt", "only on origin\n")
	gitIn(t, repo, "add", "pushed.txt")
	gitIn(t, repo, "commit", "-q", "-m", "pushed")
	gitIn(t, repo, "push", "-q", "origin", "main")
	gitIn(t, repo, "reset", "-q", "--hard", "HEAD~1")
	gitIn(t, repo, "update-ref", "refs/remotes/origin/main", "main") // a stale copy, as before a fetch
	ts := newTestServer(t, ServerConfig{})
	useWorktreeRoot(t, ts.m)
	project := addProject(t, ts.m, repo)

	code, local, no := createWithPlace(t, ts, project, `{"mode":"worktree"}`)
	if code != http.StatusCreated {
		t.Fatalf("local = %d %+v", code, no)
	}
	if _, err := os.Stat(filepath.Join(local.Workdir, "pushed.txt")); err == nil || local.Worktree.Base != "main" {
		t.Fatalf("the local worktree = %+v, holds the remote commit: %v", local.Worktree, err)
	}
	code, remote, no := createWithPlace(t, ts, project, `{"mode":"worktree","remote":true}`)
	if code != http.StatusCreated {
		t.Fatalf("remote = %d %+v", code, no)
	}
	if _, err := os.Stat(filepath.Join(remote.Workdir, "pushed.txt")); err != nil || remote.Worktree.Base != "main" {
		t.Fatalf("the remote worktree = %+v, lacks the remote commit: %v", remote.Worktree, err)
	}
	if code, _, _ := createWithPlace(t, ts, project, `{"mode":"worktree","base":"feature","remote":true}`); code == http.StatusCreated {
		t.Fatal("a base origin does not have made a worktree")
	}
	if code, _, _ := createWithPlace(t, ts, project, `{"mode":"current","remote":true}`); code != http.StatusBadRequest {
		t.Fatalf("remote outside a worktree = %d", code)
	}
}

// Concurrent worktree creates with the same title serialize branch picking and
// worktree add, so both succeed with distinct branches and folders.
func TestConcurrentWorktreeCreateSameTitle(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	useWorktreeRoot(t, ts.m)
	project := addProject(t, ts.m, repo)

	const n = 4
	var (
		wg   sync.WaitGroup
		mu   sync.Mutex
		sums []SessionSummary
		errs []error
	)
	start := make(chan struct{})
	for range n {
		wg.Go(func() {
			<-start
			sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Name: "Same title", Place: &PlaceRequest{Mode: placeWorktree}})
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				errs = append(errs, err)
			} else {
				sums = append(sums, sum)
			}
		})
	}
	close(start)
	wg.Wait()
	if len(errs) != 0 {
		t.Fatalf("concurrent create errors: %v", errs)
	}
	branches := map[string]bool{}
	paths := map[string]bool{}
	for _, s := range sums {
		if branches[s.Worktree.Branch] || paths[s.Worktree.Path] {
			t.Fatalf("duplicate branch or path: %+v", sums)
		}
		branches[s.Worktree.Branch] = true
		paths[s.Worktree.Path] = true
	}
}

// If another process takes the chosen branch name between freeBranch and
// git worktree add, makePlace retries once with a fresh name.
func TestWorktreeCreateRetriesWhenBranchTakenExternally(t *testing.T) {
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	useWorktreeRoot(t, ts.m)
	project := addProject(t, ts.m, repo)

	var seen []string
	prev := beforeMakeWorktree
	beforeMakeWorktree = func(branch string) {
		seen = append(seen, branch)
		if len(seen) == 1 {
			gitIn(t, repo, "branch", branch)
		}
	}
	t.Cleanup(func() { beforeMakeWorktree = prev })

	sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: project, Name: "Raced branch", Place: &PlaceRequest{Mode: placeWorktree}})
	if err != nil {
		t.Fatalf("create failed after external race: %v", err)
	}
	if len(seen) != 2 || seen[0] != "uam/raced-branch" || sum.Worktree.Branch == seen[0] || !strings.HasPrefix(sum.Worktree.Branch, "uam/raced-branch-") {
		t.Fatalf("attempts = %v, branch = %q", seen, sum.Worktree.Branch)
	}
}

// When git cannot switch the Project folder back, the undo says so and keeps
// the branch that is checked out.
func TestUndoOfANewBranchReportsThatItStays(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	project := addProject(t, ts.m, repo)
	_, place, undo, err := ts.m.makePlace(t.Context(), Project{ID: project, Dir: repo}, &PlaceRequest{Mode: placeBranch}, "Undo a branch", true)
	noErr(t, err)
	lock := filepath.Join(repo, ".git", "index.lock") // another git is at work
	noErr(t, os.WriteFile(lock, nil, 0o600))
	if err := undo(); err == nil || !strings.Contains(err.Error(), "back to main") || gitOutput(t, repo, "symbolic-ref", "--short", "HEAD") != place.Branch {
		t.Fatalf("undo = %v", err)
	}
	noErr(t, os.Remove(lock))
	noErr(t, undo())
	if head, out := gitOutput(t, repo, "symbolic-ref", "--short", "HEAD"), gitOutput(t, repo, "branch", "--list", "uam/*"); head != "main" || out != "" {
		t.Fatalf("HEAD = %q, branches = %q", head, out)
	}
}

// Undoing a half-made worktree still removes the worktree and branch when m.ctx
// has already been cancelled for shutdown.
func TestShutdownUndoRemovesWorktreeAndBranch(t *testing.T) {
	t.Parallel()
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	useWorktreeRoot(t, ts.m)
	project := addProject(t, ts.m, repo)

	_, place, undo, err := ts.m.makePlace(t.Context(), Project{ID: project, Dir: repo}, &PlaceRequest{Mode: placeWorktree}, "Shutdown undo", true)
	noErr(t, err)
	ts.m.cancel()
	noErr(t, undo())

	if _, err := os.Stat(place.Worktree); !os.IsNotExist(err) {
		t.Fatalf("worktree still exists after cancelled-ctx undo: %v", err)
	}
	if out := gitOutput(t, repo, "worktree", "list", "--porcelain"); strings.Count(out, "worktree ") != 1 {
		t.Fatalf("worktrees = %q", out)
	}
	if out := gitOutput(t, repo, "branch", "--list", "uam/*"); out != "" {
		t.Fatalf("branches = %q", out)
	}
}
