package web

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/backup"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// resolvedTemp is a new temporary folder with its links resolved.
func resolvedTemp(t *testing.T) string {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	noErr(t, err)
	return dir
}

// gitFolder makes dir with a .git folder in it and returns dir.
func gitFolder(t *testing.T, dir string) string {
	t.Helper()
	noErr(t, os.MkdirAll(filepath.Join(dir, ".git"), 0o755))
	return dir
}

// No folder that is, is in or holds the home folder's top, UAM's folder,
// the Copilot home, any Project folder or tracked worktree, and no .git
// that is a file or a link, can be a specs repo; nor can two Projects
// share one folder in it.
func TestSpecsRepoForbiddenRoots(t *testing.T) {
	ts := newTestServer(t, ServerConfig{})
	specsRepoOn(t, ts)
	m := ts.m
	home := filepath.Join(resolvedTemp(t), "home")
	m.homeDir = gitFolder(t, home)
	m.copilotHome = gitFolder(t, filepath.Join(home, ".copilot"))
	config := gitFolder(t, m.configDir())
	id := addProject(t, m, resolvedTemp(t))

	worktree := resolvedTemp(t)
	noErr(t, os.WriteFile(filepath.Join(worktree, ".git"), []byte("gitdir: /src/app/.git/worktrees/x\n"), 0o600))
	linkedGit := resolvedTemp(t)
	noErr(t, os.Symlink(gitFolder(t, resolvedTemp(t)), filepath.Join(linkedGit, ".git")))

	// Another Project's Thread works in a tracked worktree outside its folder,
	// and so does one of this Project.
	tracked := func(dir string) string {
		sum, err := m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: dir, Name: "wt"})
		noErr(t, err)
		wt := gitFolder(t, resolvedTemp(t))
		m.mu.Lock()
		m.sessions[sum.ID].place = &store.WebPlace{Mode: placeWorktree, Branch: "uam/wt", Worktree: wt}
		m.mu.Unlock()
		return wt
	}
	otherWorktree := tracked(addProject(t, m, resolvedTemp(t)))
	ownWorktree := tracked(id)

	for name, tc := range map[string]struct{ dir, want string }{
		"home":                 {home, "home folder"},
		"holds home":           {gitFolder(t, filepath.Dir(home)), "home folder"},
		"copilot home":         {m.copilotHome, "Copilot home"},
		"in copilot home":      {gitFolder(t, filepath.Join(m.copilotHome, "repo")), "Copilot home"},
		"config":               {config, "UAM's own folder"},
		"in config":            {gitFolder(t, filepath.Join(config, "repo")), "UAM's own folder"},
		"linked worktree":      {worktree, "not a worktree or submodule"},
		"linked .git":          {linkedGit, "not a worktree or submodule"},
		"other's worktree":     {otherWorktree, "UAM Project"},
		"in other's worktree":  {gitFolder(t, filepath.Join(otherWorktree, "specs")), "UAM Project"},
		"own tracked worktree": {ownWorktree, "UAM Project"},
	} {
		t.Run(name, func(t *testing.T) {
			if _, body := putSpecsRepo(t, ts, http.StatusBadRequest, id, specsBody(tc.dir, "ledger-app")); !strings.Contains(body, tc.want) {
				t.Fatalf("body = %s", body)
			}
		})
	}

	// New specs repo makes nothing in such a place.
	for _, parent := range []string{m.copilotHome, otherWorktree} {
		ts.want(t, http.StatusBadRequest, http.MethodPost, "/api/specs-repos", `{"parent":"`+parent+`","name":"specs"}`, withCookie(ts))
		if _, err := os.Stat(filepath.Join(parent, "specs")); err == nil && parent == m.copilotHome {
			t.Fatalf("made a specs repo in %s", parent)
		}
	}

	// The chooser says why such a git repo cannot be picked.
	f, err := m.CheckSpecsRepo(worktree)
	noErr(t, err)
	if f.Git || f.Problem != "" {
		t.Fatalf("worktree folder = %+v", f)
	}
	f, err = m.CheckSpecsRepo(m.copilotHome)
	noErr(t, err)
	if !f.Git || !strings.Contains(f.Problem, "Copilot home") {
		t.Fatalf("copilot folder = %+v", f)
	}

	// Two Projects may share a repo, not a folder in it.
	repo := specsRepoDir(t)
	other := addProject(t, m, resolvedTemp(t))
	putSpecsRepo(t, ts, http.StatusOK, other, specsBody(repo, "ledger-app"))
	if _, body := putSpecsRepo(t, ts, http.StatusBadRequest, id, specsBody(repo, "ledger-app")); !strings.Contains(body, "another Project already keeps its specs") {
		t.Fatalf("shared folder = %s", body)
	}
	putSpecsRepo(t, ts, http.StatusOK, id, specsBody(repo, "billing-api"))

	// A link to UAM's folder or the Copilot home is judged by its target.
	link := filepath.Join(resolvedTemp(t), "config-link")
	noErr(t, os.Symlink(config, link))
	copilotLink := filepath.Join(resolvedTemp(t), "copilot-link")
	noErr(t, os.Symlink(m.copilotHome, copilotLink))
	b := specsBoundsOf(&store.Config{}, "", link, copilotLink)
	for _, dir := range []string{config, m.copilotHome} {
		if err := b.check(store.WebSpecsRepo{Dir: dir, Folder: "x"}, "p"); err == nil {
			t.Errorf("%s passed through a link", dir)
		}
	}
}

