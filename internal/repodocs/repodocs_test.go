package repodocs

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeTestFile(t *testing.T, root, rel, content string) {
	t.Helper()
	full := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(full), 0o750); err != nil {
		t.Fatalf("mkdir %s: %v", rel, err)
	}
	if err := os.WriteFile(full, []byte(content), 0o600); err != nil {
		t.Fatalf("write %s: %v", rel, err)
	}
}

func seedTestRepo(t *testing.T) string {
	t.Helper()
	root := t.TempDir()

	// Root DESIGN.md with nested YAML tokens + split_into children.
	writeTestFile(t, root, "DESIGN.md", `---
id: design/tokens
kind: design
title: UAM Web Design System
summary: Design tokens and index of UI design specs.
status: current
topics: [design, tokens, colors]
covers:
  - web/packages/ui/src/index.css
split_into:
  - docs/design/shell.md
version: 8
colors:
  canvas: "#f3f1ec"
  ink: "#1f1e1c"
---

## Overview

Design tokens live in the YAML header above. See [shell](docs/design/shell.md#sidebar).
`)

	writeTestFile(t, root, "docs/design/shell.md", `---
id: design/shell
kind: design
summary: Sidebar layout and thread header design.
status: current
topics: [sidebar, layout, header]
covers:
  - web/packages/ui/src/components/Sidebar.tsx
  - web/packages/ui/src/**
---

# Shell and navigation

## Sidebar

The sidebar lists active threads in creation order.

### Project filter

Filters rows by project.

## Thread header

Shows thread name and state.
`)

	writeTestFile(t, root, "docs/guide/worktrees.md", `---
id: guide/worktrees
kind: guide
summary: Working with git branches and worktrees.
status: current
topics: [git, worktrees, branches]
covers:
  - internal/web/worktrees.go
  - web/e2e/workspace-*.spec.ts
---

# Git and worktrees

## Branches and worktrees

Each thread can run in its own worktree.

`+"```md\n## Not a real heading inside fence\n[broken](does-not-exist.md)\n```\n")

	writeTestFile(t, root, "docs/reference/web-design-notes.md", `---
id: reference/web-design-notes
kind: reference
summary: Index of split web architecture notes.
status: current
topics: [architecture, web]
split_into:
  - docs/architecture/sandbox.md
---

# Web design notes

See [sandboxed diagrams](../architecture/sandbox.md#diagrams-in-a-sandboxed-frame).
`)

	writeTestFile(t, root, "docs/architecture/sandbox.md", `---
id: architecture/sandbox
kind: architecture
summary: Sandboxed iframe rendering for Mermaid diagrams.
status: current
topics: [diagrams, csp, mermaid]
covers:
  - internal/web/server.go
---

# Sandboxed frames

## Diagrams in a sandboxed frame

Mermaid renders in a sandboxed iframe with an opaque origin.
`)

	// Ignored files should not affect Load or Check.
	writeTestFile(t, root, "README.md", "# Project\n")
	writeTestFile(t, root, "AGENTS.md", "# Agents\n")
	writeTestFile(t, root, "internal/web/skills/uam/SKILL.md", "# Embedded skill\n")

	// Code files with comment citations (plus covered targets).
	writeTestFile(t, root, "web/packages/ui/src/index.css", "/* theme */\n")
	writeTestFile(t, root, "internal/web/worktrees.go", "package web\n")
	writeTestFile(t, root, "internal/web/server.go", `package web
// Mermaid renders in (docs/reference/web-design-notes.md, "Diagrams in a sandboxed frame").
func serve() {}
`)
	writeTestFile(t, root, "web/packages/ui/src/components/Sidebar.tsx", `// Creation order (DESIGN.md "Sidebar").
export const Sidebar = () => null;
`)
	writeTestFile(t, root, "web/e2e/workspace-worktrees.spec.ts", `// Threads in worktrees (docs/guide/worktrees.md, "Branches and worktrees").
const url = "http://example.com/not-a-comment"; // inline comment citing docs/guide/worktrees.md
`)

	if err := WriteIndex(root); err != nil {
		t.Fatalf("WriteIndex: %v", err)
	}
	return root
}

