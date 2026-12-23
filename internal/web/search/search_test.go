package search

import (
	"context"
	"database/sql"
	"errors"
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
