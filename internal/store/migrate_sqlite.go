package store

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

var localRecords = []string{"uam-counts.json", "web-worktrees-removed.json", "utility-log.jsonl", "computer-history.jsonl", "session-stats.txt", "session-stats.cache", pushName, "backups/tries.json"}

// Only metadata moves. In particular, a JSON document inside an uploaded
// folder or a published artifact is content, even if its name matches.
func metadata(name string) bool {
	parts := strings.Split(name, "/")
	if parts[0] == "charts" {
		return strings.HasSuffix(name, ".json")
	}
	if parts[0] != "web-attachments" || len(parts) < 3 {
		return false
	}
	switch len(parts) {
	case 3:
		switch parts[2] {
		case "turn-todos.jsonl", "turn-changes.jsonl", "asides.jsonl", "plan-reviews.jsonl", "todos.json", "surfaces.json":
			return true
		}
		return strings.HasSuffix(parts[2], ".json") && len(parts[2]) == 41
	case 4:
		return parts[2] == "charts" && strings.HasSuffix(parts[3], ".json")
	case 5:
		return parts[2] == "artifacts" && parts[4] == "artifact.json"
	}
	return false
}

const importPrefix = ".uam-import-"

const olderVersionsNote = `UAM keeps its state in uam.db, not in sessions.json.

This folder has the name of the old state file on purpose. An older version of UAM
would find no Threads here, and delete the uploads and published pages of all of
them. The folder stops that version when it starts.

To go back to an older version, read "A version from before uam.db" in
docs/guide/running-the-service.md first.
`

// stopOlderVersions puts a folder in the place of the old state file. A version
// from before uam.db refuses to start on it. Without it, that version starts
// with no Threads and removes the files of all of them.
func stopOlderVersions(path string) error {
	err := os.Mkdir(path, 0o700)
	if errors.Is(err, fs.ErrExist) {
		if info, err := os.Lstat(path); err == nil && !info.IsDir() {
			log.Warn("sessions.json is not read any more: uam.db has the state", "path", path)
		}
		return nil
	}
	if err != nil {
		return err
	}
	return atomicfile.Write(filepath.Join(path, "README.txt"), ".readme-*", []byte(olderVersionsNote))
}

func (s *Store) openSQLite() error {
	dir := filepath.Dir(s.path)
	legacy := &Store{path: filepath.Join(dir, LegacyName)}
	return legacy.withLock(func() error {
		// What a killed import left: a copy of private data, or a second name of
		// the database itself.
		left, err := fs.Glob(os.DirFS(dir), importPrefix+"*")
		if err != nil {
			return err
		}
		for _, name := range left {
			if err := os.Remove(filepath.Join(dir, name)); err != nil {
				return err
			}
		}
		info, err := os.Lstat(s.path)
		if errors.Is(err, fs.ErrNotExist) {
			if err = s.initialize(legacy); err != nil {
				return fmt.Errorf("import UAM state: %w", err)
			}
			if s.path == legacy.path {
				return nil
			}
		} else if err != nil {
			return err
		} else if !info.Mode().IsRegular() || info.Size() == 0 {
			return fmt.Errorf("refusing invalid UAM database %s", s.path)
		}
		if err := os.Chmod(s.path, 0600); err != nil {
			return err
		}
		db, err := connect(s.path, false)
		if err != nil {
			return err
		}
		records := &Records{db: db, dir: dir}
		if err = records.check(); noIndexFile(err) {
			// On a full disk the service still starts, and tells the owner. With the
			// database to itself, SQLite keeps the index in memory.
			log.Warn("no space for the index file of the database; no other program can read it until UAM restarts", "path", s.path, "error", err)
			_ = db.Close()
			if db, err = connect(s.path, false, "locking_mode(EXCLUSIVE)"); err != nil {
				return err
			}
			records.db = db
			err = records.check()
		}
		if err == nil {
			err = records.archive()
		}
		if err == nil {
			// Nothing this version needs, so a full disk does not stop the start.
			if err := stopOlderVersions(legacy.path); err != nil {
				log.Warn("could not make the folder that stops older versions", "path", legacy.path, "error", err)
			}
		}
		if err != nil {
			_ = db.Close()
			return fmt.Errorf("open %s: %w", s.path, err)
		}
		s.records = records
		return nil
	})
}

func (r *Records) check() error {
	var version int
	if err := r.db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version != databaseVersion {
		return fmt.Errorf("unsupported database schema %d; a newer UAM made it, so use that version", version)
	}
	var mode string
	if err := r.db.QueryRow("PRAGMA journal_mode=WAL").Scan(&mode); err != nil {
		return err
	}
	if mode != "wal" {
		return fmt.Errorf("expected WAL, got %s", mode)
	}
	return nil
}

