package repodocs

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"unicode"

	_ "modernc.org/sqlite"
)

// QueryOptions controls FTS5 full-text search across docs and sections.
type QueryOptions struct {
	Query  string
	Kind   string
	Topic  string
	Status string
	Limit  int
}

// The search index: one row for each section, and one for the text before the
// first section or a doc without sections.
const createEntries = `
CREATE VIRTUAL TABLE entries USING fts5(
	doc_id,
	path,
	kind,
	status,
	title,
	topics,
	covers,
	section,
	summary,
	body,
	start_line UNINDEXED,
	end_line UNINDEXED,
	tokenize='porter unicode61'
);`

const insertEntry = `INSERT INTO entries (
		doc_id, path, kind, status, title, topics, covers, section, summary, body, start_line, end_line
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`

const selectEntries = `
SELECT doc_id, path, kind, status, title, section, start_line, end_line, summary,
       snippet(entries, 9, '[', ']', '...', 18),
       bm25(entries, 1.0, 0.5, 0.5, 0.0, 4.0, 5.0, 2.0, 6.0, 3.0, 1.0) AS rank
FROM entries
WHERE entries MATCH ?
  AND (? = '' OR kind = ?)
  AND (? = '' OR status = ?)
  AND (? = '' OR (' ' || lower(topics) || ' ') LIKE ?)
ORDER BY rank ASC, path ASC, start_line ASC
LIMIT ?`

