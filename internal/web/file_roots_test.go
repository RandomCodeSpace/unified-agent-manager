package web

import (
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// worktreeTask is rawImageTask with its Thread moved to a worktree in the
// Project's folder that holds only.txt and page/index.html.
func worktreeTask(t *testing.T, ts *testServer) (id, projectDir, worktree string) {
	t.Helper()
	sum, realDir, _ := rawImageTask(t, ts)
	worktree = filepath.Join(realDir, feature.WorktreesFolder, "uam-x")
	for name, text := range map[string]string{"only.txt": "worktree", "page/index.html": "<h1>worktree</h1>"} {
		noErr(t, os.MkdirAll(filepath.Join(worktree, filepath.Dir(name)), 0o755))
		noErr(t, os.WriteFile(filepath.Join(worktree, name), []byte(text), 0o600))
	}
	// What the Project's folder has beside its own files: another Thread's
	// worktree, git's files, one with settings, and links into the first two.
	for name, text := range map[string]string{
		feature.WorktreesFolder + "/uam-y/other.txt": "other thread", ".git/config": "[core]", ".env": "A=1", ".env.example": "A=",
	} {
		noErr(t, os.MkdirAll(filepath.Join(realDir, filepath.Dir(name)), 0o755))
		noErr(t, os.WriteFile(filepath.Join(realDir, name), []byte(text), 0o600))
	}
	noErr(t, os.WriteFile(filepath.Join(realDir, feature.WorktreesFolder, "uam-y", "shot.png"), pngBytes(t), 0o600))
	for link, target := range map[string]string{
		"to-worktree.txt": feature.WorktreesFolder + "/uam-y/other.txt", "to-shot.png": feature.WorktreesFolder + "/uam-y/shot.png", "to-git.txt": ".git/config",
	} {
		noErr(t, os.Symlink(target, filepath.Join(realDir, link)))
	}
	setSession(ts.m, sum.ID, func(s *webSession) {
		s.workdir, s.realWorkdir = worktree, ""
		s.folder.place = &store.WebPlace{Mode: placeWorktree, Branch: "uam/x", Worktree: worktree}
		s.files.edits = map[string]time.Time{filepath.Join(worktree, "shots", "x.txt"): time.Now()}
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
		"only.txt":                           {Exists: true, Kind: "file"},
		"notes.txt":                          {Exists: true, Kind: "file", FromProject: worktreeLacks},
		"./notes.txt":                        {Exists: true, Kind: "file", FromProject: worktreeLacks},
		filepath.Join(worktree, "notes.txt"): {Exists: true, Kind: "file", FromProject: worktreeLacks},
		"shots":                              {Kind: "directory", FromProject: worktreeLacks},
		"page":                               {Kind: "directory"},
		feature.WorktreesFolder + "/uam-x/only.txt": none,
		"to-worktree.txt":                        none,
		"to-git.txt":                             none,
		".git/config":                            none,
		".git":                                   none,
		".env":                                   none,
		".env.example":                           {Exists: true, Kind: "file", FromProject: worktreeLacks},
		"outside-link.png":                       none,
		"../../notes.txt":                        none,
		filepath.Join(worktree, "../../x/a.txt"): none,
		// A bare name is searched for in the worktree only while that is there.
		"a.PNG": none,
	})
	noErr(t, os.RemoveAll(worktree))
	setSession(ts.m, id, func(s *webSession) {
		s.files.nativePaths = []string{feature.WorktreesFolder + "/uam-y/other.txt", "to-worktree.txt", ".git/config"}
	})
	check("a removed worktree", map[string]resolvedFile{
		"other.txt":                          none,
		"to-worktree.txt":                    none,
		"config":                             none,
		"only.txt":                           none,
		"notes.txt":                          {Exists: true, Kind: "file", FromProject: worktreeRemoved},
		filepath.Join(worktree, "notes.txt"): {Exists: true, Kind: "file", FromProject: worktreeRemoved},
		"shots":                              {Kind: "directory", FromProject: worktreeRemoved},
		"a.PNG":                              {Kind: "file", Target: "shots/a.PNG", FromProject: worktreeRemoved},
		// The Thread's record names the file by its path in the worktree.
		"x.txt": {Kind: "file", Target: "shots/x.txt", FromProject: worktreeRemoved},
	})
}

func TestPrivatePath(t *testing.T) {
	t.Parallel()
	for path, want := range map[string]bool{
		".git": true, ".git/config": true, ".GIT/config": true, "sub/.git/HEAD": true, ".Worktrees/uam-y/a.txt": true,
		"a.txt": false, ".gitignore": false, ".github/ci.yml": false, "docs/git/a.md": false, "": false,
		".env": true, "app/.ENV.local": true, "keys/server.pem": true, ".ssh/config": true, "credentials.json": true,
		".env.example": false, "app/.env.sample": false, "docs/environment.md": false, "src/key.go": false,
	} {
		if got := privatePath(path); got != want {
			t.Errorf("privatePath(%q) = %v", path, got)
		}
	}
}

// TestAWorktreesPlaceTakenByALink: a symbolic link or a file where the
// worktree was is not the worktree, and the Project's folder answers.
func TestAWorktreesPlaceTakenByALink(t *testing.T) {
	t.Parallel()
	for name, take := range map[string]func(worktree, outside string) error{
		"the worktree is a link": func(worktree, outside string) error { return os.Symlink(outside, worktree) },
		"the worktree is a file": func(worktree, _ string) error { return os.WriteFile(worktree, []byte("x"), 0o600) },
		"its folder is a link": func(worktree, outside string) error {
			parent := filepath.Dir(worktree)
			noErr(t, os.RemoveAll(parent))
			noErr(t, os.MkdirAll(filepath.Join(outside, filepath.Base(worktree)), 0o755))
			noErr(t, os.WriteFile(filepath.Join(outside, filepath.Base(worktree), "outside.txt"), []byte("not here"), 0o600))
			return os.Symlink(outside, parent)
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ts := newTestServer(t, ServerConfig{})
			id, _, worktree := worktreeTask(t, ts)
			outside := t.TempDir()
			noErr(t, os.WriteFile(filepath.Join(outside, "outside.txt"), []byte("not here"), 0o600))
			noErr(t, os.WriteFile(filepath.Join(outside, "outside.png"), pngBytes(t), 0o600))
			noErr(t, os.RemoveAll(worktree))
			noErr(t, take(worktree, outside))
			got, err := ts.m.resolveFiles(t.Context(), id, []string{"outside.txt", "notes.txt"}, true)
			noErr(t, err)
			if got[0].Exists || got[0].Kind != "unavailable" || !got[1].Exists || got[1].FromProject != worktreeRemoved {
				t.Errorf("resolved %+v", got)
			}
			view := authenticatedFileView(t, ts)
			for _, target := range []string{viewURL(id, "outside.txt"), rawURL(id, "outside.png")} {
				if w := view(http.MethodGet, target); w.Code != http.StatusNotFound {
					t.Errorf("%s = %d", target, w.Code)
				}
			}
			if list, err := ts.m.Tree(t.Context(), id, ""); err != nil || list.FromProject != worktreeRemoved {
				t.Errorf("tree = %+v, %v", list, err)
			}
		})
	}
}