// A fresh database is private until every record has committed, validation
// has passed and SQLite has closed its last connection. No failed attempt
// may shadow the source with an empty database.
func (s *Store) initialize(legacy *Store) error {
	dir := filepath.Dir(s.path)
	if fi, err := os.Lstat(legacy.path); err == nil && fi.IsDir() {
		return fmt.Errorf("%s is missing: put it back, or remove the folder %s to start with no Threads", s.path, legacy.path)
	} else if err == nil && !fi.Mode().IsRegular() {
		return fmt.Errorf("expected a regular file at %s", legacy.path)
	} else if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	cfg, err := legacy.loadFile(true)
	if err != nil {
		return err
	}
	if legacy.setAside != "" {
		// Preserve the existing recovery UI for a broken legacy state file.
		s.path, s.setAside = legacy.path, legacy.setAside
		return nil
	}
	if cfg.ReadOnly {
		// The older reader can display this file but cannot safely migrate it.
		s.path = legacy.path
		return nil
	}
	f, err := os.CreateTemp(dir, importPrefix+"*.db")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer func() {
		for _, suf := range []string{"", "-wal", "-shm", "-journal"} {
			_ = os.Remove(tmp + suf)
		}
	}()
	if err = f.Close(); err != nil {
		return err
	}
	db, err := connect(tmp, false)
	if err != nil {
		return err
	}
	defer func() { _ = db.Close() }()
	r := &Records{db: db, dir: dir}
	if _, err = db.Exec(schema); err != nil {
		return err
	}
	if err = r.check(); err != nil {
		return err
	}
	if err = r.write(func(tx *sql.Tx) error {
		if err := s.saveConfig(tx, cfg, nil); err != nil {
			return err
		}
		return r.importFiles(tx)
	}); err != nil {
		return err
	}
	var result string
	if err = db.QueryRow("PRAGMA integrity_check").Scan(&result); err != nil {
		return err
	}
	if result != "ok" {
		return fmt.Errorf("database integrity check: %s", result)
	}
	if err = r.write(func(tx *sql.Tx) error { _, _, err := (&Store{}).readConfig(tx); return err }); err != nil {
		return err
	}
	if err = checkpointAndClose(db, tmp); err != nil {
		return err
	}
	if err = os.Link(tmp, s.path); err != nil {
		return err
	}
	return atomicfile.SyncDir(dir)
}

func (r *Records) importFiles(tx *sql.Tx) error {
	root, err := os.OpenRoot(r.dir)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	backup := "before-sqlite-" + rand.Text()
	add := func(name string) error {
		info, err := root.Lstat(name)
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("expected a regular file at %s", name)
		}
		data, err := root.ReadFile(name)
		if err != nil {
			return err
		}
		if name == usageName && !ledgerObject(data) {
			// An unreadable statistics file must never prevent startup. Preserve
			// the original beside the rest of the pre-migration state.
			log.Warn("cannot read old token totals, keeping the file in the recovery folder")
		} else if name != LegacyName {
			switch err = r.put(tx, name, data); {
			case name == pushName && errors.Is(err, ErrSealed):
				// Browsers can subscribe again. A bad key file never stops a start.
				log.Warn("cannot import the push settings, keeping the file in the recovery folder", "error", err)
			case err != nil:
				return fmt.Errorf("import %s: %w", name, err)
			}
		}
		sum := sha256.Sum256(data)
		_, err = tx.Exec("INSERT INTO migration VALUES(?,?,?)", name, filepath.Join(backup, name), sum[:])
		return err
	}
	for _, name := range append([]string{LegacyName, usageName}, localRecords...) {
		if err = add(name); err != nil {
			return err
		}
	}
	for _, tree := range []string{"web-attachments", "charts"} {
		err = fs.WalkDir(root.FS(), tree, func(name string, d fs.DirEntry, err error) error {
			if name == tree && errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			if err != nil {
				return err
			}
			if d.Type()&fs.ModeSymlink != 0 {
				return fmt.Errorf("unexpected symbolic link in %s", name)
			}
			if d.IsDir() {
				if metadata(name) {
					return fmt.Errorf("expected a regular file at %s", name)
				}
				parts := strings.Split(name, "/")
				if parts[0] == "web-attachments" && len(parts) > 2 && parts[2] != "charts" && (parts[2] != "artifacts" || len(parts) > 4) {
					return fs.SkipDir
				}
			} else if metadata(name) {
				return add(name)
			}
			return nil
		})
		if err != nil {
			return err
		}
	}
	return nil
}

