package search

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// fakeCore is a service with a Copilot home and some Threads.
type fakeCore struct {
	home    string
	threads []feature.Thread
}

func (c fakeCore) CopilotHome() (string, error) { return c.home, nil }
func (c fakeCore) Threads() []feature.Thread    { return c.threads }

// sessionStore is a Copilot home whose session store, with the CLI's
// search_index layout, holds rows of (session, text).
func sessionStore(t *testing.T, rows ...[2]string) string {
	t.Helper()
	home := t.TempDir()
	db, err := sql.Open("sqlite", filepath.Join(home, storeFile))
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	if _, err := db.Exec(`CREATE VIRTUAL TABLE search_index USING fts5(content, session_id UNINDEXED, source_type UNINDEXED, source_id UNINDEXED)`); err != nil {
		t.Fatal(err)
	}
	for i, r := range rows {
		if _, err := db.Exec(`INSERT INTO search_index VALUES (?, ?, 'turn', ?)`, r[1], r[0], i); err != nil {
			t.Fatal(err)
		}
	}
	return home
}

// A turn in which uam only kept the prompt cache active is none of a
// conversation's. What the agent says after it is in a turn that begins with
// uam's message: a search finds the words, not the message, and the turn goes
// by the owner's message before it.
func TestFindLeavesKeptCachesOut(t *testing.T) {
	t.Parallel()
	said := [][2]string{
		{"Delegate the count.", "Counter is at work."},
		{"UAM kept the cache active", "ok"},
		{"UAM kept the cache active", "Ok."},
		{"UAM kept the cache active", "Ok, the counter said 3, and the cache of the parser has a leak."},
		{"UAM kept the cache active, 3 times. What is this line?", "It is a note."},
	}
	home := turnStore(t, []string{"conv-a"}, len(said), func(_ string, turn int) (string, string) { return said[turn][0], said[turn][1] })
	f := New(fakeCore{home, []feature.Thread{{ID: "a", ConversationID: "conv-a"}}})
	for q, want := range map[string]struct{ text, message string }{
		"counter said":  {"Ok, the counter said 3, and the cache of the parser has a leak.", "Delegate the count."},
		"cache parser":  {"Ok, the counter said 3, and the cache of the parser has a leak.", "Delegate the count."},
		"active times":  {"UAM kept the cache active, 3 times. What is this line? It is a note.", "UAM kept the cache active, 3 times. What is this line?"},
		"kept active":   {"UAM kept the cache active, 3 times. What is this line? It is a note.", "UAM kept the cache active, 3 times. What is this line?"},
		"cache ok":      {"Ok, the counter said 3, and the cache of the parser has a leak.", "Delegate the count."},
		"uam kept leak": {"Ok, the counter said 3, and the cache of the parser has a leak.", "Delegate the count."},
	} {
		for _, conv := range []string{"", "conv-a"} {
			got, err := f.Find(t.Context(), q, conv)
			if err != nil || len(got.Hits) != 1 {
				t.Errorf("search for %q in %q = %+v, %v", q, conv, got, err)
				continue
			}
			var text strings.Builder
			for _, p := range got.Hits[0].Snippet {
				text.WriteString(p.Text)
			}
			if text.String() != want.text {
				t.Errorf("search for %q in %q shows %q", q, conv, text.String())
			}
			if turn := got.Hits[0].Turn; conv == "" && (turn == nil || turn.Message != want.message) {
				t.Errorf("search for %q opens %+v", q, turn)
			}
		}
	}
	home = turnStore(t, []string{"conv-a"}, 1, func(string, int) (string, string) { return "UAM kept the cache active", "The counter said 3." })
	f = New(fakeCore{home, []feature.Thread{{ID: "a", ConversationID: "conv-a"}}})
	if got, err := f.Find(t.Context(), "kept cache", ""); err != nil || len(got.Hits) != 0 {
		t.Errorf("search for uam's own words = %+v, %v", got, err)
	}
	if got, err := f.Find(t.Context(), "said", ""); err != nil || len(got.Hits) != 1 || got.Hits[0].Turn == nil || got.Hits[0].Turn.Message != "" {
		t.Errorf("search without an owner's message = %+v, %v", got, err)
	}
}

