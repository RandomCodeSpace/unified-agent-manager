package web

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

const testGitManifest = "extension:\n  id: git\n  name: Git Branching Workflow\n  version: 1.0.11\nprovides:\n  commands:\n    - name: speckit.git.feature\nhooks:\n  before_specify:\n    command: speckit.git.feature\n"

// fakeSpecifyCLI puts a specify on PATH whose first line names a fake
// interpreter that reports a folder of two built-ins, git and assess.
func fakeSpecifyCLI(t *testing.T, bin string) {
	t.Helper()
	builtins := t.TempDir()
	writeSpecFile(t, builtins, "git/extension.yml", testGitManifest)
	writeSpecFile(t, builtins, "assess/extension.yml", "extension:\n  id: assess\n  name: Idea Assessment\n  version: 1.0.3\n  category: process\n  effect: read-write\n")
	interp := filepath.Join(t.TempDir(), "python")
	noErr(t, os.WriteFile(interp, []byte("#!/bin/sh\necho '"+builtins+"'\n"), 0o700))                  // #nosec G306 -- a test interpreter stand-in.
	noErr(t, os.WriteFile(filepath.Join(bin, "specify"), []byte("#!"+interp+"\nimport sys\n"), 0o700)) // #nosec G306 -- a test CLI stand-in.
}

func writeSpecFile(t *testing.T, dir, name, text string) {
	t.Helper()
	p := filepath.Join(dir, filepath.FromSlash(name))
	noErr(t, os.MkdirAll(filepath.Dir(p), 0o700))
	noErr(t, os.WriteFile(p, []byte(text), 0o600))
}

// installed writes the extensions Spec Kit lists as installed in dir.
func installed(t *testing.T, dir string, ids ...string) {
	t.Helper()
	text := "installed: []\n"
	if len(ids) > 0 {
		text = "installed:\n  - " + strings.Join(ids, "\n  - ") + "\n"
	}
	writeSpecFile(t, dir, ".specify/extensions.yml", text)
}

