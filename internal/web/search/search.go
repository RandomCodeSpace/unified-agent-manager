// Package search finds words in the conversations of uam's Threads.
package search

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
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"

	_ "modernc.org/sqlite" // The "sqlite" driver, pure Go.
)

// Search across the Threads' conversations reads the Copilot CLI's own
// full-text index (session-store.db, an FTS5 table it keeps up to date),
// read-only: uam builds and keeps no index, and nothing runs between
// searches. One search runs at a time, within timeout.
const (
	timeout         = 2 * time.Second
	maxQuery        = 200
	maxTerms        = 8
	maxRows         = 200
	maxHits         = 30
	maxSnippetRunes = 300
	maxTurnMessage  = 200
	storeFile       = "session-store.db"
	unavailable     = "Search in conversations is unavailable: "
)

// Core is what search needs of the service.
type Core interface {
	// CopilotHome is the Copilot CLI's home, which holds its session store.
	CopilotHome() (string, error)
	Threads() []feature.Thread
}

// Feature searches the conversations of core's Threads.
type Feature struct {
	core Core
	// slot lets one search run at a time.
	slot chan struct{}
}

// New builds the search over core.
func New(core Core) *Feature { return &Feature{core: core, slot: make(chan struct{}, 1)} }

// Routes registers the search's HTTP routes.
func (f *Feature) Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/search", f.handleSearch)
}

// Results are the Threads whose conversation matches a query, best
// first, one hit each. Available is false, with Reason, when the Copilot
// session store cannot be searched.
type Results struct {
	Available bool   `json:"available"`
	Reason    string `json:"reason,omitempty"`
	Hits      []Hit  `json:"hits"`
}

// Hit is a Thread and the matching passage of its conversation.
// Source, in a search of one Thread, says where the passage is: "turn 12",
// or a part of a compaction checkpoint such as "checkpoint overview".
type Hit struct {
	ThreadID string `json:"thread_id"`
	Snippet  []Part `json:"snippet"`
	Source   string `json:"source,omitempty"`
	// Turn, in a search of all Threads, is the turn the passage is in, for a
	// page to open the Thread there; nil when the store does not tell.
	Turn *Turn `json:"turn,omitempty"`
}

// Turn is one row of the CLI's turns: the start of the message that began it,
// and when it ended. A page finds the message by both. The row's number is no
// use to it: a rewind changes what the numbers count.
type Turn struct {
	Message string    `json:"message"`
	EndedAt time.Time `json:"ended_at"`
}

// Part is a run of a passage; Match marks the query's words.
type Part struct {
	Text  string `json:"text"`
	Match bool   `json:"match,omitempty"`
}

// keptCache matches the turns of uam's own messages that keep the prompt cache
// active, which no conversation shows (the Copilot adapter's keptNote).
const keptCache = "UAM kept the cache active%"

// Find finds q in the conversations of uam's Threads, one hit each; with
// conv, the passages of that conversation alone, longer, best first.
func (f *Feature) Find(ctx context.Context, q, conv string) (Results, error) {
	out := Results{Hits: []Hit{}}
	match := ftsQuery(q)
	if match == "" {
		out.Available = true
		return out, nil
	}
	home, err := f.core.CopilotHome()
	if err != nil {
		return out, err
	}
	path := filepath.Join(home, storeFile)
	if _, err := os.Stat(path); errors.Is(err, fs.ErrNotExist) {
		out.Reason = unavailable + "Copilot has not indexed any conversation on this server yet."
		return out, nil
	}
	threads := map[string]string{}
	for _, t := range f.core.Threads() {
		if t.ConversationID != "" {
			threads[t.ConversationID] = t.ID
		}
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	select {
	case f.slot <- struct{}{}:
		defer func() { <-f.slot }()
	case <-ctx.Done():
		return out, feature.Errorf(http.StatusServiceUnavailable, "another search is still running; try again")
	}
	db, err := sql.Open("sqlite", "file:"+(&url.URL{Path: path}).EscapedPath()+"?mode=ro&_pragma=busy_timeout(1000)")
	if err != nil {
		return out, feature.Errorf(http.StatusBadGateway, "could not open Copilot's session store: %s", feature.ShortError(err))
	}
	defer func() { _ = db.Close() }()
	db.SetMaxOpenConns(1)
	query, args := `SELECT session_id, source_type, source_id, snippet(search_index, 0, char(2), char(3), '…', 24)
		FROM search_index WHERE search_index MATCH ? AND content NOT LIKE ? ORDER BY rank LIMIT ?`, []any{match, keptCache, maxRows}
	if conv != "" {
		// 64 tokens is FTS5's longest snippet.
		query, args = `SELECT session_id, source_type, source_id, snippet(search_index, 0, char(2), char(3), '…', 64)
		FROM search_index WHERE search_index MATCH ? AND content NOT LIKE ? AND session_id = ? ORDER BY rank LIMIT ?`, []any{match, keptCache, conv, maxHits}
	}
	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		if ctx.Err() != nil {
			return out, feature.Errorf(http.StatusGatewayTimeout, "the search took too long; try more specific words")
		}
		// The store is Copilot's own: a layout it changed reads as unavailable, not as a failure.
		log.Warn("search in Copilot's session store failed", "error", err)
		out.Reason = unavailable + "Copilot's session store could not be read."
		return out, nil
	}
	defer func() { _ = rows.Close() }()
	seen := map[string]bool{}
	var sources []string // of the hits, for turnsOf
	for rows.Next() && len(out.Hits) < maxHits {
		var session, sourceType, sourceID, snippet sql.NullString
		if err := rows.Scan(&session, &sourceType, &sourceID, &snippet); err != nil {
			return out, feature.Errorf(http.StatusBadGateway, "could not read a search result: %s", feature.ShortError(err))
		}
		id, ok := threads[session.String]
		if !ok || conv == "" && seen[id] {
			continue
		}
		seen[id] = true
		hit := Hit{ThreadID: id, Snippet: snippetParts(snippet.String)}
		if conv != "" {
			hit.Source = passageSource(sourceType.String, sourceID.String)
		}
		out.Hits, sources = append(out.Hits, hit), append(sources, sourceID.String)
	}
	if err := rows.Err(); err != nil && ctx.Err() != nil {
		return out, feature.Errorf(http.StatusGatewayTimeout, "the search took too long; try more specific words")
	}
	out.Available = true
	if conv == "" {
		_ = rows.Close() // the one connection is for turnsOf now
		turnsOf(ctx, db, out.Hits, sources)
	}
	return out, nil
}