func TestFrontmatterParseAndFormat(t *testing.T) {
	raw := "---\nid: guide/demo\nkind: guide\ntitle: \"Demo: Title\"\nsummary: 'Single''s summary'\nstatus: current\ntopics: [alpha, \"beta-2\"]\ncovers:\n  - internal/web/*.go\n  - web/e2e/\nsplit_into:\n  - docs/design/a.md\n# comment\ncolors:\n  ink: \"#000\"\n---\n\n# Body\n"
	fm, has, body, start, err := ParseFrontmatter(raw)
	if err != nil {
		t.Fatalf("ParseFrontmatter: %v", err)
	}
	if !has {
		t.Fatal("expected hasFM=true")
	}
	if fm.ID != "guide/demo" || fm.Kind != KindGuide || fm.Title != "Demo: Title" {
		t.Fatalf("unexpected basic fields: %+v", fm)
	}
	if fm.Summary != "Single's summary" || fm.Status != StatusCurrent {
		t.Fatalf("unexpected summary/status: %+v", fm)
	}
	if len(fm.Topics) != 2 || fm.Topics[0] != "alpha" || fm.Topics[1] != "beta-2" {
		t.Fatalf("unexpected topics: %+v", fm.Topics)
	}
	if len(fm.Covers) != 2 || len(fm.SplitInto) != 1 {
		t.Fatalf("unexpected covers/split_into: %+v", fm)
	}
	if start != 17 || !strings.Contains(body, "# Body") {
		t.Fatalf("unexpected bodyStart=%d body=%q", start, body)
	}

	// Round-trip formatted frontmatter.
	formatted := FormatFrontmatter(fm)
	fm2, has2, _, _, err := ParseFrontmatter(formatted + "\n# Body\n")
	if err != nil || !has2 {
		t.Fatalf("round-trip failed: err=%v has=%v", err, has2)
	}
	if fm2.ID != fm.ID || fm2.Title != fm.Title || fm2.Summary != fm.Summary {
		t.Fatalf("round-trip mismatch: got %+v want %+v", fm2, fm)
	}

	// Unterminated frontmatter errors.
	if _, _, _, _, err := ParseFrontmatter("---\nid: broken\n"); err == nil {
		t.Fatal("expected error for unterminated frontmatter")
	}

	// Missing frontmatter returns hasFM=false.
	_, has, _, start, err = ParseFrontmatter("# Plain\n")
	if err != nil || has || start != 1 {
		t.Fatalf("unexpected plain parse: has=%v start=%d err=%v", has, start, err)
	}
}

func TestMatchGlobAndSlugify(t *testing.T) {
	cases := []struct {
		pat, tgt string
		want     bool
	}{
		{"internal/web/server.go", "internal/web/server.go", true},
		{"internal/web/", "internal/web/a/b.go", true},
		{"web/e2e/act-*.spec.ts", "web/e2e/act-queue.spec.ts", true},
		{"web/e2e/act-*.spec.ts", "web/e2e/nav-home.spec.ts", false},
		{"web/packages/ui/src/**/*.tsx", "web/packages/ui/src/components/Task.tsx", true},
		{"web/packages/ui/src/**", "web/packages/ui/src/index.css", true},
		{"", "foo.go", false},
	}
	for _, tc := range cases {
		if got := MatchGlob(tc.pat, tc.tgt); got != tc.want {
			t.Errorf("MatchGlob(%q, %q) = %v, want %v", tc.pat, tc.tgt, got, tc.want)
		}
	}
	if got := Slugify("Diagrams in a sandboxed frame"); got != "diagrams-in-a-sandboxed-frame" {
		t.Fatalf("Slugify = %q", got)
	}
	if got := Slugify("Ask aside (`/btw`)"); got != "ask-aside-btw" {
		t.Fatalf("Slugify punctuation = %q", got)
	}
}

