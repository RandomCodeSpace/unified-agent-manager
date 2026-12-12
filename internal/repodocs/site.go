package repodocs

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"html/template"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/evanw/esbuild/pkg/api"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

//go:embed siteassets/style.css
var siteStyleCSS string

//go:embed siteassets/app.ts
var siteAppTS string

// SiteOptions configures static documentation site generation.
type SiteOptions struct {
	OutDir  string
	BaseURL string
}

// GraphSection is a section summary exported to data/graph.json for the Mind Map.
type GraphSection struct {
	Level   int    `json:"level"`
	Heading string `json:"heading"`
	Anchor  string `json:"anchor"`
}

// GraphNode is a doc node exported to data/graph.json.
type GraphNode struct {
	ID       string         `json:"id"`
	Title    string         `json:"title"`
	Kind     Kind           `json:"kind"`
	Path     string         `json:"path"`
	Summary  string         `json:"summary"`
	Status   Status         `json:"status"`
	Lines    int            `json:"lines"`
	Topics   []string       `json:"topics,omitempty"`
	Covers   []string       `json:"covers,omitempty"`
	Sections []GraphSection `json:"sections,omitempty"`
}

// GraphEdge is a directed link between two docs exported to data/graph.json.
type GraphEdge struct {
	Source  string `json:"source"`
	Target  string `json:"target"`
	Section string `json:"section,omitempty"`
}

// GraphPayload is the JSON schema written to data/graph.json.
type GraphPayload struct {
	Nodes []GraphNode `json:"nodes"`
	Edges []GraphEdge `json:"edges"`
}

// SearchEntry is a doc or section item written to data/search.json.
type SearchEntry struct {
	ID      string   `json:"id"`
	Kind    Kind     `json:"kind"`
	Title   string   `json:"title"`
	Section string   `json:"section,omitempty"`
	Anchor  string   `json:"anchor,omitempty"`
	Summary string   `json:"summary,omitempty"`
	Topics  []string `json:"topics,omitempty"`
	Snippet string   `json:"snippet,omitempty"`
	Text    string   `json:"text,omitempty"`
}

type navGroup struct {
	Kind  Kind
	Label string
	Docs  []*Doc
}

type linkItem struct {
	ID      string
	Title   string
	Kind    Kind
	Section string
	Href    string
}

type sitePageData struct {
	BaseURL   string
	PageMode  string // "portal" or "doc"
	Title     string
	DocCount  int
	EdgeCount int
	NavGroups []navGroup
	Kinds     []navGroup
	Doc       *Doc
	KindLabel string
	BodyHTML  template.HTML
	TOC       []Section
	Backlinks []linkItem
	Outgoing  []linkItem
	PrevDoc   *Doc
	NextDoc   *Doc
}

var kindDisplayNames = map[Kind]string{
	KindDesign:       "Design",
	KindArchitecture: "Architecture",
	KindGuide:        "Guides",
	KindReference:    "Reference",
	KindADR:          "ADRs",
	KindTesting:      "Testing",
	KindContributing: "Contributing",
	KindResearch:     "Research",
}

func normalizeBaseURL(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" || s == "/" {
		return "/"
	}
	if !strings.HasPrefix(s, "/") {
		s = "/" + s
	}
	if !strings.HasSuffix(s, "/") {
		s += "/"
	}
	return s
}

