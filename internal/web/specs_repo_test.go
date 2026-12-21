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
	open := func() agentapi.OpenRequest {
		t.Helper()
		_, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: id, Name: "workflow choice"})
		noErr(t, err)
		return ts.prov.Last().Request()
	}
	folder := mkdir(t, repo, "ledger-app")
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"speckit_enabled":false}`, withCookie(ts))
	req := open()
	if !slices.Contains(req.AdditionalDirectories, folder) || !strings.Contains(req.Instructions, "OpenSpec") || strings.Contains(req.Instructions, "SPECIFY_INIT_DIR") {
		t.Fatal("OpenSpec alone should give the folder and only its own instructions")
	}
	s := budgetSession(t, ts.m, req.SessionID)
	use := agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": "specify --version"}}
	if ts.m.specKitEnvArgs(s, use, nil) != nil {
		t.Fatal("a disabled Spec Kit changed the shell environment")
	}
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"spec_tools":false}`, withCookie(ts))
	ts.want(t, http.StatusNotFound, http.MethodGet, "/api/specs-repos", "", withCookie(ts))
	if _, err := ts.m.SetProjectSpecsRepo(id, nil); statusOf(err) != http.StatusNotFound {
		t.Fatalf("a late change to the disabled specs repo returned %v", err)
	}
	ts.m.mu.Lock()
	stillOpen := s.conv != nil
	ts.m.mu.Unlock()
	if stillOpen {
		t.Fatal("the open conversation kept its specs folder after disabling SDD")
	}
	req = open()
	if slices.Contains(req.AdditionalDirectories, folder) || strings.Contains(req.Instructions, "uam specs:") {
		t.Fatal("the disabled workflow still gave the agent the specs folder")
	}
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"spec_tools":true}`, withCookie(ts))
	if !slices.Contains(open().AdditionalDirectories, folder) {
		t.Fatal("turning SDD off lost the specs repo choice")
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
		"traversal path": {repo + "/../team-specs", "ledger-app", "clean folder path"},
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

	// The repo, a folder in it or one holding it cannot become a Project.
	for _, dir := range []string{repo, specs, filepath.Dir(repo)} {
		if _, err := m.AddProject(dir, ""); err == nil || !strings.Contains(err.Error(), "specs repo of Project") {
			t.Fatalf("AddProject %s: %v", dir, err)
		}
	}
	edit := func(path string) string {
		return m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "edit", Workdir: s.workdir, Args: map[string]any{"path": path}}).Deny
	}
	if deny := edit(filepath.Join(specs, "specs", "004-csv-export", "spec.md")); deny != "" {
		t.Fatalf("edit in the specs folder: %q", deny)
	}
	create := func(path string) string {
		return m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "create", Workdir: s.workdir, Args: map[string]any{"path": path}}).Deny
	}
	if deny := create(filepath.Join(specs, "specs", "005-new", "spec.md")); deny != "" {
		t.Fatalf("create in the specs folder: %q", deny)
	}
	billingDir, err := filepath.EvalSymlinks(t.TempDir())
	noErr(t, err)
	billingID := addProject(t, m, billingDir)
	billingSpecs := mkdir(t, repo, "billing-api")
	putSpecsRepo(t, ts, http.StatusOK, billingID, specsBody(repo, "billing-api"))
	editAlias := filepath.Join(resolvedTemp(t), "edit-alias")
	noErr(t, os.Symlink(repo, editAlias))
	noErr(t, os.Symlink(billingSpecs, filepath.Join(specs, "other-link")))
	for _, path := range []string{
		filepath.Join(repo, ".git", "hooks", "pre-commit"),
		filepath.Join(editAlias, ".git", "hooks", "pre-commit"),
		filepath.Join(billingSpecs, "spec.md"),
		filepath.Join(editAlias, "billing-api", "spec.md"),
		filepath.Join(specs, "other-link", "spec.md"),
		filepath.Join(repo, "unclaimed", "spec.md"),
	} {
		if deny := edit(path); deny == "" {
			t.Errorf("edit %s was allowed", path)
		}
		if deny := create(path); deny == "" {
			t.Errorf("create %s was allowed", path)
		}
	}
	// Identity checks match a second name for the specs repo directly.
	m.mu.Lock()
	if got := m.editProjectLocked(filepath.Join(editAlias, "billing-api", "spec.md")); got == nil || got.ID != billingID {
		t.Errorf("editProjectLocked(alias/billing-api) = %+v, want %s", got, billingID)
	}
	if deny := m.specsEditDenyLocked(s, filepath.Join(editAlias, ".git", "hooks", "pre-commit")); deny == "" {
		t.Error("specsEditDenyLocked allowed alias/.git/hooks/pre-commit")
	}
	m.mu.Unlock()

	// git in the shared specs repo stays in the Thread's own folder there,
	// in its Project's folder or in a worktree alike.
	git := func(command string) string {
		return m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", Workdir: s.workdir, Args: map[string]any{"command": command}}).Deny
	}
	gitTable(t, git, specs, repo, false)
	m.mu.Lock()
	s.place = &store.WebPlace{Mode: placeWorktree, Branch: "uam/x", Worktree: s.workdir}
	m.mu.Unlock()
	gitTable(t, git, specs, repo, true)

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
	for _, path := range []string{
		filepath.Join(repo, ".git", "hooks", "pre-commit"),
		filepath.Join(specs, "spec.md"),
	} {
		for _, tool := range []string{"edit", "create"} {
			if deny := m.preToolUse(t.Context(), o, agentapi.ToolUse{Tool: tool, Workdir: o.workdir, Args: map[string]any{"path": path}}).Deny; deny == "" {
				t.Errorf("other Project %s %s was allowed", tool, path)
			}
		}
	}
	aliasParent := resolvedTemp(t)
	alias := filepath.Join(aliasParent, "link-specs")
	noErr(t, os.Symlink(repo, alias))
	// Its git may not reach into the specs repo either, but it may set its
	// own GIT_ variables and git options.
	for command, deny := range map[string]bool{
		"GIT_DIR=" + repo + "/.git git log":                                               true,
		"export GIT_WORK_TREE=" + specs:                                                   true,
		"env -C " + specs + " git status":                                                 true,
		"env GIT_DIR=" + repo + "/.git git status":                                        true,
		"cd " + filepath.Dir(repo) + " && git -C team-specs/ledger-app add .":             true,
		"git --git-dir=" + repo + "/.git status":                                          true,
		"git -c core.worktree=" + specs + " status":                                       true,
		"export GIT_DIR=/elsewhere/.git":                                                  false,
		"git -c user.name=x status":                                                       false,
		"env -C /tmp git status":                                                          false,
		"command sh -c 'git -C " + specs + " rm -f a.md'":                                 true,
		"env -C " + specs + " bash -c 'git reset --hard'":                                 true,
		"builtin cd " + specs + " && git rm -f a.md":                                      true,
		"builtin export GIT_DIR=" + repo + "/.git":                                        true,
		"env FOO=1 env -C " + specs + " git rm -f a.md":                                   true,
		"env -iC " + specs + " git rm -f a.md":                                            true,
		"env -S \"git -C " + specs + " rm -f a.md\"":                                      true,
		"GIT_DIR=team-specs/.git git -C " + filepath.Dir(repo) + " rm -f ledger-app/a.md": true,
		"git -C " + o.workdir + " status":                                                 false,
		// Symlink aliases and two-step relative redirections also fail closed.
		"builtin cd " + alias + " && git rm -f ledger-app/a.md":                              true,
		"builtin export GIT_DIR=" + alias + "/.git":                                          true,
		"builtin declare -x GIT_DIR=" + alias + "/.git && git status":                        true,
		"export \"GIT_DIR=" + alias + "/.git\" && git status":                                true,
		"export \"$X\" && git status":                                                        true,
		"env -iC " + alias + " git rm -f ledger-app/a.md":                                    true,
		"env -iC " + aliasParent + " git -C link-specs rm -f ledger-app/a.md":                true,
		"env FOO=1 env -C " + alias + " git rm -f ledger-app/a.md":                           true,
		"env -S \"git -C " + alias + " rm -f ledger-app/a.md\"":                              true,
		"env -S \"cd " + aliasParent + " && git -C link-specs rm -f ledger-app/a.md\"":       true,
		"env --chdir=/tmp git status":                                                        false,
		"env -C \"$D\" git status":                                                           true,
		"env -i \"$CMD\"":                                                                    true,
		"env":                                                                                false,
		"env -C " + aliasParent + " bash -c 'cd link-specs && git reset --hard'":             true,
		"env -C " + aliasParent + " -C link-specs git status":                                true,
		"GIT_DIR=link-specs/.git git -C " + aliasParent + " rm -f ledger-app/a.md":           true,
		"export GIT_DIR=link-specs/.git && git -C " + aliasParent + " rm -f ledger-app/a.md": true,
		"export GIT_DIR=\"$D\"":                                                              true,
		"export \"$X\"":                                                                      false,
		"export \"FOO=1\"":                                                                   false,
		"source setup.sh && git status":                                                      true,
		"foo \"$X\" git status":                                                              true,
		"sh -c '((broken'":                                                                   true,
		"git --git-dir=link-specs/.git -C " + aliasParent + " rm -f ledger-app/a.md":         true,
		"git -c core.worktree=link-specs -C " + aliasParent + " rm -f ledger-app/a.md":       true,
		"git --config-env=core.worktree=WT status":                                           true,
		"flock /tmp/l bash -c 'git -C " + alias + " rm -f ledger-app/a.md'":                  true,
		"flock /tmp/l -c 'git -C " + alias + " reset --hard'":                                true,
		"flock /tmp/l -c 'echo ok'":                                                          false,
		"flock /tmp/l -c \"$CMD\"":                                                           true,
		"flock /tmp/l -c":                                                                    true,
		"flock \"$L\" git status":                                                            true,
		"flock \"$L\" echo ok":                                                               false,
		"flock /tmp/build.lock git pull":                                                     false,
		"taskset -c 0 git gc":                                                                false,
		"chrt -i 0 git status":                                                               false,
		"unbuffer git log --oneline":                                                         false,
		"prlimit --nofile=1024 git status":                                                   false,
		"timeout 60 git status":                                                              false,
		"nice git fetch":                                                                     false,
		"ionice -c 3 git status":                                                             false,
		"setsid git status":                                                                  false,
		"stdbuf -oL git status":                                                              false,
		"flock /tmp/l git -C " + alias + " reset --hard":                                     true,
		"flock --wait 5 /tmp/l git -C " + alias + " reset --hard":                            true,
		"taskset -c 0 git -C " + alias + " reset --hard":                                     true,
		"prlimit --nofile=1024 git -C " + alias + " reset --hard":                            true,
		"ionice -c 3 git -C " + alias + " reset --hard":                                      true,
		"nice -n 10 git -C " + alias + " reset --hard":                                       true,
		"chrt -i 0 git -C " + alias + " reset --hard":                                        true,
		"setsid -w git -C " + alias + " reset --hard":                                        true,
		"stdbuf -oL git -C " + alias + " reset --hard":                                       true,
		"timeout 5 git -C " + alias + " reset --hard":                                        true,
		"unbuffer git -C " + alias + " reset --hard":                                         true,
		"rbash -c 'git -C " + alias + " reset --hard'":                                       true,
		"eval 'cd " + aliasParent + " && git -C link-specs rm -f ledger-app/a.md'":           true,
		"exec git -C " + alias + " status":                                                   true,
		"nohup git -C " + alias + " status":                                                  true,
		"time git -C " + alias + " status":                                                   true,
		"sudo git -C " + alias + " status":                                                   true,
		"sh -c 'echo ok'":                                                                    false,
		"env -i npm test":                                                                    false,
		"env FOO=\"$BAR\" npm test":                                                          false,
		"time npm test":                                                                      false,
	} {
		use := agentapi.ToolUse{Tool: "bash", Workdir: o.workdir, Args: map[string]any{"command": command}}
		if got := m.preToolUse(t.Context(), o, use).Deny; (got != "") != deny {
			t.Errorf("other Project %q: deny = %q", command, got)
		}
	}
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

// gitTable checks the git commands a Thread with the specs folder specs in
// repo may run there: those that stay in specs only.
// worktree adds the folders outside the repo a worktree Thread may not
// name either.
func gitTable(t *testing.T, git func(string) string, specs, repo string, worktree bool) {
	t.Helper()
	other := filepath.Join(repo, "billing-api")
	for command, deny := range map[string]bool{
		"git -C " + specs + " status":                                    false,
		"git -C " + specs + "/specs add 004/spec.md":                     false,
		"git -C " + specs + " add -- specs/":                             false,
		"git -C " + specs + " commit -m 'spec: csv' -- specs/004":        false,
		"git -C " + specs + " commit -s -m wip specs/004":                false,
		"git -C " + specs + " commit -sm wip specs/004":                  true,
		"git -C " + specs + " restore --staged -- specs/004/spec.md":     false,
		"git -C " + specs + " mv specs/a specs/b":                        false,
		"git -C " + specs + " log -- ../billing-api":                     false,
		"git --no-pager -C " + specs + " diff":                           false,
		"git -C " + repo + " status":                                     true,
		"git -C " + specs + "/.. status":                                 true,
		"git -C " + other + " status":                                    true,
		"git -C " + specs + " add ../billing-api/spec.md":                true,
		"git -C " + specs + "/specs add ../../billing-api/spec.md":       true,
		"git -C " + specs + " add " + other + "/spec.md":                 true,
		"git -C " + specs + " add ':(top)billing-api'":                   true,
		"git -C " + specs + " add :/":                                    true,
		"git -C " + specs + " add -A":                                    true,
		"git -C " + specs + " add -u":                                    true,
		"git -C " + specs + " add --all specs":                           true,
		"git -C " + specs + " add --pathspec-from-file=list":             true,
		"git -C " + specs + " checkout -- ../billing-api/spec.md":        true,
		"git -C " + specs + " checkout main":                             true,
		"git -C " + specs + " reset --hard":                              true,
		"git -C " + specs + " commit -a -m x":                            true,
		"git -C " + specs + " commit -am x":                              true,
		"git -C " + specs + " commit --all -m x":                         true,
		"git -C " + specs + " commit -m x":                               true,
		"git -C " + specs + " commit --amend -m x -- specs":              true,
		"git -C " + specs + " commit -i -m x -- specs":                   true,
		"git -C " + specs + " mv specs/a ../billing-api/a":               true,
		"git -C " + specs + " -c core.hooksPath=/tmp/h commit -m x -- a": true,
		"git -C " + specs + " diff --output=/tmp/x":                      true,
		"git -C " + specs + " push":                                      true,
		"git --git-dir=" + repo + "/.git log":                            true,
		"git -C " + filepath.Dir(repo) + " status":                       worktree,
		"GIT_WORK_TREE=" + specs + "/../.. git status":                   true,
		"GIT_DIR=" + repo + "/.git git add x":                            true,
		"cd " + specs + " && git add .":                                  true,
		"cd " + specs:                                                    true,
		"cd " + repo + "; ls":                                            true,
		"sh -c 'cd " + specs + " && git commit -a -m x'":                 true,
		// Shortened long options are refused like any unlisted one.
		"git -C " + specs + " add --pathspec-from-f=list":  true,
		"git -C " + specs + " add --al specs":              true,
		"git -C " + specs + " commit --am -m x -- specs":   true,
		"git -C " + specs + " commit --inc -m x -- specs":  true,
		"git -C " + specs + " commit --mess=x -- specs":    true,
		"git -C " + specs + " commit --message=x -- specs": false,
		"git -C " + specs + " status --porc":               true,
		"git -C " + specs + " log -5 --oneline":            false,
		"git -C " + specs + " log -n 5":                    false,
		"git -C " + specs + " log --output=/tmp/x":         true,
		// env, GIT_ variables and git's own redirections.
		"env -C " + specs + " git add ../billing-api/spec.md": true,
		"env -C " + specs + " git status":                     true,
		"env --chdir=" + repo + " git status":                 true,
		"timeout 5 env -C " + repo + " git status":            true,
		"env GIT_DIR=" + repo + "/.git git status":            true,
		"env GIT_CONFIG_COUNT=1 git status":                   true,
		"env GIT_DIR=/elsewhere/.git ls":                      true,
		"export GIT_DIR=/elsewhere/.git":                      true,
		"export GIT_WORK_TREE":                                true,
		"declare -x GIT_CONFIG_PARAMETERS=x":                  true,
		"GIT_DIR=/elsewhere/.git":                             true,
		"GIT_INDEX_FILE=/tmp/i git status":                    true,
		"git -c user.name=x status":                           true,
		"git --git-dir=/elsewhere/.git status":                true,
		"git --work-tree=/elsewhere status":                   true,
		"git -C \"$(echo " + specs + ")\" status":             true,
		"git status": false,
		// cd followed through the command line.
		"cd " + filepath.Dir(repo) + " && cd team-specs/billing-api && git add .":    true,
		"cd " + filepath.Dir(repo) + "; git -C team-specs/billing-api status":        true,
		"cd " + filepath.Dir(repo) + " || true; git -C team-specs/ledger-app status": false,
		"cd $HOME/x && git status": true,
		"cd - && git status":       true,
		"cd /tmp && git status":    false,
		// Shapes the guard does not model fail closed.
		"command sh -c 'git -C " + other + " rm -f a.md'":                            true,
		"command git -C " + specs + " status":                                        true,
		"env -C " + other + " bash -c 'git reset --hard'":                            true,
		"builtin cd " + other + " && git rm -f a.md":                                 true,
		"builtin export GIT_DIR=" + repo + "/.git":                                   true,
		"builtin declare -x GIT_DIR=" + repo + "/.git":                               true,
		"export \"GIT_DIR=" + repo + "/.git\"":                                       true,
		"export \"$X\" && git status":                                                true,
		"exec git -C " + specs + " status":                                           true,
		"nohup git -C " + specs + " status":                                          true,
		"time git -C " + specs + " status":                                           true,
		"/usr/bin/time git -C " + specs + " status":                                  true,
		"sudo git -C " + specs + " status":                                           true,
		"flock /tmp/l bash -lc 'git -C " + other + " rm -f a.md'":                    true,
		"bash -c \"$CMD\"":                                                           true,
		"bash \"$FLAGS\" 'git status'":                                               true,
		"bash script.sh":                                                             true,
		"env FOO=1 env -C " + other + " git rm -f a.md":                              true,
		"env FOO=1 env GIT_DIR=" + repo + "/.git git status":                         true,
		"env -iC " + other + " git rm -f a.md":                                       true,
		"env -S \"git -C " + other + " rm -f a.md\"":                                 true,
		"env \"$X\" git status":                                                      true,
		"eval 'git -C " + other + " rm -f a.md'":                                     true,
		"xargs git -C " + other + " rm -f":                                           true,
		"find " + other + " -exec git rm {} +":                                       true,
		"g() { git -C " + other + " rm -f a.md; }; g":                                true,
		"$GIT -C " + specs + " status":                                               true,
		"git $OPT status":                                                            true,
		"git -C " + specs + " add specs/*.md":                                        true,
		"cd \"$D\" && git status":                                                    true,
		"pushd \"$D\" && git status":                                                 true,
		"cd -- " + other:                                                             true,
		"cd -P /tmp && git status":                                                   false,
		"popd && git status":                                                         true,
		"echo \"unterminated":                                                        true,
		"GIT_DIR=team-specs/.git git -C " + filepath.Dir(repo) + " rm -f other/a.md": true,
		"env FOO=1 git -C " + specs + " add -- specs/":                               false,
		"timeout 60 npm test":                                                        false,
		"time npm test":                                                              false,
		"echo done":                                                                  false,
		// Process wrappers pass in the Project's own code folder.
		"flock /tmp/build.lock git pull":   false,
		"taskset -c 0 git gc":              false,
		"chrt -i 0 git status":             false,
		"unbuffer git log --oneline":       false,
		"prlimit --nofile=1024 git status": false,
		"timeout 60 git status":            false,
		"nice git fetch":                   false,
		"ionice -c 3 git status":           false,
		"setsid git status":                false,
		"stdbuf -oL git status":            false,
		// Process wrappers and rbash around destructive git against the specs repo.
		"flock /tmp/l git -C " + specs + " reset --hard":           true,
		"flock /tmp/l git -C " + other + " reset --hard":           true,
		"flock --wait 5 /tmp/l git -C " + other + " reset --hard":  true,
		"flock -w 5 /tmp/l git -C " + other + " rm -f a.md":        true,
		"flock /tmp/l -c 'git -C " + other + " reset --hard'":      true,
		"flock /tmp/l --command 'git -C " + other + " rm -f a.md'": true,
		"taskset 0x1 git -C " + other + " reset --hard":            true,
		"taskset -c 0-3 git -C " + specs + " rm -f ../a.md":        true,
		"prlimit --nofile=1024 git -C " + specs + " reset --hard":  true,
		"ionice -c 3 git -C " + specs + " reset --hard":            true,
		"nice -n 10 git -C " + specs + " reset --hard":             true,
		"chrt -o 0 git -C " + specs + " reset --hard":              true,
		"setsid -w git -C " + specs + " reset --hard":              true,
		"stdbuf -oL git -C " + specs + " reset --hard":             true,
		"timeout 5 git -C " + specs + " reset --hard":              true,
		"timeout -k 5 -s KILL 30s git -C " + other + " rm -f a.md": true,
		"unbuffer -p git -C " + specs + " reset --hard":            true,
		"rbash -c 'git -C " + specs + " reset --hard'":             true,
	} {
		if got := git(command); (got != "") != deny {
			t.Errorf("%q: deny = %q", command, got)
		}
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
	// A folder serves its index.html, but not one that is a link.
	writeBackupFile(t, filepath.Join(specs, "site", "index.html"), "<p>site</p>")
	mkdir(t, specs, "linked-site")
	noErr(t, os.Symlink(filepath.Join(specs, "specs", "004-csv-export", "spec.md"), filepath.Join(specs, "linked-site", "index.html")))
	f, err = ts.m.ViewSpecsFile(sum.ID, "site/")
	noErr(t, err)
	_ = f.File.Close()
	for _, rel := range []string{"../secret.md", "specs/../../secret.md", "link.md", "inner/004-csv-export/spec.md", "/etc/passwd", "", "linked-site", "linked-site/"} {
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

	// The Project's folder swapped for a link after the choice is checked
	// again at each use: it reads as missing and grants nothing.
	noErr(t, os.MkdirAll(filepath.Join(repo, ".git"), 0o755))
	elsewhere := filepath.Join(t.TempDir(), "elsewhere")
	noErr(t, os.Rename(specs, elsewhere))
	noErr(t, os.Symlink(elsewhere, specs))
	st, body = specGet(t, ts, "/api/sessions/"+sum.ID+"/spec")
	if st.SpecsRepo == nil || !st.SpecsRepo.Missing || st.Feature != nil {
		t.Fatalf("linked folder state = %s", body)
	}
	if _, err := ts.m.ChangeSpecExtension(pid, SpecExtensionAction{Action: "install", ID: "x"}); statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), "specs repo cannot be used") {
		t.Fatalf("extension change through a link: %v", err)
	}
	if _, err := ts.m.ViewSpecsFile(sum.ID, "specs/001-report-export/spec.md"); err == nil {
		t.Fatal("viewed a file through a linked folder")
	}
	ts.m.mu.Lock()
	dirs, note := ts.m.directoriesLocked(ts.m.sessions[sum.ID]), ts.m.specsNoteLocked(ts.m.sessions[sum.ID])
	ts.m.mu.Unlock()
	if slices.Contains(dirs, specs) || slices.Contains(dirs, elsewhere) || note != "" {
		t.Fatalf("linked folder granted: dirs %q note %q", dirs, note)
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