func TestQueryForFileGetAndCheck(t *testing.T) {
	root := seedTestRepo(t)
	repo, err := Load(root)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if len(repo.Docs) != 5 {
		t.Fatalf("expected 5 docs, got %d", len(repo.Docs))
	}

	// Check should pass cleanly on seeded repo.
	if errs := repo.Check(); len(errs) != 0 {
		t.Fatalf("expected clean check, got: %v", errs)
	}

	// Query by section topic & words (including FTS operators and punctuation).
	hits, err := repo.Query(QueryOptions{Query: "sandboxed iframe AND mermaid"})
	if err != nil {
		t.Fatalf("Query: %v", err)
	}
	if len(hits) == 0 || hits[0].DocID != "architecture/sandbox" {
		t.Fatalf("expected architecture/sandbox top hit, got %+v", hits)
	}

	// Query filtered by kind and topic.
	hits, err = repo.Query(QueryOptions{Query: "sidebar", Kind: "design", Topic: "sidebar", Status: "current"})
	if err != nil {
		t.Fatalf("filtered Query: %v", err)
	}
	if len(hits) == 0 || hits[0].Section != "Sidebar" {
		t.Fatalf("expected Sidebar hit, got %+v", hits)
	}

	// ForFile combines cited sections (resolving split_into) and covers globs.
	matches, err := repo.ForFile("internal/web/server.go")
	if err != nil {
		t.Fatalf("ForFile server.go: %v", err)
	}
	if len(matches) == 0 || matches[0].Section != "Diagrams in a sandboxed frame" || matches[0].Path != "docs/architecture/sandbox.md" {
		t.Fatalf("expected split_into resolved citation, got %+v", matches)
	}

	matches, err = repo.ForFile("web/packages/ui/src/components/Sidebar.tsx")
	if err != nil {
		t.Fatalf("ForFile Sidebar.tsx: %v", err)
	}
	if len(matches) == 0 || matches[0].Section != "Sidebar" || matches[0].Path != "docs/design/shell.md" {
		t.Fatalf("expected DESIGN.md Sidebar split resolution, got %+v", matches)
	}

	// Get resolves both doc IDs and split_into sections.
	secText, err := repo.Get("DESIGN.md", "Sidebar", false)
	if err != nil {
		t.Fatalf("Get DESIGN.md Sidebar: %v", err)
	}
	if !strings.Contains(secText, "docs/design/shell.md:") || !strings.Contains(secText, "creation order") {
		t.Fatalf("unexpected Get output: %s", secText)
	}
	rawSec, err := repo.Get("guide/worktrees#branches-and-worktrees", "", true)
	if err != nil || !strings.Contains(rawSec, "## Branches and worktrees") {
		t.Fatalf("unexpected raw Get: err=%v out=%q", err, rawSec)
	}
}

