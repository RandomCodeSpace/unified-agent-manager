package web

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// specsRepoDir makes a git checkout team-specs, on main, in a new folder
// with no Project, and returns its resolved path.
func specsRepoDir(t *testing.T) string {
	t.Helper()
	parent, err := filepath.EvalSymlinks(t.TempDir())
	noErr(t, err)
	repo := filepath.Join(parent, "team-specs")
	noErr(t, os.MkdirAll(filepath.Join(repo, ".git"), 0o755))
	noErr(t, os.WriteFile(filepath.Join(repo, ".git", "HEAD"), []byte("ref: refs/heads/main\n"), 0o600))
	return repo
}

// specsRepoOn turns Settings → SDD → Allow a specs repo on.
func specsRepoOn(t *testing.T, ts *testServer) {
	t.Helper()
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"sdd_specs_repo":true}`, withCookie(ts))
}

func putSpecsRepo(t *testing.T, ts *testServer, code int, id, body string) (Project, string) {
	t.Helper()
	w := ts.want(t, code, http.MethodPut, "/api/projects/"+id+"/specs-repo", body, withCookie(ts))
	var p Project
	if code == http.StatusOK {
		noErr(t, json.Unmarshal(w.Body.Bytes(), &p))
	}
	return p, w.Body.String()
}

func specsBody(dir, folder string) string {
	b, _ := json.Marshal(map[string]any{"specs_repo": map[string]string{"dir": dir, "folder": folder}})
	return string(b)
}

// With the setting off the routes answer 404 and no Project has a specs
// repo, whatever it stored.
func TestSpecsRepoRoutesFollowTheSetting(t *testing.T) {
	ts := newTestServer(t, ServerConfig{})
	id := addProject(t, ts.m, t.TempDir())
	repo := specsRepoDir(t)
	ts.want(t, http.StatusNotFound, http.MethodGet, "/api/specs-repos", "", withCookie(ts))
	ts.want(t, http.StatusNotFound, http.MethodGet, "/api/specs-repos/check?dir="+repo, "", withCookie(ts))
	ts.want(t, http.StatusNotFound, http.MethodPost, "/api/specs-repos", `{"parent":"/x","name":"y"}`, withCookie(ts))
	putSpecsRepo(t, ts, http.StatusNotFound, id, specsBody(repo, "ledger-app"))

	specsRepoOn(t, ts)
	ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/specs-repos", `{"parent":`, withCookie(ts))
	ts.want(t, http.StatusBadRequest, http.MethodPut, "/api/projects/"+id+"/specs-repo", `{"specs_repo":`, withCookie(ts))
	p, _ := putSpecsRepo(t, ts, http.StatusOK, id, specsBody(repo, "ledger-app"))
	if p.SpecsRepo == nil || p.SpecsRepo.Dir != repo || p.SpecsRepo.Folder != "ledger-app" {
		t.Fatalf("project = %+v", p)
	}
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"sdd_specs_repo":false}`, withCookie(ts))
	ts.m.mu.Lock()
	specs := ts.m.specsLocked(ts.m.projects[id])
	ts.m.mu.Unlock()
	if specs != nil {
		t.Fatalf("specs with the setting off = %+v", specs)
	}
}

