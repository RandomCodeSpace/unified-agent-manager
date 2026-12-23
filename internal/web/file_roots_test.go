package web

import (
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// worktreeTask is rawImageTask with its Thread moved to a worktree in the
// Project's folder that holds only.txt and page/index.html.
func worktreeTask(t *testing.T, ts *testServer) (id, projectDir, worktree string) {
	t.Helper()
	sum, realDir, _ := rawImageTask(t, ts)
	worktree = filepath.Join(realDir, worktreesFolder, "uam-x")
	for name, text := range map[string]string{"only.txt": "worktree", "page/index.html": "<h1>worktree</h1>"} {
		noErr(t, os.MkdirAll(filepath.Join(worktree, filepath.Dir(name)), 0o755))
		noErr(t, os.WriteFile(filepath.Join(worktree, name), []byte(text), 0o600))
	}
	setSession(ts.m, sum.ID, func(s *webSession) {
		s.workdir, s.realWorkdir = worktree, ""
		s.place = &store.WebPlace{Mode: placeWorktree, Branch: "uam/x", Worktree: worktree}
		s.edits = map[string]time.Time{filepath.Join(worktree, "shots", "x.txt"): time.Now()}
	})
	return sum.ID, realDir, worktree
}

func TestTheProjectsFolderAnswersForAWorktree(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	id, _, worktree := worktreeTask(t, ts)
	check := func(stage string, want map[string]resolvedFile) {
		t.Helper()
		for path, want := range want {
			want.Path = path
			got, err := ts.m.resolveFiles(t.Context(), id, []string{path}, true)
			noErr(t, err)
			if !reflect.DeepEqual(got[0], want) {
				t.Errorf("%s: %+v, want %+v", stage, got[0], want)
			}
		}
	}
	none := resolvedFile{Kind: "unavailable"}
	check("a worktree without the file", map[string]resolvedFile{
		"only.txt":                               {Exists: true, Kind: "file"},
		"notes.txt":                              {Exists: true, Kind: "file", FromProject: worktreeLacks},
		"./notes.txt":                            {Exists: true, Kind: "file", FromProject: worktreeLacks},
		filepath.Join(worktree, "notes.txt"):     {Exists: true, Kind: "file", FromProject: worktreeLacks},
		"shots":                                  {Kind: "directory", FromProject: worktreeLacks},
		"page":                                   {Kind: "directory"},
		worktreesFolder + "/uam-x/only.txt":      none,
		"outside-link.png":                       none,
		"../../notes.txt":                        none,
		filepath.Join(worktree, "../../x/a.txt"): none,
		// A bare name is searched for in the worktree only while that is there.
		"a.PNG": none,
	})
	noErr(t, os.RemoveAll(worktree))
	check("a removed worktree", map[string]resolvedFile{
		"only.txt":                           none,
		"notes.txt":                          {Exists: true, Kind: "file", FromProject: worktreeRemoved},
		filepath.Join(worktree, "notes.txt"): {Exists: true, Kind: "file", FromProject: worktreeRemoved},
		"shots":                              {Kind: "directory", FromProject: worktreeRemoved},
		"a.PNG":                              {Kind: "file", Target: "shots/a.PNG", FromProject: worktreeRemoved},
		// The Thread's record names the file by its path in the worktree.
		"x.txt": {Kind: "file", Target: "shots/x.txt", FromProject: worktreeRemoved},
	})
}

func TestAFileKeyOpensOneRoot(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	id, projectDir, worktree := worktreeTask(t, ts)
	noErr(t, os.MkdirAll(filepath.Join(projectDir, "site"), 0o755))
	noErr(t, os.WriteFile(filepath.Join(projectDir, "site", "index.html"), []byte("<h1>project</h1>"), 0o600))
	auth, https := withCookie(ts), reqOpt(behindHTTPSProxy)
	var companion *http.Cookie
	// open follows the view route and returns the URL of the folder its key opens.
	open := func(path, body, from string) string {
		t.Helper()
		w := ts.do(http.MethodGet, viewURL(id, path), "", auth, https)
		loc := w.Header().Get("Location")
		for _, c := range w.Result().Cookies() {
			if c.Name == fileCookieName {
				companion = c
			}
		}
		if w := ts.do(http.MethodGet, loc, "", https, func(r *http.Request) { r.AddCookie(companion) }); w.Code != http.StatusOK || w.Body.String() != body || w.Header().Get(headerFromProject) != from {
			t.Fatalf("%s = %d %q from %q", path, w.Code, w.Body, w.Header().Get(headerFromProject))
		}
		return strings.TrimSuffix(loc, path)
	}
	own := open("only.txt", "worktree", "")
	project := open("notes.txt", "plain text", worktreeLacks)
	open("site/", "<h1>project</h1>", worktreeLacks)
	for target, want := range map[string]int{
		own + "page/": http.StatusOK,
		// A page of the worktree cannot read the Project's folder.
		own + "notes.txt": http.StatusNotFound,
		// A page of the Project's folder reads its own files, and no Thread's worktree.
		project + "shots/x.txt":                       http.StatusOK,
		project + "site":                              http.StatusFound,
		project + "only.txt":                          http.StatusNotFound,
		project + worktreesFolder + "/uam-x/only.txt": http.StatusNotFound,
		project + "outside-link.png":                  http.StatusNotFound,
	} {
		// The browser keeps one companion cookie, whichever root it was set for.
		if w := ts.do(http.MethodGet, target, "", https, func(r *http.Request) { r.AddCookie(companion) }); w.Code != want {
			t.Errorf("%s = %d, want %d", target, w.Code, want)
		}
	}
	noErr(t, os.RemoveAll(worktree))
	open("notes.txt", "plain text", worktreeRemoved)
	if w := authenticatedFileView(t, ts)(http.MethodGet, viewURL(id, "only.txt")); w.Code != http.StatusNotFound {
		t.Fatalf("file gone with its worktree = %d", w.Code)
	}
	if w := authenticatedFileView(t, ts)(http.MethodGet, viewURL("nope", "notes.txt")); w.Code != http.StatusNotFound {
		t.Fatalf("unknown Thread = %d", w.Code)
	}
}

func TestAFolderOfARemovedWorktreeListsFromTheProject(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	id, projectDir, worktree := worktreeTask(t, ts)
	noErr(t, exec.Command("git", "-C", projectDir, "init", "-q").Run())
	noErr(t, exec.Command("git", "-C", worktree, "init", "-q").Run())
	tree := func(dir string, first, from string) {
		t.Helper()
		list, err := ts.m.Tree(t.Context(), id, dir)
		if err != nil || len(list.Files) == 0 || list.Files[0].Path != first || list.FromProject != from {
			t.Fatalf("tree %q = %+v, %v", dir, list, err)
		}
	}
	tree(".", "page", "")
	tree("shots", "shots/a.PNG", worktreeLacks)
	noErr(t, os.RemoveAll(worktree))
	tree("shots", "shots/a.PNG", worktreeRemoved)
	tree("", "shots", worktreeRemoved)
	if _, err := ts.m.Tree(t.Context(), "nope", ""); err == nil {
		t.Fatal("unknown Thread listed")
	}
}
