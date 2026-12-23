package web

import (
	"database/sql"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
)

// sessionStore writes a Copilot session store under a fresh COPILOT_HOME,
// with the CLI's search_index layout, holding rows of (session, text).
func sessionStore(t *testing.T, rows ...[2]string) {
	t.Helper()
	home := t.TempDir()
	t.Setenv("COPILOT_HOME", home)
	db, err := sql.Open("sqlite", filepath.Join(home, "session-store.db"))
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
}

// The search itself is tested in its package. This is what uam gives it: the
// Threads it has, by conversation, behind sign-in.
func TestSearchRoute(t *testing.T) {
	sessionStore(t, [2]string{"conv-a", "The redraw test."}, [2]string{"conv-b", "Another redraw."}, [2]string{"outside", "A redraw elsewhere."})
	ts := newTestServer(t, ServerConfig{})
	if w := ts.do(http.MethodGet, "/api/search?q=redraw", ""); w.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated search = %d", w.Code)
	}
	a, _ := createSession(t, ts.m, ts.prov)
	b, _ := createSession(t, ts.m, ts.prov)
	setSession(ts.m, a.ID, func(s *webSession) { s.convID = "conv-a" })
	setSession(ts.m, b.ID, func(s *webSession) { s.convID, s.removed = "conv-b", true })
	w := ts.do(http.MethodGet, "/api/search?q=redraw", "", withCookie(ts))
	setSession(ts.m, b.ID, func(s *webSession) { s.removed = false })
	want := `{"available":true,"hits":[{"thread_id":"` + a.ID + `","snippet":[{"text":"The "},{"text":"redraw","match":true},{"text":" test."}]}]}`
	if w.Code != http.StatusOK || strings.TrimSpace(w.Body.String()) != want {
		t.Fatalf("search = %d %s\nwant %s", w.Code, w.Body, want)
	}
}