// BuildSite renders the full developer documentation portal (interactive Mind
// Map, Force Graph, per-page Local Graph, Backlinks, and search) to opts.OutDir.
func (r *Repo) BuildSite(opts SiteOptions) error {
	app := api.Transform(siteAppTS, api.TransformOptions{
		Sourcefile: "siteassets/app.ts",
		Loader:     api.LoaderTS,
		Format:     api.FormatIIFE,
		Target:     api.ES2022,
	})
	style := api.Transform(siteStyleCSS, api.TransformOptions{
		Sourcefile:       "siteassets/style.css",
		Loader:           api.LoaderCSS,
		Supported:        map[string]bool{"nesting": false},
		MinifyWhitespace: true,
		MinifySyntax:     true,
	})
	if errors := append(app.Errors, style.Errors...); len(errors) > 0 {
		messages := api.FormatMessages(errors, api.FormatMessagesOptions{Kind: api.ErrorMessage})
		return fmt.Errorf("compile docs site assets: %s", strings.Join(messages, ""))
	}

	outDir := strings.TrimSpace(opts.OutDir)
	if outDir == "" {
		outDir = "_site"
	}
	absOut, err := filepath.Abs(outDir)
	if err != nil {
		return fmt.Errorf("resolve output dir: %w", err)
	}
	if err := os.MkdirAll(absOut, 0o750); err != nil {
		return fmt.Errorf("create output dir %s: %w", absOut, err)
	}
	outRoot, err := os.OpenRoot(absOut)
	if err != nil {
		return fmt.Errorf("open output root %s: %w", absOut, err)
	}
	defer func() { _ = outRoot.Close() }()

	baseURL := normalizeBaseURL(opts.BaseURL)
	navGroups, orderedDocs := r.buildNavGroups()
	allEdges := r.AllEdges()
	graph := r.buildGraphPayload(orderedDocs, allEdges)
	searchEntries := r.buildSearchEntries(orderedDocs)

	if err := writeSiteFile(outRoot, ".nojekyll", []byte("\n")); err != nil {
		return err
	}
	if err := writeSiteFile(outRoot, "assets/style.css", style.Code); err != nil {
		return err
	}
	if err := writeSiteFile(outRoot, "assets/app.js", app.Code); err != nil {
		return err
	}
	graphBytes, err := json.Marshal(graph)
	if err != nil {
		return fmt.Errorf("marshal graph.json: %w", err)
	}
	if err := writeSiteFile(outRoot, "data/graph.json", graphBytes); err != nil {
		return err
	}
	searchBytes, err := json.Marshal(searchEntries)
	if err != nil {
		return fmt.Errorf("marshal search.json: %w", err)
	}
	if err := writeSiteFile(outRoot, "data/search.json", searchBytes); err != nil {
		return err
	}

	// Render landing portal (Mind Map + Force Graph).
	portalData := sitePageData{
		BaseURL:   baseURL,
		PageMode:  "portal",
		Title:     "UAM Developer Docs",
		DocCount:  len(orderedDocs),
		EdgeCount: len(graph.Edges),
		NavGroups: navGroups,
		Kinds:     navGroups,
	}
	var buf bytes.Buffer
	if err := portalTmpl.Execute(&buf, portalData); err != nil {
		return fmt.Errorf("render index.html: %w", err)
	}
	if err := writeSiteFile(outRoot, "index.html", buf.Bytes()); err != nil {
		return err
	}

	// Index outgoing & incoming links per doc ID.
	outByDoc, inByDoc := r.buildLinkMaps(allEdges, baseURL)

	for i, d := range orderedDocs {
		bodyHTML, err := r.renderDocHTML(d, baseURL)
		if err != nil {
			return fmt.Errorf("render %s: %w", d.Path, err)
		}
		var prevDoc, nextDoc *Doc
		if i > 0 {
			prevDoc = orderedDocs[i-1]
		}
		if i+1 < len(orderedDocs) {
			nextDoc = orderedDocs[i+1]
		}
		pageData := sitePageData{
			BaseURL:   baseURL,
			PageMode:  "doc",
			Title:     d.Title + " · UAM Docs",
			DocCount:  len(orderedDocs),
			EdgeCount: len(graph.Edges),
			NavGroups: navGroups,
			Doc:       d,
			KindLabel: kindDisplayNames[d.Frontmatter.Kind],
			BodyHTML:  template.HTML(bodyHTML), // #nosec G203 -- rendered from repo Markdown via safe goldmark without html.WithUnsafe
			TOC:       d.Sections,
			Backlinks: inByDoc[d.Frontmatter.ID],
			Outgoing:  outByDoc[d.Frontmatter.ID],
			PrevDoc:   prevDoc,
			NextDoc:   nextDoc,
		}
		buf.Reset()
		if err := docTmpl.Execute(&buf, pageData); err != nil {
			return fmt.Errorf("render doc template %s: %w", d.Frontmatter.ID, err)
		}
		relOut := path.Join("docs", d.Frontmatter.ID, "index.html")
		if err := writeSiteFile(outRoot, relOut, buf.Bytes()); err != nil {
			return err
		}
	}
	return nil
}

