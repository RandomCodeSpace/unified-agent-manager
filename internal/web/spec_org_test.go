package web

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
)

// testSpecLookPath finds only the spec-tool CLIs tests put in temporary
// folders (noSpecCLIs, addCLI), so a CLI installed on the machine changes
// no test's settings or spec state.
func testSpecLookPath(name string) (string, error) {
	p, err := exec.LookPath(name)
	if err == nil && (name == "specify" || name == "openspec") && !strings.HasPrefix(p, os.TempDir()) {
		return "", exec.ErrNotFound
	}
	return p, err
}

// stubSpecTransport downloads org files over rt until the test ends.
func stubSpecTransport(t *testing.T, rt http.RoundTripper) {
	t.Helper()
	prev := specTransport
	specTransport = rt
	t.Cleanup(func() { specTransport = prev })
}

// The SDD defaults are checked, trimmed, saved and cleared like other text
// settings; GET reports which CLIs are on PATH.
func TestSDDSettings(t *testing.T) {
	bin := noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	get := func() map[string]any {
		var got map[string]any
		noErr(t, json.Unmarshal(ts.want(t, http.StatusOK, http.MethodGet, "/api/settings", "", auth).Body.Bytes(), &got))
		return got
	}
	got := get()
	if _, set := got["sdd_found"]; set || got["sdd_speckit_constitution"] != nil {
		t.Fatalf("initial = %v", got)
	}
	addCLI(t, bin, "openspec")
	if found, _ := get()["sdd_found"].(map[string]any); found["speckit"] != false || found["openspec"] != true {
		t.Fatalf("openspec found = %v", found)
	}
	if !ts.m.Settings().SDDFound.OpenSpec {
		t.Fatal("the lookup was not kept for snapshots")
	}

	for body, want := range map[string]string{
		`{"sdd_speckit_constitution":null}`:                         "sdd_speckit_constitution must be a string",
		`{"sdd_speckit_catalogs":5}`:                                "sdd_speckit_catalogs must be a string",
		`{"sdd_openspec_config":"http://git.corp.example/c.yaml"}`:  "sdd_openspec_config must use https://",
		`{"sdd_speckit_constitution":"corp/constitution.md"}`:       "sdd_speckit_constitution must be an absolute path",
		`{"sdd_speckit_catalogs":"https://u:p@git.corp.example/x"}`: "sdd_speckit_catalogs must not contain a user name",
	} {
		if w := ts.want(t, http.StatusBadRequest, http.MethodPatch, "/api/settings", body, auth); !strings.Contains(w.Body.String(), want) {
			t.Errorf("PATCH %s = %s, want %q", body, w.Body, want)
		}
	}
	w := ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"sdd_speckit_constitution":" ~/corp/constitution.md ","sdd_speckit_catalogs":"https://git.corp.example/catalogs.yml","sdd_openspec_config":"/etc/corp/config.yaml"}`, auth)
	var saved Settings
	noErr(t, json.Unmarshal(w.Body.Bytes(), &saved))
	if saved.SDDSpecKitConstitution != "~/corp/constitution.md" || saved.SDDSpecKitCatalogs != "https://git.corp.example/catalogs.yml" || saved.SDDOpenSpecConfig != "/etc/corp/config.yaml" || !saved.SDDFound.OpenSpec {
		t.Fatalf("PATCH = %s", w.Body)
	}
	cfg, err := ts.m.store.Load()
	noErr(t, err)
	if cfg.WebSettings.SDDSpecKitConstitution != "~/corp/constitution.md" || cfg.WebSettings.SDDOpenSpecConfig != "/etc/corp/config.yaml" {
		t.Fatalf("stored %+v", cfg.WebSettings)
	}
	reloaded := startManager(t, ts.m.store, ts.prov)
	if s := reloaded.Settings(); s.SDDSpecKitCatalogs != "https://git.corp.example/catalogs.yml" || !s.SDDFound.OpenSpec {
		t.Fatalf("after a restart = %+v", s)
	}

	w = ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"sdd_speckit_constitution":""}`, auth)
	if strings.Contains(w.Body.String(), "sdd_speckit_constitution") || !strings.Contains(w.Body.String(), "sdd_speckit_catalogs") {
		t.Fatalf("clear = %s", w.Body)
	}
	if cfg, _ := ts.m.store.Load(); cfg.WebSettings.SDDSpecKitConstitution != "" {
		t.Fatal("cleared value kept on disk")
	}
}

// setSDD sets the org file defaults through the API.
func setSDD(t *testing.T, ts *testServer, body string) {
	t.Helper()
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", body, withCookie(ts))
}

