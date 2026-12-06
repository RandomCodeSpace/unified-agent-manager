// Package repodocs indexes, queries, scaffolds, and validates developer
// documentation in the repository so coding agents and developers can find and
// maintain specs without reading monolithic Markdown files.
package repodocs

import (
	"path"
	"path/filepath"
	"strings"
)

// Kind classifies a documentation file and determines its canonical folder.
type Kind string

const (
	KindDesign       Kind = "design"
	KindArchitecture Kind = "architecture"
	KindGuide        Kind = "guide"
	KindReference    Kind = "reference"
	KindADR          Kind = "adr"
	KindTesting      Kind = "testing"
	KindContributing Kind = "contributing"
	KindResearch     Kind = "research"
)

// OrderedKinds defines the canonical display order for docs/INDEX.md.
var OrderedKinds = []Kind{
	KindDesign,
	KindArchitecture,
	KindGuide,
	KindReference,
	KindADR,
	KindTesting,
	KindContributing,
	KindResearch,
}

// ValidKind reports whether k is a supported doc kind.
func ValidKind(k string) bool {
	for _, ok := range OrderedKinds {
		if string(ok) == k {
			return true
		}
	}
	return false
}

// KindDir returns the canonical directory for newly created docs of kind k.
func KindDir(k Kind) string {
	return "docs/" + string(k)
}

// Status describes the lifecycle state of a doc.
type Status string

const (
	StatusCurrent    Status = "current"
	StatusDraft      Status = "draft"
	StatusSuperseded Status = "superseded"
	StatusArchival   Status = "archival"
)

// ValidStatus reports whether s is a supported doc status.
func ValidStatus(s string) bool {
	switch Status(s) {
	case StatusCurrent, StatusDraft, StatusSuperseded, StatusArchival:
		return true
	default:
		return false
	}
}

// MaxDocLines is the default soft/hard line cap enforced by check to stop new
// monolithic docs from forming. Individual existing docs may stay below this
// ceiling while split design/architecture docs stay much smaller.
const MaxDocLines = 900

// Frontmatter holds the structured YAML metadata at the top of each doc.
type Frontmatter struct {
	ID        string   `json:"id"`
	Kind      Kind     `json:"kind"`
	Title     string   `json:"title,omitempty"`
	Summary   string   `json:"summary"`
	Topics    []string `json:"topics"`
	Covers    []string `json:"covers,omitempty"`
	Status    Status   `json:"status"`
	SplitInto []string `json:"split_into,omitempty"`
}

// Section represents a heading-delimited section within a Markdown doc.
type Section struct {
	Level     int    `json:"level"`
	Heading   string `json:"heading"`
	Anchor    string `json:"anchor"`
	StartLine int    `json:"start_line"`
	EndLine   int    `json:"end_line"`
	Body      string `json:"body,omitempty"`
}

// Doc is a parsed repository documentation file.
type Doc struct {
	Path        string      `json:"path"`
	Frontmatter Frontmatter `json:"frontmatter"`
	HasFM       bool        `json:"-"`
	Title       string      `json:"title"`
	Lines       int         `json:"lines"`
	BodyStart   int         `json:"-"`
	Raw         string      `json:"-"`
	Body        string      `json:"-"`
	Sections    []Section   `json:"sections,omitempty"`
	Links       []LinkRef   `json:"-"`
	WikiLinks   []WikiLink  `json:"-"`
}

// LinkRef is an internal relative Markdown link extracted from a doc.
type LinkRef struct {
	Target string
	Anchor string
	Line   int
}

// WikiLink is a [[target#section|alias]] reference extracted from a doc.
type WikiLink struct {
	Raw     string `json:"raw"`
	Target  string `json:"target"`
	Section string `json:"section,omitempty"`
	Alias   string `json:"alias,omitempty"`
	Line    int    `json:"line"`
}

// LinkEdge represents a resolved link between two docs for graph traversal.
type LinkEdge struct {
	FromID   string `json:"from_id"`
	FromPath string `json:"from_path"`
	ToID     string `json:"to_id"`
	ToPath   string `json:"to_path"`
	Section  string `json:"section,omitempty"`
	Line     int    `json:"line"`
	Kind     string `json:"kind"` // "wikilink" or "markdown"
}

// SearchHit is a ranked FTS5 match returned by Query.
type SearchHit struct {
	DocID     string  `json:"id"`
	Path      string  `json:"path"`
	Kind      Kind    `json:"kind"`
	Status    Status  `json:"status"`
	Title     string  `json:"title"`
	Section   string  `json:"section,omitempty"`
	StartLine int     `json:"start_line"`
	EndLine   int     `json:"end_line"`
	Summary   string  `json:"summary"`
	Snippet   string  `json:"snippet,omitempty"`
	Rank      float64 `json:"rank"`
}

