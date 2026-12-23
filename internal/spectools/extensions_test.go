package spectools

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

const (
	gitManifest = `schema_version: "1.0"
extension:
  id: git
  name: "Git Branching Workflow"
  version: "1.0.11"
  description: "Feature branches"
  author: spec-kit-core
  repository: https://github.com/github/spec-kit
  license: MIT
provides:
  commands:
    - name: speckit.git.feature
    - name: speckit.git.commit
hooks:
  before_specify:
    command: speckit.git.feature
  after_tasks:
    command: speckit.git.commit
  after_plan:
    command: speckit.git.commit
`
	assessManifest = `extension:
  id: assess
  name: "Idea Assessment Pipeline"
  version: "1.0.3"
  category: "process"
  effect: "read-write"
provides:
  commands:
    - name: speckit.assess.intake
`
)

// fakeSpecify writes a specify script whose first line names a fake
// interpreter. The interpreter records its arguments and the variables
// that matter to it, counts its runs, and prints body's output as the
// built-in extensions folder.
func fakeSpecify(t *testing.T, interpreterBody string) (specify, bin string) {
	t.Helper()
	bin = t.TempDir()
	interp := filepath.Join(bin, "python")
	script := "#!/bin/sh\necho run >> " + filepath.Join(bin, "runs") + "\nprintf '%s\\n' \"$@\" > " + filepath.Join(bin, "args") + "\n" +
		"echo \"uam=${UAM_SECRET-unset} otel=$OPENSPEC_TELEMETRY\" > " + filepath.Join(bin, "env") + "\n" + interpreterBody
	if err := os.WriteFile(interp, []byte(script), 0o700); err != nil { // #nosec G306 -- a test interpreter stand-in.
		t.Fatal(err)
	}
	specify = filepath.Join(bin, "specify")
	if err := os.WriteFile(specify, []byte("#!"+interp+"\nimport sys\n"), 0o700); err != nil { // #nosec G306 -- a test CLI stand-in.
		t.Fatal(err)
	}
	return specify, bin
}

// builtinsDir is a core_pack/extensions folder with git and assess, a
// folder with no manifest, one with bad YAML, one with a bad id and a file.
func builtinsDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	write(t, dir, "git/extension.yml", gitManifest)
	write(t, dir, "assess/extension.yml", assessManifest)
	write(t, dir, "empty/README.md", "x")
	write(t, dir, "broken/extension.yml", "extension: [")
	write(t, dir, "bad-id/extension.yml", "extension:\n  id: Bad_ID\n  name: Bad\n")
	write(t, dir, "big/extension.yml", "extension:\n  id: big\n  name: Big\n# "+strings.Repeat("x", maxManifestBytes)+"\n")
	write(t, dir, "notes.txt", "x")
	return dir
}

func runs(t *testing.T, bin string) int {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(bin, "runs"))
	if err != nil {
		return 0
	}
	return strings.Count(string(b), "run")
}