func writeSiteFile(outRoot *os.Root, rel string, data []byte) error {
	dir := path.Dir(rel)
	if dir != "." && dir != "" {
		if err := outRoot.MkdirAll(dir, 0o750); err != nil {
			return fmt.Errorf("mkdir %s: %w", dir, err)
		}
	}
	if err := outRoot.WriteFile(rel, data, 0o600); err != nil {
		return fmt.Errorf("write %s: %w", rel, err)
	}
	return nil
}

func (r *Repo) buildNavGroups() ([]navGroup, []*Doc) {
	byKind := make(map[Kind][]*Doc)
	for _, d := range r.Docs {
		if d.Frontmatter.ID == "" {
			continue
		}
		byKind[d.Frontmatter.Kind] = append(byKind[d.Frontmatter.Kind], d)
	}
	var groups []navGroup
	var ordered []*Doc
	for _, k := range OrderedKinds {
		docs := byKind[k]
		if len(docs) == 0 {
			continue
		}
		sort.Slice(docs, func(i, j int) bool {
			si := len(docs[i].Frontmatter.SplitInto) > 0 || docs[i].Path == "docs/guide/index.md"
			sj := len(docs[j].Frontmatter.SplitInto) > 0 || docs[j].Path == "docs/guide/index.md"
			if si != sj {
				return si
			}
			return docs[i].Path < docs[j].Path
		})
		groups = append(groups, navGroup{
			Kind:  k,
			Label: kindDisplayNames[k],
			Docs:  docs,
		})
		ordered = append(ordered, docs...)
	}
	return groups, ordered
}

func (r *Repo) buildGraphPayload(docs []*Doc, edges []LinkEdge) GraphPayload {
	nodes := make([]GraphNode, 0, len(docs))
	for _, d := range docs {
		secs := make([]GraphSection, 0, len(d.Sections))
		for _, s := range d.Sections {
			secs = append(secs, GraphSection{
				Level:   s.Level,
				Heading: s.Heading,
				Anchor:  s.Anchor,
			})
		}
		nodes = append(nodes, GraphNode{
			ID:       d.Frontmatter.ID,
			Title:    d.Title,
			Kind:     d.Frontmatter.Kind,
			Path:     d.Path,
			Summary:  d.Frontmatter.Summary,
			Status:   d.Frontmatter.Status,
			Lines:    d.Lines,
			Topics:   d.Frontmatter.Topics,
			Covers:   d.Frontmatter.Covers,
			Sections: secs,
		})
	}
	seenEdge := make(map[string]bool)
	graphEdges := make([]GraphEdge, 0, len(edges))
	for _, e := range edges {
		key := e.FromID + "->" + e.ToID
		if seenEdge[key] {
			continue
		}
		seenEdge[key] = true
		graphEdges = append(graphEdges, GraphEdge{
			Source:  e.FromID,
			Target:  e.ToID,
			Section: e.Section,
		})
	}
	return GraphPayload{Nodes: nodes, Edges: graphEdges}
}

func (r *Repo) buildSearchEntries(docs []*Doc) []SearchEntry {
	var out []SearchEntry
	for _, d := range docs {
		out = append(out, SearchEntry{
			ID:      d.Frontmatter.ID,
			Kind:    d.Frontmatter.Kind,
			Title:   d.Title,
			Summary: d.Frontmatter.Summary,
			Topics:  d.Frontmatter.Topics,
			Snippet: d.Frontmatter.Summary,
			Text:    compactSnippet(d.Frontmatter.Summary+" "+strings.Join(d.Frontmatter.Covers, " "), 240),
		})
		for _, s := range d.Sections {
			snip := compactSnippet(stripHeadingLine(s.Body), 180)
			out = append(out, SearchEntry{
				ID:      d.Frontmatter.ID,
				Kind:    d.Frontmatter.Kind,
				Title:   d.Title,
				Section: s.Heading,
				Anchor:  s.Anchor,
				Topics:  d.Frontmatter.Topics,
				Snippet: snip,
				Text:    compactSnippet(s.Body, 400),
			})
		}
	}
	return out
}

