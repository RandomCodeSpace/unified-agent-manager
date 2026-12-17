package repodocs

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/text"
)

// Repo holds all discovered documentation files and any stray Markdown paths.
type Repo struct {
	Root   string
	Docs   []*Doc
	ByID   map[string]*Doc
	ByPath map[string]*Doc
	Stray  []string
}

// Load scans root for Markdown files, parses managed docs, and records any
// stray Markdown files outside approved locations.
func Load(root string) (*Repo, error) {
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return nil, fmt.Errorf("resolve root: %w", err)
	}
	r := &Repo{
		Root:   absRoot,
		ByID:   make(map[string]*Doc),
		ByPath: make(map[string]*Doc),
	}

	var mdPaths []string
	err = filepath.WalkDir(absRoot, func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel, err := filepath.Rel(absRoot, p)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		if d.IsDir() {
			if shouldSkipDir(rel) {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(rel, ".md") {
			return nil
		}
		if IsIgnoredMarkdown(rel) {
			return nil
		}
		mdPaths = append(mdPaths, rel)
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("walk repository: %w", err)
	}

	sort.Strings(mdPaths)
	osRoot, err := os.OpenRoot(absRoot)
	if err != nil {
		return nil, fmt.Errorf("open root %s: %w", absRoot, err)
	}
	defer func() { _ = osRoot.Close() }()

	for _, rel := range mdPaths {
		if !IsAllowedDocPath(rel) {
			r.Stray = append(r.Stray, rel)
			continue
		}
		raw, err := osRoot.ReadFile(rel)
		if err != nil {
			return nil, fmt.Errorf("read %s: %w", rel, err)
		}
		doc, err := ParseDoc(rel, string(raw))
		if err != nil {
			return nil, fmt.Errorf("parse %s: %w", rel, err)
		}
		r.Docs = append(r.Docs, doc)
		r.ByPath[rel] = doc
		if doc.Frontmatter.ID != "" {
			if _, exists := r.ByID[doc.Frontmatter.ID]; !exists {
				r.ByID[doc.Frontmatter.ID] = doc
			}
		}
	}
	return r, nil
}

func shouldSkipDir(rel string) bool {
	if rel == "." {
		return false
	}
	base := filepath.Base(rel)
	switch base {
	// testdata holds test fixtures, which Go tooling ignores too.
	case "testdata", ".git", ".claude", ".worktrees", ".superpowers", ".omo", "graphify_out", "graphify-out",
		"_site", "node_modules", "bin", "dist", "coverage", "playwright-report", "test-results":
		return true
	}
	if rel == "internal/web/dist" || rel == "internal/web/skills" {
		return true
	}
	return false
}

// ParseDoc parses frontmatter, sections, title, and relative links from a
// single Markdown file.
func ParseDoc(relPath, raw string) (*Doc, error) {
	fm, hasFM, body, bodyStart, err := ParseFrontmatter(raw)
	if err != nil {
		return nil, err
	}
	normalized := strings.ReplaceAll(raw, "\r\n", "\n")
	totalLines := strings.Count(normalized, "\n") + 1
	if strings.HasSuffix(normalized, "\n") {
		totalLines--
	}

	sections, firstH1 := parseSections(body, bodyStart)
	title := fm.Title
	if title == "" {
		title = firstH1
	}
	if title == "" {
		title = strings.TrimSuffix(filepath.Base(relPath), ".md")
	}

	links := extractRelativeLinks(body, bodyStart)
	wikiLinks := extractWikiLinks(body, bodyStart)

	return &Doc{
		Path:        relPath,
		Frontmatter: fm,
		HasFM:       hasFM,
		Title:       title,
		Lines:       totalLines,
		BodyStart:   bodyStart,
		Raw:         normalized,
		Body:        body,
		Sections:    sections,
		Links:       links,
		WikiLinks:   wikiLinks,
	}, nil
}

type fenceTracker struct {
	inFence   bool
	fenceChar byte
}

// track returns true when line is a fence delimiter or lies inside a fenced
// code block, advancing the tracker state.
func (f *fenceTracker) track(line string) bool {
	trimmed := strings.TrimSpace(line)
	if !f.inFence {
		if strings.HasPrefix(trimmed, "```") || strings.HasPrefix(trimmed, "~~~") {
			f.inFence = true
			f.fenceChar = trimmed[0]
			return true
		}
		return false
	}
	if len(trimmed) >= 3 && trimmed[0] == f.fenceChar && strings.Trim(trimmed, string(f.fenceChar)) == "" {
		f.inFence = false
		f.fenceChar = 0
	}
	return true
}

// parseSections extracts ATX headings (#, ##, ###) and their exact 1-based line
// ranges while skipping fenced code blocks.
func parseSections(body string, bodyStart int) ([]Section, string) {
	lines := strings.Split(body, "\n")
	type rawHeading struct {
		level int
		text  string
		idx   int // 0-based index into lines
	}
	var headings []rawHeading
	var firstH1 string
	var fence fenceTracker

	for i, line := range lines {
		if fence.track(line) {
			continue
		}

		level, text := parseATXHeading(line)
		if level == 0 {
			continue
		}
		if level == 1 && firstH1 == "" {
			firstH1 = text
		}
		if level >= 2 && level <= 3 {
			headings = append(headings, rawHeading{level: level, text: text, idx: i})
		}
	}

	if len(headings) == 0 {
		return nil, firstH1
	}

	sections := make([]Section, 0, len(headings))
	for i, h := range headings {
		endIdx := len(lines) - 1
		// A section runs until the next heading of equal or higher (smaller number) level.
		for j := i + 1; j < len(headings); j++ {
			if headings[j].level <= h.level {
				endIdx = headings[j].idx - 1
				break
			}
		}
		for endIdx > h.idx && strings.TrimSpace(lines[endIdx]) == "" {
			endIdx--
		}
		secBody := strings.Join(lines[h.idx:endIdx+1], "\n")
		sections = append(sections, Section{
			Level:     h.level,
			Heading:   h.text,
			Anchor:    Slugify(h.text),
			StartLine: bodyStart + h.idx,
			EndLine:   bodyStart + endIdx,
			Body:      secBody,
		})
	}
	return sections, firstH1
}

func parseATXHeading(line string) (int, string) {
	if !strings.HasPrefix(line, "#") {
		return 0, ""
	}
	level := 0
	for level < len(line) && line[level] == '#' {
		level++
	}
	if level > 6 || level >= len(line) || line[level] != ' ' {
		return 0, ""
	}
	text := strings.TrimSpace(line[level+1:])
	text = strings.TrimRight(text, " #")
	return level, text
}

// extractRelativeLinks uses goldmark's AST to gather all internal Markdown
// links so fenced code blocks and inline code are never misread as links.
func extractRelativeLinks(body string, bodyStart int) []LinkRef {
	src := []byte(body)
	doc := goldmark.DefaultParser().Parse(text.NewReader(src))
	var out []LinkRef
	_ = ast.Walk(doc, func(n ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		link, ok := n.(*ast.Link)
		if !ok {
			return ast.WalkContinue, nil
		}
		dest := strings.TrimSpace(string(link.Destination))
		if dest == "" || strings.HasPrefix(dest, "http://") || strings.HasPrefix(dest, "https://") || strings.HasPrefix(dest, "mailto:") {
			return ast.WalkContinue, nil
		}
		target := dest
		anchor := ""
		if hash := strings.IndexByte(dest, '#'); hash >= 0 {
			target = dest[:hash]
			anchor = dest[hash+1:]
		}
		line := bodyStart
		if link.ChildCount() > 0 {
			if txt, ok := link.FirstChild().(*ast.Text); ok {
				line = bodyStart + strings.Count(body[:txt.Segment.Start], "\n")
			}
		}
		out = append(out, LinkRef{Target: target, Anchor: anchor, Line: line})
		return ast.WalkContinue, nil
	})
	return out
}

// FindSection finds a section by exact heading (case-insensitive) or anchor slug.
// When followSplit is true and the doc declares split_into children, it also
// searches those child docs so citations to DESIGN.md or web-design-notes.md
// resolve transparently.
func (r *Repo) FindSection(doc *Doc, query string, followSplit bool) (*Doc, *Section) {
	want := strings.TrimSpace(query)
	wantLower := strings.ToLower(want)
	wantSlug := Slugify(want)

	searchOne := func(d *Doc) *Section {
		for i := range d.Sections {
			s := &d.Sections[i]
			if strings.EqualFold(s.Heading, want) || s.Anchor == wantSlug || strings.ToLower(s.Anchor) == wantLower {
				return s
			}
		}
		return nil
	}

	if s := searchOne(doc); s != nil {
		return doc, s
	}
	if followSplit {
		for _, childPath := range doc.Frontmatter.SplitInto {
			if child, ok := r.ByPath[childPath]; ok {
				if s := searchOne(child); s != nil {
					return child, s
				}
			}
		}
	}
	return nil, nil
}

// extractWikiLinks extracts [[target]], [[target#section]], and [[target|alias]]
// references from Markdown body while ignoring fenced code blocks and inline
// backtick code spans.
func extractWikiLinks(body string, bodyStart int) []WikiLink {
	lines := strings.Split(body, "\n")
	var out []WikiLink
	var fence fenceTracker

	for i, line := range lines {
		if fence.track(line) {
			continue
		}

		// Walk line skipping inline code spans (`...`).
		inCode := false
		for j := 0; j < len(line); j++ {
			if line[j] == '`' {
				inCode = !inCode
				continue
			}
			if inCode {
				continue
			}
			if j+1 < len(line) && line[j] == '[' && line[j+1] == '[' {
				// Skip escaped ![[...]] embeds? No, parse standard [[...]].
				end := strings.Index(line[j+2:], "]]")
				if end < 0 {
					break
				}
				inner := strings.TrimSpace(line[j+2 : j+2+end])
				raw := line[j : j+2+end+2]
				j = j + 2 + end + 1
				if inner == "" {
					continue
				}
				wl := parseWikiLinkInner(inner, raw, bodyStart+i)
				out = append(out, wl)
			}
		}
	}
	return out
}

func parseWikiLinkInner(inner, raw string, line int) WikiLink {
	wl := WikiLink{Raw: raw, Line: line}
	targetPart := inner
	if pipe := strings.IndexByte(inner, '|'); pipe >= 0 {
		targetPart = strings.TrimSpace(inner[:pipe])
		wl.Alias = strings.TrimSpace(inner[pipe+1:])
	}
	if hash := strings.IndexByte(targetPart, '#'); hash >= 0 {
		wl.Target = strings.TrimSpace(targetPart[:hash])
		wl.Section = strings.TrimSpace(targetPart[hash+1:])
	} else {
		wl.Target = strings.TrimSpace(targetPart)
	}
	return wl
}

// ResolveWikiTarget resolves a wikilink target (doc id, repo path, path
// without .md, or unique basename) relative to sourceDoc.
func (r *Repo) ResolveWikiTarget(source *Doc, target string) (*Doc, error) {
	target = strings.TrimSpace(target)
	if target == "" {
		return source, nil
	}
	norm := filepath.ToSlash(strings.TrimPrefix(target, "./"))
	if d, ok := r.ByID[norm]; ok {
		return d, nil
	}
	if d, ok := r.ByPath[norm]; ok {
		return d, nil
	}
	if !strings.HasSuffix(norm, ".md") {
		if d, ok := r.ByPath[norm+".md"]; ok {
			return d, nil
		}
	}
	// Unique basename match (e.g. [[DESIGN]] or [[threads]]).
	wantBase := strings.ToLower(strings.TrimSuffix(norm, ".md"))
	var matches []*Doc
	for _, d := range r.Docs {
		base := strings.ToLower(strings.TrimSuffix(filepath.Base(d.Path), ".md"))
		if base == wantBase {
			matches = append(matches, d)
		}
	}
	if len(matches) == 1 {
		return matches[0], nil
	}
	if len(matches) > 1 {
		var ids []string
		for _, m := range matches {
			ids = append(ids, m.Frontmatter.ID)
		}
		return nil, fmt.Errorf("ambiguous wikilink target %q (matches %s; use full doc id)", target, strings.Join(ids, ", "))
	}
	return nil, fmt.Errorf("unresolved wikilink target %q", target)
}