// FileMatch describes why a doc or section applies to a given repository file.
type FileMatch struct {
	DocID     string `json:"id"`
	Path      string `json:"path"`
	Kind      Kind   `json:"kind"`
	Title     string `json:"title"`
	Section   string `json:"section,omitempty"`
	StartLine int    `json:"start_line"`
	EndLine   int    `json:"end_line"`
	Reason    string `json:"reason"`
	Summary   string `json:"summary"`
}

// IgnoredExact lists Markdown files outside the structured doc catalog.
var IgnoredExact = map[string]bool{
	"README.md":      true,
	"AGENTS.md":      true,
	"CLAUDE.md":      true,
	"HANDOFF.md":     true,
	"PLAN.md":        true,
	"docs/README.md": true,
	"docs/INDEX.md":  true,
}

// AllowedExact lists root/web doc locations permitted outside docs/<kind>/.
var AllowedExact = map[string]bool{
	"DESIGN.md":           true,
	"CONTEXT.md":          true,
	"web/README.md":       true,
	"web/e2e/COVERAGE.md": true,
}

// IsIgnoredMarkdown reports whether a repo-relative Markdown path is excluded
// from repodocs management (e.g., runtime embedded skills, node_modules, README).
func IsIgnoredMarkdown(rel string) bool {
	rel = filepath.ToSlash(strings.TrimPrefix(rel, "./"))
	if IgnoredExact[rel] || strings.HasSuffix(rel, ".local.md") {
		return true
	}
	for _, prefix := range []string{
		".git/",
		".claude/",
		".worktrees/",
		".superpowers/",
		".omo/",
		"graphify_out/",
		"graphify-out/",
		"_site/",
		"bin/",
		"dist/",
		"web/node_modules/",
		"internal/web/dist/",
		"internal/web/skills/",
	} {
		if strings.HasPrefix(rel, prefix) {
			return true
		}
	}
	return false
}

// IsAllowedDocPath reports whether a non-ignored Markdown path lives in an
// approved documentation location.
func IsAllowedDocPath(rel string) bool {
	rel = filepath.ToSlash(strings.TrimPrefix(rel, "./"))
	if AllowedExact[rel] {
		return true
	}
	for _, k := range OrderedKinds {
		prefix := KindDir(k) + "/"
		if strings.HasPrefix(rel, prefix) && strings.HasSuffix(rel, ".md") {
			return true
		}
	}
	return false
}

// MatchGlob matches a repo-relative path against a covers pattern. Supports:
//   - exact paths ("internal/web/server.go")
//   - directory prefixes ending with "/" ("internal/web/")
//   - single-segment wildcards ("web/e2e/act-*.spec.ts")
//   - recursive wildcards ("web/packages/ui/src/**/*.tsx", "internal/adapter/**")
func MatchGlob(pattern, target string) bool {
	pattern = filepath.ToSlash(strings.TrimPrefix(strings.TrimSpace(pattern), "./"))
	target = filepath.ToSlash(strings.TrimPrefix(strings.TrimSpace(target), "./"))
	if pattern == "" || target == "" {
		return false
	}
	if strings.HasSuffix(pattern, "/") {
		return strings.HasPrefix(target, pattern)
	}
	if !strings.Contains(pattern, "**") {
		ok, err := path.Match(pattern, target)
		return err == nil && ok
	}
	return matchDoublestar(strings.Split(pattern, "/"), strings.Split(target, "/"))
}

func matchDoublestar(patParts, tgtParts []string) bool {
	if len(patParts) == 0 {
		return len(tgtParts) == 0
	}
	if patParts[0] == "**" {
		// "**" matches zero or more path segments.
		if matchDoublestar(patParts[1:], tgtParts) {
			return true
		}
		if len(tgtParts) > 0 {
			return matchDoublestar(patParts, tgtParts[1:])
		}
		return false
	}
	if len(tgtParts) == 0 {
		return false
	}
	ok, err := path.Match(patParts[0], tgtParts[0])
	if err != nil || !ok {
		return false
	}
	return matchDoublestar(patParts[1:], tgtParts[1:])
}

// Slugify converts a Markdown heading into a GitHub-style anchor slug.
func Slugify(heading string) string {
	var b strings.Builder
	prevDash := false
	for _, r := range strings.ToLower(strings.TrimSpace(heading)) {
		switch {
		case (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9'):
			b.WriteRune(r)
			prevDash = false
		case r == ' ' || r == '-' || r == '_':
			if !prevDash && b.Len() > 0 {
				b.WriteByte('-')
				prevDash = true
			}
		}
	}
	return strings.TrimRight(b.String(), "-")
}