func stripHeadingLine(secBody string) string {
	if nl := strings.IndexByte(secBody, '\n'); nl >= 0 {
		return strings.TrimSpace(secBody[nl+1:])
	}
	return secBody
}

func compactSnippet(raw string, maxLen int) string {
	fields := strings.Fields(strings.NewReplacer("`", "", "*", "", "[[", "", "]]", "").Replace(raw))
	s := strings.Join(fields, " ")
	if len(s) <= maxLen {
		return s
	}
	return strings.TrimSpace(s[:maxLen-1]) + "…"
}

func (r *Repo) buildLinkMaps(edges []LinkEdge, baseURL string) (map[string][]linkItem, map[string][]linkItem) {
	outMap := make(map[string][]linkItem)
	inMap := make(map[string][]linkItem)
	seenOut := make(map[string]bool)
	seenIn := make(map[string]bool)
	for _, e := range edges {
		toDoc := r.ByID[e.ToID]
		fromDoc := r.ByID[e.FromID]
		if toDoc == nil || fromDoc == nil {
			continue
		}
		outKey := e.FromID + "->" + e.ToID
		if !seenOut[outKey] {
			seenOut[outKey] = true
			href := baseURL + "docs/" + toDoc.Frontmatter.ID + "/"
			if e.Section != "" {
				href += "#" + Slugify(e.Section)
			}
			outMap[e.FromID] = append(outMap[e.FromID], linkItem{
				ID:      toDoc.Frontmatter.ID,
				Title:   toDoc.Title,
				Kind:    toDoc.Frontmatter.Kind,
				Section: e.Section,
				Href:    href,
			})
		}
		inKey := e.ToID + "<-" + e.FromID
		if !seenIn[inKey] {
			seenIn[inKey] = true
			inMap[e.ToID] = append(inMap[e.ToID], linkItem{
				ID:    fromDoc.Frontmatter.ID,
				Title: fromDoc.Title,
				Kind:  fromDoc.Frontmatter.Kind,
				Href:  baseURL + "docs/" + fromDoc.Frontmatter.ID + "/",
			})
		}
	}
	return outMap, inMap
}

func (r *Repo) renderDocHTML(doc *Doc, baseURL string) (string, error) {
	rewritten := r.rewriteWikiLinks(doc, doc.Body, baseURL)
	md := goldmark.New(
		goldmark.WithExtensions(extension.GFM),
		goldmark.WithParserOptions(
			parser.WithASTTransformers(
				util.Prioritized(&siteASTTransformer{repo: r, doc: doc, baseURL: baseURL}, 100),
			),
		),
	)
	var out bytes.Buffer
	if err := md.Convert([]byte(rewritten), &out); err != nil {
		return "", err
	}
	return out.String(), nil
}

// rewriteWikiLinks converts [[target#section|alias]] syntax into Markdown links
// while preserving fenced code blocks and inline backtick code spans.
func (r *Repo) rewriteWikiLinks(source *Doc, body, baseURL string) string {
	lines := strings.Split(body, "\n")
	var fence fenceTracker

	for i, line := range lines {
		if fence.track(line) {
			continue
		}
		lines[i] = r.rewriteWikiLinksLine(source, line, baseURL)
	}
	return strings.Join(lines, "\n")
}

func (r *Repo) rewriteWikiLinksLine(source *Doc, line, baseURL string) string {
	var b strings.Builder
	inCode := false
	for j := 0; j < len(line); j++ {
		if line[j] == '`' {
			inCode = !inCode
			b.WriteByte(line[j])
			continue
		}
		if inCode || j+1 >= len(line) || line[j] != '[' || line[j+1] != '[' {
			b.WriteByte(line[j])
			continue
		}
		end := strings.Index(line[j+2:], "]]")
		if end < 0 {
			b.WriteString(line[j:])
			break
		}
		inner := strings.TrimSpace(line[j+2 : j+2+end])
		raw := line[j : j+2+end+2]
		j = j + 2 + end + 1
		if inner == "" {
			b.WriteString(raw)
			continue
		}
		wl := parseWikiLinkInner(inner, raw, 0)
		label, href, ok := r.resolveWikiLinkHref(source, wl, baseURL)
		if !ok {
			b.WriteString(raw)
			continue
		}
		safeLabel := strings.NewReplacer("[", `\[`, "]", `\]`).Replace(label)
		b.WriteString("[" + safeLabel + "](" + href + ")")
	}
	return b.String()
}