func TestNewDocAndCheckErrors(t *testing.T) {
	root := seedTestRepo(t)

	// Scaffold a new ADR doc.
	created, err := NewDoc(root, NewDocOptions{
		Kind:    "adr",
		Slug:    "0008-structured-docs",
		Title:   "ADR 0008: Structured docs",
		Summary: "Adopt structured Markdown docs for coding agents.",
		Topics:  []string{"docs,adr"},
		Covers:  []string{"internal/repodocs/"},
	})
	if err != nil {
		t.Fatalf("NewDoc: %v", err)
	}
	if created != "docs/adr/0008-structured-docs.md" {
		t.Fatalf("unexpected created path: %s", created)
	}
	// Duplicate should fail.
	if _, err := NewDoc(root, NewDocOptions{
		Kind: "adr", Slug: "0008-structured-docs", Title: "Dup", Summary: "Dup",
	}); err == nil {
		t.Fatal("expected duplicate NewDoc error")
	}

	// Introduce several violations and confirm Check catches all of them.
	writeTestFile(t, root, "STRAY.md", "# Stray\n")
	writeTestFile(t, root, "internal/tool/testdata/fixture/spec.md", "# A test fixture\n")
	writeTestFile(t, root, "docs/guide/bad.md", "# Missing frontmatter\n")
	writeTestFile(t, root, "docs/guide/broken-link.md", `---
id: guide/broken-link
kind: guide
summary: Has broken link, dead covers path, and duplicate split target.
status: current
topics: [broken]
covers:
  - internal/web/does_not_exist.go
  - internal/web/*.nomatch
split_into:
  - docs/design/missing.md
---

# Broken

See [missing](no-such-file.md) and [bad anchor](worktrees.md#no-such-anchor).
`)
	writeTestFile(t, root, "internal/web/bad_cite.go", `package web
// See (docs/guide/worktrees.md, "Missing section") and docs/guide/nonexistent.md.
`)

	writeTestFile(t, root, "web/packages/ui/tests/example.test.tsx", `// See DESIGN.md "Missing design" and DESIGN.md#stale-anchor.
// An informal reference (DESIGN.md Button) is a search hint.
// See docs/design/deleted.md and CONTEXT.md.
`)
	repo, err := Load(root)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	errs := repo.Check()
	joined := strings.Join(errs, "\n")
	if strings.Contains(joined, "testdata") {
		t.Fatalf("a test fixture checked as a doc:\n%s", joined)
	}
	if strings.Contains(joined, `cited section "Button"`) {
		t.Fatal("unquoted design topic treated as an exact heading")
	}
	for _, want := range []string{
		`cited section "Missing design" not found in DESIGN.md`,
		`cited section "stale-anchor" not found in DESIGN.md`,
		`cited doc "docs/design/deleted.md" does not exist`,
		`cited doc "CONTEXT.md" does not exist`,
		"STRAY.md: stray Markdown file",
		"docs/guide/bad.md: missing YAML frontmatter",
		"covers pattern \"internal/web/does_not_exist.go\" matches no file",
		"covers pattern \"internal/web/*.nomatch\" matches no file",
		"split_into target \"docs/design/missing.md\" does not exist",
		"broken link \"no-such-file.md\"",
		"broken anchor #no-such-anchor",
		"cited section \"Missing section\" not found",
		"cited doc \"docs/guide/nonexistent.md\" does not exist",
		"docs/INDEX.md: out of date",
	} {
		if !strings.Contains(joined, want) {
			t.Errorf("expected check error containing %q, got:\n%s", want, joined)
		}
	}
}

