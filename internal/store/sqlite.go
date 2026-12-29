package store

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"syscall"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"modernc.org/sqlite"
)

// Keep the web record as a unit. A queue, its receipt and its turn state
// must change together. Keys are the same as in the portable JSON format.
const databaseVersion = 1

// Result codes of SQLite.
const (
	sqliteFull         = 13         // SQLITE_FULL
	sqliteIOErrShmSize = 10 | 19<<8 // SQLITE_IOERR_SHMSIZE
	sqliteIOErrShmOpen = 10 | 18<<8 // SQLITE_IOERR_SHMOPEN
)

const schema = `
 CREATE TABLE state (kind TEXT NOT NULL, name TEXT NOT NULL, value BLOB NOT NULL,
   PRIMARY KEY(kind,name)) WITHOUT ROWID;
 CREATE TABLE threads (name TEXT PRIMARY KEY, value BLOB NOT NULL);
 CREATE TABLE records (path TEXT NOT NULL, seq INTEGER NOT NULL, data BLOB NOT NULL,
   PRIMARY KEY(path,seq));
 CREATE TABLE invalid_threads (name TEXT NOT NULL,value BLOB NOT NULL,reason TEXT NOT NULL);
 CREATE TABLE migration (path TEXT PRIMARY KEY, destination TEXT NOT NULL, digest BLOB NOT NULL);
 PRAGMA user_version=1;`

// sqlDriver is another one only in the tests that let statements fail.
var sqlDriver = "sqlite"

type Records struct {
	db  *sql.DB
	tx  *sql.Tx // only for the duration of an UpdateSessions callback
	dir string
	// step is called at each step of an import (OpenReporting); nil: nobody asks.
	step func()
}

// threadCache keeps the decoded rows of the table threads, so a load decodes
// only what changed. Its users get copies.
type threadCache struct {
	// mu is held for a whole transaction, with its commit, and taken before the
	// connection.
	mu sync.Mutex
	// rows are all threads that this version can read; nil: not read yet.
	rows map[string]SessionRecord
	// version is SQLite's data_version of rows. Only the writes of another
	// connection change it.
	version int64
	// changed are the threads that the transaction under way wrote; nil: deleted.
	changed map[string]*SessionRecord
}

// transact is write for the settings and the threads.
func (s *Store) transact(fn func(*sql.Tx) error) error {
	c := &s.threads
	c.mu.Lock()
	defer c.mu.Unlock()
	c.changed = map[string]*SessionRecord{}
	defer func() { c.changed = nil }()
	if err := s.records.write(fn); err != nil {
		c.rows = nil // what a failed commit leaves is read again
		return err
	}
	if c.rows != nil {
		for name, rec := range c.changed {
			if rec == nil {
				delete(c.rows, name)
			} else {
				c.rows[name] = *rec
			}
		}
	}
	return nil
}

func (s *Store) Records() *Records {
	if s == nil {
		return nil
	}
	return s.records
}

// Damage says what is wrong with the pages of the database, "" for nothing.
// SQLite itself tells of a damaged page only when something reads it. This
// reads the whole file, with a connection of its own, so the service goes on.
func (r *Records) Damage(ctx context.Context) (string, error) {
	if r == nil {
		return "", nil
	}
	db, err := connect(filepath.Join(r.dir, DatabaseName), true)
	if err != nil {
		return "", err
	}
	defer func() { _ = db.Close() }()
	var found string
	err = db.QueryRowContext(ctx, "PRAGMA quick_check(1)").Scan(&found)
	return strings.TrimPrefix(found, "ok"), err
}

func (s *Store) Close() error {
	if s.records == nil {
		return nil
	}
	return s.records.db.Close()
}

// connect opens the database at path. pragmas are for every connection to it,
// before its first read.
func connect(path string, readOnly bool, pragmas ...string) (*sql.DB, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	q := url.Values{"_pragma": append([]string{"busy_timeout(5000)"}, pragmas...)}
	if readOnly {
		q.Set("mode", "ro")
	} else {
		q.Set("mode", "rw")
		q.Add("_pragma", "synchronous(FULL)")
		// Deleted text must not stay readable in unused pages.
		q.Add("_pragma", "secure_delete(ON)")
		q.Set("_txlock", "immediate")
	}
	uri := url.URL{Scheme: "file", Path: abs, RawQuery: q.Encode()}
	db, err := sql.Open(sqlDriver, uri.String())
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	return db, nil
}

