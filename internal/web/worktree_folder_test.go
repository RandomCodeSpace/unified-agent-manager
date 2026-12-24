package web

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// New worktrees go inside the repository, as
// <repository>/.worktrees/<branch slug>, when the owner set no
// worktreePathTemplate; the folder ignores itself, so the repository's own
// status stays clean. A repository's own Copilot settings choose the base
// (worktreeBaseRef) but never the folder. A worktree an earlier version made
// in a uam worktrees folder is still listed and removable.
func TestNewWorktreesGoWhereTheCopilotCLIPutsThem(t *testing.T) {
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	ts.m.worktreeRoot = t.TempDir()
	t.Setenv("COPILOT_HOME", t.TempDir())
	project := addProject(t, ts.m, repo)
	first, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "First", Place: &PlaceRequest{Mode: placeWorktree}})
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(repo, ".worktrees", "uam-first"); first.Worktree.Path != want {
		t.Fatalf("worktree at %q, want %q", first.Worktree.Path, want)
	}
	if ignore, err := os.ReadFile(filepath.Join(repo, ".worktrees", ".gitignore")); err != nil || string(ignore) != "*\n" {
		t.Fatalf("worktrees folder .gitignore = %q, %v", ignore, err)
	}
	if status := gitOutput(t, repo, "status", "--porcelain"); status != "" {
		t.Fatalf("repository status with a worktree inside = %q", status)
	}

	// The repository picks the remote's default branch as the base; its
	// folder template is ignored.
	writeRepoFile(t, repo, ".github/copilot/settings.json", `{"worktreeBaseRef":"defaultBranch","worktreePathTemplate":"`+t.TempDir()+`/{branch}"}`)
	gitIn(t, repo, "update-ref", "refs/remotes/origin/feature", "feature")
	gitIn(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/feature")
	second, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "Second", Place: &PlaceRequest{Mode: placeWorktree}})
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(repo, ".worktrees", "uam-second"); second.Worktree.Path != want {
		t.Fatalf("second worktree at %q, want %q", second.Worktree.Path, want)
	}
	if _, err := os.Stat(filepath.Join(second.Worktree.Path, "feature-only.go")); err != nil {
		t.Fatalf("not started from the default branch: %v", err)
	}
	ts.m.mu.Lock()
	base := ts.m.sessions[second.ID].folder.place.Base
	ts.m.mu.Unlock()
	if base != "feature" {
		t.Fatalf("base = %q", base)
	}

	// A worktree in the folder earlier versions used.
	old := filepath.Join(ts.m.worktreeRoot, "demo", "uam-old")
	gitIn(t, repo, "worktree", "add", "-q", "-b", "uam/old", old, "main")
	// A worktree of the owner's own, on a branch uam did not make, is not one.
	gitIn(t, repo, "worktree", "add", "-q", "-b", "mine", filepath.Join(t.TempDir(), "mine"), "main")
	// Nor is a Project that is itself a linked worktree on a uam/… branch.
	asProject := filepath.Join(t.TempDir(), "as-project")
	gitIn(t, repo, "worktree", "add", "-q", "-b", "uam/as-project", asProject, "main")
	addProject(t, ts.m, asProject)
	list, err := ts.m.ListWorktrees(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	var paths []string
	for _, e := range list.Worktrees {
		paths = append(paths, e.Path)
	}
	slices.Sort(paths)
	want := []string{old, first.Worktree.Path, second.Worktree.Path}
	slices.Sort(want)
	if !slices.Equal(paths, want) || list.Root != "<repository>/.worktrees/<branch>" {
		t.Fatalf("listed %q under %q, want %q", paths, list.Root, want)
	}
	body, _ := json.Marshal(map[string]any{"path": old})
	if w := ts.do(http.MethodPost, "/api/worktrees/remove", string(body), withCookie(ts)); w.Code != http.StatusNoContent {
		t.Fatalf("remove = %d %s", w.Code, w.Body)
	}
	if !worktreeGone(old) {
		t.Fatal("not removed")
	}
}