// The built-ins come from the extension.yml files in the folder specify's
// own interpreter reports, run isolated with the tool environment; the
// answer is kept until specify changes or a refresh.
func TestBuiltinExtensions(t *testing.T) {
	t.Setenv("UAM_SECRET", "x")
	dir := builtinsDir(t)
	specify, bin := fakeSpecify(t, "echo '"+dir+"'\n")
	var c ExtensionCache
	got := c.List(t.Context(), specify, "", false, nil)
	want := []Extension{
		{ID: "git", Name: "Git Branching Workflow", Version: "1.0.11", Description: "Feature branches", Author: "spec-kit-core", Source: SourceBuiltin, Builtin: true, Installable: true, Commands: 2, Hooks: 3, License: "MIT", Repository: "https://github.com/github/spec-kit", Provides: "speckit.git.feature speckit.git.commit after_plan after_tasks before_specify"},
		{ID: "assess", Name: "Idea Assessment Pipeline", Version: "1.0.3", Category: "process", Effect: "read-write", Source: SourceBuiltin, Builtin: true, Installable: true, Commands: 1, Provides: "speckit.assess.intake"},
	}
	if got.Note != "" || !reflect.DeepEqual(got.Extensions, want) || len(got.Catalogs) != 0 {
		t.Fatalf("list = %+v", got)
	}
	args, _ := os.ReadFile(filepath.Join(bin, "args"))
	if lines := strings.Split(strings.TrimSpace(string(args)), "\n"); len(lines) != 3 || lines[0] != "-I" || lines[1] != "-c" || !strings.Contains(lines[2], `find_spec("specify_cli")`) {
		t.Fatalf("args = %q", args)
	}
	if env, _ := os.ReadFile(filepath.Join(bin, "env")); strings.TrimSpace(string(env)) != "uam=unset otel=0" {
		t.Fatalf("env = %q", env)
	}

	c.List(t.Context(), specify, "", false, nil)
	if n := runs(t, bin); n != 1 {
		t.Fatalf("cached list ran the interpreter %d times", n)
	}
	c.List(t.Context(), specify, "", true, nil)
	if n := runs(t, bin); n != 2 {
		t.Fatalf("refresh ran the interpreter %d times", n)
	}
	later := time.Now().Add(time.Hour)
	if err := os.Chtimes(specify, later, later); err != nil {
		t.Fatal(err)
	}
	c.List(t.Context(), specify, "", false, nil)
	if n := runs(t, bin); n != 3 {
		t.Fatalf("a changed specify ran the interpreter %d times", n)
	}
}

// At most maxBuiltins folders are read.
func TestBuiltinExtensionsCap(t *testing.T) {
	dir := t.TempDir()
	for i := range maxBuiltins + 5 {
		id := "ext-" + strings.Repeat("a", i/26) + string(rune('a'+i%26))
		write(t, dir, id+"/extension.yml", "extension:\n  id: "+id+"\n  name: "+id+"\n")
	}
	specify, _ := fakeSpecify(t, "echo '"+dir+"'\n")
	var c ExtensionCache
	if got := c.List(t.Context(), specify, "", false, nil); len(got.Extensions) != maxBuiltins {
		t.Fatalf("read %d built-ins", len(got.Extensions))
	}
}

// Any failure to find the built-ins lists none and says why.
func TestBuiltinExtensionsFailures(t *testing.T) {
	withFirstLine := func(line string) string {
		p := filepath.Join(t.TempDir(), "specify")
		if err := os.WriteFile(p, []byte(line+"\nimport sys\n"), 0o700); err != nil { // #nosec G306 -- a test CLI stand-in.
			t.Fatal(err)
		}
		return p
	}
	exits, _ := fakeSpecify(t, "echo 'No module named specify_cli' >&2\nexit 1\n")
	relative, _ := fakeSpecify(t, "echo core_pack/extensions\n")
	missing, _ := fakeSpecify(t, "echo /nonexistent/core_pack/extensions\n")
	silent, _ := fakeSpecify(t, "exit 0\n")
	for name, tc := range map[string]struct{ specify, note string }{
		"env shebang":       {withFirstLine("#!/usr/bin/env python3"), "first line names no interpreter"},
		"relative":          {withFirstLine("#!python3"), "first line names no interpreter"},
		"no shebang":        {withFirstLine("import sys"), "first line names no interpreter"},
		"binary":            {withFirstLine("\x7fELF"), "first line names no interpreter"},
		"gone":              {filepath.Join(t.TempDir(), "specify"), "specify cannot be read"},
		"interpreter fails": {exits, "exit 1"},
		"relative answer":   {relative, "no folder"},
		"empty answer":      {silent, "no folder"},
		"missing folder":    {missing, "extensions cannot be read"},
	} {
		var c ExtensionCache
		got := c.List(t.Context(), tc.specify, "", false, nil)
		if len(got.Extensions) != 0 || !strings.HasPrefix(got.Note, "Built-in extensions: ") || !strings.Contains(got.Note, tc.note) {
			t.Errorf("%s = %+v, want note %q", name, got, tc.note)
		}
	}
	var c ExtensionCache
	if got := c.List(t.Context(), "", "", false, nil); len(got.Extensions) != 0 || got.Note != "" {
		t.Errorf("no specify = %+v", got)
	}

	// A canceled run is not kept.
	dir := builtinsDir(t)
	specify, _ := fakeSpecify(t, "echo '"+dir+"'\n")
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if got := c.List(ctx, specify, "", false, nil); len(got.Extensions) != 0 || got.Note == "" {
		t.Errorf("canceled = %+v", got)
	}
	if got := c.List(t.Context(), specify, "", false, nil); len(got.Extensions) != 2 {
		t.Errorf("after a canceled run = %+v", got)
	}
}

