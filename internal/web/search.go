package web

import (
	"context"
	"database/sql"
	"errors"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"

	_ "modernc.org/sqlite" // The "sqlite" driver, pure Go.
)

// Search across the Threads' conversations reads the Copilot CLI's own
// full-text index (session-store.db, an FTS5 table it keeps up to date),
// read-only: uam builds and keeps no index, and nothing runs between
// searches. One search runs at a time, within searchTimeout.
const (
	searchTimeout     = 2 * time.Second
	maxSearchQuery    = 200
	maxSearchTerms    = 8
	maxSearchRows     = 200
	maxSearchHits     = 30
	maxSnippetRunes   = 300
	sessionStoreFile  = "session-store.db"
	searchUnavailable = "Search in conversations is unavailable: "
)

// SearchResults are the Threads whose conversation matches a query, best
// first, one hit each. Available is false, with Reason, when the Copilot
// session store cannot be searched.
type SearchResults struct {
	Available bool        `json:"available"`
	Reason    string      `json:"reason,omitempty"`
	Hits      []SearchHit `json:"hits"`
}

// SearchHit is a Thread and the matching passage of its conversation.
// Source, in a search of one Thread, says where the passage is: "turn 12",
// or a part of a compaction checkpoint such as "checkpoint overview".
type SearchHit struct {
	ThreadID string        `json:"thread_id"`
	Snippet  []SnippetPart `json:"snippet"`
	Source   string        `json:"source,omitempty"`
}

// SnippetPart is a run of a passage; Match marks the query's words.
type SnippetPart struct {
	Text  string `json:"text"`
	Match bool   `json:"match,omitempty"`
}

// SearchThreads finds q in the conversations of uam's Threads.
func (m *Manager) SearchThreads(ctx context.Context, q string) (SearchResults, error) {
	return m.searchStore(ctx, q, "")
}

// searchStore finds q in the conversations of uam's Threads, one hit each;
// with conv, the passages of that conversation alone, longer, best first.
func (m *Manager) searchStore(ctx context.Context, q, conv string) (SearchResults, error) {
	out := SearchResults{Hits: []SearchHit{}}
	match := ftsQuery(q)
	if match == "" {
		out.Available = true
		return out, nil
	}
	scope, err := m.configurationScope("")
	if err != nil {
		return out, err
	}
	path := filepath.Join(scope.base, sessionStoreFile)
	if _, err := os.Stat(path); errors.Is(err, fs.ErrNotExist) {
		out.Reason = searchUnavailable + "Copilot has not indexed any conversation on this server yet."
		return out, nil
	}
	threads := map[string]string{}
	m.mu.Lock()
	if m.searchSlot == nil {
		m.searchSlot = make(chan struct{}, 1)
	}
	slot := m.searchSlot
	for _, s := range m.sessions {
		if !s.removed && s.convID != "" {
			threads[s.convID] = s.id
		}
	}
	m.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, searchTimeout)
	defer cancel()
	select {
	case slot <- struct{}{}:
		defer func() { <-slot }()
	case <-ctx.Done():
		return out, newError(http.StatusServiceUnavailable, "another search is still running; try again")
	}
	db, err := sql.Open("sqlite", "file:"+(&url.URL{Path: path}).EscapedPath()+"?mode=ro&_pragma=busy_timeout(1000)")
	if err != nil {
		return out, newError(http.StatusBadGateway, "could not open Copilot's session store: %s", shortError(err))
	}
	defer func() { _ = db.Close() }()
	db.SetMaxOpenConns(1)
	query, args := `SELECT session_id, source_type, source_id, snippet(search_index, 0, char(2), char(3), '…', 24)
		FROM search_index WHERE search_index MATCH ? ORDER BY rank LIMIT ?`, []any{match, maxSearchRows}
	if conv != "" {
		// 64 tokens is FTS5's longest snippet.
		query, args = `SELECT session_id, source_type, source_id, snippet(search_index, 0, char(2), char(3), '…', 64)
		FROM search_index WHERE search_index MATCH ? AND session_id = ? ORDER BY rank LIMIT ?`, []any{match, conv, maxSearchHits}
	}
	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		if ctx.Err() != nil {
			return out, newError(http.StatusGatewayTimeout, "the search took too long; try more specific words")
		}
		// The store is Copilot's own: a layout it changed reads as unavailable, not as a failure.
		log.Warn("search in Copilot's session store failed", "err", err)
		out.Reason = searchUnavailable + "Copilot's session store could not be read."
		return out, nil
	}
	defer func() { _ = rows.Close() }()
	seen := map[string]bool{}
	for rows.Next() && len(out.Hits) < maxSearchHits {
		var session, sourceType, sourceID, snippet sql.NullString
		if err := rows.Scan(&session, &sourceType, &sourceID, &snippet); err != nil {
			return out, newError(http.StatusBadGateway, "could not read a search result: %s", shortError(err))
		}
		id, ok := threads[session.String]
		if !ok || conv == "" && seen[id] {
			continue
		}
		seen[id] = true
		hit := SearchHit{ThreadID: id, Snippet: snippetParts(snippet.String)}
		if conv != "" {
			hit.Source = searchSource(sourceType.String, sourceID.String)
		}
		out.Hits = append(out.Hits, hit)
	}
	if err := rows.Err(); err != nil && ctx.Err() != nil {
		return out, newError(http.StatusGatewayTimeout, "the search took too long; try more specific words")
	}
	out.Available = true
	return out, nil
}

