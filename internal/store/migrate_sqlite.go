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
			log.Warn("the old state file is not read, the database has the state", "path", path)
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
		records, err := s.openRecords(legacy)
		if errors.Is(err, errOutdated) {
			// The unused import is aside, so this makes a new one.
			records, err = s.openRecords(legacy)
		}
		if err != nil || records == nil {
			return err
		}
		// Nothing this version needs, so a full disk does not stop the start.
		if err := stopOlderVersions(legacy.path); err != nil {
			log.Warn("could not make the folder that stops older versions", "path", legacy.path, "error", err)
		}
		s.records = records
		return nil
	})
}

// openRecords opens the database, after an import of the old files when there
// is none, and moves these files away. It returns nothing when it has to leave
// the state in the old file. After errOutdated the next call imports again.
func (s *Store) openRecords(legacy *Store) (*Records, error) {
	info, err := os.Lstat(s.path)
	if errors.Is(err, fs.ErrNotExist) {
		if err = s.initialize(legacy); err != nil {
			return nil, fmt.Errorf("import UAM state: %w", err)
		}
		if s.path == legacy.path {
			return nil, nil
		}
	} else if err != nil {
		return nil, err
	} else if !info.Mode().IsRegular() || info.Size() == 0 {
		return nil, fmt.Errorf("refusing invalid UAM database %s", s.path)
	}
	if err := os.Chmod(s.path, 0600); err != nil {
		return nil, err
	}
	db, err := connect(s.path, false)
	if err != nil {
		return nil, err
	}
	records := &Records{db: db, dir: filepath.Dir(s.path), step: s.step}
	if err = records.check(); noIndexFile(err) {
		// On a full disk the service still starts, and tells the owner. With the
		// database to itself, SQLite keeps the index in memory.
		log.Warn("no space for the index file of the database; no other program can read it until UAM restarts", "path", s.path, "error", err)
		_ = db.Close()
		if db, err = connect(s.path, false, "locking_mode(EXCLUSIVE)"); err != nil {
			return nil, err
		}
		records.db = db
		err = records.check()
	}
	if err == nil {
		err = records.archive()
	}
	if err == nil {
		return records, nil
	}
	if errors.Is(err, errOutdated) {
		if aside := s.setImportAside(db); aside != nil {
			return nil, fmt.Errorf("set the unused import %s aside: %w", s.path, aside)
		}
		return nil, err
	}
	_ = db.Close()
	return nil, fmt.Errorf("open %s: %w", s.path, err)
}

// setImportAside gives the database of an import that no version worked with
// another name. It is not deleted: it can hold what the old files had.
func (s *Store) setImportAside(db *sql.DB) error {
	// A log left beside the old name would go into the next database.
	if err := checkpointAndClose(db, s.path); err != nil {
		return err
	}
	aside := s.backupPath()
	if err := os.Rename(s.path, aside); err != nil {
		return err
	}
	log.Warn("the old files changed after their import, so they are imported again", "unused", aside)
	return atomicfile.SyncDir(filepath.Dir(s.path))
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
	r := &Records{db: db, dir: dir, step: s.step}
	r.working()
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
	r.working()
	var result string
	if err = db.QueryRow("PRAGMA integrity_check").Scan(&result); err != nil {
		return err
	}
	if result != "ok" {
		return fmt.Errorf("database integrity check: %s", result)
	}
	r.working()
	if err = r.write(func(tx *sql.Tx) error { _, _, err := (&Store{}).readConfig(tx); return err }); err != nil {
		return err
	}
	r.working()
	if err = checkpointAndClose(db, tmp); err != nil {
		return err
	}
	if err = os.Link(tmp, s.path); err != nil {
		return err
	}
	return atomicfile.SyncDir(dir)
}

// working tells the caller of OpenReporting that the import goes on.
func (r *Records) working() {
	if r.step != nil {
		r.step()
	}
}

func (r *Records) importFiles(tx *sql.Tx) error {
	root, err := os.OpenRoot(r.dir)
	if err != nil {
		return err
	}
	defer func() { _ = root.Close() }()
	names, err := oldFiles(root)
	if err != nil {
		return err
	}
	backup := "before-sqlite-" + rand.Text()
	for _, name := range names {
		r.working()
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
		if _, err = tx.Exec("INSERT INTO migration VALUES(?,?,?)", name, filepath.Join(backup, name), sum[:]); err != nil {
			return err
		}
	}
	return nil
}

// oldFiles are the names of the files to import, the state file first.
func oldFiles(root *os.Root) ([]string, error) {
	var names []string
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
		names = append(names, name)
		return nil
	}
	for _, name := range append([]string{LegacyName, usageName}, localRecords...) {
		if err := add(name); err != nil {
			return nil, err
		}
	}
	for _, tree := range []string{"web-attachments", "charts"} {
		if info, err := root.Lstat(tree); err == nil && info.Mode()&fs.ModeSymlink != 0 {
			return nil, linkedFolder(filepath.Join(root.Name(), tree))
		}
		err := fs.WalkDir(root.FS(), tree, func(name string, d fs.DirEntry, err error) error {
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
			return nil, err
		}
	}
	return names, nil
}