func TestAFileFromTheProjectsFolderOpensAlone(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	id, projectDir, worktree := worktreeTask(t, ts)
	noErr(t, os.MkdirAll(filepath.Join(projectDir, "site"), 0o755))
	for name, text := range map[string]string{"site/index.html": "<h1>project</h1>", "site/.env": "TOKEN=x"} {
		noErr(t, os.WriteFile(filepath.Join(projectDir, name), []byte(text), 0o600))
	}
	auth, https := withCookie(ts), reqOpt(behindHTTPSProxy)
	var companion *http.Cookie
	withCompanion := func(r *http.Request) { r.AddCookie(companion) }
	// open follows the view route and returns the URL that its key opens.
	open := func(path, body, from string) string {
		t.Helper()
		w := ts.do(http.MethodGet, viewURL(id, path), "", auth, https)
		loc := w.Header().Get("Location")
		for _, c := range w.Result().Cookies() {
			if c.Name == fileCookieName {
				companion = c
			}
		}
		if w := ts.do(http.MethodGet, loc, "", https, withCompanion); w.Code != http.StatusOK || w.Body.String() != body || w.Header().Get(headerFromProject) != from {
			t.Fatalf("%s = %d %q from %q", path, w.Code, w.Body, w.Header().Get(headerFromProject))
		}
		return loc
	}
	own := strings.TrimSuffix(open("only.txt", "worktree", ""), "only.txt")
	page := strings.TrimSuffix(open("site/index.html", "<h1>project</h1>", worktreeLacks), "index.html")
	for target, want := range map[string]int{
		own + "page/": http.StatusOK,
		// A page of the worktree cannot read the Project's folder.
		own + "notes.txt": http.StatusNotFound,
		// A page of the Project's folder reads nothing beside it.
		page + ".env": http.StatusUnauthorized,
		page + "":     http.StatusUnauthorized,
		// The address that a browser makes of "../notes.txt".
		strings.TrimSuffix(page, "site/") + "notes.txt": http.StatusUnauthorized,
		page + "index.html/":                            http.StatusUnauthorized,
		page + "%2E%2E/only.txt":                        http.StatusUnauthorized,
	} {
		// The browser keeps one companion cookie, whichever key it was set for.
		if w := ts.do(http.MethodGet, target, "", https, withCompanion); w.Code != want {
			t.Errorf("%s = %d, want %d", target, w.Code, want)
		}
	}
	view := authenticatedFileView(t, ts)
	for _, path := range []string{"site", "site/", "to-worktree.txt", "to-git.txt", ".git/config", feature.WorktreesFolder + "/uam-y/other.txt", "outside-link.png"} {
		if w := view(http.MethodGet, viewURL(id, path)); w.Code != http.StatusNotFound {
			t.Errorf("%s = %d", path, w.Code)
		}
	}
	noErr(t, os.RemoveAll(worktree))
	open("notes.txt", "plain text", worktreeRemoved)
	if w := view(http.MethodGet, viewURL(id, "only.txt")); w.Code != http.StatusNotFound {
		t.Fatalf("file gone with its worktree = %d", w.Code)
	}
	if w := view(http.MethodGet, viewURL("nope", "notes.txt")); w.Code != http.StatusNotFound {
		t.Fatalf("unknown Thread = %d", w.Code)
	}
}

