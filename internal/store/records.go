package store

import (
	"bytes"
	"crypto/rand"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// Record names use the relative paths in portable backups. File payloads,
// provider journals, credentials and runtime coordination files stay outside.
const usageName = "web-token-usage.json"
const pushName = "web-push.json"

// orphanTree holds the records of Threads that are not in the store, by the
// same names. No export reads it.
const orphanTree = "orphan/"

// ErrSealed is a saved secret that the key file does not open.
var ErrSealed = errors.New("cannot open the saved value with " + customKeyFileName)

func (r *Records) name(path string) (string, error) {
	rel, err := filepath.Rel(r.dir, path)
	if err != nil || !filepath.IsLocal(rel) || rel == "." {
		return "", fmt.Errorf("invalid record path %q", path)
	}
	return filepath.ToSlash(rel), nil
}

// Read, Write and Open also serve the legacy JSON store used for staging
// older backups. A missing database record is never read from an old file.
func (r *Records) Read(path string) ([]byte, error) {
	if r == nil {
		return os.ReadFile(path) // #nosec G304 -- a path the service builds in its own config folder.
	}
	name, err := r.name(path)
	if err != nil {
		return nil, err
	}
	if name == usageName {
		if r.tx != nil {
			return readMaps(r.tx, "usage", usageMaps)
		}
		tx, err := r.db.Begin()
		if err != nil {
			return nil, err
		}
		defer func() { _ = tx.Rollback() }()
		data, err := readMaps(tx, "usage", usageMaps)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fs.ErrNotExist
		}
		return data, err
	}
	var q queryer = r.db
	if r.tx != nil {
		q = r.tx
	}
	data, err := readRecord(q, name)
	if err == nil && name == pushName {
		key, err := r.key(false)
		if err != nil {
			return nil, fmt.Errorf("%w: %w", ErrSealed, err)
		}
		plain, err := openKey(key, string(data))
		if err != nil {
			return nil, fmt.Errorf("%w: %w", ErrSealed, err)
		}
		return []byte(plain), nil
	}
	return data, err
}

func (r *Records) key(create bool) ([]byte, error) {
	return (&Store{path: filepath.Join(r.dir, DatabaseName)}).loadKey(create)
}

func readRecord(q queryer, name string) ([]byte, error) {
	rows, err := q.Query("SELECT data FROM records WHERE path=? ORDER BY seq", name)
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var data []byte
	found := false
	for rows.Next() {
		var b sql.RawBytes
		if err := rows.Scan(&b); err != nil {
			return nil, err
		}
		data = append(data, b...)
		found = true
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if !found {
		return nil, fs.ErrNotExist
	}
	return data, nil
}

func (r *Records) Open(path string) (io.ReadCloser, error) {
	if r == nil {
		return os.Open(path) // #nosec G304 -- a path the service builds in its own config folder.
	}
	data, err := r.Read(path)
	if err != nil {
		return nil, err
	}
	return io.NopCloser(bytes.NewReader(data)), nil
}

func (r *Records) Write(path, pattern string, data []byte) error {
	if r == nil {
		return atomicfile.Write(path, pattern, data)
	}
	name, err := r.name(path)
	if err != nil {
		return err
	}
	if err := atomicfile.Failure(path); err != nil {
		return err
	}
	return r.change(func(tx *sql.Tx) error { return r.put(tx, name, data) })
}

func (r *Records) put(tx *sql.Tx, name string, data []byte) error {
	if name == usageName {
		return writeMaps(tx, "usage", data, usageMaps)
	}
	if name == pushName {
		key, err := r.key(true)
		if err != nil {
			return fmt.Errorf("%w: %w", ErrSealed, err)
		}
		if old, err := readRecord(tx, name); err == nil {
			if _, err := openKey(key, string(old)); err != nil {
				// Another key sealed it. It opens again if that key comes back.
				if _, err := tx.Exec("UPDATE records SET path=? WHERE path=?", orphanTree+rand.Text()+"/"+name, name); err != nil {
					return err
				}
			}
		}
		sealed, err := sealKey(key, string(data))
		if err != nil {
			return err
		}
		data = []byte(sealed)
	}
	if _, err := tx.Exec("DELETE FROM records WHERE path=?", name); err != nil {
		return err
	}
	if strings.HasSuffix(name, ".jsonl") && len(data) > 0 {
		return insertLines(tx, name, 0, data)
	}
	if data == nil {
		data = []byte{}
	}
	_, err := tx.Exec("INSERT INTO records VALUES(?,0,?)", name, data)
	return err
}

func insertLines(tx *sql.Tx, name string, seq int64, data []byte) error {
	stmt, err := tx.Prepare("INSERT INTO records VALUES(?,?,?)")
	if err != nil {
		return err
	}
	defer func() { _ = stmt.Close() }()
	for line := range bytes.Lines(data) {
		if _, err := stmt.Exec(name, seq, line); err != nil {
			return err
		}
		seq++
	}
	return nil
}

// Append appends whole records in one commit. A partial final line imported
// from an interrupted write must never consume the next entry.
func (r *Records) Append(path string, data []byte) (int64, error) {
	var size int64
	err := r.change(func(tx *sql.Tx) error {
		var err error
		size, err = r.append(tx, path, data)
		return err
	})
	return size, err
}

func (r *Records) append(tx *sql.Tx, path string, data []byte) (int64, error) {
	name, err := r.name(path)
	if err != nil {
		return 0, err
	}
	var seq int64
	var last []byte
	err = tx.QueryRow("SELECT seq,substr(data,-1) FROM records WHERE path=? ORDER BY seq DESC LIMIT 1", name).Scan(&seq, &last)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, err
	}
	if len(last) > 0 && last[0] != '\n' {
		data = append([]byte{'\n'}, data...)
	}
	if err := insertLines(tx, name, seq+1, data); err != nil {
		return 0, err
	}
	var size int64
	err = tx.QueryRow("SELECT coalesce(sum(length(data)),0) FROM records WHERE path=?", name).Scan(&size)
	return size, err
}