// extensionCatalogs serves an org catalogs file naming platform
// (installable), research (search only) and blocked (missing), points
// Settings at it and counts the catalog downloads. onPlatform runs before
// platform's catalog is served.
func extensionCatalogs(t *testing.T, ts *testServer, onPlatform func()) (base string, hits *atomic.Int32) {
	t.Helper()
	hits = new(atomic.Int32)
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/catalogs.yml":
			_, _ = w.Write([]byte("catalogs:\n" +
				"  - name: platform\n    url: " + base + "/platform.json\n    priority: 1\n    install_allowed: true\n" +
				"  - name: research\n    url: " + base + "/research.json\n    priority: 2\n" +
				"  - name: blocked\n    url: " + base + "/missing.json\n    priority: 3\n    install_allowed: true\n"))
		case "/platform.json":
			hits.Add(1)
			if onPlatform != nil {
				onPlatform()
			}
			_, _ = w.Write([]byte(`{"schema_version":"1.0","extensions":{"corp-secreview":{"name":"Security review","version":"2.3.0","author":"Platform","effect":"read-write","provides":{"commands":2,"hooks":1}}}}`))
		case "/research.json":
			hits.Add(1)
			_, _ = w.Write([]byte(`{"extensions":{"ideas":{"name":"Ideas","version":"0.1.0"}}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	base = srv.URL
	stubSpecTransport(t, srv.Client().Transport)
	setSDD(t, ts, `{"sdd_speckit_catalogs":"`+base+`/catalogs.yml"}`)
	return base, hits
}

type extensionsBody struct {
	Found    bool `json:"found"`
	Catalogs []struct {
		Name           string `json:"name"`
		URL            string `json:"url"`
		InstallAllowed bool   `json:"install_allowed"`
		Error          string `json:"error"`
	} `json:"catalogs"`
	Extensions []struct {
		ID               string   `json:"id"`
		Name             string   `json:"name"`
		Version          string   `json:"version"`
		Source           string   `json:"source"`
		Builtin          bool     `json:"builtin"`
		Installable      bool     `json:"installable"`
		Commands         int      `json:"commands"`
		Hooks            int      `json:"hooks"`
		InstalledIn      []string `json:"installed_in"`
		InstalledVersion *string  `json:"installed_version"`
	} `json:"extensions"`
	Projects []struct {
		ID        string `json:"id"`
		Name      string `json:"name"`
		SpecKit   bool   `json:"speckit"`
		Installed int    `json:"installed"`
	} `json:"projects"`
	Note *string `json:"note"`
}

func getExtensions(t *testing.T, ts *testServer, query string) (extensionsBody, string) {
	t.Helper()
	w := ts.want(t, http.StatusOK, http.MethodGet, "/api/spec/extensions"+query, "", withCookie(ts))
	var got extensionsBody
	noErr(t, json.Unmarshal(w.Body.Bytes(), &got))
	return got, w.Body.String()
}

// The list holds the CLI's built-ins and the org catalogs' entries, which
// Projects have each installed, and every Project but No Project.
func TestSpecExtensionsList(t *testing.T) {
	bin := noSpecCLIs(t)
	fakeSpecifyCLI(t, bin)
	ts := newTestServer(t, ServerConfig{})
	_, hits := extensionCatalogs(t, ts, nil)
	withGit := specFolder(t, "speckit-clarify")
	installed(t, withGit, "git", "corp-secreview")
	writeSpecFile(t, withGit, ".specify/extensions/git/extension.yml", testGitManifest)
	a := addProject(t, ts.m, withGit)
	b := addProject(t, ts.m, specFolder(t, "speckit-clarify"))
	c := addProject(t, ts.m, specFolder(t, ""))

	got, raw := getExtensions(t, ts, "")
	if !got.Found || got.Note == nil || *got.Note != "" || len(got.Catalogs) != 3 || got.Catalogs[2].Error != "HTTP 404" || !got.Catalogs[0].InstallAllowed || got.Catalogs[1].InstallAllowed {
		t.Fatalf("list = %s", raw)
	}
	var ids []string
	for _, e := range got.Extensions {
		ids = append(ids, e.Source+"/"+e.ID)
		if e.InstalledVersion == nil || *e.InstalledVersion != "" || e.InstalledIn == nil {
			t.Errorf("%s installed fields = %s", e.ID, raw)
		}
	}
	if strings.Join(ids, " ") != "builtin/git builtin/assess platform/corp-secreview research/ideas" {
		t.Fatalf("extensions = %v", ids)
	}
	git, sec, ideas := got.Extensions[0], got.Extensions[2], got.Extensions[3]
	if !git.Builtin || !git.Installable || git.Commands != 1 || git.Hooks != 1 || !slices.Equal(git.InstalledIn, []string{a}) {
		t.Fatalf("git = %+v", git)
	}
	if sec.Builtin || !sec.Installable || sec.Version != "2.3.0" || !slices.Equal(sec.InstalledIn, []string{a}) || ideas.Installable {
		t.Fatalf("org entries = %s", raw)
	}
	if strings.Contains(raw, "catalog_url") || strings.Contains(raw, "CatalogURL") {
		t.Fatalf("catalog of an entry sent: %s", raw)
	}
	projects := map[string]string{}
	for _, p := range got.Projects {
		projects[p.ID] = strings.TrimSpace(strings.Join([]string{boolText(p.SpecKit), string(rune('0' + p.Installed))}, " "))
	}
	if len(projects) != 3 || projects[a] != "speckit 2" || projects[b] != "speckit 0" || projects[c] != "- 0" {
		t.Fatalf("projects = %v (%s)", projects, raw)
	}
	if _, listed := projects[scratchOf(t, ts.m).ID]; listed {
		t.Fatal("No Project listed")
	}

	got, raw = getExtensions(t, ts, "?project="+a)
	if *got.Extensions[0].InstalledVersion != "1.0.11" || *got.Extensions[2].InstalledVersion != "" {
		t.Fatalf("installed versions = %s", raw)
	}
	ts.want(t, http.StatusNotFound, http.MethodGet, "/api/spec/extensions?project=missing", "", withCookie(ts))
	ts.want(t, http.StatusNotFound, http.MethodGet, "/api/spec/extensions?project="+scratchOf(t, ts.m).ID, "", withCookie(ts))

	if hits.Load() != 2 {
		t.Fatalf("catalogs read %d times, want 2 (cached)", hits.Load())
	}
	getExtensions(t, ts, "?refresh=1")
	if hits.Load() != 4 {
		t.Fatalf("refresh read catalogs %d times", hits.Load())
	}

	// The Project and Thread spec states list what is installed.
	_, body := specGet(t, ts, "/api/projects/"+a+"/spec")
	if !strings.Contains(body, `"extensions":[{"id":"git","name":"Git Branching Workflow"},{"id":"corp-secreview","name":"corp-secreview"}]`) {
		t.Fatalf("project spec = %s", body)
	}
	sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: a, Name: "spec"})
	noErr(t, err)
	if _, body := specGet(t, ts, "/api/sessions/"+sum.ID+"/spec"); !strings.Contains(body, `"extensions":[{"id":"git"`) {
		t.Fatalf("thread spec = %s", body)
	}
	if _, body := specGet(t, ts, "/api/projects/"+c+"/spec"); !strings.Contains(body, `"extensions":[]`) {
		t.Fatalf("no Spec Kit spec = %s", body)
	}
}

func boolText(speckit bool) string {
	if speckit {
		return "speckit"
	}
	return "-"
}

// Without specify, or with the switch off, nothing is listed or read.
func TestSpecExtensionsNotFound(t *testing.T) {
	bin := noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	_, hits := extensionCatalogs(t, ts, nil)
	got, raw := getExtensions(t, ts, "")
	if got.Found || len(got.Extensions) != 0 || len(got.Catalogs) != 0 || got.Projects == nil || hits.Load() != 0 {
		t.Fatalf("no specify = %s", raw)
	}
	fakeSpecifyCLI(t, bin)
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"spec_tools":false}`, withCookie(ts))
	got, raw = getExtensions(t, ts, "")
	if got.Found || len(got.Extensions) != 0 || *got.Note != "Spec Kit and OpenSpec are off in Settings" || hits.Load() != 0 {
		t.Fatalf("switch off = %s", raw)
	}
}

type extensionRun struct {
	dir  string
	argv []string
	env  []string
}

// stubExtensionExec records each command and, for an add or remove, edits
// the folder's installed list the way Spec Kit does.
func stubExtensionExec(t *testing.T) *[]extensionRun {
	t.Helper()
	var mu sync.Mutex
	var runs []extensionRun
	stubSpecExec(t, func(_ context.Context, dir string, env, argv []string) (int, string, error) {
		mu.Lock()
		defer mu.Unlock()
		runs = append(runs, extensionRun{dir, argv, env})
		_, list := installedIDs(dir)
		switch argv[2] {
		case "add":
			list = append(list, argv[3])
		case "remove":
			list = slices.DeleteFunc(list, func(id string) bool { return id == argv[3] })
		}
		installed(t, dir, list...)
		return 0, "", nil
	})
	return &runs
}

func installedIDs(dir string) (bool, []string) {
	b, err := os.ReadFile(filepath.Join(dir, ".specify", "extensions.yml"))
	if err != nil {
		return false, nil
	}
	var ids []string
	for _, line := range strings.Split(string(b), "\n") {
		if id, ok := strings.CutPrefix(line, "  - "); ok {
			ids = append(ids, id)
		}
	}
	return true, ids
}

func envValue(env []string, name string) (string, bool) {
	for _, kv := range slices.Backward(env) {
		if k, v, _ := strings.Cut(kv, "="); k == name {
			return v, true
		}
	}
	return "", false
}

func extensionPost(t *testing.T, ts *testServer, code int, id, body string) (SpecSetupResult, string) {
	t.Helper()
	w := ts.want(t, code, http.MethodPost, "/api/projects/"+id+"/spec/extensions", body, withCookie(ts))
	var res SpecSetupResult
	if code == http.StatusOK {
		noErr(t, json.Unmarshal(w.Body.Bytes(), &res))
	}
	return res, w.Body.String()
}

// Install runs specify in the Project folder: a built-in with no catalog,
// an org entry from its own catalog at its version; remove keeps config.
func TestSpecExtensionInstallAndRemove(t *testing.T) {
	bin := noSpecCLIs(t)
	fakeSpecifyCLI(t, bin)
	ts := newTestServer(t, ServerConfig{})
	base, _ := extensionCatalogs(t, ts, nil)
	runs := stubExtensionExec(t)
	t.Setenv("SPECKIT_CATALOG_URL", "https://public.example/catalog.json")
	dir := specFolder(t, "speckit-clarify")
	id := addProject(t, ts.m, dir)

	res, raw := extensionPost(t, ts, http.StatusOK, id, `{"action":"install","id":"git","source":"builtin","version":"1.0.11"}`)
	if !res.OK || !strings.Contains(raw, `"extensions":[{"id":"git","name":"git"}]`) {
		t.Fatalf("install git = %s", raw)
	}
	r := (*runs)[0]
	if r.dir != dir || strings.Join(r.argv, " ") != "specify extension add git" {
		t.Fatalf("built-in run = %+v", r)
	}
	if _, set := envValue(r.env, "SPECKIT_CATALOG_URL"); set {
		t.Fatal("a built-in install named a catalog")
	}
	if _, set := envValue(r.env, "DO_NOT_TRACK"); set && os.Getenv("DO_NOT_TRACK") == "" {
		t.Fatal("DO_NOT_TRACK set")
	}

	extensionPost(t, ts, http.StatusOK, id, `{"action":"install","id":"corp-secreview","source":"platform","version":"2.3.0"}`)
	r = (*runs)[1]
	if strings.Join(r.argv, " ") != "specify extension add corp-secreview --version 2.3.0" {
		t.Fatalf("org run = %+v", r.argv)
	}
	if v, _ := envValue(r.env, "SPECKIT_CATALOG_URL"); v != base+"/platform.json" {
		t.Fatalf("org catalog = %q", v)
	}

	res, raw = extensionPost(t, ts, http.StatusOK, id, `{"action":"remove","id":"git"}`)
	if !res.OK || strings.Contains(raw, `"id":"git"`) {
		t.Fatalf("remove = %s", raw)
	}
	if r = (*runs)[2]; strings.Join(r.argv, " ") != "specify extension remove git --force --keep-config" {
		t.Fatalf("remove run = %+v", r.argv)
	}
	if _, set := envValue(r.env, "SPECKIT_CATALOG_URL"); set {
		t.Fatal("remove named a catalog")
	}
}

// Install and remove refuse what UAM does not list or what the folder
// does not have, and run nothing.
func TestSpecExtensionRefusals(t *testing.T) {
	bin := noSpecCLIs(t)
	fakeSpecifyCLI(t, bin)
	ts := newTestServer(t, ServerConfig{})
	extensionCatalogs(t, ts, nil)
	runs := stubExtensionExec(t)
	dir := specFolder(t, "speckit-clarify")
	installed(t, dir, "assess")
	id := addProject(t, ts.m, dir)
	plain := addProject(t, ts.m, specFolder(t, ""))

	for _, c := range []struct {
		code       int
		project    string
		body, want string
	}{
		{http.StatusBadRequest, id, `{"action":"update","id":"git"}`, "action must be install or remove"},
		{http.StatusBadRequest, id, `{"action":"install","id":"../x","source":"builtin"}`, "not a valid extension id"},
		{http.StatusBadRequest, id, `{"action":"install","id":"nope","source":"builtin"}`, "no extension nope in builtin"},
		{http.StatusBadRequest, id, `{"action":"install","id":"git","source":"platform"}`, "no extension git in platform"},
		{http.StatusBadRequest, id, `{"action":"install","id":"git","source":"nowhere"}`, "no extension git in nowhere"},
		{http.StatusConflict, id, `{"action":"install","id":"ideas","source":"research"}`, "research allows search only"},
		{http.StatusConflict, id, `{"action":"install","id":"corp-secreview","source":"platform","version":"2.2.0"}`, "now lists version 2.3.0"},
		{http.StatusConflict, id, `{"action":"install","id":"assess","source":"builtin"}`, "assess is already installed"},
		{http.StatusConflict, id, `{"action":"remove","id":"git"}`, "git is not installed"},
		{http.StatusConflict, plain, `{"action":"install","id":"git","source":"builtin"}`, "Spec Kit is not set up in this Project"},
		{http.StatusConflict, scratchOf(t, ts.m).ID, `{"action":"install","id":"git","source":"builtin"}`, "No Project"},
		{http.StatusNotFound, "missing", `{"action":"install","id":"git","source":"builtin"}`, "not found"},
	} {
		if _, raw := extensionPost(t, ts, c.code, c.project, c.body); !strings.Contains(raw, c.want) {
			t.Errorf("%s = %s, want %q", c.body, raw, c.want)
		}
	}
	noErr(t, os.Remove(filepath.Join(bin, "specify")))
	if _, raw := extensionPost(t, ts, http.StatusConflict, id, `{"action":"remove","id":"assess"}`); !strings.Contains(raw, "specify is not on UAM's PATH") {
		t.Errorf("no CLI = %s", raw)
	}
	if len(*runs) != 0 {
		t.Fatalf("ran %+v", *runs)
	}
}

// A folder replaced by a link while the catalogs load runs nothing.
func TestSpecExtensionRechecksFolder(t *testing.T) {
	bin := noSpecCLIs(t)
	fakeSpecifyCLI(t, bin)
	ts := newTestServer(t, ServerConfig{})
	dir := specFolder(t, "speckit-clarify")
	var once sync.Once
	extensionCatalogs(t, ts, func() {
		once.Do(func() {
			noErr(t, os.Rename(dir, dir+".moved"))
			noErr(t, os.Symlink(dir+".moved", dir))
		})
	})
	runs := stubExtensionExec(t)
	id := addProject(t, ts.m, dir)
	if _, raw := extensionPost(t, ts, http.StatusConflict, id, `{"action":"install","id":"corp-secreview","source":"platform"}`); !strings.Contains(raw, "points elsewhere") {
		t.Fatalf("moved = %s", raw)
	}
	if len(*runs) != 0 {
		t.Fatalf("ran %+v", *runs)
	}
}

// A Project removed, the switch turned off or the catalogs setting changed
// while an install reads the catalogs stops the install before it runs.
func TestSpecExtensionRechecksAfterCatalogs(t *testing.T) {
	bin := noSpecCLIs(t)
	fakeSpecifyCLI(t, bin)
	for name, c := range map[string]struct {
		code   int
		change func(ts *testServer, id, base string)
		want   string
	}{
		"removed": {http.StatusNotFound, func(ts *testServer, id, _ string) { _ = ts.m.RemoveProject(id) }, "not found"},
		"off": {http.StatusConflict, func(ts *testServer, _, _ string) {
			ts.do(http.MethodPatch, "/api/settings", `{"spec_tools":false}`, withCookie(ts))
		}, "off in Settings"},
		"catalogs changed": {http.StatusConflict, func(ts *testServer, _, base string) {
			ts.do(http.MethodPatch, "/api/settings", `{"sdd_speckit_catalogs":"`+base+`/catalogs.yml?v=2"}`, withCookie(ts))
		}, "Extension catalogs setting changed"},
	} {
		ts := newTestServer(t, ServerConfig{})
		var id, base string
		var once sync.Once
		base, _ = extensionCatalogs(t, ts, func() { once.Do(func() { c.change(ts, id, base) }) })
		runs := stubExtensionExec(t)
		id = addProject(t, ts.m, specFolder(t, "speckit-clarify"))
		if _, raw := extensionPost(t, ts, c.code, id, `{"action":"install","id":"corp-secreview","source":"platform"}`); !strings.Contains(raw, c.want) {
			t.Errorf("%s = %s, want %q", name, raw, c.want)
		}
		if len(*runs) != 0 {
			t.Errorf("%s ran %+v", name, *runs)
		}
	}
}

// Installs and removes on one Project run one at a time.
func TestSpecExtensionChangesSerialized(t *testing.T) {
	bin := noSpecCLIs(t)
	fakeSpecifyCLI(t, bin)
	ts := newTestServer(t, ServerConfig{})
	dir := specFolder(t, "speckit-clarify")
	installed(t, dir, "assess")
	id := addProject(t, ts.m, dir)
	var inFlight, most, count atomic.Int32
	stubSpecExec(t, func(context.Context, string, []string, []string) (int, string, error) {
		n := inFlight.Add(1)
		for m := most.Load(); n > m && !most.CompareAndSwap(m, n); m = most.Load() {
		}
		time.Sleep(50 * time.Millisecond)
		inFlight.Add(-1)
		count.Add(1)
		return 0, "", nil
	})
	held := new(sync.Mutex)
	held.Lock()
	ts.m.specSetups.Store(id, held)
	var wg sync.WaitGroup
	codes := make([]int, 2)
	for i, body := range []string{`{"action":"install","id":"git","source":"builtin"}`, `{"action":"remove","id":"assess"}`} {
		wg.Go(func() {
			codes[i] = ts.do(http.MethodPost, "/api/projects/"+id+"/spec/extensions", body, withCookie(ts)).Code
		})
	}
	time.Sleep(100 * time.Millisecond)
	if count.Load() != 0 {
		t.Fatal("ran while another change held the Project")
	}
	held.Unlock()
	wg.Wait()
	if codes[0] != http.StatusOK || codes[1] != http.StatusOK || count.Load() != 2 || most.Load() != 1 {
		t.Fatalf("codes %v, %d runs, at most %d at once", codes, count.Load(), most.Load())
	}
}