// Only the case whose interpreter hangs has a short limit: a busy machine
// takes longer than that to start any interpreter.
func TestBuiltinExtensionsTimeout(t *testing.T) {
	prev := builtinTimeout
	builtinTimeout = 300 * time.Millisecond
	t.Cleanup(func() { builtinTimeout = prev })
	hangs, _ := fakeSpecify(t, "sleep 60\n")
	var c ExtensionCache
	if got := c.List(t.Context(), hangs, "", false, nil); len(got.Extensions) != 0 || got.Note != "Built-in extensions: specify's interpreter did not answer within 300ms" {
		t.Errorf("a hanging interpreter = %+v", got)
	}
}

func catalogJSON(t *testing.T, entries map[string]any) string {
	t.Helper()
	b, err := json.Marshal(map[string]any{"schema_version": "1.0", "updated_at": "2026-12-01T00:00:00Z", "catalog_url": "https://git.corp.example/x.json", "extensions": entries})
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// orgCatalogs serves a catalogs file naming three catalogs: research
// (priority 1, search only), platform (2, installable) and blocked (3,
// missing), and counts each catalog download.
func orgCatalogs(t *testing.T) (source string, rt http.RoundTripper, hits *atomic.Int32) {
	t.Helper()
	hits = new(atomic.Int32)
	count := func(h http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) { hits.Add(1); h(w, r) }
	}
	var base string
	srv := orgServer(t, map[string]http.HandlerFunc{
		"/catalogs.yml": func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte("catalogs:\n" +
				"  - name: platform\n    url: " + base + "/platform.json\n    priority: 2\n    install_allowed: true\n" +
				"  - name: research\n    url: " + base + "/research.json\n    priority: 1\n    install_allowed: false\n" +
				"  - name: blocked\n    url: " + base + "/missing.json\n    priority: 3\n    install_allowed: true\n" +
				"  - name: docs\n    description: no url\n"))
		},
		"/platform.json": count(body(catalogJSON(t, map[string]any{
			"corp-secreview": map[string]any{"name": "Security review", "id": "corp-secreview", "version": "2.3.0", "description": "Reviews", "author": "Platform", "category": "process", "effect": "read-write", "license": "MIT", "repository": "https://git.corp.example/secreview", "provides": map[string]any{"commands": 2, "hooks": 1}, "download_url": "https://git.corp.example/secreview.zip"},
			"a-lint":         map[string]any{"name": "API lint", "version": "1.0.0", "provides": map[string]any{"commands": 1}},
			"no-version":     map[string]any{"name": "No version"},
			"Bad ID":         map[string]any{"name": "Bad", "version": "1.0.0"},
			"-flag":          map[string]any{"name": "Flag", "version": "1.0.0"},
			"bad-version":    map[string]any{"name": "Bad version", "version": "--force"},
			"odd":            "not an entry",
		}))),
		"/research.json": count(body(catalogJSON(t, map[string]any{"ideas": map[string]any{"name": "Ideas", "version": "0.1.0", "category": "docs", "effect": "read-only"}}))),
	})
	base = srv.URL
	return srv.URL + "/catalogs.yml", srv.Client().Transport, hits
}

