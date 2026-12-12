package repodocs

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestNormalizeBaseURL(t *testing.T) {
	cases := map[string]string{
		"":                        "/",
		"/":                       "/",
		"unified-agent-manager":   "/unified-agent-manager/",
		"/unified-agent-manager":  "/unified-agent-manager/",
		"/unified-agent-manager/": "/unified-agent-manager/",
		"  /sub/path  ":           "/sub/path/",
	}
	for in, want := range cases {
		if got := normalizeBaseURL(in); got != want {
			t.Errorf("normalizeBaseURL(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestBuildSiteAndWikiLinkRewriting(t *testing.T) {
	root := t.TempDir()
	mustWrite := func(rel, content string) {
		t.Helper()
		full := filepath.Join(root, rel)
		if err := os.MkdirAll(filepath.Dir(full), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	mustWrite("DESIGN.md", `---
id: design/index
kind: design
summary: Canonical design tokens and map.
status: current
topics: [design, tokens]
covers: [DESIGN.md]
split_into:
  - docs/design/shell.md
---

# Design System

See [[design/shell#Sidebar|Sidebar spec]] and [shell](docs/design/shell.md#sidebar).
`)

	mustWrite("docs/design/shell.md", `---
id: design/shell
kind: design
summary: Full-viewport shell and sidebar layout.
status: current
topics: [shell, sidebar]
covers: [docs/design/shell.md]
---

# Shell and Navigation

See [[DESIGN.md#Sidebar]] or local [[#Duplicate Heading]] and [[guide/alpha|Alpha Guide]].

Inline code `+"`[[not-a-link]]`"+` must stay untouched.

`+"```markdown\n[[also-not-a-link]]\n```"+`

## Sidebar

Sidebar details with `+"`code`"+` in heading.

## Duplicate Heading

First copy.

## Duplicate Heading

Second copy.
`)

	mustWrite("docs/guide/alpha.md", `---
id: guide/alpha
kind: guide
summary: Alpha guide covering core workflows.
status: current
topics: [workflows]
covers: [docs/guide/alpha.md]
---

# Alpha Guide

Links back to [[design/shell]] and external [example](https://example.com) and unresolved [[missing-doc]].

## Overview

Hello world with **bold** text.
`)

	repo, err := Load(root)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}

	outDir := filepath.Join(root, "_site")
	if err := repo.BuildSite(SiteOptions{
		OutDir:  outDir,
		BaseURL: "/uam/",
	}); err != nil {
		t.Fatalf("BuildSite: %v", err)
	}

	readOut := func(rel string) string {
		t.Helper()
		b, err := os.ReadFile(filepath.Join(outDir, rel))
		if err != nil {
			t.Fatalf("read output %s: %v", rel, err)
		}
		return string(b)
	}

	// Verify static assets and .nojekyll.
	_ = readOut(".nojekyll")
	css := readOut("assets/style.css")
	if len(css) >= len(siteStyleCSS) {
		t.Fatal("expected the generated stylesheet to be minified")
	}
	if !regexp.MustCompile(`:root\s*\{[^}]*--canvas:\s*#f3f1ec`).MatchString(css) ||
		!regexp.MustCompile(`:root\[data-theme=['"]?dark['"]?\]\s*\{[^}]*--canvas:\s*#000(000)?;`).MatchString(css) {
		t.Fatalf("style.css missing Paper/Dark tokens")
	}
	if js := readOut("assets/app.js"); !strings.Contains(js, "initPortal") {
		t.Fatalf("app.js missing portal runtime")
	}

	// Verify graph.json structure and edges.
	var graph GraphPayload
	if err := json.Unmarshal([]byte(readOut("data/graph.json")), &graph); err != nil {
		t.Fatalf("parse graph.json: %v", err)
	}
	if len(graph.Nodes) != 3 {
		t.Fatalf("expected 3 graph nodes, got %d", len(graph.Nodes))
	}
	if len(graph.Edges) < 3 {
		t.Fatalf("expected at least 3 graph edges, got %d: %+v", len(graph.Edges), graph.Edges)
	}

	// Verify search.json includes doc and section entries.
	var search []SearchEntry
	if err := json.Unmarshal([]byte(readOut("data/search.json")), &search); err != nil {
		t.Fatalf("parse search.json: %v", err)
	}
	if len(search) < 6 {
		t.Fatalf("expected doc + section search entries, got %d", len(search))
	}

	// Verify landing portal index.html uses baseURL and full-viewport portal mode.
	indexHTML := readOut("index.html")
	for _, want := range []string{
		`data-base="/uam/"`,
		`data-page="portal"`,
		`href="/uam/assets/style.css"`,
		`src="/uam/assets/app.js"`,
		`id="stage-svg"`,
		`data-theme-set="light"`,
		`data-theme-set="dark"`,
		`data-theme-set="system"`,
	} {
		if !strings.Contains(indexHTML, want) {
			t.Errorf("index.html missing %q", want)
		}
	}

	// Verify doc page HTML: wikilinks rewritten, split_into resolved, code spans preserved,
	// headings get deterministic IDs, and Backlinks rendered.
	shellHTML := readOut("docs/design/shell/index.html")
	for _, want := range []string{
		`data-page="doc"`,
		`data-doc-id="design/shell"`,
		`href="/uam/docs/design/shell/#sidebar"`,
		`href="#duplicate-heading"`,
		`href="/uam/docs/guide/alpha/"`,
		`class="wikilink"`,
		`<code>[[not-a-link]]</code>`,
		`[[also-not-a-link]]`,
		`id="sidebar"`,
		`id="duplicate-heading"`,
		`id="duplicate-heading-2"`,
		`Backlinks (2)`,
		`Alpha Guide`,
		`id="local-graph-svg"`,
	} {
		if !strings.Contains(shellHTML, want) {
			t.Errorf("shell page missing %q", want)
		}
	}

	// Verify relative markdown link in DESIGN.md was also rewritten to site URL.
	designHTML := readOut("docs/design/index/index.html")
	if !strings.Contains(designHTML, `href="/uam/docs/design/shell/#sidebar"`) {
		t.Errorf("DESIGN.md relative link was not rewritten in HTML")
	}

	// Verify unresolved wikilink stays verbatim and external links stay intact.
	alphaHTML := readOut("docs/guide/alpha/index.html")
	if !strings.Contains(alphaHTML, `[[missing-doc]]`) {
		t.Errorf("unresolved wikilink should stay verbatim")
	}
	if !strings.Contains(alphaHTML, `href="https://example.com"`) {
		t.Errorf("external link should be preserved")
	}
}

func TestCLISiteCommand(t *testing.T) {
	root := t.TempDir()
	docDir := filepath.Join(root, "docs", "guide")
	if err := os.MkdirAll(docDir, 0o750); err != nil {
		t.Fatal(err)
	}
	content := `---
id: guide/start
kind: guide
summary: Quick start guide.
status: current
topics: [start]
---

# Quick Start

## Intro

Welcome.
`
	if err := os.WriteFile(filepath.Join(docDir, "start.md"), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}

	outDir := filepath.Join(root, "public")
	var stdout, stderr bytes.Buffer
	code := Run([]string{"site", "--root", root, "--out", outDir, "--base", "/docs-portal"}, &stdout, &stderr)
	if code != 0 {
		t.Fatalf("site command failed (code %d): %s", code, stderr.String())
	}
	if !strings.Contains(stdout.String(), "Built documentation site for 1 docs") {
		t.Errorf("unexpected stdout: %s", stdout.String())
	}
	if _, err := os.Stat(filepath.Join(outDir, "docs", "guide", "start", "index.html")); err != nil {
		t.Errorf("expected generated doc page: %v", err)
	}
}