// The spec state lists the org files an init adds, for the Project and a
// Thread alike, and none once the tool is set up.
func TestSpecStateListsOrgFiles(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	ts := newTestServer(t, ServerConfig{})
	setSDD(t, ts, `{"sdd_speckit_constitution":"https://git.corp.example/constitution.md","sdd_openspec_config":"~/config.yaml"}`)
	sum, _ := specThread(t, ts, specFolder(t, ""))
	_, body := specGet(t, ts, "/api/projects/"+sum.ProjectID+"/spec")
	want := `"org_files":[{"kind":"constitution","label":"Constitution","source":"https://git.corp.example/constitution.md","origin":"address","target":".specify/memory/constitution.md","state":"add"}]`
	if !strings.Contains(body, want) {
		t.Fatalf("project = %s", body)
	}
	if _, body := specGet(t, ts, "/api/sessions/"+sum.ID+"/spec"); !strings.Contains(body, want) {
		t.Fatalf("thread = %s", body)
	}
	// OpenSpec's CLI is missing, so it offers no setup and lists no file.
	if strings.Count(body, "org_files") != 1 {
		t.Fatalf("openspec listed: %s", body)
	}
	if _, body := specGet(t, ts, "/api/projects/"+addProject(t, ts.m, specFolder(t, "speckit-clarify"))+"/spec"); strings.Contains(body, "org_files") {
		t.Fatalf("configured = %s", body)
	}
	// A Thread that accepts OpenSpec still sees Spec Kit's preview.
	openspec, _ := specThread(t, ts, specFolder(t, "openspec"))
	w := ts.want(t, http.StatusOK, http.MethodPost, "/api/sessions/"+openspec.ID+"/spec", `{"action":"accept"}`, withCookie(ts))
	if !strings.Contains(w.Body.String(), want) {
		t.Fatalf("accept = %s", w.Body)
	}
}

// An init adds the org files, from Settings or changed for this setup, then
// runs the tool's command; a skipped file is not added.
func TestSetupProjectSpecAddsOrgFiles(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	addCLI(t, bin, "openspec")
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/constitution.md":
			_, _ = w.Write([]byte("# Corp constitution\n"))
		case "/catalogs.yml":
			_, _ = w.Write([]byte("catalogs:\n  - url: https://git.corp.example/catalog.json\n    priority: 1\n"))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	stubSpecTransport(t, srv.Client().Transport)
	ts := newTestServer(t, ServerConfig{})
	setSDD(t, ts, `{"sdd_speckit_constitution":"`+srv.URL+`/missing.md","sdd_speckit_catalogs":"`+srv.URL+`/catalogs.yml"}`)
	dir := specFolder(t, "")
	id := addProject(t, ts.m, dir)
	var seen []string
	stubSpecExec(t, func(_ context.Context, dir string, _, _ []string) (int, string, error) {
		for _, name := range []string{".specify/memory/constitution.md", ".specify/extension-catalogs.yml"} {
			if _, err := os.Stat(filepath.Join(dir, name)); err == nil {
				seen = append(seen, name)
			}
		}
		return 0, "", nil
	})

	// The default constitution is missing: nothing is written or run.
	res, body := setupPost(t, ts, http.StatusOK, id, `{"tool":"speckit","mode":"init"}`)
	if res.OK || res.OrgError == nil || *res.OrgError != (spectools.OrgError{Kind: spectools.OrgConstitution, Stage: spectools.StageFetch, Message: "HTTP 404"}) || seen != nil || !res.State.Enabled {
		t.Fatalf("missing = %s", body)
	}
	if !strings.Contains(body, `"org_error":{"kind":"constitution","stage":"fetch","message":"HTTP 404"}`) {
		t.Fatalf("org_error JSON = %s", body)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("wrote %v", entries)
	}

	// Changed for this Project, the setup adds both files before it runs.
	res, body = setupPost(t, ts, http.StatusOK, id, `{"tool":"speckit","mode":"init","org_files":{"constitution":{"source":"`+srv.URL+`/constitution.md"}}}`)
	if !res.OK || res.OrgError != nil || len(seen) != 2 || strings.Contains(body, "org_error") {
		t.Fatalf("changed = %s seen %q", body, seen)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, ".specify/memory/constitution.md")); string(b) != "# Corp constitution\n" {
		t.Fatalf("constitution = %q", b)
	}

	// A skipped file is left out; the others still come from Settings.
	other := specFolder(t, "")
	seen = nil
	res, body = setupPost(t, ts, http.StatusOK, addProject(t, ts.m, other), `{"tool":"speckit","mode":"init","org_files":{"constitution":{"skip":true}}}`)
	if !res.OK || len(seen) != 1 || seen[0] != ".specify/extension-catalogs.yml" {
		t.Fatalf("skip = %s seen %q", body, seen)
	}
}