// A link to a source file can name what is declared there: the check fails when
// the file or the name is gone.
func TestCheckFindsNamesInLinkedSource(t *testing.T) {
	root := seedTestRepo(t)
	writeTestFile(t, root, "internal/web/map.go", `package web

type Line struct{ head string }

func (l *Line) drain() {
	gone()
}

func gonePart() {}

const (
	first = iota
	second
)

var (
	left, right int
)

type (
	Point struct {
		x int
	}
)
`)
	writeTestFile(t, root, "web/packages/ui/src/map.tsx", "export default function Row() {}\nexport const rows = [];\nlet open = 0;\nexport enum State { On }\nexport const enum Size { Big }\nexport declare const held: number;\n")
	writeTestFile(t, root, "docs/guide/map.md", `---
id: guide/map
kind: guide
summary: Names code.
status: current
topics: [map]
---

# Map

[drain](../../internal/web/map.go#drain), [Line](../../internal/web/map.go#Line),
[Row](../../web/packages/ui/src/map.tsx#Row), [rows](../../web/packages/ui/src/map.tsx#rows),
[file](../../internal/web/map.go), [first](../../internal/web/map.go#first),
[second](../../internal/web/map.go#second), [left](../../internal/web/map.go#left),
[Point](../../internal/web/map.go#Point), [open](../../web/packages/ui/src/map.tsx#open),
[State](../../web/packages/ui/src/map.tsx#State), [Size](../../web/packages/ui/src/map.tsx#Size),
[held](../../web/packages/ui/src/map.tsx#held).

[a call is no declaration](../../internal/web/map.go#gone),
[no component](../../web/packages/ui/src/map.tsx#Cell), [no file](../../internal/web/lost.go#drain).
`)
	repo, err := Load(root)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	var got []string
	for _, e := range repo.Check() {
		if strings.HasPrefix(e, "docs/guide/map.md") {
			got = append(got, e)
		}
	}
	want := []string{
		`docs/guide/map.md:19: internal/web/map.go declares no "gone"`,
		`docs/guide/map.md:20: broken link "../../internal/web/lost.go" (resolved to internal/web/lost.go)`,
		`docs/guide/map.md:20: web/packages/ui/src/map.tsx declares no "Cell"`,
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("check errors:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestCLIRunSubcommands(t *testing.T) {
	root := seedTestRepo(t)

	run := func(args ...string) (int, string, string) {
		var out, errBuf bytes.Buffer
		code := Run(args, &out, &errBuf)
		return code, out.String(), errBuf.String()
	}

	if code, out, _ := run("--help"); code != 0 || !strings.Contains(out, "query") {
		t.Fatalf("help failed: code=%d out=%q", code, out)
	}
	if code, out, errOut := run("check", "--root", root); code != 0 || !strings.Contains(out, "OK:") {
		t.Fatalf("check failed: code=%d out=%q err=%q", code, out, errOut)
	}
	if code, out, errOut := run("query", "--root", root, "--json", "worktree"); code != 0 {
		t.Fatalf("query json failed: code=%d err=%q", code, errOut)
	} else {
		var hits []SearchHit
		if err := json.Unmarshal([]byte(out), &hits); err != nil || len(hits) == 0 {
			t.Fatalf("invalid query json: err=%v out=%q", err, out)
		}
	}
	if code, out, errOut := run("query", "--root", root, "sidebar"); code != 0 || !strings.Contains(out, "design/shell") {
		t.Fatalf("query text failed: code=%d out=%q err=%q", code, out, errOut)
	}
	if code, out, errOut := run("for-file", "--root", root, "internal/web/server.go"); code != 0 || !strings.Contains(out, "architecture/sandbox") {
		t.Fatalf("for-file failed: code=%d out=%q err=%q", code, out, errOut)
	}
	if code, out, errOut := run("get", "--root", root, "guide/worktrees"); code != 0 || !strings.Contains(out, "Branches and worktrees") {
		t.Fatalf("get failed: code=%d out=%q err=%q", code, out, errOut)
	}
	if code, out, errOut := run("get", "DESIGN.md", "--section", "Sidebar", "--root", root); code != 0 || !strings.Contains(out, "creation order") {
		t.Fatalf("get with trailing flags failed: code=%d out=%q err=%q", code, out, errOut)
	}
	if code, out, errOut := run("list", "--root", root, "--kind", "design"); code != 0 || !strings.Contains(out, "design/shell") {
		t.Fatalf("list failed: code=%d out=%q err=%q", code, out, errOut)
	}
	if code, out, errOut := run("index", "--root", root); code != 0 || !strings.Contains(out, "# Documentation Index") {
		t.Fatalf("index failed: code=%d out=%q err=%q", code, out, errOut)
	}
	if code, out, errOut := run("new", "--root", root, "--kind", "research", "--slug", "2026-test", "--title", "Test RFC", "--summary", "Test summary"); code != 0 || !strings.Contains(out, "Created docs/research/2026-test.md") {
		t.Fatalf("new failed: code=%d out=%q err=%q", code, out, errOut)
	}
	if code, _, _ := run("unknown-cmd"); code == 0 {
		t.Fatal("expected non-zero exit for unknown subcommand")
	}
	if code, _, _ := run("query", "--root", root); code == 0 {
		t.Fatal("expected error for empty query args")
	}
	if code, out, _ := run("query", "--root", root, "zzznomatchterm"); code != 0 || !strings.Contains(out, "No matching") {
		t.Fatalf("no-match query unexpected: code=%d out=%q", code, out)
	}
	if code, out, _ := run("for-file", "--root", root, "--json", "web/e2e/workspace-worktrees.spec.ts"); code != 0 || !strings.Contains(out, "guide/worktrees") {
		t.Fatalf("for-file json failed: code=%d out=%q", code, out)
	}
	if code, out, _ := run("for-file", "--root", root, "unmatched/path.go"); code != 0 || !strings.Contains(out, "No docs match") {
		t.Fatalf("for-file empty failed: code=%d out=%q", code, out)
	}
	if code, _, _ := run("get", "--root", root, "nonexistent/id"); code == 0 {
		t.Fatal("expected error for missing get doc")
	}
	if code, _, _ := run("get", "--root", root, "guide/worktrees#no-such-section"); code == 0 {
		t.Fatal("expected error for missing get section")
	}
	if code, out, _ := run("list", "--root", root, "--json", "--topic", "git", "--status", "current"); code != 0 || !strings.Contains(out, "guide/worktrees") {
		t.Fatalf("list json failed: code=%d out=%q", code, out)
	}
	if code, out, _ := run("index", "--root", root, "--write"); code != 0 || !strings.Contains(out, "Updated docs/INDEX.md") {
		t.Fatalf("index --write failed: code=%d out=%q", code, out)
	}
	if code, _, _ := run("new", "--root", root, "--kind", "bogus", "--slug", "x", "--title", "X", "--summary", "X"); code == 0 {
		t.Fatal("expected error for invalid kind")
	}
	if code, _, _ := run("new", "--root", root, "--kind", "guide", "--slug", "Bad_Slug", "--title", "X", "--summary", "X"); code == 0 {
		t.Fatal("expected error for invalid slug")
	}
	if code, _, _ := run("new", "--root", root, "--kind", "guide", "--slug", "ok-slug", "--title", "", "--summary", "X"); code == 0 {
		t.Fatal("expected error for empty title")
	}
	if code, _, _ := run("new", "--root", root, "--kind", "guide", "--slug", "ok-slug", "--title", "T", "--summary", ""); code == 0 {
		t.Fatal("expected error for empty summary")
	}
	if code, _, _ := run("new", "--root", root, "--kind", "guide", "--slug", "ok-slug", "--title", "T", "--summary", "S", "--status", "invalid"); code == 0 {
		t.Fatal("expected error for invalid status")
	}
}

func TestWikiLinksAndGraph(t *testing.T) {
	root := seedTestRepo(t)
	writeTestFile(t, root, "docs/guide/linked.md", `---
id: guide/linked
kind: guide
summary: Uses wikilinks to other docs.
status: current
topics: [links, worktrees]
---

# Linked guide

See [[guide/worktrees]], [[DESIGN.md#Sidebar|Sidebar design]], [[#Local section]], and [[sandbox#Diagrams in a sandboxed frame]].
Inline code `+"`[[not/a/link]]`"+` is ignored.

`+"```\n[[also/ignored]]\n```\n"+`
## Local section

Details here.
`)
	if err := WriteIndex(root); err != nil {
		t.Fatalf("WriteIndex: %v", err)
	}
	repo, err := Load(root)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if errs := repo.Check(); len(errs) != 0 {
		t.Fatalf("expected clean wikilink check, got: %v", errs)
	}

	// Outgoing and backlinks graph.
	_, out, in, err := repo.DocLinks("guide/linked")
	if err != nil {
		t.Fatalf("DocLinks linked: %v", err)
	}
	if len(out) != 3 || len(in) != 0 {
		t.Fatalf("expected 3 outgoing & 0 incoming for guide/linked, got out=%d in=%d (%+v)", len(out), len(in), out)
	}
	_, _, shellBacklinks, err := repo.DocLinks("design/shell")
	if err != nil {
		t.Fatalf("DocLinks design/shell: %v", err)
	}
	if len(shellBacklinks) < 2 {
		t.Fatalf("expected >=2 backlinks to design/shell (from DESIGN.md markdown link & guide/linked wikilink), got %+v", shellBacklinks)
	}

	// CLI `links` text & json.
	var buf, errBuf bytes.Buffer
	if code := Run([]string{"links", "design/shell", "--root", root}, &buf, &errBuf); code != 0 || !strings.Contains(buf.String(), "guide/linked") {
		t.Fatalf("links text failed: code=%d out=%q err=%q", code, buf.String(), errBuf.String())
	}
	buf.Reset()
	if code := Run([]string{"links", "guide/linked", "--json", "--root", root}, &buf, &errBuf); code != 0 || !strings.Contains(buf.String(), `"outgoing"`) {
		t.Fatalf("links json failed: code=%d out=%q err=%q", code, buf.String(), errBuf.String())
	}

	// Broken wikilink target and broken section should be caught by Check.
	writeTestFile(t, root, "docs/guide/bad-wiki.md", `---
id: guide/bad-wiki
kind: guide
summary: Broken wikilinks.
status: current
topics: [broken]
---

# Bad wiki

See [[does/not-exist]] and [[guide/worktrees#No Such Heading]].
`)
	repo, err = Load(root)
	if err != nil {
		t.Fatalf("Load bad wiki: %v", err)
	}
	joined := strings.Join(repo.Check(), "\n")
	if !strings.Contains(joined, "unresolved wikilink target") || !strings.Contains(joined, "broken wikilink section #No Such Heading") {
		t.Fatalf("expected broken wikilink errors, got:\n%s", joined)
	}
}

// Editing a doc's body must not change the generated index, so two pull
// requests that edit the same doc do not conflict on docs/INDEX.md.
func TestIndexIgnoresBodyEdits(t *testing.T) {
	root := seedTestRepo(t)
	before, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "docs/guide/worktrees.md")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, append(raw, []byte("\nOne more paragraph.\n\nAnd another.\n")...), 0o644); err != nil {
		t.Fatal(err)
	}
	after, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	if before.GenerateIndex() != after.GenerateIndex() {
		t.Fatal("a body edit changed the index")
	}
}