func TestAnImageOfTheProjectsFolderShowsInAReply(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	id, _, worktree := worktreeTask(t, ts)
	noErr(t, os.WriteFile(filepath.Join(worktree, "bad.png"), []byte("no image"), 0o600))
	auth := withCookie(ts)
	check := func(from string) {
		t.Helper()
		for _, path := range []string{"sky-dodge.png", filepath.Join(worktree, "sky-dodge.png")} {
			if w := ts.do(http.MethodGet, rawURL(id, path), "", auth); w.Code != http.StatusOK || w.Header().Get(headerFromProject) != from {
				t.Errorf("%s = %d from %q", path, w.Code, w.Header().Get(headerFromProject))
			}
		}
		for _, path := range []string{"to-shot.png", feature.WorktreesFolder + "/uam-y/shot.png", "outside-link.png", "none.png"} {
			if w := ts.do(http.MethodGet, rawURL(id, path), "", auth); w.Code != http.StatusNotFound {
				t.Errorf("%s = %d", path, w.Code)
			}
		}
		// The rules of an image hold there too.
		if w := ts.do(http.MethodGet, rawURL(id, "fake.png"), "", auth); w.Code != http.StatusUnsupportedMediaType {
			t.Errorf("fake.png = %d", w.Code)
		}
	}
	check(worktreeLacks)
	// The worktree's own file answers for its name, also when it is no image.
	if w := ts.do(http.MethodGet, rawURL(id, "bad.png"), "", auth); w.Code != http.StatusUnsupportedMediaType {
		t.Errorf("bad.png = %d", w.Code)
	}
	noErr(t, os.RemoveAll(worktree))
	check(worktreeRemoved)
	if w := ts.do(http.MethodGet, rawURL("nope", "sky-dodge.png"), "", auth); w.Code != http.StatusNotFound {
		t.Errorf("unknown Thread = %d", w.Code)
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
	list, err := ts.m.Tree(t.Context(), id, "")
	noErr(t, err)
	listed := func(path string) bool {
		return slices.ContainsFunc(list.Files, func(f FileEntry) bool { return f.Path == path })
	}
	if listed(".env") || !listed(".env.example") {
		t.Fatalf("the Project's folder lists %+v", list.Files)
	}
	if _, err := ts.m.Tree(t.Context(), id, "none"); err == nil {
		t.Fatal("a folder of neither root listed")
	}
	if _, err := ts.m.Tree(t.Context(), "nope", ""); err == nil {
		t.Fatal("unknown Thread listed")
	}
}

func TestAFileOfAnotherProjectOpensAlone(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	id, projectDir, _ := worktreeTask(t, ts)
	otherDir, scratch := t.TempDir(), t.TempDir()
	for _, name := range []string{"docs/page.html", "docs/style.css", feature.WorktreesFolder + "/uam-y/a.txt", "inner/b.txt", "docs/.env"} {
		noErr(t, os.MkdirAll(filepath.Join(otherDir, filepath.Dir(name)), 0o755))
		noErr(t, os.WriteFile(filepath.Join(otherDir, name), []byte(name), 0o600))
	}
	noErr(t, os.WriteFile(filepath.Join(scratch, "c.txt"), []byte("x"), 0o600))
	other := addProject(t, ts.m, otherDir)
	inner := addProject(t, ts.m, filepath.Join(otherDir, "inner"))
	ts.m.mu.Lock()
	own := ts.m.sessions[id].projectID
	names := map[string]string{}
	for id, p := range ts.m.projects {
		names[id] = p.Name
	}
	ts.m.projects["none"] = &Project{ID: "none", Dir: scratch, Scratch: true}
	ts.m.mu.Unlock()

	in := func(project, target string) resolvedFile {
		return resolvedFile{Kind: "file", Target: target, Project: &fileProject{project, names[project]}}
	}
	none := resolvedFile{Kind: "unavailable"}
	for path, want := range map[string]resolvedFile{
		filepath.Join(otherDir, "docs/page.html"):                       in(other, "docs/page.html"),
		otherDir + "/docs/../docs/page.html":                            in(other, "docs/page.html"),
		filepath.Join(otherDir, "inner/b.txt"):                          in(inner, "b.txt"),
		filepath.Join(projectDir, "notes.txt"):                          in(own, "notes.txt"),
		filepath.Join(otherDir, "docs"):                                 none,
		filepath.Join(otherDir, "docs/none.html"):                       none,
		filepath.Join(otherDir, "docs/.env"):                            none,
		filepath.Join(projectDir, "outside-link.x"):                     none,
		filepath.Join(otherDir, feature.WorktreesFolder, "uam-y/a.txt"): none,
		filepath.Join(scratch, "c.txt"):                                 none,
	} {
		want.Path = path
		got, err := ts.m.resolveFiles(t.Context(), id, []string{path}, false)
		noErr(t, err)
		if !reflect.DeepEqual(got[0], want) {
			t.Errorf("%s: %+v, want %+v", path, got[0], want)
		}
	}

	auth := withCookie(ts)
	ts.want(t, http.StatusUnauthorized, http.MethodGet, viewURL(id, "docs/page.html?project="+other), "")
	w := ts.want(t, http.StatusFound, http.MethodGet, viewURL(id, "docs/page.html?download=1&project="+other), "", auth)
	loc := w.Header().Get("Location")
	if w := ts.want(t, http.StatusOK, http.MethodGet, loc, ""); w.Body.String() != "docs/page.html" || !strings.HasPrefix(w.Header().Get("Content-Disposition"), "attachment") {
		t.Fatalf("download = %q, %v", w.Body, w.Header())
	}
	thread := ts.want(t, http.StatusFound, http.MethodGet, viewURL(id, "only.txt"), "", auth).Header().Get("Location")
	for name, target := range map[string]string{
		"a file beside the page":               strings.Replace(loc, "page.html", "style.css", 1),
		"a file beside the page, as it asks":   strings.Replace(strings.SplitN(loc, "?", 2)[0], "page.html", "style.css", 1),
		"the same path in the Thread's folder": strings.SplitN(loc, "?", 2)[0],
		"the same path in another Project":     strings.Replace(loc, other, inner, 1),
		"the Thread's own key":                 strings.Replace(thread, "only.txt", "docs/page.html?project="+other, 1),
	} {
		if w := ts.do(http.MethodGet, target, ""); w.Code != http.StatusUnauthorized {
			t.Errorf("%s = %d", name, w.Code)
		}
	}
	noErr(t, os.MkdirAll(filepath.Join(otherDir, ".git"), 0o755))
	noErr(t, os.WriteFile(filepath.Join(otherDir, ".git", "config"), []byte("[core]"), 0o600))
	noErr(t, os.WriteFile(filepath.Join(otherDir, "docs", "index.html"), []byte("index"), 0o600))
	noErr(t, os.Symlink("../"+feature.WorktreesFolder+"/uam-y/a.txt", filepath.Join(otherDir, "docs", "link.txt")))
	for _, target := range []string{
		"c.txt?project=none", "notes.txt?project=nope", feature.WorktreesFolder + "/uam-y/a.txt?project=" + other, ".git/config?project=" + other, "docs/.env?project=" + other,
		// One regular file, never a folder's page, and never by a link into a worktree.
		"docs?project=" + other, "docs/?project=" + other, "docs/link.txt?project=" + other,
	} {
		if w := authenticatedFileView(t, ts)(http.MethodGet, viewURL(id, target)); w.Code != http.StatusNotFound {
			t.Errorf("%s = %d", target, w.Code)
		}
	}
	// Only a Thread that is there opens a file of another Project.
	if w := authenticatedFileView(t, ts)(http.MethodGet, viewURL("nope", "docs/page.html?project="+other)); w.Code != http.StatusNotFound {
		t.Errorf("unknown Thread = %d", w.Code)
	}
}

// A page that opens alone is sent with UAM's part and without the files beside
// it, and its own parameters choose no other Project.
func TestAPageThatOpensAloneLoadsNoSibling(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	id, projectDir, worktree := worktreeTask(t, ts)
	otherDir := t.TempDir()
	const page = `<link rel="stylesheet" href="style.css"><script src="app.js"></script><img src="shot.png"><a href="b.html">b</a>`
	files := map[string]string{"site/index.html": page, "site/style.css": "h1{color:red}", "site/app.js": "run()", "site/shot.png": "PNG"}
	writeTree(t, projectDir, files)
	writeTree(t, otherDir, files)
	other := addProject(t, ts.m, otherDir)
	inner := addProject(t, ts.m, filepath.Join(otherDir, "site"))
	auth := withCookie(ts)
	get := func(target, dest string) (int, string) {
		w := ts.do(http.MethodGet, target, "", withHeader("Sec-Fetch-Dest", dest))
		return w.Code, w.Body.String()
	}
	for name, query := range map[string]string{"the Thread's Project": "?id=3", "another Project": "?id=3&project=" + other} {
		loc := ts.want(t, http.StatusFound, http.MethodGet, viewURL(id, "site/index.html"+query), "", auth).Header().Get("Location")
		if !strings.HasSuffix(loc, "/site/index.html"+query) {
			t.Fatalf("%s: the page's own parameters are lost in %q", name, loc)
		}
		for _, dest := range []string{"iframe", "document"} {
			if code, body := get(loc, dest); code != http.StatusOK || body != pageScript+page {
				t.Errorf("%s: page for %q = %d %s", name, dest, code, body)
			}
		}
		file := strings.TrimSuffix(loc, "index.html"+query)
		for what, target := range map[string]string{
			"the style sheet": file + "style.css" + query, "the page behind a link": file + "b.html" + query,
			"a further Project": file + "index.html?project=" + inner, "a Project before its own": file + "index.html?project=" + inner + "&project=" + other,
		} {
			if code, body := get(target, "iframe"); code != http.StatusUnauthorized {
				t.Errorf("%s: %s = %d %s", name, what, code, body)
			}
		}
	}
	// The same page in the Thread's own folder has its files, and its key opens no Project.
	writeTree(t, worktree, files)
	loc := ts.want(t, http.StatusFound, http.MethodGet, viewURL(id, "site/index.html"), "", auth).Header().Get("Location")
	if code, body := get(loc, "iframe"); code != http.StatusOK || !strings.Contains(body, "<style>h1{color:red}</style>") {
		t.Errorf("page of the Thread = %d %s", code, body)
	}
	if code, body := get(loc+"?project="+other, "iframe"); code != http.StatusUnauthorized {
		t.Errorf("another Project with the Thread's key = %d %s", code, body)
	}
}