// linkedFolder tells the owner how to put a folder in the place of the link at
// path. UAM renames files between this folder and others in the config folder,
// which does not work when the link goes to another disk.
func linkedFolder(path string) error {
	target, err := filepath.EvalSymlinks(path)
	if err != nil {
		return fmt.Errorf("%s is a symbolic link, and its folder is not there: %w", path, err)
	}
	quote := func(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }
	return fmt.Errorf("%s is a symbolic link, but it must be a folder. If the data must stay on another disk, move the whole config folder there and link that. To replace this link with its folder, run this command: rm %[2]s && mv %[3]s %[2]s", path, quote(path), quote(target))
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
		files, err := r.pendingMoves(tx, root)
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
			r.working()
			switch {
			case f.src == LegacyName:
				err = r.moveState(f)
			case !f.moved:
				err = root.Rename(f.src, f.dst)
				from[filepath.Dir(f.src)] = true
			}
			if err != nil {
				return err
			}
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

// exchange is another one only in the tests of a file system without it.
var exchange = atomicfile.Exchange

// moveState moves the old state file, and in the same step puts the folder that
// stops older versions in its place. So such a version never finds the files of
// the Threads without the Threads, wherever this start ends. All of it is on
// disk before another file moves.
func (r *Records) moveState(f pendingMove) error {
	src, dst := filepath.Join(r.dir, f.src), filepath.Join(r.dir, f.dst)
	if f.moved {
		return stopOlderVersions(src) // the start of an early beta can have left no folder
	}
	if err := stopOlderVersions(dst); err != nil {
		return err
	}
	if exchange(src, dst) != nil {
		// NFS, for example, has no exchange. There, only a kill between the two
		// steps leaves neither the file nor the folder.
		if err := os.RemoveAll(dst); err != nil {
			return err
		}
		if err := os.Rename(src, dst); err != nil {
			return err
		}
		if err := stopOlderVersions(src); err != nil {
			// Without the folder, the file goes back. A folder without its note stays.
			_ = os.Rename(dst, src)
			return err
		}
	}
	return r.syncDirs(map[string]bool{filepath.Dir(f.dst): true, ".": true})
}

// syncDirs puts the names in each of dirs, folders below the config folder, on
// disk.
func (r *Records) syncDirs(dirs map[string]bool) error {
	for dir := range dirs {
		r.working()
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

// errOutdated says that an import is not of the old files as they are now. No
// file has moved, and no version worked with the database: a start uses it only
// after all moves. Only an older version, or the owner, changed the files.
var errOutdated = errors.New("the old files changed after their import")

// pendingMoves are the files of the table migration, the state file first. Each
// must still be what was imported.
func (r *Records) pendingMoves(tx *sql.Tx, root *os.Root) ([]pendingMove, error) {
	var files []pendingMove
	var src, dst, changed, folder string
	var digest []byte
	begun := false
	err := eachRow(tx, []any{&src, &dst, &digest}, func() error {
		r.working()
		f := pendingMove{src: src, dst: dst}
		var rel string
		var hasDir bool
		folder, rel, hasDir = strings.Cut(f.dst, "/")
		known := f.src == LegacyName || f.src == usageName || slices.Contains(localRecords, f.src) || metadata(f.src)
		if !known || !fs.ValidPath(f.src) || !hasDir || !strings.HasPrefix(folder, "before-sqlite-") || rel != f.src {
			return errors.New("invalid pending migration")
		}
		here, err := hasFile(root, f.src)
		if err != nil {
			return err
		}
		if f.moved, err = hasFile(root, f.dst); err != nil {
			return err
		}
		file := f.src
		switch {
		case here && f.moved:
			return fmt.Errorf("%s was moved to %s, but there is a new one. Move the new one out of the config folder, then start UAM again", f.src, f.dst)
		case f.moved:
			begun, file = true, f.dst
		case !here && f.src == LegacyName:
			// No version deletes it. An import without it starts with no Threads.
			return fmt.Errorf("%s is gone. Put it back, then start UAM again", f.src)
		case !here:
			changed = f.src
			return nil
		}
		data, err := root.ReadFile(file)
		if err != nil {
			return err
		}
		if hash := sha256.Sum256(data); !bytes.Equal(hash[:], digest) {
			changed = file
		}
		files = append(files, f)
		return nil
	}, "SELECT path,destination,digest FROM migration ORDER BY rowid")
	if err != nil {
		return nil, err
	}
	if begun {
		if changed != "" {
			return nil, fmt.Errorf("%s is not as it was at the import, and other files are in %s already. Put it back as it was, then start UAM again", changed, folder)
		}
		return files, nil
	}
	if changed == "" {
		now, err := oldFiles(root)
		if err != nil || len(now) == len(files) {
			return files, err
		}
	}
	removeEmpty(root, folder)
	return nil, errOutdated
}

// hasFile reports whether root has name. A folder with the name of the state
// file is not that file: it stops older versions.
func hasFile(root *os.Root, name string) (bool, error) {
	info, err := root.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	return err == nil && (!info.IsDir() || filepath.Base(name) != LegacyName), err
}

// removeEmpty removes the folder for the old files of an import that moved none.
// It stays if somebody put a file there.
func removeEmpty(root *os.Root, folder string) {
	err := fs.WalkDir(root.FS(), folder, func(name string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && !strings.HasPrefix(name, folder+"/"+LegacyName+"/") {
			err = fs.ErrExist
		}
		return err
	})
	if err == nil {
		err = root.RemoveAll(folder)
	}
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		log.Warn("the folder of an unused import stays", "folder", folder, "error", err)
	}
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