func (r *Repo) resolveWikiLinkHref(source *Doc, wl WikiLink, baseURL string) (string, string, bool) {
	if wl.Target == "" {
		// Same-doc anchor link [[#Section]]
		anchor := Slugify(wl.Section)
		if _, sec := r.FindSection(source, wl.Section, true); sec != nil {
			anchor = sec.Anchor
		}
		label := wl.Alias
		if label == "" {
			label = wl.Section
		}
		return label, "#" + anchor, true
	}
	dest, err := r.ResolveWikiTarget(source, wl.Target)
	if err != nil {
		return "", "", false
	}
	anchor := ""
	if wl.Section != "" {
		if resolvedDoc, sec := r.FindSection(dest, wl.Section, true); sec != nil {
			dest = resolvedDoc
			anchor = sec.Anchor
		} else {
			anchor = Slugify(wl.Section)
		}
	}
	href := baseURL + "docs/" + dest.Frontmatter.ID + "/"
	if anchor != "" {
		href += "#" + anchor
	}
	label := wl.Alias
	if label == "" {
		if wl.Section != "" {
			label = dest.Title + " · " + wl.Section
		} else {
			label = dest.Title
		}
	}
	return label, href, true
}

type siteASTTransformer struct {
	repo    *Repo
	doc     *Doc
	baseURL string
}

func (t *siteASTTransformer) Transform(node *ast.Document, reader text.Reader, _ parser.Context) {
	src := reader.Source()
	usedIDs := make(map[string]int)
	docDir := path.Dir(t.doc.Path)
	docsPrefix := t.baseURL + "docs/"

	_ = ast.Walk(node, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch v := n.(type) {
		case *ast.Heading:
			headingText := extractNodeText(v, src)
			slug := Slugify(headingText)
			if slug == "" {
				slug = "section"
			}
			if count := usedIDs[slug]; count > 0 {
				usedIDs[slug] = count + 1
				slug = fmt.Sprintf("%s-%d", slug, count+1)
			} else {
				usedIDs[slug] = 1
			}
			v.SetAttributeString("id", []byte(slug))
		case *ast.Link:
			dest := strings.TrimSpace(string(v.Destination))
			if strings.HasPrefix(dest, docsPrefix) {
				v.SetAttributeString("class", []byte("wikilink"))
				return ast.WalkContinue, nil
			}
			if dest == "" || strings.HasPrefix(dest, "http://") || strings.HasPrefix(dest, "https://") ||
				strings.HasPrefix(dest, "mailto:") || strings.HasPrefix(dest, "#") || strings.HasPrefix(dest, "/") {
				return ast.WalkContinue, nil
			}
			target := dest
			anchor := ""
			if hash := strings.IndexByte(dest, '#'); hash >= 0 {
				target = dest[:hash]
				anchor = dest[hash+1:]
			}
			relPath := path.Clean(path.Join(docDir, target))
			if targetDoc, ok := t.repo.ByPath[relPath]; ok {
				if anchor != "" {
					if resolvedDoc, sec := t.repo.FindSection(targetDoc, anchor, true); sec != nil {
						targetDoc = resolvedDoc
						anchor = sec.Anchor
					}
				}
				newDest := docsPrefix + targetDoc.Frontmatter.ID + "/"
				if anchor != "" {
					newDest += "#" + anchor
				}
				v.Destination = []byte(newDest)
				v.SetAttributeString("class", []byte("wikilink"))
			}
		}
		return ast.WalkContinue, nil
	})
}