func (r *Records) Delete(path string) error {
	if r == nil {
		return nil
	}
	name, err := r.name(path)
	if err != nil {
		return err
	}
	if err := r.change(func(tx *sql.Tx) error { return deleteRecords(tx, name) }); err != nil || r.tx != nil {
		return err
	}
	// The write-ahead log can still hold what was deleted, here or with its
	// Thread just before. A reader can delay this; a later checkpoint does it.
	if _, err := r.db.Exec("PRAGMA wal_checkpoint(TRUNCATE)"); err != nil {
		log.Warn("clear the write-ahead log after a delete failed", "error", err)
	}
	return nil
}

func deleteRecords(tx *sql.Tx, name string) error {
	_, err := tx.Exec("DELETE FROM records WHERE path=? OR (path>=? AND path<?)", name, name+"/", name+"0")
	return err
}

func (r *Records) CopyTree(from, to string) error {
	src, err := r.name(from)
	if err != nil {
		return err
	}
	dst, err := r.name(to)
	if err != nil {
		return err
	}
	return r.change(func(tx *sql.Tx) error {
		_, err := tx.Exec(`INSERT OR REPLACE INTO records SELECT ?||substr(path,length(?)+1),seq,data
 FROM records WHERE path=? OR (path>=? AND path<?)`, dst, src, src, src+"/", src+"0")
		return err
	})
}

// Walk visits portable metadata, in archive order, one document at a time.
func (r *Records) Walk(tree string, visit func(string, []byte) error) error {
	if r == nil {
		return nil
	}
	names, err := r.paths(tree)
	if err != nil {
		return err
	}
	for _, name := range names {
		data, err := readRecord(r.db, name)
		if err != nil {
			return err
		}
		if err = visit(name, data); err != nil {
			return err
		}
	}
	return nil
}

func (r *Records) paths(tree string) ([]string, error) {
	rows, err := r.db.Query("SELECT DISTINCT path FROM records WHERE path>=? AND path<? ORDER BY path", tree+"/", tree+"0")
	if err != nil {
		return nil, err
	}
	defer func() { _ = rows.Close() }()
	var names []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		names = append(names, name)
	}
	return names, rows.Err()
}