// Org catalogs: entries by catalog priority then name, entries of a search
// only catalog not installable, bad entries left out, and a catalog that
// fails reported on its own while the others load.
func TestOrgCatalogs(t *testing.T) {
	source, rt, _ := orgCatalogs(t)
	var c ExtensionCache
	got := c.List(t.Context(), "", source, false, rt)
	host := strings.TrimPrefix(strings.TrimSuffix(source, "/catalogs.yml"), "https://")
	wantCatalogs := []Catalog{
		{Name: "platform", URL: "https://" + host + "/platform.json", InstallAllowed: true},
		{Name: "research", URL: "https://" + host + "/research.json"},
		{Name: "blocked", URL: "https://" + host + "/missing.json", InstallAllowed: true, Error: "HTTP 404"},
	}
	for i := range got.Catalogs {
		got.Catalogs[i].priority = 0
	}
	if got.Note != "" || !reflect.DeepEqual(got.Catalogs, wantCatalogs) {
		t.Fatalf("catalogs = %+v, note %q", got.Catalogs, got.Note)
	}
	var ids []string
	for _, e := range got.Extensions {
		ids = append(ids, e.Source+"/"+e.ID)
	}
	if strings.Join(ids, " ") != "research/ideas platform/a-lint platform/bad-version platform/no-version platform/corp-secreview" {
		t.Fatalf("order = %v", ids)
	}
	sec := got.Extensions[4]
	want := Extension{ID: "corp-secreview", Name: "Security review", Version: "2.3.0", Description: "Reviews", Author: "Platform", Category: "process", Effect: "read-write", Source: "platform", Installable: true, Commands: 2, Hooks: 1, License: "MIT", Repository: "https://git.corp.example/secreview", CatalogURL: "https://" + host + "/platform.json"}
	if sec != want {
		t.Fatalf("entry = %+v", sec)
	}
	if got.Extensions[0].Installable || !got.Extensions[1].Installable || got.Extensions[2].Installable || got.Extensions[3].Installable {
		t.Fatalf("installable = %+v", got.Extensions)
	}
	if got.Extensions[2].Version != "" {
		t.Fatalf("a bad version was kept: %+v", got.Extensions[2])
	}
}

// A catalogs file that cannot be fetched or checked lists no catalog and
// says why; a catalog that is too large or not a catalog fails alone.
func TestOrgCatalogsErrors(t *testing.T) {
	var base string
	srv := orgServer(t, map[string]http.HandlerFunc{
		"/bad.yml": body("catalogs:\n  - url: http://git.corp.example/c.json\n"),
		"/two.yml": func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte("catalogs:\n  - url: " + base + "/big.json\n  - name: text\n    url: " + base + "/text.json\n  - name: list\n    url: " + base + "/list.json\n"))
		},
		"/big.json": func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(`{"extensions":{"x":{"name":"` + strings.Repeat("x", maxCatalogBytes) + `"}}}`))
		},
		"/text.json": body("<html>sign in</html>"),
		"/list.json": body(`{"extensions":["a"]}`),
	})
	base = srv.URL
	rt := srv.Client().Transport
	var c ExtensionCache
	for source, note := range map[string]string{
		srv.URL + "/missing.yml":                   "Extension catalogs file: HTTP 404",
		srv.URL + "/bad.yml":                       "Extension catalogs file: catalogs: entry 1 url must use https",
		filepath.Join(t.TempDir(), "catalogs.yml"): "Extension catalogs file: no such file",
		"relative.yml":                             "Extension catalogs file: the source is not valid",
	} {
		if got := c.List(t.Context(), "", source, false, rt); got.Note != note || len(got.Catalogs) != 0 || len(got.Extensions) != 0 {
			t.Errorf("%s = %+v, want %q", source, got, note)
		}
	}
	got := c.List(t.Context(), "", srv.URL+"/two.yml", false, rt)
	host := strings.TrimPrefix(srv.URL, "https://")
	if len(got.Catalogs) != 3 || got.Catalogs[0].Error != "larger than 4 MiB" || got.Catalogs[1].Error != "not a valid catalog" || got.Catalogs[2].Error != "not a valid catalog" {
		t.Fatalf("catalogs = %+v", got.Catalogs)
	}
	if got.Catalogs[0].Name != host || got.Catalogs[0].InstallAllowed {
		t.Fatalf("unnamed catalog = %+v", got.Catalogs[0])
	}
}