// Only the clean, link-free top of a git checkout that is no Project, holds
// none and is in none can be a specs repo, with one plain folder name.
func TestSetProjectSpecsRepoRefuses(t *testing.T) {
	ts := newTestServer(t, ServerConfig{})
	specsRepoOn(t, ts)
	projectDir, err := filepath.EvalSymlinks(t.TempDir())
	noErr(t, err)
	id := addProject(t, ts.m, projectDir)
	repo := specsRepoDir(t)

	link := filepath.Join(filepath.Dir(repo), "link-specs")
	noErr(t, os.Symlink(repo, link))
	notGit := filepath.Join(filepath.Dir(repo), "notes")
	noErr(t, os.Mkdir(notGit, 0o755))
	inProject := filepath.Join(projectDir, "specs")
	noErr(t, os.MkdirAll(filepath.Join(inProject, ".git"), 0o755))
	holding := specsRepoDir(t)
	addProject(t, ts.m, filepath.Join(mkdir(t, holding, "app")))
	other := specsRepoDir(t)
	addProject(t, ts.m, other)
	noErr(t, os.Symlink(t.TempDir(), filepath.Join(repo, "linked")))
	noErr(t, os.WriteFile(filepath.Join(repo, "file"), nil, 0o600))

	for name, tc := range map[string]struct{ dir, folder, want string }{
		"link":           {link, "ledger-app", "resolved folder path"},
		"not git":        {notGit, "ledger-app", "not a git repo"},
		"in a project":   {inProject, "ledger-app", "UAM Project"},
		"holds project":  {holding, "ledger-app", "UAM Project"},
		"is a project":   {other, "ledger-app", "UAM Project"},
		"relative":       {"team-specs", "ledger-app", "absolute"},
		"root":           {"/", "ledger-app", "filesystem root"},
		"dot dot":        {repo, "..", "cannot be"},
		"nested":         {repo, "a/b", "cannot contain /"},
		"dot folder":     {repo, ".git", "dot"},
		"empty":          {repo, "", "required"},
		"control":        {repo, "a\x01", "control"},
		"linked folder":  {repo, "linked", "not a folder"},
		"file folder":    {repo, "file", "not a folder"},
		"traversal path": {repo + "/../team-specs", "ledger-app", "resolved folder path"},
	} {
		t.Run(name, func(t *testing.T) {
			if _, body := putSpecsRepo(t, ts, http.StatusBadRequest, id, specsBody(tc.dir, tc.folder)); !strings.Contains(body, tc.want) {
				t.Fatalf("body = %s", body)
			}
		})
	}
	putSpecsRepo(t, ts, http.StatusNotFound, "missing", specsBody(repo, "ledger-app"))
	if p, _ := putSpecsRepo(t, ts, http.StatusOK, id, `{"specs_repo":null}`); p.SpecsRepo != nil {
		t.Fatalf("cleared = %+v", p)
	}
}

func mkdir(t *testing.T, parent, name string) string {
	t.Helper()
	p := filepath.Join(parent, name)
	noErr(t, os.MkdirAll(p, 0o755))
	return p
}

