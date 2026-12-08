// Package mindmap builds a map of how the owner thinks from the prompts they
// typed to coding agents: thought units (principle, preference, decision…)
// grouped into concepts under themes.
//
// The pipeline: Ingest stores masked prompts; Plan writes batch files for the
// run Thread to extract thought units from; Apply validates each output,
// matches every unit to existing concepts with the injected Judge and creates
// inbox cards whose recommended option is applied at once; explain batches
// give changed-mind and tension cards a short written account; SaveNote
// queues the owner's own words on a card for the next run to read.
//
// The store holds the owner's prompts, so its folder and file are owner-only.
package mindmap

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"sync"

	_ "modernc.org/sqlite" // The "sqlite" driver, pure Go.
)

const schema = `
create table if not exists prompts(
  id text primary key,          -- from the caller, stable across re-ingests
  agent text not null,          -- who answered, as the caller names it; "me" for a note
  thread_id text not null,
  thread_title text,
  project text,
  ts text not null,             -- ISO 8601 UTC
  text text not null,           -- secrets masked
  context text,                 -- tail of the agent message this prompt answered, secrets masked
  dedupe_key text not null,
  run_id integer                -- set once a run has processed it
);
create index if not exists prompts_thread on prompts(thread_id);
create index if not exists prompts_dedupe on prompts(dedupe_key);
create table if not exists duplicates(id text primary key);  -- prompt ids skipped because their text is stored already

create table if not exists runs(
  id integer primary key, started text not null, finished text, provider text, model text, thread_id text,
  status text not null,          -- open | complete | partial
  budget integer, prompts integer default 0, calls integer default 0, cards integer default 0, auto_applied integer default 0,
  match_model text, match_calls integer not null default 0
);
create table if not exists batches(id text primary key, run_id integer not null, prompt_ids text not null, status text not null,  -- planned | applied | failed
  kind text not null default 'extract');  -- extract (prompt ids) | explain (card ids)
create table if not exists concepts(
  id text primary key, label text not null, theme text not null, kind text not null,
  scope text not null, project text, status text not null,   -- active | rejected | held (one thought so far: no card, not on the map)
  promoted integer not null default 0,                       -- 1 promoted, -1 never
  created_run integer,
  near text                                                  -- held: the weak match its new card offers to merge into
);
create table if not exists units(
  id integer primary key, prompt_id text not null, run_id integer not null, statement text not null,
  kind text not null, quote text not null, concept_id text,
  theme text not null default 'work', scope text not null default 'global', label text,
  status text not null           -- queued (not judged yet) | attached | held | project | ignored | pending
);
create index if not exists units_concept on units(concept_id);
create index if not exists units_status on units(status);
create table if not exists links(a text not null, b text not null, kind text not null, primary key(a, b, kind));
create virtual table if not exists concept_fts using fts5(id unindexed, body, tokenize='porter');
create table if not exists shifts(unit_id integer primary key, concept_id text not null);
create table if not exists cards(
  id integer primary key, run_id integer not null, type text not null,
  unit_ids text not null,        -- JSON list
  concept_id text,               -- concept (new) / target (merge, shift, promote) / side a (tension)
  other_id text,                 -- suggested merge target (new) / side b (tension)
  statement text not null, options text not null, recommended text not null, confidence real not null,
  answer text, applied text, locked integer not null default 0,
  note text,                     -- the owner's free-text clarification, masked; also queued as a prompt
  explanation text               -- JSON {what_happened, decide} written by the run's model (shift / tension)
);
`

// Store is the mind map's database. It is safe for concurrent use.
type Store struct {
	db *sql.DB
	// runMu serializes Plan and Apply so no thought is judged twice; reads and
	// answers never take it.
	runMu sync.Mutex
	// Mask replaces secrets in texts before a note is stored. A nil Mask or an
	// error stores nothing.
	Mask func(ctx context.Context, texts []string) ([]string, error)
}

// Open opens (or creates) dir/mindmap.db; dir is created owner-only.
func Open(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "mindmap.db")
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0o600) // #nosec G304 -- UAM's own directory and file name.
	if err != nil {
		return nil, err
	}
	_ = f.Close()
	if err := os.Chmod(path, 0o600); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", "file:"+(&url.URL{Path: path}).EscapedPath()+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)")
	if err != nil {
		return nil, err
	}
	// One connection: writes are short transactions, and a second pooled
	// connection would only meet SQLITE_BUSY.
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(schema); err != nil {
		_ = db.Close()
		return nil, err
	}
	return &Store{db: db}, nil
}

// Close closes the database.
func (s *Store) Close() error { return s.db.Close() }

// q is what both *sql.DB and *sql.Tx offer; steps take it so callers choose the transaction.
type q interface {
	Exec(query string, args ...any) (sql.Result, error)
	Query(query string, args ...any) (*sql.Rows, error)
	QueryRow(query string, args ...any) *sql.Row
}

// inTx runs fn in one short write transaction.
func (s *Store) inTx(fn func(tx *sql.Tx) error) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

// strs reads a one-column result.
func strs(db q, query string, args ...any) ([]string, error) {
	rows, err := db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var out []string
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			return nil, err
		}
		out = append(out, s)
	}
	return out, rows.Err()
}

func count(db q, query string, args ...any) (n int, err error) {
	err = db.QueryRow(query, args...).Scan(&n)
	return
}

// Errors the read and answer methods return, for HTTP status mapping.
var (
	ErrNoCard      = errors.New("no such card")
	ErrLocked      = errors.New("card is locked; change the concept from the map instead")
	ErrBadOption   = errors.New("unknown option")
	ErrNoteTooLong = fmt.Errorf("note longer than %d characters", noteChars)
)