// A worktree reached through a link is listed once, by the path its Thread
// was made with, though git lists the resolved one.
func TestWorktreeBehindALinkIsListedOnce(t *testing.T) {
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	ts.m.worktreeRoot = t.TempDir()
	real := t.TempDir()
	link := filepath.Join(t.TempDir(), "trees")
	if err := os.Symlink(real, link); err != nil {
		t.Fatal(err)
	}
	home := t.TempDir()
	t.Setenv("COPILOT_HOME", home)
	writeRepoFile(t, home, "settings.json", `{"worktreePathTemplate":"`+link+`/{branchSlug}"}`)
	project := addProject(t, ts.m, repo)
	sum, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "Linked", Place: &PlaceRequest{Mode: placeWorktree}})
	if err != nil {
		t.Fatal(err)
	}
	list, err := ts.m.ListWorktrees(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Worktrees) != 1 || list.Worktrees[0].Path != sum.Worktree.Path || list.Worktrees[0].TaskID != sum.ID {
		t.Fatalf("listed %+v, want only %q", list.Worktrees, sum.Worktree.Path)
	}
}

// The worktrees folder inside a Thread's folder is not its own: a Thread in
// the repository's folder does not work in, write to or wait on the
// worktrees made inside it, while each worktree holds its own files. A
// folder that must not be touched keeps everything inside it.
func TestWorktreesFolderIsNotAThreadsOwn(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		dir, path   string
		own, within bool
	}{
		{"/repo", "/repo", true, true},
		{"/repo", "/repo/src/a.go", true, true},
		{"/repo", "/repo/.worktrees", false, true},
		{"/repo", "/repo/.worktrees/uam-x/src/a.go", false, true},
		{"/repo", "/repo/src/.worktrees/a.go", true, true},
		{"/repo", "/repo/.worktree/a.go", true, true},
		{"/repo", "/other/a.go", false, false},
		{"/repo/.worktrees/uam-x", "/repo/.worktrees/uam-x/src/a.go", true, true},
		{"/repo/.worktrees/uam-x", "/repo/src/a.go", false, false},
		{"/repo/.worktrees/uam-x", "/repo/.worktrees/uam-y/a.go", false, false},
	} {
		if got := withinOwnDir(tc.dir, tc.path); got != tc.own {
			t.Errorf("withinOwnDir(%q, %q) = %v, want %v", tc.dir, tc.path, got, tc.own)
		}
		if got := feature.InDir(tc.dir, tc.path); got != tc.own {
			t.Errorf("feature.InDir(%q, %q) = %v, want %v", tc.dir, tc.path, got, tc.own)
		}
		if got := withinDir(tc.dir, tc.path); got != tc.within {
			t.Errorf("withinDir(%q, %q) = %v, want %v", tc.dir, tc.path, got, tc.within)
		}
	}
}

// A link at the worktrees folder's name, which a repository can carry, is
// not followed: no worktree is made and nothing is written where it points.
func TestWorktreesFolderMustBeARealFolder(t *testing.T) {
	repo := worktreeRepo(t)
	ts := newTestServer(t, ServerConfig{})
	ts.m.worktreeRoot = t.TempDir()
	t.Setenv("COPILOT_HOME", t.TempDir())
	project := addProject(t, ts.m, repo)
	elsewhere := t.TempDir()
	noErr(t, os.Symlink(elsewhere, filepath.Join(repo, ".worktrees")))
	_, err := ts.m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "Linked", Place: &PlaceRequest{Mode: placeWorktree}})
	if err == nil || !strings.Contains(err.Error(), "is not a folder") {
		t.Fatalf("create under a linked worktrees folder = %v", err)
	}
	if entries, err := os.ReadDir(elsewhere); err != nil || len(entries) != 0 {
		t.Fatalf("the link's target holds %v, %v", entries, err)
	}
}