// A Thread of a Project with a specs repo gets its folder there as an
// additional folder and is told where its specs are; it may edit and run
// git in that folder only, even when the folder is in another Project.
func TestSpecsRepoAccess(t *testing.T) {
	ts := newTestServer(t, ServerConfig{})
	specsRepoOn(t, ts)
	m := ts.m
	repo := specsRepoDir(t)
	specs := mkdir(t, repo, "ledger-app")
	codeDir, err := filepath.EvalSymlinks(t.TempDir())
	noErr(t, err)
	id := addProject(t, m, codeDir)
	putSpecsRepo(t, ts, http.StatusOK, id, specsBody(repo, "ledger-app"))
	sum, err := m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: id, Name: "a"})
	noErr(t, err)
	req := ts.prov.Last().Request()
	if !slices.Contains(req.AdditionalDirectories, specs) || slices.Contains(req.AdditionalDirectories, repo) || !strings.Contains(req.Instructions, "uam specs: ") || !strings.Contains(req.Instructions, "SPECIFY_INIT_DIR="+specs) {
		t.Fatalf("open request dirs %q instructions %q", req.AdditionalDirectories, req.Instructions)
	}
	s := budgetSession(t, m, sum.ID)

	// The repo becomes a Project later: the Thread keeps its own folder.
	addProject(t, m, repo)
	edit := func(path string) string {
		return m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "edit", Workdir: s.workdir, Args: map[string]any{"path": path}}).Deny
	}
	if deny := edit(filepath.Join(specs, "specs", "004-csv-export", "spec.md")); deny != "" {
		t.Fatalf("edit in the specs folder: %q", deny)
	}
	for _, path := range []string{filepath.Join(repo, "README.md"), filepath.Join(specs, "..", "billing-api", "spec.md")} {
		if deny := edit(path); !strings.Contains(deny, "uam scope:") {
			t.Fatalf("edit %s: %q", path, deny)
		}
	}

	// A worktree Thread runs git in its worktree and its specs folder only.
	m.mu.Lock()
	s.place = &store.WebPlace{Mode: placeWorktree, Branch: "uam/x", Worktree: s.workdir}
	m.mu.Unlock()
	git := func(command string) string {
		return m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", Workdir: s.workdir, Args: map[string]any{"command": command}}).Deny
	}
	for command, deny := range map[string]bool{
		"git -C " + specs + " status":                  false,
		"git -C " + specs + "/specs add 004/spec.md":   false,
		"git -C " + repo + " status":                   true,
		"git -C " + specs + "/.. status":               true,
		"git --git-dir=" + repo + "/.git log":          true,
		"git -C " + filepath.Dir(repo) + " status":     true,
		"GIT_WORK_TREE=" + specs + "/../.. git status": true,
	} {
		if got := git(command); (got != "") != deny {
			t.Errorf("%q: deny = %q", command, got)
		}
	}

	// Shell commands that name specify get SPECIFY_INIT_DIR; others do not.
	v := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", Workdir: s.workdir, Args: map[string]any{"command": specs + "/.specify/scripts/bash/check-prerequisites.sh --json"}})
	if got, _ := v.Args["command"].(string); !strings.HasPrefix(got, "export SPECIFY_INIT_DIR='"+specs+"'; ") {
		t.Fatalf("specify command = %q", got)
	}
	if v := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", Workdir: s.workdir, Args: map[string]any{"command": "ls"}}); v.Args != nil {
		t.Fatalf("ls args = %v", v.Args)
	}
	if got := shellQuote("/a/it's"); got != `'/a/it'\''s'` {
		t.Fatalf("shellQuote = %s", got)
	}

	// Another Project's Thread has none of this.
	otherSum, otherConv := specThread(t, ts, t.TempDir())
	if slices.Contains(otherConv.Request().AdditionalDirectories, specs) || strings.Contains(otherConv.Request().Instructions, "uam specs:") {
		t.Fatalf("other request = %+v", otherConv.Request())
	}
	o := budgetSession(t, m, otherSum.ID)
	m.mu.Lock()
	o.place = &store.WebPlace{Mode: placeWorktree, Branch: "uam/y", Worktree: o.workdir}
	m.mu.Unlock()
	if deny := m.preToolUse(t.Context(), o, agentapi.ToolUse{Tool: "bash", Workdir: o.workdir, Args: map[string]any{"command": "git -C " + specs + " status"}}).Deny; deny == "" {
		t.Fatal("another Project's worktree Thread ran git in the specs folder")
	}

	// Going back to the Project's own folder closes the idle conversation;
	// its next open has no specs folder.
	putSpecsRepo(t, ts, http.StatusOK, id, `{"specs_repo":null}`)
	m.mu.Lock()
	open, dirs := s.conv != nil, m.directoriesLocked(s)
	m.mu.Unlock()
	if open || slices.Contains(dirs, specs) {
		t.Fatalf("after clearing: open %t dirs %q", open, dirs)
	}
}

// The viewer opens files of the specs folder through a root on it alone,
// never through "..", a link or for a Project without a specs repo.
func TestViewSpecsFile(t *testing.T) {
	ts := newTestServer(t, ServerConfig{})
	specsRepoOn(t, ts)
	repo := specsRepoDir(t)
	specs := mkdir(t, repo, "ledger-app")
	writeBackupFile(t, filepath.Join(specs, "specs", "004-csv-export", "spec.md"), "# Feature: CSV export\n")
	writeBackupFile(t, filepath.Join(repo, "secret.md"), "outside")
	outside := t.TempDir()
	writeBackupFile(t, filepath.Join(outside, "x.md"), "outside")
	noErr(t, os.Symlink(filepath.Join(outside, "x.md"), filepath.Join(specs, "link.md")))
	noErr(t, os.Symlink(filepath.Join(specs, "specs"), filepath.Join(specs, "inner")))
	sum, _ := specThread(t, ts, t.TempDir())
	ts.m.mu.Lock()
	pid := ts.m.sessions[sum.ID].projectID
	ts.m.mu.Unlock()

	if _, err := ts.m.ViewSpecsFile(sum.ID, "specs/004-csv-export/spec.md"); err == nil {
		t.Fatal("a Project without a specs repo opened a specs file")
	}
	putSpecsRepo(t, ts, http.StatusOK, pid, specsBody(repo, "ledger-app"))
	f, err := ts.m.ViewSpecsFile(sum.ID, "specs/004-csv-export/spec.md")
	noErr(t, err)
	_ = f.File.Close()
	for _, rel := range []string{"../secret.md", "specs/../../secret.md", "link.md", "inner/004-csv-export/spec.md", "/etc/passwd", ""} {
		if f, err := ts.m.ViewSpecsFile(sum.ID, rel); err == nil {
			_ = f.File.Close()
			t.Errorf("%q opened", rel)
		}
	}
	// The route keeps specs=1 across its redirect to the file key.
	w := ts.want(t, http.StatusFound, http.MethodGet, "/api/sessions/"+sum.ID+"/files/view/specs/004-csv-export/spec.md?specs=1", "", withCookie(ts))
	loc := w.Header().Get("Location")
	if !strings.HasSuffix(loc, "/specs/004-csv-export/spec.md?specs=1") {
		t.Fatalf("location = %q", loc)
	}
	body := ts.want(t, http.StatusOK, http.MethodGet, loc, "", withCookie(ts)).Body.String()
	if body != "# Feature: CSV export\n" {
		t.Fatalf("body = %q", body)
	}
}