func TestFind(t *testing.T) {
	t.Parallel()
	home := sessionStore(t,
		[2]string{"conv-a", "We fixed the flaky redraw test by replaying focus events."},
		[2]string{"conv-a", "The redraw also needed a second pass."},
		[2]string{"conv-b", "Unrelated chat about lunch."},
		[2]string{"outside", "A redraw in a session uam does not know."},
	)
	f := New(fakeCore{home, []feature.Thread{{ID: "a", ConversationID: "conv-a"}, {ID: "b", ConversationID: "conv-b"}, {ID: "not started"}}})

	got, err := f.Find(t.Context(), "flaky redr", "")
	if err != nil || !got.Available || len(got.Hits) != 1 || got.Hits[0].ThreadID != "a" {
		t.Fatalf("search = %+v, %v; want one hit in a", got, err)
	}
	var matched []string
	for _, p := range got.Hits[0].Snippet {
		if p.Match {
			matched = append(matched, p.Text)
		}
	}
	if len(matched) != 2 || matched[0] != "flaky" || matched[1] != "redraw" {
		t.Fatalf("snippet = %+v", got.Hits[0].Snippet)
	}
	// One hit per Thread; sessions uam does not know are left out.
	if got, err := f.Find(t.Context(), "redraw", ""); err != nil || len(got.Hits) != 1 {
		t.Fatalf("redraw = %+v, %v", got, err)
	}
	// Every passage of one conversation.
	if got, err := f.Find(t.Context(), "redraw", "conv-a"); err != nil || len(got.Hits) != 2 || got.Hits[0].Source != "turn" {
		t.Fatalf("redraw in conv-a = %+v, %v", got, err)
	}
	// Syntax never reaches FTS5 as such.
	for _, q := range []string{`"unclosed`, `AND OR NOT`, `lunch)*`, `-- ;`, `NEAR(`} {
		if _, err := f.Find(t.Context(), q, ""); err != nil {
			t.Fatalf("query %q: %v", q, err)
		}
	}
	if got, _ := f.Find(t.Context(), `lunch)*`, ""); len(got.Hits) != 1 || got.Hits[0].ThreadID != "b" {
		t.Fatalf("lunch = %+v", got)
	}
}

// turnStore is a Copilot home whose session store holds n turns of each
// conversation, as the CLI keeps them: a row in turns and one in search_index.
func turnStore(tb testing.TB, convs []string, n int, text func(conv string, turn int) (message, reply string)) string {
	tb.Helper()
	home := tb.TempDir()
	db, err := sql.Open("sqlite", filepath.Join(home, storeFile))
	if err != nil {
		tb.Fatal(err)
	}
	defer func() { _ = db.Close() }()
	tx, err := db.Begin()
	if err != nil {
		tb.Fatal(err)
	}
	exec := func(query string, args ...any) {
		tb.Helper()
		if _, err := tx.Exec(query, args...); err != nil {
			tb.Fatal(err)
		}
	}
	exec(`CREATE VIRTUAL TABLE search_index USING fts5(content, session_id UNINDEXED, source_type UNINDEXED, source_id UNINDEXED)`)
	exec(`CREATE TABLE turns (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, turn_index INTEGER NOT NULL,
		user_message TEXT, assistant_response TEXT, timestamp TEXT DEFAULT (datetime('now')), UNIQUE(session_id, turn_index))`)
	at := time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)
	for turn := range n {
		for _, conv := range convs {
			message, reply := text(conv, turn)
			exec(`INSERT INTO turns (session_id, turn_index, user_message, assistant_response, timestamp) VALUES (?, ?, ?, ?, ?)`,
				conv, turn, message, reply, at.Add(time.Duration(turn)*time.Minute).Format("2006-01-02T15:04:05.000Z"))
			exec(`INSERT INTO search_index VALUES (?, ?, 'turn', ?)`, message+"\n"+reply, conv, fmt.Sprintf("%s:turn:%d", conv, turn))
		}
	}
	if err := tx.Commit(); err != nil {
		tb.Fatal(err)
	}
	return home
}