func extractNodeText(n ast.Node, src []byte) string {
	var b strings.Builder
	_ = ast.Walk(n, func(c ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		switch t := c.(type) {
		case *ast.Text:
			b.Write(t.Segment.Value(src))
		case *ast.CodeSpan:
			for child := t.FirstChild(); child != nil; child = child.NextSibling() {
				if txt, ok := child.(*ast.Text); ok {
					b.Write(txt.Segment.Value(src))
				}
			}
			return ast.WalkSkipChildren, nil
		}
		return ast.WalkContinue, nil
	})
	return b.String()
}

// ServeSite starts a local HTTP preview server for a built site directory.
func ServeSite(outDir, addr string) error {
	absOut, err := filepath.Abs(outDir)
	if err != nil {
		return err
	}
	srv := &http.Server{
		Addr:              addr,
		Handler:           http.FileServer(http.Dir(absOut)),
		ReadHeaderTimeout: 10 * time.Second,
	}
	return srv.ListenAndServe()
}

const sharedHeadAndChrome = `{{define "head"}}<!doctype html>
<html lang="en" data-base="{{.BaseURL}}" data-page="{{.PageMode}}"{{if .Doc}} data-doc-id="{{.Doc.Frontmatter.ID}}"{{end}}>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{{.Title}}</title>
  <script>
    (function(){
      try {
        var m = localStorage.getItem('uam.docs.theme') || 'system';
        var dark = m === 'dark' || (m === 'system' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
        if (dark) document.documentElement.setAttribute('data-theme', 'dark');
      } catch (_) {}
    })();
  </script>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Figtree:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap">
  <link rel="stylesheet" href="{{.BaseURL}}assets/style.css">
</head>
<body>
<div class="shell">
  <header class="topbar">
    <div class="topbar-left">
      <button id="menu-toggle" class="menu-toggle" type="button" aria-label="Toggle navigation">☰</button>
      <a class="brand" href="{{.BaseURL}}">
        <span class="brand-mark">UAM</span>
        <span>Developer Docs</span>
      </a>
      <span class="brand-sub">{{.DocCount}} docs · {{.EdgeCount}} links</span>
      <nav class="topbar-nav" aria-label="Views">
        {{if eq .PageMode "portal"}}
          <button type="button" class="topbar-nav-btn is-active" data-view-mode="mindmap">Mind Map</button>
          <button type="button" class="topbar-nav-btn" data-view-mode="graph">Force Graph</button>
        {{else}}
          <a class="topbar-nav-btn" href="{{.BaseURL}}#mindmap">Mind Map</a>
          <a class="topbar-nav-btn" href="{{.BaseURL}}#graph">Force Graph</a>
        {{end}}
      </nav>
    </div>
    <div class="topbar-spacer"></div>
    <div class="topbar-right">
      <button id="search-trigger" class="search-trigger" type="button" aria-label="Search documentation">
        <span>Search docs…</span>
        <kbd>⌘K</kbd>
      </button>
      <div class="theme-switch" role="group" aria-label="Color theme">
        <button type="button" class="theme-btn" data-theme-set="light">Light</button>
        <button type="button" class="theme-btn" data-theme-set="dark">Dark</button>
        <button type="button" class="theme-btn" data-theme-set="system">System</button>
      </div>
    </div>
  </header>
{{end}}

{{define "rail"}}
  <aside id="nav-rail" class="rail" aria-label="Documentation catalog">
    <div class="rail-filter-wrap">
      <input id="rail-filter" class="rail-filter" type="search" placeholder="Filter docs…" autocomplete="off" aria-label="Filter navigation">
    </div>
    <div class="rail-scroll">
      {{range .NavGroups}}
      <div class="rail-group">
        <div class="rail-group-title">
          <span class="kind-dot" data-kind="{{.Kind}}"></span>
          <span>{{.Label}}</span>
          <span class="rail-group-count">{{len .Docs}}</span>
        </div>
        {{range .Docs}}
        <a class="rail-item{{if and $.Doc (eq $.Doc.Frontmatter.ID .Frontmatter.ID)}} is-active{{end}}"
           href="{{$.BaseURL}}docs/{{.Frontmatter.ID}}/"
           data-doc-id="{{.Frontmatter.ID}}"
           data-search="{{.Title}} {{.Frontmatter.ID}} {{.Frontmatter.Summary}}">
          <span class="rail-item-title">{{.Title}}</span>
          <span class="rail-item-meta">{{.Lines}}L</span>
        </a>
        {{end}}
      </div>
      {{end}}
    </div>
    <div class="rail-footer">
      <span>Paper &amp; Dark</span>
      <span><code>./scripts/docs</code></span>
    </div>
  </aside>
{{end}}

{{define "footer"}}
</div>
<div id="search-modal" class="search-modal is-hidden" role="dialog" aria-modal="true" aria-label="Search documentation">
  <div class="search-dialog">
    <div class="search-input-wrap">
      <input id="search-input" class="search-input" type="search" placeholder="Search docs, headings, topics, or file paths…" autocomplete="off">
    </div>
    <div id="search-results" class="search-results"></div>
    <div class="search-footer">
      <span>↑↓ navigate · ↵ open · Esc close</span>
      <span>Instant local index</span>
    </div>
  </div>
</div>
<script src="{{.BaseURL}}assets/app.js" defer></script>
</body>
</html>
{{end}}`