// ftsQuery is q as an FTS5 query: each word a quoted string, all required,
// the last one also a prefix, so typing never makes a syntax error. Words
// without a letter or digit are dropped; "" means nothing to search.
func ftsQuery(q string) string {
	if len(q) > maxSearchQuery {
		q = q[:maxSearchQuery]
	}
	var terms []string
	for _, w := range strings.Fields(q) {
		if len(terms) == maxSearchTerms {
			break
		}
		if strings.IndexFunc(w, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }) < 0 {
			continue
		}
		terms = append(terms, `"`+strings.ReplaceAll(w, `"`, `""`)+`"`)
	}
	if len(terms) == 0 {
		return ""
	}
	terms[len(terms)-1] += "*"
	return strings.Join(terms, " ")
}

var (
	// A line that only draws: a code fence, a rule or a table's second row.
	markdownRule = regexp.MustCompile(`^\s*(?:(?:` + "```" + `|~~~)[\w+.-]*|[\s|:*_=-]{3,})\s*$`)
	// A line's heading, quote, bullet and task marks, also where a snippet starts in it.
	markdownLead = regexp.MustCompile(`^(\s*…?)\s*(?:(?:#{1,6}|>|[-*+](?:\s+\[[ xX]\])?)\s+)+`)
	// A link or image, also one the snippet cuts in its address.
	markdownLink = regexp.MustCompile(`!?\[([^\]]*)\]\([^)]*(?:\)|$)`)
	markdownBold = regexp.MustCompile(`(?:\*\*|~~)(\S(?:.*?\S)?)(?:\*\*|~~)`)
	markdownItal = regexp.MustCompile(`(^|[\s(\x02])[*_](\S(?:[^*_]*\S)?)[*_]($|[\s).,:;!?\x03])`)
)

// plainSnippet is a passage of Markdown as text: its marks dropped, what
// stands in code ticks left as written.
func plainSnippet(snippet string) string {
	var out []string
	for line := range strings.Lines(snippet) {
		line = strings.TrimRight(line, "\r\n")
		if markdownRule.MatchString(line) {
			continue
		}
		line = strings.Trim(strings.TrimSpace(markdownLead.ReplaceAllString(line, "$1")), "|")
		runs := strings.Split(line, "`")
		for i := range runs {
			// An odd run is code, unless the snippet cuts its other tick off.
			if i%2 == 1 && len(runs)%2 == 1 {
				continue
			}
			runs[i] = markdownLink.ReplaceAllString(runs[i], "$1")
			runs[i] = markdownBold.ReplaceAllString(runs[i], "$1")
			runs[i] = markdownItal.ReplaceAllString(runs[i], "$1$2$3")
		}
		out = append(out, strings.Join(runs, ""))
	}
	return strings.Join(out, " ")
}

// snippetParts splits a snippet marked with \x02…\x03 into its runs, made
// plain and safe to show, on one line and at most maxSnippetRunes long.
func snippetParts(snippet string) []SnippetPart {
	snippet = strings.Join(strings.Fields(plainSnippet(snippet)), " ")
	var parts []SnippetPart
	left := maxSnippetRunes
	add := func(text string, match bool) {
		text = displaytext.SanitizeText(text)
		if text == "" || left <= 0 {
			return
		}
		text = clipRunes(text, left)
		left -= utf8.RuneCountInString(text)
		parts = append(parts, SnippetPart{Text: text, Match: match})
	}
	for i, run := range strings.Split(snippet, "\x02") {
		matched, rest, ok := strings.Cut(run, "\x03")
		if i == 0 || !ok {
			add(run, false)
			continue
		}
		add(matched, true)
		add(rest, false)
	}
	return parts
}

func (s *Server) handleSearch(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.SearchThreads(r.Context(), r.URL.Query().Get("q")))
}

// searchSource names where a passage is: "turn 12" for a turn (its
// source_id ends ":turn:<index>"), else its source type in words.
func searchSource(sourceType, sourceID string) string {
	if sourceType == "turn" {
		if i := strings.LastIndex(sourceID, ":turn:"); i >= 0 {
			return "turn " + sourceID[i+len(":turn:"):]
		}
	}
	return strings.ReplaceAll(sourceType, "_", " ")
}