// turnsOf names the turn of each hit, whose source_id is in sources: one query
// that finds each row by its unique key. What cannot be read leaves the hit
// without a turn.
func turnsOf(ctx context.Context, db *sql.DB, hits []Hit, sources []string) {
	var values []string
	args := []any{2 * maxTurnMessage}
	for i, source := range sources {
		if at := strings.LastIndex(source, turnMark); at >= 0 {
			if n, err := strconv.Atoi(source[at+len(turnMark):]); err == nil {
				values, args = append(values, "(?, ?, ?)"), append(args, i, source[:at], n)
			}
		}
	}
	if len(values) == 0 {
		return
	}
	// #nosec G202 -- what is joined are placeholders only
	rows, err := db.QueryContext(ctx, `SELECT h.column1, substr(t.user_message, 1, ?), t.timestamp
		FROM (VALUES `+strings.Join(values, ", ")+`) AS h CROSS JOIN turns AS t ON t.session_id = h.column2 AND t.turn_index = h.column3`, args...)
	if err != nil {
		return
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		var i int
		var message, ended sql.NullString
		if rows.Scan(&i, &message, &ended) != nil {
			return
		}
		end, err := time.Parse(time.RFC3339, ended.String)
		if err != nil {
			// SQLite's own time, the column's default, is cut to the second.
			end, err = time.Parse(time.DateTime, ended.String)
			end = end.Add(time.Second)
		}
		if err == nil {
			hits[i].Turn = &Turn{Message: displaytext.Clip(strings.Join(strings.Fields(displaytext.Sanitize(message.String)), " "), maxTurnMessage), EndedAt: end.UTC()}
		}
	}
}

// turnMark parts a turn's source_id into its session and its number.
const turnMark = ":turn:"

// ftsQuery is q as an FTS5 query: each word a quoted string, all required,
// the last one also a prefix, so typing never makes a syntax error. Words
// without a letter or digit are dropped; "" means nothing to search.
func ftsQuery(q string) string {
	if len(q) > maxQuery {
		q = q[:maxQuery]
	}
	var terms []string
	for _, w := range strings.Fields(q) {
		if len(terms) == maxTerms {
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
func snippetParts(snippet string) []Part {
	snippet = strings.Join(strings.Fields(plainSnippet(snippet)), " ")
	var parts []Part
	left := maxSnippetRunes
	add := func(text string, match bool) {
		text = displaytext.SanitizeText(text)
		if text == "" || left <= 0 {
			return
		}
		text = displaytext.Clip(text, left)
		left -= utf8.RuneCountInString(text)
		parts = append(parts, Part{Text: text, Match: match})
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

func (f *Feature) handleSearch(w http.ResponseWriter, r *http.Request) {
	feature.Respond(w, http.StatusOK)(f.Find(r.Context(), r.URL.Query().Get("q"), ""))
}

// passageSource names where a passage is: "turn 12" for a turn (its
// source_id ends ":turn:<index>"), else its source type in words.
func passageSource(sourceType, sourceID string) string {
	if sourceType == "turn" {
		if i := strings.LastIndex(sourceID, turnMark); i >= 0 {
			return "turn " + sourceID[i+len(turnMark):]
		}
	}
	return strings.ReplaceAll(sourceType, "_", " ")
}