// A hit names the turn it is in: the start of its message and when it ended,
// which tell a page where to open the Thread. A passage of a checkpoint, a turn
// the store has no row of, and a store without the table have none.
func TestFindNamesTheTurn(t *testing.T) {
	t.Parallel()
	home := turnStore(t, []string{"conv-a", "conv-b", "conv-c", "conv-d"}, 3, func(conv string, turn int) (string, string) {
		if conv == "conv-a" && turn == 1 {
			return "Please fix the\x1b[31m redraw\n" + strings.Repeat("long ", 200), "Done."
		}
		return fmt.Sprintf("message %d", turn), "nothing to see"
	})
	open := func() *sql.DB {
		db, err := sql.Open("sqlite", filepath.Join(home, storeFile))
		if err != nil {
			t.Fatal(err)
		}
		return db
	}
	db := open()
	for _, q := range []string{
		`INSERT INTO search_index VALUES ('a redraw checkpoint', 'conv-b', 'checkpoint_overview', 'conv-b:checkpoint:1')`,
		`INSERT INTO search_index VALUES ('a redraw turn that is gone', 'conv-c', 'turn', 'conv-c:turn:9')`,
		`INSERT INTO turns (session_id, turn_index, user_message, timestamp) VALUES ('conv-d', 7, 'the redraw at an odd time', '2026-12-02 09:30:15')`,
		`INSERT INTO search_index VALUES ('the redraw at an odd time', 'conv-d', 'turn', 'conv-d:turn:7')`,
	} {
		if _, err := db.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	_ = db.Close()
	f := New(fakeCore{home, []feature.Thread{{ID: "a", ConversationID: "conv-a"}, {ID: "b", ConversationID: "conv-b"}, {ID: "c", ConversationID: "conv-c"}, {ID: "d", ConversationID: "conv-d"}}})
	turns := func() map[string]*Turn {
		t.Helper()
		got, err := f.Find(t.Context(), "redraw", "")
		if err != nil || !got.Available || len(got.Hits) != 4 {
			t.Fatalf("search = %+v, %v", got, err)
		}
		out := map[string]*Turn{}
		for _, h := range got.Hits {
			out[h.ThreadID] = h.Turn
		}
		return out
	}
	got := turns()
	if a := got["a"]; a == nil || !strings.HasPrefix(a.Message, "Please fix the redraw long long") || len(a.Message) > maxTurnMessage+4 || !a.EndedAt.Equal(time.Date(2026, 12, 1, 8, 1, 0, 0, time.UTC)) {
		t.Fatalf("turn of a = %+v", a)
	}
	if d := got["d"]; d == nil || d.Message != "the redraw at an odd time" || !d.EndedAt.Equal(time.Date(2026, 12, 2, 9, 30, 16, 0, time.UTC)) {
		t.Fatalf("turn of d = %+v", d)
	}
	if got["b"] != nil || got["c"] != nil {
		t.Fatalf("turns of b and c = %+v, %+v", got["b"], got["c"])
	}
	// A layout the CLI changed costs the place, not the search.
	db = open()
	if _, err := db.Exec(`DROP TABLE turns`); err != nil {
		t.Fatal(err)
	}
	_ = db.Close()
	if got := turns(); got["a"] != nil {
		t.Fatalf("without the table: %+v", got["a"])
	}
}

// BenchmarkFind searches 200 conversations of 500 turns for a word that is in
// each: 30 Threads are found, and their turns looked up.
func BenchmarkFind(b *testing.B) {
	var convs []string
	var threads []feature.Thread
	for i := range 200 {
		conv := fmt.Sprintf("conv-%03d", i)
		convs, threads = append(convs, conv), append(threads, feature.Thread{ID: fmt.Sprintf("t%d", i), ConversationID: conv})
	}
	home := turnStore(b, convs, 500, func(conv string, turn int) (string, string) {
		words := strings.Repeat(fmt.Sprintf("word%d and %s follow. ", turn%97, conv), 12)
		if turn%50 == 7 {
			words += "The flaky redraw is here."
		}
		return "message " + words, "reply " + words
	})
	f := New(fakeCore{home, threads})
	for b.Loop() {
		if got, err := f.Find(b.Context(), "flaky redraw", ""); err != nil || len(got.Hits) != maxHits {
			b.Fatalf("%d hits, %v", len(got.Hits), err)
		}
	}
}

// A second search waits for the first, and says so when it waited too long.
func TestOneSearchAtATime(t *testing.T) {
	t.Parallel()
	f := New(fakeCore{home: sessionStore(t)})
	f.slot <- struct{}{}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Millisecond)
	defer cancel()
	_, err := f.Find(ctx, "redraw", "")
	var busy *feature.Error
	if !errors.As(err, &busy) || busy.Status != http.StatusServiceUnavailable || !strings.Contains(busy.Message, "another search") {
		t.Fatalf("a search during another = %v", err)
	}
	<-f.slot
	if got, err := f.Find(t.Context(), "redraw", ""); err != nil || !got.Available {
		t.Fatalf("the next search = %+v, %v", got, err)
	}
}