// The org list is kept for CatalogTTL per catalogs source; a refresh or
// another source reads the catalogs again.
func TestOrgCatalogsCache(t *testing.T) {
	source, rt, hits := orgCatalogs(t)
	now := time.Now()
	c := ExtensionCache{now: func() time.Time { return now }}
	first := c.List(t.Context(), "", source, false, rt)
	if hits.Load() != 2 {
		t.Fatalf("first read %d catalogs", hits.Load())
	}
	now = now.Add(CatalogTTL - time.Second)
	if again := c.List(t.Context(), "", source, false, rt); hits.Load() != 2 || !reflect.DeepEqual(again, first) {
		t.Fatalf("cached read %d catalogs", hits.Load())
	}
	c.List(t.Context(), "", source, true, rt)
	if hits.Load() != 4 {
		t.Fatalf("refresh read %d catalogs", hits.Load())
	}
	now = now.Add(CatalogTTL + time.Second)
	c.List(t.Context(), "", source, false, rt)
	if hits.Load() != 6 {
		t.Fatalf("expired read %d catalogs", hits.Load())
	}
	c.List(t.Context(), "", source+"?v=2", false, rt)
	if hits.Load() != 8 {
		t.Fatalf("another source read %d catalogs", hits.Load())
	}
	if got := c.List(t.Context(), "", "", false, rt); len(got.Catalogs) != 0 || len(got.Extensions) != 0 {
		t.Fatalf("no source = %+v", got)
	}

	// A canceled read is not kept.
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	var fresh ExtensionCache
	if got := fresh.List(ctx, "", source, false, rt); got.Note != "Extension catalogs file: download canceled" {
		t.Fatalf("canceled = %+v", got)
	}
	if got := fresh.List(t.Context(), "", source, false, rt); got.Note != "" || len(got.Catalogs) != 3 {
		t.Fatalf("after a canceled read = %+v", got)
	}
}

// The installed extensions come from .specify/extensions.yml, with names
// and versions from each one's manifest.
func TestInstalledExtensions(t *testing.T) {
	dir := fixture(t, "")
	if ok, list := InstalledExtensions(dir); ok || len(list) != 0 {
		t.Fatalf("no Spec Kit = %v %v", ok, list)
	}
	write(t, dir, ".specify/memory/constitution.md", "x")
	if ok, list := InstalledExtensions(dir); !ok || list == nil || len(list) != 0 {
		t.Fatalf("no extensions.yml = %v %v", ok, list)
	}
	write(t, dir, ".specify/extensions.yml", "installed:\n  - git\n  - corp-secreview\n  - ../memory\n  - 5\n  - git\nsettings:\n  auto_execute_hooks: true\n")
	write(t, dir, ".specify/extensions/git/extension.yml", gitManifest)
	_, list := InstalledExtensions(dir)
	want := []InstalledExtension{{ID: "git", Name: "Git Branching Workflow", Version: "1.0.11"}, {ID: "corp-secreview", Name: "corp-secreview"}}
	if !reflect.DeepEqual(list, want) {
		t.Fatalf("installed = %+v", list)
	}
	write(t, dir, ".specify/extensions.yml", "installed: git\n")
	if _, list := InstalledExtensions(dir); len(list) != 0 {
		t.Fatalf("a non-list = %+v", list)
	}
	if ok, _ := InstalledExtensions(""); ok {
		t.Fatal("no folder is set up")
	}
}