// A kind of another tool, an unknown kind or an invalid source is refused
// before anything runs; add_copilot never adds org files.
func TestSetupProjectSpecOrgFilesRefused(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	ts := newTestServer(t, ServerConfig{})
	dir := specFolder(t, "")
	id := addProject(t, ts.m, dir)
	ran := 0
	stubSpecExec(t, func(context.Context, string, []string, []string) (int, string, error) { ran++; return 0, "", nil })
	for body, want := range map[string]string{
		`{"tool":"speckit","mode":"init","org_files":{"openspec_config":{"source":"/etc/corp/config.yaml"}}}`:     "org_files: openspec_config is not a Spec Kit file",
		`{"tool":"speckit","mode":"init","org_files":{"readme":{"skip":true}}}`:                                   "org_files: readme is not a Spec Kit file",
		`{"tool":"speckit","mode":"init","org_files":{"constitution":{"source":"http://git.corp.example/c.md"}}}`: "org_files: constitution source must use https://",
	} {
		if _, got := setupPost(t, ts, http.StatusBadRequest, id, body); !strings.Contains(got, want) {
			t.Errorf("%s = %s, want %q", body, got, want)
		}
	}
	if ran != 0 {
		t.Fatalf("ran %d times", ran)
	}

	setSDD(t, ts, `{"sdd_speckit_constitution":"/missing/constitution.md"}`)
	spec := specFolder(t, "speckit-clarify")
	noErr(t, os.RemoveAll(filepath.Join(spec, ".github")))
	noErr(t, os.RemoveAll(filepath.Join(spec, ".specify", "memory")))
	res, body := setupPost(t, ts, http.StatusOK, addProject(t, ts.m, spec), `{"tool":"speckit","mode":"add_copilot"}`)
	if !res.OK || res.OrgError != nil || ran != 1 {
		t.Fatalf("add_copilot = %s ran %d", body, ran)
	}
	if _, err := os.Stat(filepath.Join(spec, ".specify", "memory")); err == nil {
		t.Fatal("add_copilot wrote an org file")
	}
}

// A failed init takes back the org files its setup wrote, and the folders
// made for them that are empty now, so the folder is not set up and a
// second setup runs.
func TestSetupProjectSpecFailedInitRemovesOrgFiles(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	src := t.TempDir()
	noErr(t, os.WriteFile(filepath.Join(src, "constitution.md"), []byte("# Corp\n"), 0o600))
	ts := newTestServer(t, ServerConfig{})
	setSDD(t, ts, `{"sdd_speckit_constitution":"`+filepath.Join(src, "constitution.md")+`"}`)
	dir := specFolder(t, "")
	id := addProject(t, ts.m, dir)
	runs := 0
	stubSpecExec(t, func(context.Context, string, []string, []string) (int, string, error) {
		runs++
		return 1, "failed", nil
	})
	res, body := setupPost(t, ts, http.StatusOK, id, `{"tool":"speckit","mode":"init"}`)
	if res.OK || res.ExitCode != 1 || runs != 1 {
		t.Fatalf("first = %s", body)
	}
	if entries, _ := os.ReadDir(dir); len(entries) != 0 {
		t.Fatalf("left %v", entries)
	}
	if st, _ := ts.m.ProjectSpec(id); st.Tools[0].Configured || !st.Tools[0].CanSetup {
		t.Fatalf("after the failure = %+v", st.Tools[0])
	}
	if res, body = setupPost(t, ts, http.StatusOK, id, `{"tool":"speckit","mode":"init"}`); res.OK || runs != 2 {
		t.Fatalf("second = %s runs %d", body, runs)
	}
}

// A failed init that wrote files of its own keeps them and their folders;
// only the org files and the folders left empty go.
func TestSetupProjectSpecFailedInitKeepsItsFiles(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	src := t.TempDir()
	noErr(t, os.WriteFile(filepath.Join(src, "constitution.md"), []byte("# Corp\n"), 0o600))
	ts := newTestServer(t, ServerConfig{})
	setSDD(t, ts, `{"sdd_speckit_constitution":"`+filepath.Join(src, "constitution.md")+`"}`)
	dir := specFolder(t, "")
	id := addProject(t, ts.m, dir)
	stubSpecExec(t, func(_ context.Context, dir string, _, _ []string) (int, string, error) {
		noErr(t, os.MkdirAll(filepath.Join(dir, ".specify", "scripts"), 0o750))
		noErr(t, os.WriteFile(filepath.Join(dir, ".specify", "scripts", "x"), []byte("x"), 0o600))
		return 1, "failed", nil
	})
	if res, body := setupPost(t, ts, http.StatusOK, id, `{"tool":"speckit","mode":"init"}`); res.OK {
		t.Fatalf("setup = %s", body)
	}
	if _, err := os.Stat(filepath.Join(dir, ".specify", "scripts", "x")); err != nil {
		t.Fatalf("init's file removed: %v", err)
	}
	if _, err := os.Lstat(filepath.Join(dir, ".specify", "memory")); !os.IsNotExist(err) {
		t.Fatalf("constitution or its folder kept: %v", err)
	}
}