// BootSettings must also work before the first daemon start. It must not
// migrate data, create keys or apply a pending restore.
func BootSettings(path string) ([]byte, error) {
	if _, err := os.Lstat(path); errors.Is(err, fs.ErrNotExist) {
		return os.ReadFile(filepath.Join(filepath.Dir(path), LegacyName))
	}
	db, err := connect(path, true)
	if err != nil {
		return nil, err
	}
	defer func() { _ = db.Close() }()
	var data []byte
	err = db.QueryRow("SELECT value FROM state WHERE kind='config' AND name=''").Scan(&data)
	return data, err
}

// change is write for the service: the records of a newer version's state stay
// as they are.
func (r *Records) change(fn func(*sql.Tx) error) error {
	return r.write(func(tx *sql.Tx) error {
		if r.tx == nil {
			if err := writable(tx); err != nil {
				return err
			}
		}
		return fn(tx)
	})
}

// writable is ErrReadOnly when a newer version wrote the state.
func writable(tx *sql.Tx) error {
	var version int
	err := tx.QueryRow("SELECT json_extract(CAST(value AS TEXT),'$.schema_version') FROM state WHERE kind='config' AND name=''").Scan(&version)
	if err == nil && version > CurrentSchemaVersion {
		err = ErrReadOnly
	}
	return err
}

func (r *Records) write(fn func(*sql.Tx) error) error {
	if r.tx != nil {
		return fn(r.tx)
	}
	tx, err := r.db.Begin()
	if err != nil {
		return noSpace(err)
	}
	defer func() { _ = tx.Rollback() }()
	if err = fn(tx); err != nil {
		return noSpace(err)
	}
	if err = atomicfile.Failure(filepath.Join(r.dir, DatabaseName)); err != nil {
		return err
	}
	return noSpace(tx.Commit())
}

// noIndexFile reports that SQLite could not make the file for the index of its
// write-ahead log, as on a full disk.
func noIndexFile(err error) bool {
	var e *sqlite.Error
	return errors.As(err, &e) && (e.Code() == sqliteFull || e.Code() == sqliteIOErrShmSize || e.Code() == sqliteIOErrShmOpen)
}

// noSpace gives SQLite's error of a full disk the cause that a write of a file
// has, so the owner reads the same reason.
func noSpace(err error) error {
	var e *sqlite.Error
	if errors.As(err, &e) && e.Code()&0xff == sqliteFull {
		return fmt.Errorf("%w: %w", err, syscall.ENOSPC)
	}
	return err
}

type queryer interface {
	Query(string, ...any) (*sql.Rows, error)
	QueryRow(string, ...any) *sql.Row
}

// eachRow puts every row of a query in dest, in turn, and calls take for it.
func eachRow(q queryer, dest []any, take func() error, query string, args ...any) error {
	rows, err := q.Query(query, args...)
	if err != nil {
		return err
	}
	defer func() { _ = rows.Close() }()
	for rows.Next() {
		if err := rows.Scan(dest...); err != nil {
			return err
		}
		if err := take(); err != nil {
			return err
		}
	}
	return rows.Err()
}

// Split the growing maps into keyed rows. Other fields, including unknown
// ones, retain their original names and JSON representation.
var configMaps = []string{"web_projects", "web_routines", "web_account_links", "web_forks", "web_gitlab", "web_message_pairs", "web_branches"}
var usageMaps = []string{"days", "copilot_sessions"}

func writeMaps(tx *sql.Tx, kind string, data []byte, fields []string) error {
	var root map[string]json.RawMessage
	if err := json.Unmarshal(data, &root); err != nil {
		return err
	}
	if root == nil {
		return errors.New("expected an object")
	}
	for _, field := range fields {
		var entries map[string]json.RawMessage
		if raw, ok := root[field]; ok {
			if err := json.Unmarshal(raw, &entries); err != nil {
				return err
			}
			if entries != nil {
				root[field] = json.RawMessage("{}")
			}
		}
		var removed []string
		var key string
		var old []byte
		if err := eachRow(tx, []any{&key, &old}, func() error {
			if v, ok := entries[key]; !ok {
				removed = append(removed, key)
			} else if bytes.Equal(v, old) {
				delete(entries, key)
			}
			return nil
		}, "SELECT name,value FROM state WHERE kind=?", field); err != nil {
			return err
		}
		for _, key := range removed {
			if _, err := tx.Exec("DELETE FROM state WHERE kind=? AND name=?", field, key); err != nil {
				return err
			}
		}
		for key, v := range entries {
			if _, err := tx.Exec("INSERT OR REPLACE INTO state VALUES(?,?,?)", field, key, []byte(v)); err != nil {
				return err
			}
		}
	}
	base, err := json.Marshal(root)
	if err != nil {
		return err
	}
	_, err = tx.Exec("INSERT OR REPLACE INTO state VALUES(?, '', ?)", kind, base)
	return err
}