// Install and remove run specify in the Project folder: a built-in with
// no catalog variable, even one the service has, an org entry with its
// own catalog and version, and remove keeping the config.
func TestExtensionCommands(t *testing.T) {
	fakeTool(t, "specify", `printf '%s\n' "$@" > args.txt
echo "catalog=${SPECKIT_CATALOG_URL-unset} dnt=${DO_NOT_TRACK-unset} uam=${UAM_SECRET-unset}" > env.txt
exit 0
`)
	t.Setenv("DO_NOT_TRACK", "")
	_ = os.Unsetenv("DO_NOT_TRACK")
	t.Setenv("SPECKIT_CATALOG_URL", "https://public.example/catalog.json")
	t.Setenv("UAM_SECRET", "x")
	project := t.TempDir()
	read := func(name string) string { return strings.TrimSpace(readFile(t, project, name)) }
	for _, tc := range []struct {
		name      string
		run       func() (SetupResult, error)
		args, env string
	}{
		{"builtin", func() (SetupResult, error) {
			return InstallExtension(t.Context(), project, Extension{ID: "git", Builtin: true, Source: SourceBuiltin, Version: "1.0.11"}, nil)
		}, "extension\nadd\ngit", "catalog=unset dnt=unset uam=unset"},
		{"org", func() (SetupResult, error) {
			return InstallExtension(t.Context(), project, Extension{ID: "corp-secreview", Source: "platform", Version: "2.3.0", CatalogURL: "https://git.corp.example/platform.json"}, nil)
		}, "extension\nadd\ncorp-secreview\n--version\n2.3.0", "catalog=https://git.corp.example/platform.json dnt=unset uam=unset"},
		{"remove", func() (SetupResult, error) { return RemoveExtension(t.Context(), project, "git", nil) },
			"extension\nremove\ngit\n--force\n--keep-config", "catalog=unset dnt=unset uam=unset"},
	} {
		res, err := tc.run()
		if err != nil || !res.OK {
			t.Fatalf("%s = %+v, %v", tc.name, res, err)
		}
		if got := read("args.txt"); got != tc.args {
			t.Errorf("%s args = %q", tc.name, got)
		}
		if got := read("env.txt"); got != tc.env {
			t.Errorf("%s env = %q", tc.name, got)
		}
	}
	for _, bad := range []Extension{{ID: "-x", Builtin: true}, {ID: "x", Source: "corp", Version: "1.0.0"}, {ID: "x", Source: "corp", CatalogURL: "https://git.corp.example/c.json"}} {
		if _, err := InstallExtension(t.Context(), project, bad, nil); err == nil {
			t.Errorf("install %+v ran", bad)
		}
	}
	if _, err := RemoveExtension(t.Context(), project, "../x", nil); err == nil {
		t.Error("remove ../x ran")
	}
	var gotCtx context.Context
	res, _ := RemoveExtension(t.Context(), project, "git", func(ctx context.Context, _ string, _, _ []string) (int, string, error) {
		gotCtx = ctx
		return 2, "no such extension", nil
	})
	if res.OK || res.ExitCode != 2 || res.StderrTail != "no such extension" {
		t.Fatalf("failed remove = %+v", res)
	}
	if _, ok := gotCtx.Deadline(); !ok {
		t.Fatal("no deadline")
	}
}

// A catalog address with a user name, password or control character is
// refused by the catalogs check, by a download before it sends anything,
// and by an install.
func TestCatalogURLCredentials(t *testing.T) {
	for yaml, want := range map[string]string{
		"catalogs:\n  - url: https://user:secret@git.corp.example/c.json\n": "catalogs: entry 1 url must not contain a user name or password",
		"catalogs:\n  - url: \"https://git.corp.example/a\\tb.json\"\n":     "catalogs: entry 1 url must not contain control characters",
		"catalogs:\n  - url: https:///c.json\n":                             "catalogs: entry 1 url has no host",
	} {
		if got := checkCatalogs([]byte(yaml)); got != want {
			t.Errorf("%q = %q, want %q", yaml, got, want)
		}
	}
	var requests atomic.Int32
	srv := orgServer(t, map[string]http.HandlerFunc{"/c.json": func(w http.ResponseWriter, _ *http.Request) { requests.Add(1) }})
	withUser := strings.Replace(srv.URL, "https://", "https://user:secret@", 1) + "/c.json"
	if _, msg := download(t.Context(), withUser, srv.Client().Transport, maxCatalogBytes); msg != "the address must not contain a user name or password" || requests.Load() != 0 {
		t.Fatalf("download = %q after %d requests", msg, requests.Load())
	}
	if _, err := InstallExtension(t.Context(), t.TempDir(), Extension{ID: "x", Source: "corp", Version: "1.0.0", CatalogURL: "https://user:secret@git.corp.example/c.json"}, nil); err == nil {
		t.Fatal("installed from a catalog address with a password")
	}
}