var portalTmpl = template.Must(template.New("portal").Parse(sharedHeadAndChrome + `
{{template "head" .}}
<div class="workspace-portal">
  {{template "rail" .}}
  <main class="stage" aria-label="Interactive documentation map">
    <div class="stage-hud-top">
      <div class="filter-pills" role="group" aria-label="Filter by category">
        <button type="button" class="pill-btn is-active" data-kind-filter="all">All</button>
        {{range .Kinds}}
        <button type="button" class="pill-btn" data-kind-filter="{{.Kind}}">
          <span class="kind-dot" data-kind="{{.Kind}}"></span>
          <span>{{.Label}}</span>
        </button>
        {{end}}
      </div>
      <div class="stage-controls">
        <button id="btn-expand" type="button" class="ctrl-btn" data-mindmap-only>Expand</button>
        <button id="btn-collapse" type="button" class="ctrl-btn" data-mindmap-only>Collapse</button>
        <span class="ctrl-sep" data-mindmap-only></span>
        <button id="btn-zoom-out" type="button" class="ctrl-btn" aria-label="Zoom out">−</button>
        <button id="btn-zoom-in" type="button" class="ctrl-btn" aria-label="Zoom in">+</button>
        <button id="btn-reset" type="button" class="ctrl-btn">Fit</button>
      </div>
    </div>

    <svg id="stage-svg" class="stage-svg" role="img" aria-label="Documentation graph"></svg>

    <div id="stage-hint" class="stage-hint"></div>

    <section id="inspector" class="inspector is-hidden" aria-label="Selected document details">
      <div class="inspector-head">
        <span id="insp-kind" class="kind-badge"></span>
        <button id="insp-close" type="button" class="btn-ghost" aria-label="Close inspector">✕</button>
      </div>
      <h2 id="insp-title" class="inspector-title"></h2>
      <div id="insp-path" class="inspector-path"></div>
      <p id="insp-summary" class="inspector-summary"></p>
      <div id="insp-stats" class="inspector-stats"></div>
      <div id="insp-chips" class="inspector-chips"></div>
      <div class="inspector-actions">
        <a id="insp-open" class="btn-primary" href="#">Open doc →</a>
      </div>
    </section>
  </main>
</div>
{{template "footer" .}}`))