// New specs repo makes the folder and a git repository, never in a
// Project; the chooser lists neighbours, marks Projects and who uses a repo.
func TestCreateSpecsRepoAndCandidates(t *testing.T) {
	ts := newTestServer(t, ServerConfig{})
	specsRepoOn(t, ts)
	parent, err := filepath.EvalSymlinks(t.TempDir())
	noErr(t, err)
	code := mkdir(t, parent, "ledger-app")
	id := addProject(t, ts.m, code)
	mkdir(t, parent, "notes")
	w := ts.want(t, http.StatusCreated, http.MethodPost, "/api/specs-repos", `{"parent":"`+parent+`","name":"product-specs"}`, withCookie(ts))
	var made SpecsRepoFolder
	noErr(t, json.Unmarshal(w.Body.Bytes(), &made))
	if made.Path != filepath.Join(parent, "product-specs") || !made.Git || !gitTop(made.Path) {
		t.Fatalf("made = %+v", made)
	}
	ts.want(t, http.StatusConflict, http.MethodPost, "/api/specs-repos", `{"parent":"`+parent+`","name":"product-specs"}`, withCookie(ts))
	ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/specs-repos", `{"parent":"`+parent+`","name":".hidden"}`, withCookie(ts))
	ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/specs-repos", `{"parent":"`+code+`","name":"specs"}`, withCookie(ts))
	ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/specs-repos", `{"parent":"relative","name":"specs"}`, withCookie(ts))
	putSpecsRepo(t, ts, http.StatusOK, id, specsBody(made.Path, "ledger-app"))

	var list SpecsRepoList
	noErr(t, json.Unmarshal(ts.want(t, http.StatusOK, http.MethodGet, "/api/specs-repos", "", withCookie(ts)).Body.Bytes(), &list))
	byName := map[string]SpecsRepoFolder{}
	for _, f := range list.Folders {
		byName[f.Name] = f
	}
	if f := byName["product-specs"]; !f.Git || !slices.Equal(f.UsedBy, []string{"ledger-app"}) || f.Project != "" || list.Folders[0].Name != "product-specs" {
		t.Fatalf("product-specs = %+v first %+v", f, list.Folders[0])
	}
	if f := byName["ledger-app"]; f.Project != "ledger-app" {
		t.Fatalf("ledger-app = %+v", f)
	}
	if f := byName["notes"]; f.Git || f.Project != "" {
		t.Fatalf("notes = %+v", f)
	}
	var one SpecsRepoFolder
	noErr(t, json.Unmarshal(ts.want(t, http.StatusOK, http.MethodGet, "/api/specs-repos/check?dir="+made.Path, "", withCookie(ts)).Body.Bytes(), &one))
	if !one.Git || one.Branch == "" && specsRepoBranch(made.Path) != "" {
		t.Fatalf("check = %+v", one)
	}
	ts.want(t, http.StatusBadRequest, http.MethodGet, "/api/specs-repos/check?dir=relative", "", withCookie(ts))
	if got := specsRepoBranch(specsRepoDir(t)); got != "main" {
		t.Fatalf("branch = %q", got)
	}
}