// readRows gives the values of a query by their names.
func readRows(q queryer, query string, args ...any) (map[string]json.RawMessage, error) {
	entries := map[string]json.RawMessage{}
	var name string
	var value []byte
	err := eachRow(q, []any{&name, &value}, func() error {
		entries[name] = value
		return nil
	}, query, args...)
	return entries, err
}

func readMaps(q queryer, kind string, fields []string) ([]byte, error) {
	var data []byte
	if err := q.QueryRow("SELECT value FROM state WHERE kind=? AND name=''", kind).Scan(&data); err != nil {
		return nil, err
	}
	var root map[string]json.RawMessage
	if err := json.Unmarshal(data, &root); err != nil {
		return nil, err
	}
	for _, field := range fields {
		if _, ok := root[field]; !ok {
			continue
		}
		entries, err := readRows(q, "SELECT name,value FROM state WHERE kind=?", field)
		if err != nil {
			return nil, err
		}
		if len(entries) > 0 {
			if root[field], err = json.Marshal(entries); err != nil {
				return nil, err
			}
		}
	}
	return json.Marshal(root)
}

// Isolate individual damaged rows in the same transaction as the load.
// Their original bytes stay private and out of portable exports. The caller
// holds threads.mu.
func (s *Store) readConfig(tx *sql.Tx) (Config, []byte, error) {
	data, err := readMaps(tx, "config", configMaps)
	var cfg Config
	if err == nil {
		err = cfg.UnmarshalJSON(data)
	}
	if err != nil {
		return cfg, nil, err
	}
	if cfg.SchemaVersion < CurrentSchemaVersion {
		return cfg, nil, fmt.Errorf("unsupported configuration schema %d", cfg.SchemaVersion)
	}
	// A newer UAM wrote it. This version shows what it knows and changes nothing.
	cfg.ReadOnly = cfg.SchemaVersion > CurrentSchemaVersion
	var version int64
	if err := tx.QueryRow("PRAGMA data_version").Scan(&version); err != nil {
		return cfg, nil, err
	}
	c := &s.threads
	if c.rows != nil && c.version == version {
		cfg.Sessions = cloneMap(c.rows, cloneSessionRecord)
		return cfg, data, nil
	}
	read := map[string]SessionRecord{}
	keep := func() {
		c.rows, c.version = read, version
		cfg.Sessions = cloneMap(read, cloneSessionRecord)
	}
	var invalid []string
	var name string
	var value []byte
	if err := eachRow(tx, []any{&name, &value}, func() error {
		var rec SessionRecord
		if rec.UnmarshalJSON(value) != nil || validateRecord(rec) != "" {
			invalid = append(invalid, name)
		} else {
			read[name] = rec
		}
		return nil
	}, "SELECT name,value FROM threads"); err != nil {
		return cfg, nil, err
	}
	if cfg.ReadOnly {
		keep()
		return cfg, data, nil
	}
	for _, k := range invalid {
		if _, err = tx.Exec("INSERT INTO invalid_threads SELECT name,value,'invalid thread' FROM threads WHERE name=?", k); err != nil {
			return cfg, nil, err
		}
		if _, err = tx.Exec("DELETE FROM threads WHERE name=?", k); err != nil {
			return cfg, nil, err
		}
		log.Warn("kept an invalid thread in the table invalid_threads", "key", k)
	}
	keep()
	return cfg, data, nil
}

func (s *Store) config(tx *sql.Tx) (Config, error) {
	cfg, data, err := s.readConfig(tx)
	if err != nil {
		return Config{}, err
	}
	if dropped, _ := s.clean(&cfg, data); len(dropped) > 0 {
		return Config{}, fmt.Errorf("invalid stored thread records (%d)", len(dropped))
	}
	return normalize(cfg), nil
}

func (s *Store) loadSQLite() (Config, error) {
	s.threads.mu.Lock()
	defer s.threads.mu.Unlock()
	tx, err := s.records.db.Begin()
	if err != nil {
		return Config{}, err
	}
	defer func() { _ = tx.Rollback() }()
	cfg, err := s.config(tx)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		s.threads.rows = nil
		return Config{}, err
	}
	return cfg, nil
}

// Snapshot returns the sealed configuration, never the plaintext model keys.
func (s *Store) Snapshot() ([]byte, error) {
	if s.records == nil {
		return os.ReadFile(s.path)
	}
	tx, err := s.records.db.Begin()
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	// Keep the raw representation, including fields of unknown routine kinds.
	data, err := readMaps(tx, "config", configMaps)
	if err != nil {
		return nil, err
	}
	var root map[string]json.RawMessage
	if err = json.Unmarshal(data, &root); err != nil {
		return nil, err
	}
	sessions, err := readRows(tx, "SELECT name,value FROM threads")
	if err != nil {
		return nil, err
	}
	if root["sessions"], err = json.Marshal(sessions); err != nil {
		return nil, err
	}
	return json.Marshal(root)
}