// The pending moves are part of the import transaction. After an interrupted
// start, resume the moves without importing stale data or overwriting files.
func (r *Records) archive() error {
	var pending int
	if err := r.db.QueryRow("SELECT count(*) FROM migration").Scan(&pending); err != nil || pending == 0 {
		return err
	}
	root, err := os.OpenRoot(r.dir)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	return r.write(func(tx *sql.Tx) error {
		files, err := pendingMoves(tx, root)
		if err != nil {
			return err
		}
		// Each folder is on disk before a file leaves its place for it, and each
		// new place before the old one is gone. A folder is synced once: a state
		// can have thousands.
		parents, to, from := map[string]bool{}, map[string]bool{}, map[string]bool{".": true}
		for _, f := range files {
			if err = root.MkdirAll(filepath.Dir(f.dst), 0700); err != nil {
				return err
			}
			to[filepath.Dir(f.dst)] = true
			for dir := filepath.Dir(f.dst); dir != "."; {
				dir = filepath.Dir(dir)
				parents[dir] = true
			}
		}
		if err = r.syncDirs(parents); err != nil {
			return err
		}
		for _, f := range files {
			if f.moved {
				continue
			}
			if _, err = root.Lstat(f.dst); !errors.Is(err, fs.ErrNotExist) {
				return fmt.Errorf("cannot archive %s over an existing file", f.src)
			}
			if err = root.Rename(f.src, f.dst); err != nil {
				return err
			}
			from[filepath.Dir(f.src)] = true
		}
		if err = r.syncDirs(to); err != nil {
			return err
		}
		if err = r.syncDirs(from); err != nil {
			return err
		}
		_, err = tx.Exec("DELETE FROM migration")
		return err
	})
}

// syncDirs puts the names in each of dirs, folders below the config folder, on
// disk.
func (r *Records) syncDirs(dirs map[string]bool) error {
	for dir := range dirs {
		if err := atomicfile.SyncDir(filepath.Join(r.dir, dir)); err != nil {
			return err
		}
	}
	return nil
}

// pendingMove is an imported file that goes to the folder of the originals.
type pendingMove struct {
	src, dst string
	moved    bool // by a start that did not come to its end
}

// pendingMoves are the files of the table migration. Each must still be what
// was imported.
func pendingMoves(tx *sql.Tx, root *os.Root) ([]pendingMove, error) {
	rows, err := tx.Query("SELECT path,destination,digest FROM migration")
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var files []pendingMove
	for rows.Next() {
		var f pendingMove
		var digest []byte
		if err = rows.Scan(&f.src, &f.dst, &digest); err != nil {
			return nil, err
		}
		folder, rel, hasDir := strings.Cut(f.dst, "/")
		known := f.src == LegacyName || f.src == usageName || slices.Contains(localRecords, f.src) || metadata(f.src)
		if !known || !fs.ValidPath(f.src) || !hasDir || !strings.HasPrefix(folder, "before-sqlite-") || rel != f.src {
			return nil, errors.New("invalid pending migration")
		}
		file := f.src
		if _, err = root.Lstat(f.src); errors.Is(err, fs.ErrNotExist) {
			f.moved, file = true, f.dst
		}
		data, err := root.ReadFile(file)
		if err != nil {
			return nil, err
		}
		hash := sha256.Sum256(data)
		if !bytes.Equal(hash[:], digest) {
			return nil, fmt.Errorf("%s changed during import", file)
		}
		files = append(files, f)
	}
	return files, rows.Err()
}

// ledgerObject checks the containers split into indexed rows. The web
// manager checks the ledger version and the contents of each entry.
func ledgerObject(data []byte) bool {
	var header struct {
		Days     map[string]json.RawMessage `json:"days"`
		Sessions map[string]json.RawMessage `json:"copilot_sessions"`
	}
	return json.Unmarshal(data, &header) == nil && header.Days != nil
}

// RestoreDaily applies an explicit recovery request on daemon startup. A
// stale sessions.json must never displace a migrated database. The daily
// format contains only configuration and threads, so replace only those
// rows and leave usage, attachment metadata and local history intact.
func (s *Store) RestoreDaily() error {
	const request = "restore-sessions.json"
	if s.records == nil {
		return nil
	}
	path := filepath.Join(s.records.dir, request)
	info, err := os.Lstat(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return fmt.Errorf("%s must be a regular file", path)
	}
	data, err := os.ReadFile(path) // #nosec G304 -- a fixed name in the config folder, checked above to be a regular file.
	if err != nil {
		return err
	}
	var cfg Config
	if cfg.UnmarshalJSON(data) != nil || cfg.Sessions == nil || cfg.SchemaVersion < 1 || cfg.SchemaVersion > CurrentSchemaVersion {
		return fmt.Errorf("invalid or unsupported daily copy at %s", path)
	}
	if dropped, _ := s.clean(&cfg, data); len(dropped) > 0 {
		return fmt.Errorf("invalid threads in %s", path)
	}
	cfg.SchemaVersion = CurrentSchemaVersion
	before, err := s.Snapshot()
	if err != nil {
		return err
	}
	backup, err := os.MkdirTemp(s.records.dir, "before-daily-")
	if err != nil {
		return err
	}
	if err = atomicfile.Write(filepath.Join(backup, LegacyName), ".state-*", before); err != nil {
		return err
	}
	if err = s.transact(func(tx *sql.Tx) error {
		s.threads.rows = nil
		if _, err := tx.Exec("DELETE FROM threads"); err != nil {
			return err
		}
		return s.saveConfig(tx, normalize(cfg), nil)
	}); err != nil {
		return err
	}
	if err = os.Rename(path, filepath.Join(backup, request)); err != nil {
		return err
	}
	if err = atomicfile.SyncDir(backup); err != nil {
		return err
	}
	return atomicfile.SyncDir(s.records.dir)
}