// Spec state reads Spec Kit in the specs folder and says where; a repo
// that is gone shows as missing and offers no set-up.
func TestSpecStateWithSpecsRepo(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	ts := newTestServer(t, ServerConfig{})
	specsRepoOn(t, ts)
	repo := specsRepoDir(t)
	specs := mkdir(t, repo, "ledger-app")
	noErr(t, os.CopyFS(specs, os.DirFS(filepath.Join("..", "spectools", "testdata", "speckit-implement"))))
	sum, _ := specThread(t, ts, specFolder(t, ""))
	ts.m.mu.Lock()
	pid := ts.m.sessions[sum.ID].projectID
	ts.m.mu.Unlock()
	putSpecsRepo(t, ts, http.StatusOK, pid, specsBody(repo, "ledger-app"))

	st, body := specGet(t, ts, "/api/sessions/"+sum.ID+"/spec")
	if st.Tool != spectools.SpecKit || st.Feature == nil || st.Feature.Specs != "team-specs/ledger-app" || st.SpecsRepo == nil || st.SpecsRepo.Missing || st.SpecsRepo.Dir != specs {
		t.Fatalf("thread state = %s", body)
	}
	pst, body := specGet(t, ts, "/api/projects/"+pid+"/spec")
	if pst.SpecsRepo == nil || !pst.Tools[0].Configured || pst.Tools[0].Specs != "team-specs/ledger-app" {
		t.Fatalf("project state = %s", body)
	}

	noErr(t, os.RemoveAll(filepath.Join(repo, ".git")))
	st, body = specGet(t, ts, "/api/sessions/"+sum.ID+"/spec")
	if st.SpecsRepo == nil || !st.SpecsRepo.Missing || st.Feature != nil || st.Tools[0].CanSetup || st.Tools[0].Setup != nil {
		t.Fatalf("missing thread state = %s", body)
	}
	pst, body = specGet(t, ts, "/api/projects/"+pid+"/spec")
	if !pst.SpecsRepo.Missing || pst.Tools[0].CanSetup {
		t.Fatalf("missing project state = %s", body)
	}
	if _, body := setupPost(t, ts, http.StatusConflict, pid, `{"tool":"speckit","mode":"init"}`); !strings.Contains(body, "specs repo cannot be used") {
		t.Fatalf("setup with the repo gone = %s", body)
	}
}

// Setup in a Project with a specs repo: Spec Kit inits in its folder
// there; OpenSpec makes that folder a store, points the Project's config
// at it and inits in the Project's folder.
func TestSetupWithSpecsRepo(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	addCLI(t, bin, "openspec")
	ts := newTestServer(t, ServerConfig{})
	specsRepoOn(t, ts)
	repo := specsRepoDir(t)
	code := specFolder(t, "")
	id := addProject(t, ts.m, code)
	putSpecsRepo(t, ts, http.StatusOK, id, specsBody(repo, "ledger-app"))
	specs := filepath.Join(repo, "ledger-app")
	var runs []string
	stubSpecExec(t, func(_ context.Context, dir string, env, argv []string) (int, string, error) {
		runs = append(runs, dir+": "+strings.Join(argv, " "))
		if argv[0] == "specify" {
			noErr(t, os.MkdirAll(filepath.Join(dir, ".specify"), 0o750))
		}
		return 0, "", nil
	})
	res, body := setupPost(t, ts, http.StatusOK, id, `{"tool":"speckit","mode":"init"}`)
	if !res.OK || !slices.Equal(runs, []string{specs + ": " + spectools.SpecKitInit}) || !res.State.Tools[0].Configured {
		t.Fatalf("speckit setup %s runs %q", body, runs)
	}
	if _, err := os.Stat(filepath.Join(code, ".specify")); err == nil {
		t.Fatal("Spec Kit was set up in the Project's folder")
	}

	runs = nil
	res, body = setupPost(t, ts, http.StatusOK, id, `{"tool":"openspec","mode":"init"}`)
	want := []string{specs + ": openspec store setup team-specs-ledger-app --path " + specs + " --no-init-git", code + ": " + spectools.OpenSpecInit}
	if !res.OK || !slices.Equal(runs, want) {
		t.Fatalf("openspec setup %s runs %q", body, runs)
	}
	if b, err := os.ReadFile(filepath.Join(code, "openspec", "config.yaml")); err != nil || string(b) != "store: team-specs-ledger-app\n" {
		t.Fatalf("pointer = %q, %v", b, err)
	}

	// A failed init takes the pointer back.
	noErr(t, os.RemoveAll(filepath.Join(code, "openspec")))
	stubSpecExec(t, func(_ context.Context, _ string, _, argv []string) (int, string, error) {
		if argv[1] == "init" {
			return 1, "boom", nil
		}
		return 0, "", nil
	})
	if res, body = setupPost(t, ts, http.StatusOK, id, `{"tool":"openspec","mode":"init"}`); res.OK {
		t.Fatalf("failed init = %s", body)
	}
	if _, err := os.Stat(filepath.Join(code, "openspec", "config.yaml")); err == nil {
		t.Fatal("a failed init kept the store pointer")
	}
	// A failed store setup stops before anything is written.
	stubSpecExec(t, func(context.Context, string, []string, []string) (int, string, error) { return 3, "no store", nil })
	if res, body = setupPost(t, ts, http.StatusOK, id, `{"tool":"openspec","mode":"init"}`); res.OK || res.ExitCode != 3 {
		t.Fatalf("failed store setup = %s", body)
	}
	if _, err := os.Stat(filepath.Join(code, "openspec")); err == nil {
		t.Fatal("a failed store setup wrote the pointer")
	}

	// A folder in the repo that became a link is refused.
	noErr(t, os.RemoveAll(specs))
	noErr(t, os.Symlink(t.TempDir(), specs))
	if _, body := setupPost(t, ts, http.StatusConflict, id, `{"tool":"speckit","mode":"init"}`); !strings.Contains(body, "not a folder") {
		t.Fatalf("linked folder = %s", body)
	}
}