// Query builds an in-memory SQLite FTS5 index over all docs and their sections
// and returns BM25-ranked matches.
func (r *Repo) Query(opts QueryOptions) ([]SearchHit, error) {
	ftsExpr := buildFTSQuery(opts.Query)
	if ftsExpr == "" {
		return nil, fmt.Errorf("query must contain at least one searchable word")
	}
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		return nil, fmt.Errorf("open sqlite memory db: %w", err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.Exec(createEntries); err != nil {
		return nil, fmt.Errorf("create fts5 table: %w", err)
	}
	if err := r.indexDocs(db); err != nil {
		return nil, err
	}
	return searchEntries(db, ftsExpr, opts)
}

// indexDocs adds every doc in one transaction.
func (r *Repo) indexDocs(db *sql.DB) error {
	tx, err := db.Begin()
	if err != nil {
		return fmt.Errorf("begin tx: %w", err)
	}
	stmt, err := tx.Prepare(insertEntry)
	if err != nil {
		_ = tx.Rollback()
		return fmt.Errorf("prepare insert: %w", err)
	}
	for _, d := range r.Docs {
		if err := indexDoc(stmt, d); err != nil {
			_ = stmt.Close()
			_ = tx.Rollback()
			return err
		}
	}
	if err := stmt.Close(); err != nil {
		_ = tx.Rollback()
		return fmt.Errorf("close stmt: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit index: %w", err)
	}
	return nil
}

// indexDoc adds one doc with insertEntry.
func indexDoc(stmt *sql.Stmt, d *Doc) error {
	topics := strings.Join(d.Frontmatter.Topics, " ")
	covers := strings.Join(d.Frontmatter.Covers, " ")
	insert := func(section, body string, start, end int) error {
		_, err := stmt.Exec(
			d.Frontmatter.ID, d.Path, string(d.Frontmatter.Kind), string(d.Frontmatter.Status),
			d.Title, topics, covers, section, d.Frontmatter.Summary, body,
			start, end,
		)
		return err
	}
	if len(d.Sections) == 0 {
		if err := insert("", d.Body, d.BodyStart, d.Lines); err != nil {
			return fmt.Errorf("index doc %s: %w", d.Path, err)
		}
		return nil
	}

	// Index doc-level overview (text before first section) as well as every section.
	firstStart := d.Sections[0].StartLine
	intro := sliceLines(d.Raw, d.BodyStart, firstStart-1)
	if strings.TrimSpace(intro) != "" || d.Frontmatter.Summary != "" {
		if err := insert("", intro, d.BodyStart, max(firstStart-1, d.BodyStart)); err != nil {
			return fmt.Errorf("index intro %s: %w", d.Path, err)
		}
	}
	for _, s := range d.Sections {
		if err := insert(s.Heading, s.Body, s.StartLine, s.EndLine); err != nil {
			return fmt.Errorf("index section %s#%s: %w", d.Path, s.Heading, err)
		}
	}
	return nil
}

// searchEntries returns the best rows for ftsExpr that opts lets through.
func searchEntries(db *sql.DB, ftsExpr string, opts QueryOptions) ([]SearchHit, error) {
	limit := opts.Limit
	if limit <= 0 {
		limit = 12
	}
	topicPattern := ""
	if opts.Topic != "" {
		topicPattern = "% " + strings.ToLower(strings.TrimSpace(opts.Topic)) + " %"
	}
	rows, err := db.Query(selectEntries,
		ftsExpr,
		opts.Kind, opts.Kind,
		opts.Status, opts.Status,
		topicPattern, topicPattern,
		limit,
	)
	if err != nil {
		return nil, fmt.Errorf("run fts5 query: %w", err)
	}
	defer func() { _ = rows.Close() }()

	var hits []SearchHit
	for rows.Next() {
		var h SearchHit
		var kindStr, statusStr string
		if err := rows.Scan(
			&h.DocID, &h.Path, &kindStr, &statusStr, &h.Title, &h.Section,
			&h.StartLine, &h.EndLine, &h.Summary, &h.Snippet, &h.Rank,
		); err != nil {
			return nil, fmt.Errorf("scan hit: %w", err)
		}
		h.Kind = Kind(kindStr)
		h.Status = Status(statusStr)
		h.Snippet = compactWhitespace(h.Snippet)
		hits = append(hits, h)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return hits, nil
}

// buildFTSQuery turns an arbitrary developer query string (including paths,
// slash commands like /btw, or snake_case identifiers) into a safe FTS5 query.
func buildFTSQuery(raw string) string {
	var tokens []string
	var cur strings.Builder
	flush := func() {
		if cur.Len() > 0 {
			tok := strings.ToLower(cur.String())
			// Ignore standalone FTS boolean connectors so queries like "foo AND bar" work naturally.
			switch tok {
			case "and", "or":
			case "not", "near":
				tokens = append(tokens, `"`+tok+`"`)
			default:
				tokens = append(tokens, tok+"*")
			}
			cur.Reset()
		}
	}
	for _, r := range raw {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			cur.WriteRune(r)
		} else {
			flush()
		}
	}
	flush()
	return strings.Join(tokens, " AND ")
}

func sliceLines(raw string, startLine, endLine int) string {
	if startLine <= 0 || endLine < startLine {
		return ""
	}
	lines := strings.Split(raw, "\n")
	if startLine > len(lines) {
		return ""
	}
	if endLine > len(lines) {
		endLine = len(lines)
	}
	return strings.Join(lines[startLine-1:endLine], "\n")
}

func compactWhitespace(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

// Citation is a reference to a doc (and optional section) found in code comments.
type Citation struct {
	File     string
	Line     int
	DocPath  string
	Section  string
	inferred bool // An unquoted design topic is a search hint, not an exact heading.
}

var (
	// Matches `docs/path/to/file.md` optionally followed by `, "Section"`, ` "Section"`, or `#anchor`.
	reDocsCite = regexp.MustCompile(`\b(docs/[a-zA-Z0-9._/-]+\.md)(?:#([a-zA-Z0-9_-]+)|[,\s]+"([^"\n]+)")?`)
	// Matches `DESIGN.md` optionally followed by `"Section"`, `, "Section"`, or plain section label inside parens.
	reDesignCite = regexp.MustCompile(`\b(DESIGN\.md)(?:#([a-zA-Z0-9_-]+)|[,\s]+"([^"\n]+)"|[,\s]+([A-Z][a-zA-Z0-9 &/-]{1,40}))?`)
	// Matches `CONTEXT.md`.
	reContextCite = regexp.MustCompile(`\b(CONTEXT\.md)\b`)
)

// ExtractCommentCitations scans Go/TS/JS/CSS comment lines in content for
// references to repository documentation files and optional section names.
func ExtractCommentCitations(relFile, content string) []Citation {
	var out []Citation
	lines := strings.Split(strings.ReplaceAll(content, "\r\n", "\n"), "\n")
	inBlock := false
	for i, line := range lines {
		comment, nextInBlock := extractCommentText(line, inBlock)
		inBlock = nextInBlock
		if comment == "" {
			continue
		}
		lineNum := i + 1

		for _, m := range reDocsCite.FindAllStringSubmatch(comment, -1) {
			sec := m[2]
			if sec == "" {
				sec = m[3]
			}
			out = append(out, Citation{File: relFile, Line: lineNum, DocPath: m[1], Section: sec})
		}
		for _, m := range reDesignCite.FindAllStringSubmatch(comment, -1) {
			sec := m[2]
			if sec == "" {
				sec = m[3]
			}
			if sec == "" {
				sec = strings.TrimSpace(m[4])
			}
			out = append(out, Citation{File: relFile, Line: lineNum, DocPath: m[1], Section: sec, inferred: m[4] != ""})
		}
		if reContextCite.MatchString(comment) {
			out = append(out, Citation{File: relFile, Line: lineNum, DocPath: "CONTEXT.md"})
		}
	}
	return out
}

func extractCommentText(line string, inBlock bool) (string, bool) {
	trimmed := strings.TrimSpace(line)
	if inBlock {
		if end := strings.Index(line, "*/"); end >= 0 {
			return line[:end], false
		}
		return line, true
	}
	if strings.HasPrefix(trimmed, "//") {
		return strings.TrimPrefix(trimmed, "//"), false
	}
	if start := strings.Index(line, "/*"); start >= 0 {
		rest := line[start+2:]
		if end := strings.Index(rest, "*/"); end >= 0 {
			return rest[:end], false
		}
		return rest, true
	}
	// Inline trailing `//` comment outside string literals.
	if idx := findInlineLineComment(line); idx >= 0 {
		return line[idx+2:], false
	}
	return "", false
}

func findInlineLineComment(line string) int {
	var quote byte
	escaped := false
	for i := 0; i < len(line)-1; i++ {
		ch := line[i]
		if quote != 0 {
			if escaped {
				escaped = false
				continue
			}
			if ch == '\\' && quote != '`' {
				escaped = true
				continue
			}
			if ch == quote {
				quote = 0
			}
			continue
		}
		if ch == '"' || ch == '\'' || ch == '`' {
			quote = ch
			continue
		}
		if ch == '/' && line[i+1] == '/' {
			return i
		}
	}
	return -1
}

// ForFile finds all documentation files and sections relevant to relTarget by
// combining frontmatter `covers:` globs and inline code-comment citations.
func (r *Repo) ForFile(relTarget string) ([]FileMatch, error) {
	relTarget = filepath.ToSlash(strings.TrimPrefix(strings.TrimSpace(relTarget), "./"))
	if relTarget == "" {
		return nil, fmt.Errorf("file path is required")
	}

	seen := make(map[string]bool)
	var matches []FileMatch
	add := func(m FileMatch) {
		key := fmt.Sprintf("%s#%s", m.Path, m.Section)
		if seen[key] {
			return
		}
		seen[key] = true
		matches = append(matches, m)
	}

	// 1. Scan inline comment citations if the target file exists in the repo.
	osRoot, err := os.OpenRoot(r.Root)
	if err == nil {
		defer func() { _ = osRoot.Close() }()
		if raw, readErr := osRoot.ReadFile(relTarget); readErr == nil {
			for _, c := range ExtractCommentCitations(relTarget, string(raw)) {
				doc, ok := r.ByPath[c.DocPath]
				if !ok {
					continue
				}
				if c.Section != "" {
					if targetDoc, sec := r.FindSection(doc, c.Section, true); sec != nil {
						add(FileMatch{
							DocID:     targetDoc.Frontmatter.ID,
							Path:      targetDoc.Path,
							Kind:      targetDoc.Frontmatter.Kind,
							Title:     targetDoc.Title,
							Section:   sec.Heading,
							StartLine: sec.StartLine,
							EndLine:   sec.EndLine,
							Reason:    fmt.Sprintf("cited at %s:%d", relTarget, c.Line),
							Summary:   targetDoc.Frontmatter.Summary,
						})
						continue
					}
				}
				add(FileMatch{
					DocID:     doc.Frontmatter.ID,
					Path:      doc.Path,
					Kind:      doc.Frontmatter.Kind,
					Title:     doc.Title,
					StartLine: doc.BodyStart,
					EndLine:   doc.Lines,
					Reason:    fmt.Sprintf("cited at %s:%d", relTarget, c.Line),
					Summary:   doc.Frontmatter.Summary,
				})
			}
		}
	}

	// 2. Match frontmatter `covers:` globs across all docs.
	for _, d := range r.Docs {
		for _, pat := range d.Frontmatter.Covers {
			if MatchGlob(pat, relTarget) {
				add(FileMatch{
					DocID:     d.Frontmatter.ID,
					Path:      d.Path,
					Kind:      d.Frontmatter.Kind,
					Title:     d.Title,
					StartLine: d.BodyStart,
					EndLine:   d.Lines,
					Reason:    fmt.Sprintf("covers: %s", pat),
					Summary:   d.Frontmatter.Summary,
				})
				break
			}
		}
	}

	sort.SliceStable(matches, func(i, j int) bool {
		// Cited sections first, then covers matches, ordered by kind & path.
		ci := strings.HasPrefix(matches[i].Reason, "cited")
		cj := strings.HasPrefix(matches[j].Reason, "cited")
		if ci != cj {
			return ci
		}
		if matches[i].Path != matches[j].Path {
			return matches[i].Path < matches[j].Path
		}
		return matches[i].StartLine < matches[j].StartLine
	})
	return matches, nil
}