// Catalog names are unique, builtin is never a catalog's name, entries
// sort by catalog priority then file order, and a file with too many
// catalogs is refused.
func TestCatalogNamesAndOrder(t *testing.T) {
	var base string
	srv := orgServer(t, map[string]http.HandlerFunc{
		"/catalogs.yml": func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte("catalogs:\n" +
				"  - url: " + base + "/a.json\n" +
				"  - name: tools\n    url: " + base + "/b.json\n" +
				"  - name: corp\n    url: " + base + "/c.json\n" +
				"  - name: first\n    url: " + base + "/e.json\n    priority: 0\n"))
		},
		"/a.json": body(`{"extensions":{"zeta":{"name":"Zeta","version":"1.0.0"}}}`),
		"/b.json": body(`{"extensions":{"alpha":{"name":"Alpha","version":"1.0.0"}}}`),
		"/c.json": body(`{"extensions":{"same":{"name":"Same","version":"1.0.0"}}}`),
		"/e.json": body(`{"extensions":{"top":{"name":"Top","version":"1.0.0"}}}`),
	})
	base = srv.URL
	host := strings.TrimPrefix(srv.URL, "https://")
	var c ExtensionCache
	got := c.List(t.Context(), "", srv.URL+"/catalogs.yml", false, srv.Client().Transport)
	var names, ids []string
	for _, cat := range got.Catalogs {
		names = append(names, cat.Name)
	}
	for _, e := range got.Extensions {
		ids = append(ids, e.Source+"/"+e.ID)
	}
	if want := []string{host, "tools", "corp", "first"}; !reflect.DeepEqual(names, want) {
		t.Fatalf("names = %q", names)
	}
	if want := "first/top " + host + "/zeta tools/alpha corp/same"; strings.Join(ids, " ") != want {
		t.Fatalf("order = %q", ids)
	}

	// A name used twice, or builtin, is refused so the owner names them.
	const u = "https://git.corp.example/"
	for yaml, want := range map[string]string{
		"catalogs:\n  - name: corp\n    url: " + u + "a.json\n  - name: tools\n    url: " + u + "b.json\n  - name: corp\n    url: " + u + "c.json\n": `catalogs: entry 3 name "corp" is also the name of entry 1`,
		"catalogs:\n  - url: " + u + "a.json\n  - url: " + u + "b.json\n":                                                                            "catalogs: entry 2 has no name and the same host as entry 1 (git.corp.example); give each catalog a name",
		"catalogs:\n  - name: git.corp.example\n    url: " + u + "a.json\n  - url: " + u + "b.json\n":                                                "catalogs: entry 2 has no name and the same host as entry 1 (git.corp.example); give each catalog a name",
		"catalogs:\n  - name: builtin\n    url: " + u + "a.json\n":                                                                                   `catalogs: entry 1 cannot be named "builtin"`,
	} {
		if msg := checkCatalogs([]byte(yaml)); msg != want {
			t.Errorf("%q = %q, want %q", yaml, msg, want)
		}
	}

	many := "catalogs:\n" + strings.Repeat("  - url: https://git.corp.example/c.json\n", maxCatalogs+1)
	if msg := checkCatalogs([]byte(many)); msg != "catalogs: at most 16 entries" {
		t.Fatalf("too many = %q", msg)
	}
	if msg := checkCatalogs([]byte("catalogs:\n  - url: https://git.corp.example/c.json\n    priority: 18446744073709551615\n")); msg != "" {
		t.Fatalf("a huge priority = %q", msg)
	}
}