// A backup copies each Project's specs folder, without .git and links,
// and a restore moves a missing specs repo with the home folder.
func TestBackupIncludesSpecsRepoFolders(t *testing.T) {
	t.Parallel()
	repo := specsRepoDir(t)
	specs := mkdir(t, repo, "ledger-app")
	writeBackupFile(t, filepath.Join(specs, "specs", "004-csv-export", "spec.md"), "# CSV\n")
	writeBackupFile(t, filepath.Join(specs, ".git", "HEAD"), "x")
	writeBackupFile(t, filepath.Join(repo, "billing-api", "spec.md"), "other")
	noErr(t, os.Symlink(filepath.Join(repo, "billing-api", "spec.md"), filepath.Join(specs, "link.md")))
	code := t.TempDir()
	e := newBackupEnv(t, true, func(c *store.Config) {
		c.WebSettings.SDDSpecsRepo = true
		c.WebProjects = map[string]store.WebProject{"p1": {ID: "p1", Name: "ledger-app", Dir: code, SpecsRepo: &store.WebSpecsRepo{Dir: repo, Folder: "ledger-app"}}}
	})
	_, data := e.export(t, `{}`)
	a, err := backup.Read(context.Background(), bytes.NewReader(data), nil, nil)
	noErr(t, err)
	names := entryNames(a)
	if !slices.Contains(names, "uam/specs-repos/p1/specs/004-csv-export/spec.md") {
		t.Fatalf("archive misses the spec: %q", names)
	}
	for _, name := range names {
		if strings.Contains(name, "billing-api") || strings.Contains(name, ".git") || strings.HasSuffix(name, "link.md") {
			t.Errorf("archive holds %s", name)
		}
	}
	if !validSpecsBackupID("p1") || validSpecsBackupID("../x") || validSpecsBackupID("") {
		t.Fatal("validSpecsBackupID")
	}

	home := t.TempDir()
	mkdir(t, filepath.Join(home, "src"), "team-specs")
	cfg := store.Config{WebProjects: map[string]store.WebProject{
		"p1": {ID: "p1", Dir: "/old/home/src/ledger-app", SpecsRepo: &store.WebSpecsRepo{Dir: "/old/home/src/team-specs", Folder: "ledger-app"}},
		"p2": {ID: "p2", Dir: "/old/home/src/billing-api", SpecsRepo: &store.WebSpecsRepo{Dir: "/elsewhere/team-specs", Folder: "billing-api"}},
	}}
	remapConfig(&cfg, backup.Manifest{Machine: backup.Machine{Home: "/old/home"}}, map[string]string{}, "/new/config", home, a.Manifest.MadeAt)
	if got := cfg.WebProjects["p1"].SpecsRepo.Dir; got != filepath.Join(home, "src", "team-specs") {
		t.Errorf("moved specs repo = %q", got)
	}
	if got := cfg.WebProjects["p2"].SpecsRepo.Dir; got != "/elsewhere/team-specs" {
		t.Errorf("kept specs repo = %q", got)
	}
}