// A passage is Markdown; what a search shows of it is plain text, the matched
// words still marked.
func TestSnippetDropsMarkdown(t *testing.T) {
	for in, want := range map[string]string{
		"## The \x02redraw\x03\n\n- **Fixed** the \x02redraw\x03 test":        "The [redraw] Fixed the [redraw] test",
		"…## Cause\n> - [x] ran `go test ./...` *twice*":                      "…Cause ran go test ./... twice",
		"see [the **\x02redraw\x03** notes](docs/redraw.md), ~~old~~":         "see the [redraw] notes, old",
		"**\x02redraw\x03** and ![shot](a.png \"t\") and [cut](https://exam…": "[redraw] and shot and cut",
		"```go\nx := a * b * c\n```\nin snake_case_name 2 * 3 * 4":            "x := a * b * c in snake_case_name 2 * 3 * 4",
		"| Test | Result |\n| --- | :-: |\n| \x02redraw\x03 | ok |":           "Test | Result [redraw] | ok",
		"glob `internal/**/*.go` and **bold**, a - b":                         "glob internal/**/*.go and bold, a - b",
		"cut `code **here":           "cut code **here",
		"1. First\n* * *\n2. Second": "1. First 2. Second",
	} {
		var got strings.Builder
		for _, p := range snippetParts(in) {
			if p.Match {
				got.WriteString("[" + p.Text + "]")
			} else {
				got.WriteString(p.Text)
			}
		}
		if got.String() != want {
			t.Errorf("snippet of %q\n got %q\nwant %q", in, got.String(), want)
		}
	}
}

func TestFindWithoutAStore(t *testing.T) {
	t.Parallel()
	got, err := New(fakeCore{home: t.TempDir()}).Find(t.Context(), "anything", "")
	if err != nil || got.Available || got.Reason == "" || got.Hits == nil {
		t.Fatalf("search without a store = %+v, %v", got, err)
	}
}

func TestPassageSource(t *testing.T) {
	t.Parallel()
	if got := passageSource("turn", "abc:turn:12"); got != "turn 12" {
		t.Fatalf("source = %q", got)
	}
	if got := passageSource("checkpoint_overview", "abc:checkpoint:1"); got != "checkpoint overview" {
		t.Fatalf("source = %q", got)
	}
}