// At most maxCatalogDownloads catalogs download at once.
func TestCatalogDownloadsLimited(t *testing.T) {
	var inFlight, most atomic.Int32
	routes := map[string]http.HandlerFunc{}
	var base string
	var list strings.Builder
	list.WriteString("catalogs:\n")
	for i := range maxCatalogs {
		p := "/" + string(rune('a'+i)) + ".json"
		routes[p] = func(w http.ResponseWriter, _ *http.Request) {
			n := inFlight.Add(1)
			for m := most.Load(); n > m && !most.CompareAndSwap(m, n); m = most.Load() {
			}
			time.Sleep(30 * time.Millisecond)
			inFlight.Add(-1)
			_, _ = w.Write([]byte(`{"extensions":{}}`))
		}
	}
	routes["/catalogs.yml"] = func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(list.String())) }
	srv := orgServer(t, routes)
	base = srv.URL
	for i := range maxCatalogs {
		list.WriteString("  - name: c" + string(rune('a'+i)) + "\n    url: " + base + "/" + string(rune('a'+i)) + ".json\n")
	}
	var c ExtensionCache
	got := c.List(t.Context(), "", srv.URL+"/catalogs.yml", false, srv.Client().Transport)
	if len(got.Catalogs) != maxCatalogs || most.Load() > maxCatalogDownloads || most.Load() < 2 {
		t.Fatalf("%d catalogs, at most %d at once", len(got.Catalogs), most.Load())
	}
}

// An empty folder of built-ins lists none and is no error.
func TestBuiltinExtensionsEmptyFolder(t *testing.T) {
	specify, _ := fakeSpecify(t, "echo '"+t.TempDir()+"'\n")
	var c ExtensionCache
	if got := c.List(t.Context(), specify, "", false, nil); len(got.Extensions) != 0 || got.Note != "" {
		t.Fatalf("empty = %+v", got)
	}
}

// A slow read that started before a refresh does not replace the
// refresh's answer in the cache.
func TestOrgCatalogsSlowReadKeepsNothing(t *testing.T) {
	var reads atomic.Int32
	release := make(chan struct{})
	var base string
	srv := orgServer(t, map[string]http.HandlerFunc{
		"/catalogs.yml": func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte("catalogs:\n  - name: corp\n    url: " + base + "/c.json\n"))
		},
		"/c.json": func(w http.ResponseWriter, _ *http.Request) {
			version := "2.0.0"
			if reads.Add(1) == 1 {
				<-release
				version = "1.0.0"
			}
			_, _ = w.Write([]byte(`{"extensions":{"x":{"name":"X","version":"` + version + `"}}}`))
		},
	})
	base = srv.URL
	source, rt := srv.URL+"/catalogs.yml", srv.Client().Transport
	var c ExtensionCache
	done := make(chan struct{})
	go func() {
		defer close(done)
		c.List(t.Context(), "", source, false, rt)
	}()
	for reads.Load() == 0 {
		time.Sleep(time.Millisecond)
	}
	if got := c.List(t.Context(), "", source, true, rt); got.Extensions[0].Version != "2.0.0" {
		t.Fatalf("refresh = %+v", got.Extensions)
	}
	close(release)
	<-done
	if got := c.List(t.Context(), "", source, false, rt); got.Extensions[0].Version != "2.0.0" || reads.Load() != 2 {
		t.Fatalf("cached after the slow read = %+v (%d reads)", got.Extensions, reads.Load())
	}
}

// The same holds for the built-ins.
func TestBuiltinExtensionsSlowReadKeepsNothing(t *testing.T) {
	slow, fast := t.TempDir(), builtinsDir(t)
	marker := filepath.Join(t.TempDir(), "started")
	specify, bin := fakeSpecify(t, "if [ ! -e "+marker+" ]; then touch "+marker+"; sleep 1; echo '"+slow+"'; else echo '"+fast+"'; fi\n")
	var c ExtensionCache
	done := make(chan struct{})
	go func() {
		defer close(done)
		c.List(t.Context(), specify, "", false, nil)
	}()
	for {
		if _, err := os.Stat(marker); err == nil {
			break
		}
		time.Sleep(time.Millisecond)
	}
	if got := c.List(t.Context(), specify, "", true, nil); len(got.Extensions) != 2 {
		t.Fatalf("refresh = %+v", got)
	}
	<-done
	if got := c.List(t.Context(), specify, "", false, nil); len(got.Extensions) != 2 || runs(t, bin) != 2 {
		t.Fatalf("cached after the slow read = %+v (%d runs)", got, runs(t, bin))
	}
}