var docTmpl = template.Must(template.New("doc").Parse(sharedHeadAndChrome + `
{{template "head" .}}
<div class="workspace-doc">
  {{template "rail" .}}
  <main class="doc-main">
    <div class="doc-container">
      <header class="doc-header">
        <div class="doc-crumbs">
          <a href="{{.BaseURL}}">UAM Docs</a>
          <span>/</span>
          <span>{{.KindLabel}}</span>
          <span>/</span>
          <code>{{.Doc.Path}}</code>
        </div>
        <h1 class="doc-title">{{.Doc.Title}}</h1>
        {{if .Doc.Frontmatter.Summary}}
        <p class="doc-summary">{{.Doc.Frontmatter.Summary}}</p>
        {{end}}
        <div class="doc-meta-row">
          <span class="kind-badge"><span class="kind-dot" data-kind="{{.Doc.Frontmatter.Kind}}"></span> {{.KindLabel}}</span>
          <span class="chip">{{.Doc.Frontmatter.Status}}</span>
          <span class="chip">{{.Doc.Lines}} lines</span>
          {{range .Doc.Frontmatter.Topics}}
          <span class="chip">#{{.}}</span>
          {{end}}
        </div>
        {{if .Doc.Frontmatter.Covers}}
        {{if gt (len .Doc.Frontmatter.Covers) 5}}
        <details class="doc-covers-details">
          <summary class="doc-covers-summary">Covers {{len .Doc.Frontmatter.Covers}} paths ▾</summary>
          <div class="doc-covers">
            {{range .Doc.Frontmatter.Covers}}
            <span class="chip chip-code">{{.}}</span>
            {{end}}
          </div>
        </details>
        {{else}}
        <div class="doc-covers">
          <span class="doc-covers-label">Covers</span>
          {{range .Doc.Frontmatter.Covers}}
          <span class="chip chip-code">{{.}}</span>
          {{end}}
        </div>
        {{end}}
        {{end}}
      </header>

      <article class="prose">
        {{.BodyHTML}}
      </article>

      <nav class="doc-pager" aria-label="Adjacent documents">
        {{if .PrevDoc}}
        <a class="pager-card" href="{{.BaseURL}}docs/{{.PrevDoc.Frontmatter.ID}}/">
          <span class="pager-label">← Previous</span>
          <span class="pager-title">{{.PrevDoc.Title}}</span>
        </a>
        {{else}}<div></div>{{end}}
        {{if .NextDoc}}
        <a class="pager-card is-next" href="{{.BaseURL}}docs/{{.NextDoc.Frontmatter.ID}}/">
          <span class="pager-label">Next →</span>
          <span class="pager-title">{{.NextDoc.Title}}</span>
        </a>
        {{end}}
      </nav>
    </div>
  </main>

  <aside class="aside" aria-label="Document context">
    <div class="aside-card">
      <div class="aside-card-head">
        <h2 class="aside-heading">Local Graph</h2>
        <a href="{{.BaseURL}}#graph" style="font-size:11.5px;">Full graph ↗</a>
      </div>
      <svg id="local-graph-svg" class="local-graph-svg" role="img" aria-label="Local link graph"></svg>
    </div>

    {{if .TOC}}
    <div class="aside-card">
      <div class="aside-card-head">
        <h2 class="aside-heading">On this page</h2>
      </div>
      <ul class="toc-list">
        {{range .TOC}}
        <li><a class="toc-link level-{{.Level}}" href="#{{.Anchor}}">{{.Heading}}</a></li>
        {{end}}
      </ul>
    </div>
    {{end}}

    <div class="aside-card">
      <div class="aside-card-head">
        <h2 class="aside-heading">Backlinks ({{len .Backlinks}})</h2>
      </div>
      {{if .Backlinks}}
      <ul class="backlinks-list">
        {{range .Backlinks}}
        <li>
          <a class="backlink-item" href="{{.Href}}">
            <span class="kind-dot" data-kind="{{.Kind}}"></span>
            <span>{{.Title}}</span>
          </a>
        </li>
        {{end}}
      </ul>
      {{else}}
      <p class="backlink-empty">No incoming wikilinks.</p>
      {{end}}
    </div>

    {{if .Outgoing}}
    <div class="aside-card">
      <div class="aside-card-head">
        <h2 class="aside-heading">Outgoing links ({{len .Outgoing}})</h2>
      </div>
      <ul class="backlinks-list">
        {{range .Outgoing}}
        <li>
          <a class="backlink-item" href="{{.Href}}">
            <span class="kind-dot" data-kind="{{.Kind}}"></span>
            <span>{{.Title}}</span>
          </a>
        </li>
        {{end}}
      </ul>
    </div>
    {{end}}
  </aside>
</div>
{{template "footer" .}}`))