// Turning the switch off takes the specs folder back from live Threads at
// once, and a Thread that opened while it turned is not registered.
func TestSpecsRepoSwitchOffRevokes(t *testing.T) {
	ts := newTestServer(t, ServerConfig{})
	specsRepoOn(t, ts)
	m := ts.m
	repo := specsRepoDir(t)
	specs := mkdir(t, repo, "ledger-app")
	id := addProject(t, m, resolvedTemp(t))
	putSpecsRepo(t, ts, http.StatusOK, id, specsBody(repo, "ledger-app"))
	sum, err := m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: id, Name: "a"})
	noErr(t, err)
	s := budgetSession(t, m, sum.ID)
	m.mu.Lock()
	s.place = &store.WebPlace{Mode: placeWorktree, Branch: "uam/x", Worktree: s.workdir}
	m.mu.Unlock()

	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"sdd_specs_repo":false}`, withCookie(ts))
	m.mu.Lock()
	open, dirs, note := s.conv != nil, m.directoriesLocked(s), m.specsNoteLocked(s)
	m.mu.Unlock()
	if open || slices.Contains(dirs, specs) || note != "" {
		t.Fatalf("after the switch went off: open %t dirs %q note %q", open, dirs, note)
	}
	use := agentapi.ToolUse{Tool: "bash", Workdir: s.workdir, Args: map[string]any{"command": "git -C " + specs + " status"}}
	if deny := m.preToolUse(t.Context(), s, use).Deny; deny == "" {
		t.Fatal("git in the specs folder after the switch went off")
	}
	use.Args = map[string]any{"command": "specify check"}
	if v := m.preToolUse(t.Context(), s, use); v.Args != nil {
		t.Fatalf("specify args after the switch went off = %v", v.Args)
	}

	// The switch going off while a Thread opens refuses to register it.
	specsRepoOn(t, ts)
	ts.prov.SetOpenHook(func(*agenttest.Conversation) {
		noErr(t, m.store.Update(func(c *store.Config) error {
			c.WebSettings.SDDSpecsRepo = false
			return nil
		}))
	})
	if _, err := m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: id, Name: "b"}); err == nil || !strings.Contains(err.Error(), "access changed") {
		t.Fatalf("Create while the switch went off: %v", err)
	}
}

// At load and at restore, a specs repo choice UAM would refuse now is
// removed with a note on its Project; one that is not on the machine stays,
// granting nothing until it is back.
func TestSpecsRepoLoadDropsInvalid(t *testing.T) {
	st := openTestStore(t)
	home := filepath.Join(resolvedTemp(t), "home")
	copilot := gitFolder(t, filepath.Join(home, ".copilot"))
	good := specsRepoDir(t)
	gone := filepath.Join(resolvedTemp(t), "gone")
	project := func(id, dir, folder string) store.WebProject {
		return store.WebProject{ID: id, Name: id, Dir: filepath.Join(resolvedTemp(t), id), SpecsRepo: &store.WebSpecsRepo{Dir: dir, Folder: folder}}
	}
	noErr(t, st.Update(func(c *store.Config) error {
		c.WebSettings.SDDSpecsRepo = true
		c.WebProjects = map[string]store.WebProject{
			"a": project("a", good, "shared"),
			"b": project("b", copilot, "b"),
			"c": project("c", gone, "c"),
			"d": project("d", good+"/../../etc", "d"),
			"e": project("e", good, "shared"),
			"f": project("f", good, "f"),
		}
		return nil
	}))
	m := NewManager(st, []agentapi.Provider{agenttest.NewProvider("fake", allCaps)})
	m.homeDir = home
	noErr(t, m.Start(context.Background()))
	t.Cleanup(func() { _ = m.Shutdown(context.Background()) })

	cfg, err := st.Load()
	noErr(t, err)
	m.mu.Lock()
	defer m.mu.Unlock()
	for id, kept := range map[string]bool{"a": false, "b": false, "c": true, "d": false, "e": true, "f": true} {
		p, stored := m.projects[id], cfg.WebProjects[id]
		if (p.SpecsRepo != nil) != kept || (stored.SpecsRepo != nil) != kept {
			t.Errorf("%s: specs repo %+v stored %+v", id, p.SpecsRepo, stored.SpecsRepo)
		}
		if note := map[bool]string{false: specsRepoRemoved}[kept]; p.SpecsRepoNote != note || stored.SpecsRepoNote != note {
			t.Errorf("%s: note %q stored %q", id, p.SpecsRepoNote, stored.SpecsRepoNote)
		}
	}
	if m.specsLocked(m.projects["c"]) != nil {
		t.Fatal("a specs repo that is gone granted its folder")
	}
}

// A restore never moves a specs repo along a path that climbs out of the
// home folder, and removes a choice the restored configuration refuses.
func TestRestoreSpecsRepoTraversal(t *testing.T) {
	top := resolvedTemp(t)
	home := mkdir(t, filepath.Join(top, "a"), "b")
	escape := gitFolder(t, filepath.Join(top, "escape"))
	cfg := store.Config{WebProjects: map[string]store.WebProject{
		"p1": {ID: "p1", Dir: "/old/home/src/app", SpecsRepo: &store.WebSpecsRepo{Dir: "/old/home/../../escape", Folder: "app"}},
	}}
	remapConfig(&cfg, backup.Manifest{Machine: backup.Machine{Home: "/old/home"}}, map[string]string{}, "/new/config", home, time.Now())
	if got := cfg.WebProjects["p1"].SpecsRepo.Dir; got == escape {
		t.Fatalf("remapped through ..: %q", got)
	}
	dropInvalidSpecsRepos(&cfg, specsBoundsOf(&cfg, home, filepath.Join(top, "config"), ""))
	if p := cfg.WebProjects["p1"]; p.SpecsRepo != nil || p.SpecsRepoNote != specsRepoRemoved {
		t.Fatalf("restored project = %+v", p)
	}
}

// Folders compare by identity too, so a second name for one folder, as on a
// case-insensitive filesystem or through a bind mount, is no way around a
// bound; two Projects' folder names compare whatever their case.
func TestSpecsRepoIdentity(t *testing.T) {
	real := gitFolder(t, filepath.Join(resolvedTemp(t), "team-specs"))
	alias := filepath.Join(resolvedTemp(t), "alias")
	noErr(t, os.Symlink(real, alias))
	// The bounds keep the alias as given, as a second name would be.
	for name, b := range map[string]specsBounds{
		"config":  {config: alias},
		"copilot": {copilot: alias},
		"project": {owned: []specsOwner{{"app", alias}}},
		"holds":   {owned: []specsOwner{{"app", filepath.Join(alias, "app")}}},
		"home":    {home: alias},
	} {
		if name == "holds" {
			mkdir(t, real, "app")
		}
		if err := b.check(store.WebSpecsRepo{Dir: real, Folder: "x"}, "p"); err == nil {
			t.Errorf("%s: %s passed through its second name", name, real)
		}
	}
	if !overlapsAt(alias, mkdir(t, real, "sub")) || overlapsAt(alias, resolvedTemp(t)) {
		t.Fatal("overlapsAt")
	}
	b := specsBounds{bound: map[string]store.WebSpecsRepo{"q": {Dir: alias, Folder: "Ledger-App"}}}
	if err := b.check(store.WebSpecsRepo{Dir: real, Folder: "ledger-app"}, "p"); err == nil || !strings.Contains(err.Error(), "another Project") {
		t.Fatalf("same folder in another case: %v", err)
	}
	// A new specs repo inside a Project folder known by a second name.
	if err := (specsBounds{owned: []specsOwner{{"app", alias}}}).checkPlace(filepath.Join(real, "new")); err == nil {
		t.Fatal("made a specs repo in a Project through its second name")
	}
}

// Extension changes check the specs repo again after the catalogs load,
// just before specify runs there.
func TestSpecExtensionRechecksSpecsRepo(t *testing.T) {
	for name, change := range map[string]func(ts *testServer, id, repo, specs string){
		"linked": func(_ *testServer, _, _, specs string) {
			noErr(t, os.Rename(specs, specs+".moved"))
			noErr(t, os.Symlink(specs+".moved", specs))
		},
		"changed": func(ts *testServer, id, repo, _ string) {
			noErr(t, os.MkdirAll(filepath.Join(repo, "other", ".specify"), 0o755))
			if _, err := ts.m.SetProjectSpecsRepo(id, &store.WebSpecsRepo{Dir: repo, Folder: "other"}); err != nil {
				t.Errorf("SetProjectSpecsRepo: %v", err)
			}
		},
	} {
		t.Run(name, func(t *testing.T) {
			bin := noSpecCLIs(t)
			fakeSpecifyCLI(t, bin)
			ts := newTestServer(t, ServerConfig{})
			specsRepoOn(t, ts)
			repo := specsRepoDir(t)
			specs := filepath.Join(repo, "ledger-app")
			noErr(t, os.CopyFS(specs, os.DirFS(filepath.Join("..", "spectools", "testdata", "speckit-clarify"))))
			var id string
			var once sync.Once
			extensionCatalogs(t, ts, func() { once.Do(func() { change(ts, id, repo, specs) }) })
			runs := stubExtensionExec(t)
			id = addProject(t, ts.m, resolvedTemp(t))
			putSpecsRepo(t, ts, http.StatusOK, id, specsBody(repo, "ledger-app"))
			if _, raw := extensionPost(t, ts, http.StatusConflict, id, `{"action":"install","id":"corp-secreview","source":"platform"}`); !strings.Contains(raw, "specs repo") {
				t.Fatalf("install = %s", raw)
			}
			if len(*runs) != 0 {
				t.Fatalf("ran %+v", *runs)
			}
		})
	}
}

// The viewer opens a specs file through the repo root, then the folder:
// a folder that is a link, or a link on the way, is refused.
func TestOpenSpecsRoot(t *testing.T) {
	repo := specsRepoDir(t)
	specs := mkdir(t, repo, "ledger-app")
	if r, err := openSpecsRoot(repo, specs); err != nil {
		t.Fatal(err)
	} else {
		_ = r.Close()
	}
	noErr(t, os.Symlink(specs, filepath.Join(repo, "linked")))
	for _, dir := range []string{filepath.Join(repo, "linked"), repo, filepath.Dir(repo), filepath.Join(repo, "missing")} {
		if r, err := openSpecsRoot(repo, dir); err == nil {
			_ = r.Close()
			t.Errorf("opened %s", dir)
		}
	}
}

// A specs repo known by a second name, as through a bind mount or on a
// case-insensitive filesystem, is the same repo to the shell guard.
func TestSpecsGitDenyByIdentity(t *testing.T) {
	repo := specsRepoDir(t)
	own := mkdir(t, repo, "ledger-app")
	other := mkdir(t, repo, "billing-api")
	alias := filepath.Join(resolvedTemp(t), "alias")
	noErr(t, os.Symlink(repo, alias))
	subAlias := filepath.Join(resolvedTemp(t), "sub-alias")
	noErr(t, os.Symlink(other, subAlias))
	evilLink := filepath.Join(own, "escape")
	noErr(t, os.Symlink(other, evilLink))
	work := resolvedTemp(t)
	for command, deny := range map[string]bool{
		"git -C " + other + " rm -f a.md":                true,
		"git -C " + subAlias + "/newsub status":          true,
		"git -C " + alias + "/billing-api/newsub status": true,
		"cd " + other:                true,
		"cd " + subAlias:             true,
		"git -C " + work + " status": false,
		"git -C " + filepath.Join(alias, "new") + " diff": true,
	} {
		use := agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": command}}
		if got := specsGitDeny(use, work, "", []string{alias}); (got != "") != deny {
			t.Errorf("%q: deny = %q", command, got)
		}
	}
	// A symlink inside own that points at another Project's folder is refused.
	if got := specsGitDeny(agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": "git -C " + evilLink + " status"}}, work, own, []string{repo}); got == "" {
		t.Fatal("git followed a symlink out of own")
	}
	if !withinAt(alias, other) || !withinAt(alias, filepath.Join(other, "not-yet", "sub")) || !withinAt(repo, subAlias) || withinAt(alias, work) || withinAt(own, evilLink) || withinAt("", other) || withinAt(alias, "") {
		t.Fatal("withinAt")
	}
	missing := filepath.Join(resolvedTemp(t), "missing")
	if !withinAt(missing, filepath.Join(missing, "sub")) || withinAt(missing, work) {
		t.Fatal("withinAt missing dir")
	}
}

// Each tool's progress is read where that tool keeps it: an OpenSpec
// Thread in a Project whose Spec Kit is in a specs repo reads the Project's
// own openspec/.
func TestSpecStateReadsEachToolWhereItIs(t *testing.T) {
	dir := specFolder(t, "openspec")
	repo := specsRepoDir(t)
	specs := filepath.Join(repo, "ledger-app")
	noErr(t, os.CopyFS(specs, os.DirFS(filepath.Join("..", "spectools", "testdata", "speckit-clarify"))))
	sp := &spectools.Specs{Repo: repo, Dir: specs, StoreID: spectools.StoreID("team-specs", "ledger-app"), Label: "team-specs/ledger-app"}
	thread := &store.WebSpec{Tool: spectools.OpenSpec}
	got := specState(dir, detectSpecs(dir, sp), false, false, thread, "", nil).Feature
	want := specState(dir, detectSpecs(dir, nil), false, false, thread, "", nil).Feature
	if got == nil || want == nil || !reflect.DeepEqual(got.Steps, want.Steps) {
		t.Fatalf("openspec progress with a specs repo = %+v, want %+v", got, want)
	}
	sk := specState(dir, detectSpecs(dir, sp), false, false, &store.WebSpec{Tool: spectools.SpecKit}, "", nil).Feature
	if sk == nil || sk.Specs != "team-specs/ledger-app" {
		t.Fatalf("spec kit progress = %+v", sk)
	}
}
