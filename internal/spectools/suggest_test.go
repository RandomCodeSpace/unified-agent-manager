package spectools

import (
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func writeTree(t *testing.T, dir string, files ...string) {
	t.Helper()
	for _, name := range files {
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

func labels(facts []Fact) []string {
	var out []string
	for _, f := range facts {
		out = append(out, f.Kind+": "+f.Label)
	}
	return out
}

// A Project's facts come from file names only: CI files, issue templates,
// its main languages and API description files; generated, hidden and
// third-party folders are skipped, and a link out of the folder is not
// followed.
func TestProjectFacts(t *testing.T) {
	dir := t.TempDir()
	writeTree(t, dir, ".github/workflows/ci.yml", ".github/ISSUE_TEMPLATE/bug.md", ".gitlab-ci.yml",
		"main.go", "a.go", "b.go", "c.go", "web/app.ts", "web/x.tsx", "tool.py",
		"api/openapi.yaml", "node_modules/m/a.js", "node_modules/m/b.js", "node_modules/m/c.js", ".cache/z.rs", "vendor/v.rb")
	outside := t.TempDir()
	writeTree(t, outside, "a.java", "b.java", "c.java", "d.java", "e.java", "f.java", "g.java", "h.java")
	if err := os.Symlink(outside, filepath.Join(dir, "linked")); err != nil {
		t.Fatal(err)
	}
	got := labels(ProjectFacts(dir))
	want := []string{"CI files: .github/workflows", "CI files: .gitlab-ci.yml", "issue templates: .github/ISSUE_TEMPLATE",
		"languages: Go 57%", "languages: TypeScript 28%", "languages: Python 14%", "API files: api/openapi.yaml"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("facts = %q", got)
	}
	if ProjectFacts(filepath.Join(dir, "missing")) != nil || ProjectFacts("") != nil {
		t.Fatal("a missing folder has facts")
	}
}

// The scan stops at its bounds: files counted and depth.
func TestProjectFactsBounded(t *testing.T) {
	dir := t.TempDir()
	deep := strings.Repeat("d/", maxScanDepth+1)
	writeTree(t, dir, deep+"deep.rs")
	var many []string
	// Folders list at most maxEntries entries each.
	for i := range maxScanFiles + 10 {
		many = append(many, fmt.Sprintf("a%d/f%05d.go", i/900, i))
	}
	writeTree(t, dir, many...)
	writeTree(t, dir, "z/late.py")
	if got := labels(ProjectFacts(dir)); !reflect.DeepEqual(got, []string{"languages: Go 100%"}) {
		t.Fatalf("facts = %q", got)
	}
}

func TestRemoteFact(t *testing.T) {
	for _, c := range []struct {
		host   string
		gitlab bool
		label  string
		ok     bool
	}{
		{"github.com", false, "github.com remote", true},
		{"GitLab.com", false, "gitlab.com remote", true},
		{"git.corp.example", true, "GitLab remote", true},
		{"gitlab.corp.example", false, "GitLab remote", true},
		{"github.corp.example", false, "GitHub remote", true},
		{"bitbucket.org", false, "", false},
	} {
		f, ok := RemoteFact(c.host, c.gitlab)
		if ok != c.ok || f.Label != c.label || ok && f.Kind != FactRemote {
			t.Errorf("RemoteFact(%q) = %+v %v", c.host, f, ok)
		}
	}
}

// Thread facts count titles by the work they name, from two Threads up,
// and keep no title.
func TestThreadFacts(t *testing.T) {
	got := ThreadFacts([]string{"Fix login crash", "fix: flaky test", "Bug in export", "Add docs", "Refactor parser"})
	if !reflect.DeepEqual(labels(got), []string{"past threads: 3 of the last 5 threads fixed bugs"}) {
		t.Fatalf("facts = %q", labels(got))
	}
	if ThreadFacts(nil) != nil {
		t.Fatal("no Threads made facts")
	}
}

// Rules match facts' terms against whole words of an extension's id, name,
// category, description and command and hook names; installed and
// search-only extensions never match. More facts rank first.
func TestMatchExtensions(t *testing.T) {
	exts := []Extension{
		{ID: "gh-issues", Name: "GitHub Issues Sync", Description: "Opens a GitHub issue per feature.", Installable: true},
		{ID: "bug", Name: "Bug Triage Workflow", Description: "Assess and fix bug reports.", Installable: true},
		{ID: "corp-api", Name: "Corp API Standards", Description: "Checks plans against the design guide.", Category: "process", Installable: true},
		{ID: "hooks-only", Name: "Pipeline hooks", Installable: true, Provides: "speckit.ci.check after_tasks"},
		{ID: "git", Name: "Git Branching Workflow", Description: "Feature branches.", Installable: true},
		{ID: "search", Name: "Search only bug tracker", Installable: false},
		{ID: "installed-bug", Name: "Installed bug tool", Installable: true},
		{ID: "golden", Name: "Goldens", Description: "goldenfiles and gopher snapshots", Installable: true},
	}
	remote, _ := RemoteFact("github.com", false)
	facts := []Fact{remote, {FactIssues, ".github/ISSUE_TEMPLATE", []string{"issue", "issues", "bug", "bugs", "triage"}}, {FactCI, ".github/workflows", []string{"ci", "actions"}}, {FactAPI, "api/openapi.yaml", []string{"openapi", "api"}}, {FactLanguage, "Go 50%", []string{"go", "golang"}}}
	got := MatchExtensions(exts, facts, []string{"installed-bug"})
	var rows []string
	for _, m := range got {
		rows = append(rows, m.ID+"="+strings.Join(m.Facts, ",")+"|"+strings.Join(m.Kinds, ","))
	}
	want := []string{
		"gh-issues=github.com remote,.github/ISSUE_TEMPLATE|git host,issue templates",
		"bug=.github/ISSUE_TEMPLATE|issue templates",
		"corp-api=api/openapi.yaml|API files",
		"hooks-only=.github/workflows|CI files",
	}
	if !reflect.DeepEqual(rows, want) {
		t.Fatalf("matches = %q", rows)
	}
	if MatchExtensions(exts, nil, nil) != nil {
		t.Fatal("no facts matched")
	}
}

func TestRuleReason(t *testing.T) {
	for kinds, want := range map[string]string{
		"":                                  "",
		"git host":                          "Matches this Project's git host.",
		"git host|issue templates":          "Matches this Project's git host and issue templates.",
		"git host|CI files|issue templates": "Matches this Project's git host, CI files and issue templates.",
	} {
		var list []string
		if kinds != "" {
			list = strings.Split(kinds, "|")
		}
		if got := RuleReason(list); got != want {
			t.Errorf("RuleReason(%q) = %q", kinds, got)
		}
	}
}

// The hash changes with any entry's content and with entries coming or
// going, and not with the catalog address.
func TestCatalogHash(t *testing.T) {
	a := []Extension{{ID: "a", Name: "A", Version: "1.0.0", Installable: true}, {ID: "b", Name: "B"}}
	h := CatalogHash(a)
	same := []Extension{{ID: "a", Name: "A", Version: "1.0.0", Installable: true, CatalogURL: "https://x"}, {ID: "b", Name: "B"}}
	if CatalogHash(same) != h || len(h) != 32 {
		t.Fatalf("hash %q changed with the address", h)
	}
	for _, changed := range [][]Extension{
		{{ID: "a", Name: "A", Version: "1.0.1", Installable: true}, {ID: "b", Name: "B"}},
		{{ID: "a", Name: "A", Version: "1.0.0", Installable: true}, {ID: "b", Name: "B", Description: "new"}},
		{{ID: "a", Name: "A", Version: "1.0.0", Installable: true}},
		{{ID: "a", Name: "A", Version: "1.0.0", Installable: true}, {ID: "b", Name: "B", Provides: "speckit.b.run"}},
	} {
		if CatalogHash(changed) == h {
			t.Errorf("hash did not change for %+v", changed)
		}
	}
}

// Catalog entries give their command and hook names to match against.
func TestCatalogProvidesNames(t *testing.T) {
	got := listNames([]byte(`[{"name":"speckit.x.run"},"after_tasks",{"other":1},3]`))
	if !reflect.DeepEqual(got, []string{"speckit.x.run", "after_tasks"}) {
		t.Fatalf("names = %q", got)
	}
	if listNames([]byte(`2`)) != nil {
		t.Fatal("a count has names")
	}
	long := providesText([]string{strings.Repeat("é", maxProvidesBytes)})
	if len(long) > maxProvidesBytes || !strings.HasPrefix(long, "é") || strings.ContainsRune(long, '\uFFFD') {
		t.Fatalf("clipped text = %d bytes", len(long))
	}
}

// List says when the built-ins or the catalogs file could not be read.
func TestListFailureFlags(t *testing.T) {
	specify, _ := fakeSpecify(t, "exit 3\n")
	var c ExtensionCache
	if got := c.List(t.Context(), specify, "", false, nil); !got.BuiltinsFailed || got.CatalogsFailed {
		t.Fatalf("builtins failed: %+v", got)
	}
	source, rt, _ := orgCatalogs(t)
	if got := c.List(t.Context(), "", strings.Replace(source, "catalogs.yml", "missing.yml", 1), false, rt); got.BuiltinsFailed || !got.CatalogsFailed {
		t.Fatalf("catalogs failed: %+v", got)
	}
	if got := c.List(t.Context(), "", source, true, rt); got.BuiltinsFailed || got.CatalogsFailed {
		t.Fatalf("read well: %+v", got)
	}
}

// Source hashes group entries by source; the combined hash does not depend
// on map order and changes with any source's hash.
func TestSourceHashes(t *testing.T) {
	exts := []Extension{{ID: "a", Source: "builtin"}, {ID: "b", Source: "org:8443"}, {ID: "c", Source: "org:8443"}}
	got := SourceHashes(exts)
	if len(got) != 2 || got["org:8443"] != CatalogHash(exts[1:]) || got["builtin"] != CatalogHash(exts[:1]) {
		t.Fatalf("sources = %v", got)
	}
	h := CombinedHash(got)
	if CombinedHash(map[string]string{"org:8443": got["org:8443"], "builtin": got["builtin"]}) != h {
		t.Fatal("the combined hash depends on order")
	}
	got["builtin"] = "x"
	if CombinedHash(got) == h {
		t.Fatal("a changed source kept the combined hash")
	}
}