func (s *Store) saveThread(tx *sql.Tx, name string, r SessionRecord) error {
	if reason := validateRecord(r); reason != "" {
		return fmt.Errorf("cannot save thread %q: %s", name, reason)
	}
	data, err := r.MarshalJSON()
	if err != nil {
		return err
	}
	if s.threads.changed != nil {
		// As the next start reads it, not as the caller has it.
		var saved SessionRecord
		if err := saved.UnmarshalJSON(data); err != nil {
			return err
		}
		s.threads.changed[name] = &saved
	}
	_, err = tx.Exec("INSERT OR REPLACE INTO threads(name,value) VALUES(?,?)", name, data)
	return err
}

func (s *Store) saveConfig(tx *sql.Tx, c Config, old map[string]SessionRecord) error {
	for k := range old {
		if _, ok := c.Sessions[k]; !ok {
			// Delete metadata with its owner. No file-system cleanup is required
			// to keep deleted history out of a later export.
			if rec := old[k]; rec.Surface == SurfaceWeb && fs.ValidPath(rec.ID) && filepath.Base(rec.ID) == rec.ID && rec.ID != "." {
				if err := deleteRecords(tx, "web-attachments/"+rec.ID); err != nil {
					return err
				}
			}
			if _, err := tx.Exec("DELETE FROM threads WHERE name=?", k); err != nil {
				return err
			}
			if s.threads.changed != nil {
				s.threads.changed[k] = nil
			}
		}
	}
	for k, r := range c.Sessions {
		if prev, ok := old[k]; ok && reflect.DeepEqual(prev, r) {
			continue
		}
		if err := s.saveThread(tx, k, r); err != nil {
			return err
		}
	}
	c.Sessions = map[string]SessionRecord{}
	c, err := s.sealConfig(c)
	if err != nil {
		return err
	}
	data, err := json.Marshal(c)
	if err != nil {
		return err
	}
	return writeMaps(tx, "config", data, configMaps)
}

// UpdateSessions updates thread snapshots and their associated history in
// one transaction. Pass nil keys to also change settings. A partial update
// never loads unrelated archived threads. The callback must use only the
// supplied records and must not retain them beyond the call. Never wait
// for the store while holding a manager lock taken by an update callback.
func (s *Store) UpdateSessions(keys []string, fn func(*Config, *Records) error) error {
	if s.records == nil {
		return s.Update(func(c *Config) error { return fn(c, nil) })
	}
	return s.transact(func(tx *sql.Tx) error {
		records := &Records{dir: s.records.dir, tx: tx}
		if keys == nil {
			cfg, err := s.config(tx)
			if err != nil {
				return err
			}
			if cfg.ReadOnly {
				return ErrReadOnly
			}
			old := cloneConfig(cfg).Sessions
			if err = fn(&cfg, records); err != nil {
				return err
			}
			return s.saveConfig(tx, normalize(cfg), old)
		}
		if err := writable(tx); err != nil {
			return err
		}
		cfg := DefaultConfig()
		for _, k := range keys {
			var data []byte
			err := tx.QueryRow("SELECT value FROM threads WHERE name=?", k).Scan(&data)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return err
			}
			var r SessionRecord
			if err = r.UnmarshalJSON(data); err != nil {
				return err
			}
			cfg.Sessions[k] = r
		}
		if len(dropInvalidRecords(&cfg)) > 0 {
			return errors.New("invalid stored thread")
		}
		cfg = normalize(cfg)
		existing := make([]string, 0, len(cfg.Sessions))
		for k := range cfg.Sessions {
			existing = append(existing, k)
		}
		if err := fn(&cfg, records); err != nil {
			return err
		}
		for _, k := range existing {
			if r, ok := cfg.Sessions[k]; ok {
				if err := s.saveThread(tx, k, r); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

// CloseForMove is for a database built in isolation. A successful Close
// alone does not prove that all committed pages made it into the main file.
func (s *Store) CloseForMove() error {
	if s.records == nil {
		return errors.New("missing staged database")
	}
	return checkpointAndClose(s.records.db, s.path)
}

func checkpointAndClose(db *sql.DB, path string) error {
	var busy, frames, copied int
	err := db.QueryRow("PRAGMA wal_checkpoint(TRUNCATE)").Scan(&busy, &frames, &copied)
	if err == nil && (busy != 0 || frames != copied) {
		err = errors.New("database checkpoint incomplete")
	}
	if err = errors.Join(err, db.Close()); err != nil {
		return err
	}
	info, err := os.Stat(path + "-wal")
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if info.Size() != 0 {
		return errors.New("database still has a write-ahead log")
	}
	return nil
}