// IsolateOrphans moves the records of Threads that are not in sessions out of
// the live tree, so no backup exports them, and brings back those of a Thread
// that returned: a daily copy can leave a Thread out, and the next one can
// have it again. It runs before the web service accepts requests.
func (r *Records) IsolateOrphans(sessions map[string]SessionRecord) error {
	if r == nil {
		return nil
	}
	ids := map[string]bool{}
	for _, rec := range sessions {
		ids[rec.ID] = true
	}
	const tree = "web-attachments"
	owned := func(name string) bool {
		id, _, ok := strings.Cut(strings.TrimPrefix(name, tree+"/"), "/")
		return !ok || ids[id]
	}
	live, err := r.paths(tree)
	if err != nil {
		return err
	}
	isolated, err := r.paths(orphanTree + tree)
	if err != nil {
		return err
	}
	live = slices.DeleteFunc(live, func(name string) bool { return owned(name) })
	isolated = slices.DeleteFunc(isolated, func(from string) bool { return !owned(strings.TrimPrefix(from, orphanTree)) })
	if len(live) == 0 && len(isolated) == 0 {
		return nil // no write: a start needs no space on the disk
	}
	return r.write(func(tx *sql.Tx) error {
		move := func(from, to string) error {
			if _, err := tx.Exec("DELETE FROM records WHERE path=?", to); err != nil {
				return err
			}
			_, err := tx.Exec("UPDATE records SET path=? WHERE path=?", to, from)
			return err
		}
		for _, name := range live {
			if err := move(name, orphanTree+name); err != nil {
				return err
			}
		}
		for _, from := range isolated {
			name := strings.TrimPrefix(from, orphanTree)
			if _, err := readRecord(tx, name); err == nil {
				continue // what the Thread has now is newer
			}
			if err := move(from, name); err != nil {
				return err
			}
		}
		return nil
	})
}

// OrphanID names this database among the folders that keep the files of Threads
// that are gone. A restored backup is another database, so its Threads never
// get files from before it. Without create it is empty until the first use.
func (r *Records) OrphanID(create bool) (string, error) {
	const name = orphanTree + "id"
	data, err := readRecord(r.db, name)
	if !errors.Is(err, fs.ErrNotExist) {
		return string(data), err
	}
	if !create {
		return "", nil
	}
	id := rand.Text()
	return id, r.change(func(tx *sql.Tx) error { return r.put(tx, name, []byte(id)) })
}

// PreserveLocal copies only machine-local records at restart, after the last
// write and before swapping in the staged database. The encrypted push keys
// remain sealed under the local machine's key. Retrying this step is safe.
func PreserveLocal(dir, staged string) error {
	src, err := connect(filepath.Join(dir, DatabaseName), true)
	if err != nil {
		return err
	}
	defer func() { _ = src.Close() }()
	dst, err := connect(filepath.Join(staged, DatabaseName), false)
	if err != nil {
		return err
	}
	defer func() { _ = dst.Close() }()
	r := Records{db: dst, dir: staged}
	if err = r.check(); err != nil {
		return err
	}
	// The restore can bring the key file that the restored secrets need. Then the
	// push settings must open with that one.
	from, _ := (&Records{dir: dir}).key(false)
	to, err := r.key(false)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	err = r.write(func(tx *sql.Tx) error {
		for _, name := range localRecords {
			if _, err := tx.Exec("DELETE FROM records WHERE path=?", name); err != nil {
				return err
			}
			data, err := readRecord(src, name)
			if errors.Is(err, fs.ErrNotExist) {
				continue
			}
			if err != nil {
				return err
			}
			if name == pushName && from != nil && to != nil {
				if plain, err := openKey(from, string(data)); err == nil {
					sealed, err := sealKey(to, plain)
					if err != nil {
						return err
					}
					data = []byte(sealed)
				}
			}
			if strings.HasSuffix(name, ".jsonl") && len(data) > 0 {
				if err = insertLines(tx, name, 0, data); err != nil {
					return err
				}
			} else if _, err = tx.Exec("INSERT INTO records VALUES(?,0,?)", name, append([]byte{}, data...)); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	return checkpointAndClose(dst, filepath.Join(staged, DatabaseName))
}

// PortableSize estimates uncompressed archive bytes, excluding local records
// and unused space in the database and its journal.
func (r *Records) PortableSize() int64 {
	var size int64
	_ = r.db.QueryRow(`SELECT coalesce((SELECT sum(length(value)) FROM threads),0)
 +coalesce((SELECT sum(length(value)) FROM state),0)
 +coalesce((SELECT sum(length(data)) FROM records WHERE path LIKE 'web-attachments/%' OR path LIKE 'charts/%'),0)`).Scan(&size)
	return size
}