func TestQueryLimitsAndEmptyQuery(t *testing.T) {
	root := seedTestRepo(t)
	writeTestFile(t, root, "docs/guide/plain.md", "---\nid: guide/plain\nkind: guide\nsummary: A page without sections.\nstatus: current\ntopics: [plain]\n---\n\nOnly zebras here.\n")
	repo, err := Load(root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := repo.Query(QueryOptions{Query: " /!? "}); err == nil || !strings.Contains(err.Error(), "at least one searchable word") {
		t.Fatalf("a query without a word: %v", err)
	}
	hits, err := repo.Query(QueryOptions{Query: "zebras"})
	if err != nil || len(hits) != 1 || hits[0].DocID != "guide/plain" || hits[0].Section != "" {
		t.Fatalf("a page without sections: %+v, %v", hits, err)
	}
	if hits, err = repo.Query(QueryOptions{Query: "worktrees", Limit: 1}); err != nil || len(hits) != 1 {
		t.Fatalf("limit 1: %+v, %v", hits, err)
	}
}

// A failure of the search index names its step, and the doc if there is one.
func TestIndexErrorsNameTheirStep(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(createEntries); err != nil {
		t.Fatal(err)
	}
	stmt, err := db.Prepare(insertEntry)
	if err != nil {
		t.Fatal(err)
	}
	if err := stmt.Close(); err != nil {
		t.Fatal(err)
	}
	section := []Section{{Heading: "One", StartLine: 1, EndLine: 1}}
	for want, doc := range map[string]*Doc{
		"index doc a.md: ":         {Path: "a.md"},
		"index intro a.md: ":       {Path: "a.md", Sections: section, Frontmatter: Frontmatter{Summary: "s"}},
		"index section a.md#One: ": {Path: "a.md", Sections: section},
	} {
		if err := indexDoc(stmt, doc); err == nil || !strings.HasPrefix(err.Error(), want) {
			t.Errorf("indexDoc = %v, want %q", err, want)
		}
	}
	index := &Repo{Docs: []*Doc{{Path: "a.md"}}}
	for want, table := range map[string]string{
		"prepare insert: ": "CREATE TABLE entries (doc_id)",
		"index doc a.md: ": "CREATE TABLE entries (doc_id, path CHECK (path = ''), kind, status, title, topics, covers, section, summary, body, start_line, end_line)",
	} {
		if _, err := db.Exec("DROP TABLE entries;" + table); err != nil {
			t.Fatal(err)
		}
		if err := index.indexDocs(db); err == nil || !strings.HasPrefix(err.Error(), want) {
			t.Errorf("indexDocs = %v, want %q", err, want)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	if err := (&Repo{}).indexDocs(db); err == nil || !strings.HasPrefix(err.Error(), "begin tx: ") {
		t.Errorf("indexDocs = %v", err)
	}
	if _, err := searchEntries(db, "a*", QueryOptions{}); err == nil || !strings.HasPrefix(err.Error(), "run fts5 query: ") {
		t.Errorf("searchEntries = %v", err)
	}
}