// settingsHook calls hook when the settings reach the provider, which
// UpdateSettings does between reading the settings and storing the new
// ones.
type settingsHook struct {
	*agenttest.Provider
	hook func()
}

func (p settingsHook) Configure(agentapi.ProviderSettings) {
	if p.hook != nil {
		p.hook()
	}
}

// A CLI lookup that lands while a settings change is saved is kept.
func TestSDDFoundSurvivesConcurrentUpdate(t *testing.T) {
	bin := noSpecCLIs(t)
	prov := settingsHook{Provider: agenttest.NewProvider("fake", allCaps)}
	m := startManager(t, openTestStore(t), prov)
	addCLI(t, bin, "specify")
	prov.hook = func() { m.lookSettingsSDD() }
	m.providers[prov.Name()] = prov
	got, err := m.UpdateSettings(SettingsPatch{SDDSpecKitConstitution: new("/etc/corp/constitution.md")})
	noErr(t, err)
	if !got.SDDFound.SpecKit || !m.Settings().SDDFound.SpecKit {
		t.Fatalf("returned %+v, kept %+v", got.SDDFound, m.Settings().SDDFound)
	}
}

// A Project folder replaced by a link while its org files download gets
// none of them, and the setup runs nothing.
func TestSetupProjectSpecFolderSwappedDuringDownload(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	dir := specFolder(t, "")
	elsewhere := t.TempDir()
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		noErr(t, os.Remove(dir))
		noErr(t, os.Symlink(elsewhere, dir))
		_, _ = w.Write([]byte("# Corp\n"))
	}))
	t.Cleanup(srv.Close)
	stubSpecTransport(t, srv.Client().Transport)
	ts := newTestServer(t, ServerConfig{})
	setSDD(t, ts, `{"sdd_speckit_constitution":"`+srv.URL+`/constitution.md"}`)
	id := addProject(t, ts.m, dir)
	ran := false
	stubSpecExec(t, func(context.Context, string, []string, []string) (int, string, error) { ran = true; return 0, "", nil })
	res, body := setupPost(t, ts, http.StatusOK, id, `{"tool":"speckit","mode":"init"}`)
	if res.OK || ran || res.OrgError == nil || res.OrgError.Stage != spectools.StageWrite || res.OrgError.Kind != spectools.OrgConstitution {
		t.Fatalf("swapped = %s ran %t", body, ran)
	}
	if entries, _ := os.ReadDir(elsewhere); len(entries) != 0 {
		t.Fatalf("wrote through the link: %v", entries)
	}
}

// A Project folder replaced by a link while init runs keeps the org files:
// nothing is removed through the link.
func TestSetupProjectSpecFolderSwappedDuringInit(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	src := t.TempDir()
	noErr(t, os.WriteFile(filepath.Join(src, "constitution.md"), []byte("# Corp\n"), 0o600))
	ts := newTestServer(t, ServerConfig{})
	setSDD(t, ts, `{"sdd_speckit_constitution":"`+filepath.Join(src, "constitution.md")+`"}`)
	dir := specFolder(t, "")
	id := addProject(t, ts.m, dir)
	moved := dir + ".moved"
	elsewhere := t.TempDir()
	noErr(t, os.MkdirAll(filepath.Join(elsewhere, ".specify", "memory"), 0o750))
	noErr(t, os.WriteFile(filepath.Join(elsewhere, ".specify", "memory", "constitution.md"), []byte("theirs"), 0o600))
	stubSpecExec(t, func(context.Context, string, []string, []string) (int, string, error) {
		noErr(t, os.Rename(dir, moved))
		noErr(t, os.Symlink(elsewhere, dir))
		return 1, "failed", nil
	})
	t.Cleanup(func() { _ = os.RemoveAll(moved) })
	if res, body := setupPost(t, ts, http.StatusOK, id, `{"tool":"speckit","mode":"init"}`); res.OK {
		t.Fatalf("setup = %s", body)
	}
	if b, err := os.ReadFile(filepath.Join(elsewhere, ".specify", "memory", "constitution.md")); err != nil || string(b) != "theirs" {
		t.Fatalf("removed through the link: %q, %v", b, err)
	}
	if _, err := os.Stat(filepath.Join(moved, ".specify", "memory", "constitution.md")); err != nil {
		t.Fatalf("org file not left in place: %v", err)
	}
}
