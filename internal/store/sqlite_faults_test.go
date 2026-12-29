package store

import (
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
)

// The tests below run each operation again and again. Each time another call to
// the database fails, until the operation comes to its end with no failure.

var errFault = errors.New("the database refused this")

// faults are the calls to the database since the last arm. Call number at fails.
// With garble only the rows count, and row number at has a value that no
// variable can take.
var faults struct {
	calls, at atomic.Int64
	garble    atomic.Bool
	err       error // errFault when nil
}

func arm(at int, garble bool) {
	faults.calls.Store(0)
	faults.garble.Store(garble)
	faults.at.Store(int64(at))
}

// disarm reports if a call failed.
func disarm() bool {
	return faults.at.Swap(0) <= faults.calls.Load()
}

func fault() error {
	if !faults.garble.Load() && faults.calls.Add(1) == faults.at.Load() {
		if faults.err != nil {
			return faults.err
		}
		return errFault
	}
	return nil
}

type faultDriver struct{ driver.Driver }
type faultConn struct{ driver.Conn }
type faultTx struct{ driver.Tx }
type faultStmt struct{ driver.Stmt }
type faultRows struct{ driver.Rows }

func (d faultDriver) Open(name string) (driver.Conn, error) {
	if err := fault(); err != nil {
		return nil, err
	}
	// No power fails here, so do not wait for the disk.
	c, err := d.Driver.Open(strings.Replace(name, "synchronous%28FULL%29", "synchronous%28OFF%29", 1))
	return faultConn{c}, err
}

func (c faultConn) Begin() (driver.Tx, error) {
	if err := fault(); err != nil {
		return nil, err
	}
	tx, err := c.Conn.Begin() //nolint:staticcheck // the part of the interface that each driver has
	return faultTx{tx}, err
}

func (c faultConn) Prepare(query string) (driver.Stmt, error) {
	if err := fault(); err != nil {
		return nil, err
	}
	s, err := c.Conn.Prepare(query)
	return faultStmt{s}, err
}

// Commit fails as SQLite does it: the transaction is gone.
func (t faultTx) Commit() error {
	if err := fault(); err != nil {
		return errors.Join(err, t.Rollback())
	}
	return t.Tx.Commit()
}

func (s faultStmt) Exec(args []driver.Value) (driver.Result, error) {
	if err := fault(); err != nil {
		return nil, err
	}
	return s.Stmt.Exec(args) //nolint:staticcheck // the part of the interface that each driver has
}

func (s faultStmt) Query(args []driver.Value) (driver.Rows, error) {
	if err := fault(); err != nil {
		return nil, err
	}
	rows, err := s.Stmt.Query(args) //nolint:staticcheck // the part of the interface that each driver has
	return faultRows{rows}, err
}

func (r faultRows) Next(dest []driver.Value) error {
	if err := fault(); err != nil {
		return err
	}
	err := r.Rows.Next(dest)
	if err == nil && faults.garble.Load() && faults.calls.Add(1) == faults.at.Load() {
		dest[0] = struct{}{}
	}
	return err
}

// useFaults is for tests that do not run in parallel.
func useFaults(t *testing.T) {
	const name = "sqlite with faults"
	if !slices.Contains(sql.Drivers(), name) {
		db, err := sql.Open("sqlite", "")
		ok(t, err)
		sql.Register(name, faultDriver{db.Driver()})
		ok(t, db.Close())
	}
	before := sqlDriver
	sqlDriver = name
	t.Cleanup(func() { sqlDriver = before })
}

// eachFault calls run for each call that can fail, until one run has no failure.
func eachFault(t *testing.T, run func(t *testing.T, at int, garble bool) (failed bool)) {
	for _, garble := range []bool{false, true} {
		at := 1
		for ; run(t, at, garble); at++ {
			if t.Failed() || at > 2000 {
				t.Fatalf("stopped at call %d (garble %v)", at, garble)
			}
		}
		if at == 1 && !garble {
			t.Fatal("nothing failed")
		}
	}
}

// rowsOf is all that the database holds, by table and key.
func rowsOf(t *testing.T, r *Records) map[string]string {
	t.Helper()
	all := map[string]string{}
	for table, columns := range map[string]string{
		"state":           "kind||'/'||name,value",
		"threads":         "name,value",
		"records":         "path||'/'||seq,data",
		"invalid_threads": "name,value",
		"migration":       "path,destination",
	} {
		rows, err := readRows(r.db, "SELECT "+columns+" FROM "+table)
		ok(t, err)
		for key, value := range rows {
			all[table+" "+key] = string(value)
		}
	}
	return all
}

// unsealed is rows without the sealed values, which are different each time.
func unsealed(rows map[string]string) map[string]string {
	rows = maps.Clone(rows)
	for name, value := range rows {
		if strings.HasPrefix(value, sealedKeyPrefix) {
			rows[name] = sealedKeyPrefix
		}
	}
	return rows
}

// quietly runs a statement that is not part of the operation and never fails.
func quietly(t *testing.T, s *Store, statement string) {
	t.Helper()
	at, calls := faults.at.Swap(0), faults.calls.Load()
	_, err := s.records.db.Exec(statement)
	ok(t, err)
	faults.calls.Store(calls)
	faults.at.Store(at)
}

func writeFiles(t *testing.T, dir string, files map[string]string) {
	t.Helper()
	for name, data := range files {
		path := filepath.Join(dir, name)
		ok(t, os.MkdirAll(filepath.Dir(path), 0o700))
		ok(t, os.WriteFile(path, []byte(data), 0o600))
	}
}

func filesOf(t *testing.T, dir string) map[string]string {
	t.Helper()
	files := map[string]string{}
	ok(t, filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		data, err := os.ReadFile(path)
		name, _ := filepath.Rel(dir, path)
		files[name] = string(data)
		return err
	}))
	return files
}

// A first start that fails at any point costs nothing: the next one has all the
// data, and each old file is still there, once.
func TestSQLiteFirstStartOutlivesEachFault(t *testing.T) {
	useFaults(t)
	old := map[string]string{
		LegacyName: `{"schema_version":4,"future":1,"web_projects":{"p":{"name":"P"}},"sessions":{
 "a:one":{"id":"one","agent":"a","session_name":"a-one"},"a:two":{"id":"two","agent":"a","session_name":"a-two"}}}`,
		usageName:                        `{"version":1,"days":{"d":{"day":"d"}},"copilot_sessions":{"id":[{}]}}`,
		pushName:                         `{"privateKey":"secret"}`,
		"utility-log.jsonl":              "{\"n\":1}\n{\"n\":2}\n",
		"web-attachments/one/todos.json": `{}`,
		"web-attachments/one/artifacts/item/artifact.json": `{}`,
		"charts/x.json": `{}`,
	}
	content := map[string]string{"web-attachments/one/artifacts/item/v1/index.html": "page"}
	start := func(dir string) error {
		st, err := Open(filepath.Join(dir, DatabaseName))
		if err != nil {
			return err
		}
		return st.Close()
	}
	// The sealed push settings are different each time.
	state := func(t *testing.T, dir string) map[string]string {
		st := newDatabase(t, dir)
		all := rowsOf(t, st.records)
		data, err := st.records.Read(filepath.Join(dir, pushName))
		ok(t, err)
		all["records "+pushName+"/0"] = string(data)
		return all
	}
	clean := t.TempDir()
	writeFiles(t, clean, old)
	want := state(t, clean)
	if len(want) < 10 {
		t.Fatalf("%v", want)
	}
	eachFault(t, func(t *testing.T, at int, garble bool) bool {
		dir := t.TempDir()
		writeFiles(t, dir, old)
		writeFiles(t, dir, content)
		arm(at, garble)
		err := start(dir)
		if !disarm() {
			ok(t, err)
			return false
		}
		if err == nil {
			t.Errorf("call %d: the start hides the fault", at)
		}
		olderVersionsAreSafe(t, dir, old[LegacyName])
		if got := state(t, dir); !reflect.DeepEqual(got, want) {
			t.Errorf("call %d: the next start has %v, want %v", at, got, want)
		}
		left := map[string]string{}
		for name, data := range filesOf(t, dir) {
			if strings.HasPrefix(name, "before-sqlite-") {
				_, name, _ = strings.Cut(name, "/")
			}
			if _, twice := left[name]; twice {
				t.Errorf("call %d: %s is there twice", at, name)
			}
			left[name] = data
		}
		for _, name := range []string{DatabaseName, DatabaseName + "-wal", DatabaseName + "-shm", customKeyFileName, LegacyName + "/README.txt", LegacyName + ".lock"} {
			delete(left, name)
		}
		files := maps.Clone(old)
		maps.Copy(files, content)
		if !reflect.DeepEqual(left, files) {
			t.Errorf("call %d: files %v, want %v", at, left, files)
		}
		return true
	})
}

// faultState is a state with each kind of data.
func faultState(t *testing.T, dir string) *Store {
	t.Helper()
	st, err := Open(filepath.Join(dir, DatabaseName))
	ok(t, err)
	ok(t, st.Update(func(c *Config) error {
		c.DefaultAgent = "before"
		c.unknown = map[string]json.RawMessage{"web_branches": json.RawMessage(`{"b":1}`)}
		for _, id := range []string{"one", "two"} {
			c.Sessions["a:"+id] = SessionRecord{ID: id, Agent: "a", Surface: SurfaceWeb, SessionName: "a-" + id, Mode: ModeSafe}
		}
		return nil
	}))
	for name, data := range map[string]string{
		usageName:                          `{"version":1,"days":{"d":{},"e":{}},"copilot_sessions":{"id":[{}]}}`,
		pushName:                           `{"n":1}`,
		"utility-log.jsonl":                "{\"n\":1}\n",
		"web-attachments/one/asides.jsonl": "one\ntwo\n",
		"web-attachments/two/todos.json":   `{"two":2}`,
		"web-attachments/lost/todos.json":  `{"lost":1}`,
	} {
		ok(t, st.records.Write(filepath.Join(dir, name), "", []byte(data)))
	}
	for _, id := range []string{"one", "back"} {
		_, err = st.records.db.Exec("INSERT INTO records VALUES(?,0,'old')", orphanTree+"web-attachments/"+id+"/asides.jsonl")
		ok(t, err)
	}
	return st
}

// An operation that the database refuses at any point gives an error and
// changes nothing, in the database or in memory. One that comes to its end in
// spite of a fault did all of its work.
func TestSQLiteOperationsAreWholeAtEachFault(t *testing.T) {
	useFaults(t)
	at := func(s *Store, name string) string { return filepath.Join(s.records.dir, name) }
	read := func(name string) func(*Store) (string, error) {
		return func(s *Store) (string, error) {
			data, err := s.records.Read(at(s, name))
			return string(data), err
		}
	}
	write := func(name, data string) func(*Store) (string, error) {
		return func(s *Store) (string, error) { return "", s.records.Write(at(s, name), "", []byte(data)) }
	}
	change := func(c *Config, r *Records) error {
		one := c.Sessions["a:one"]
		one.Name = "changed"
		c.Sessions["a:one"] = one
		_, err := r.Append(filepath.Join(r.dir, "web-attachments/one/asides.jsonl"), []byte("three\n"))
		if err == nil {
			_, err = r.Read(filepath.Join(r.dir, usageName))
		}
		return err
	}
	for name, op := range map[string]func(*Store) (string, error){
		"load": func(s *Store) (string, error) {
			cfg, err := s.Load()
			return fmt.Sprint(cfg.Sessions, cfg.DefaultAgent), err
		},
		"load of a changed database": func(s *Store) (string, error) {
			s.threads.mu.Lock()
			s.threads.rows = nil
			s.threads.mu.Unlock()
			cfg, err := s.Load()
			return fmt.Sprint(cfg.Sessions, cfg.DefaultAgent), err
		},
		"load with an invalid thread": func(s *Store) (string, error) {
			quietly(t, s, "INSERT INTO threads VALUES('bad','{')")
			s.threads.mu.Lock()
			s.threads.rows = nil
			s.threads.mu.Unlock()
			cfg, err := s.Load()
			if err != nil {
				quietly(t, s, "DELETE FROM threads WHERE name='bad'")
			}
			return fmt.Sprint(cfg.Sessions, cfg.DefaultAgent), err
		},
		"snapshot": func(s *Store) (string, error) { data, err := s.Snapshot(); return string(data), err },
		"boot settings": func(s *Store) (string, error) {
			data, err := BootSettings(s.path)
			return string(data), err
		},
		"update": func(s *Store) (string, error) {
			return "", s.Update(func(c *Config) error {
				c.DefaultAgent = "after"
				delete(c.unknown, "web_branches")
				delete(c.Sessions, "a:two")
				c.Sessions["a:new"] = SessionRecord{ID: "new", Agent: "a", SessionName: "a-new", Mode: ModeSafe}
				return nil
			})
		},
		"update of one thread": func(s *Store) (string, error) {
			return "", s.UpdateSessions([]string{"a:one", "a:gone"}, change)
		},
		"update of all with history": func(s *Store) (string, error) { return "", s.UpdateSessions(nil, change) },
		"read":                       read("web-attachments/one/asides.jsonl"),
		"read usage":                 read(usageName),
		"read push":                  read(pushName),
		"write":                      write("web-attachments/one/todos.json", "{}"),
		"write lines":                write("utility-log.jsonl", "1\n2\n"),
		"write usage":                write(usageName, `{"version":1,"days":{"d":{"n":1}},"copilot_sessions":{}}`),
		"write push with another key": func(s *Store) (string, error) {
			if err := os.WriteFile(at(s, customKeyFileName), []byte(strings.Repeat("0", 64)), 0o600); err != nil {
				return "", err
			}
			return "", s.records.Write(at(s, pushName), "", []byte("{}"))
		},
		"append": func(s *Store) (string, error) {
			size, err := s.records.Append(at(s, "utility-log.jsonl"), []byte("2\n"))
			return fmt.Sprint(size), err
		},
		"delete": func(s *Store) (string, error) { return "", s.records.Delete(at(s, "web-attachments/one")) },
		"copy": func(s *Store) (string, error) {
			return "", s.records.CopyTree(at(s, "web-attachments/one"), at(s, "web-attachments/fork"))
		},
		"walk": func(s *Store) (string, error) {
			var all strings.Builder
			err := s.records.Walk("web-attachments", func(name string, data []byte) error {
				_, err := fmt.Fprintf(&all, "%s=%s\n", name, data)
				return err
			})
			return all.String(), err
		},
		"orphan id": func(s *Store) (string, error) {
			id, err := s.records.OrphanID(true)
			if err == nil && id == "" {
				err = errors.New("no id")
			}
			return "", err
		},
		"orphans": func(s *Store) (string, error) {
			return "", s.records.IsolateOrphans(map[string]SessionRecord{"1": {ID: "one"}, "2": {ID: "two"}, "3": {ID: "back"}})
		},
		"daily copy": func(s *Store) (string, error) {
			const daily = `{"schema_version":4,"sessions":{"a:daily":{"id":"daily","agent":"a","session_name":"a-daily"}}}`
			if err := os.WriteFile(at(s, "restore-sessions.json"), []byte(daily), 0o600); err != nil {
				return "", err
			}
			return "", s.RestoreDaily()
		},
	} {
		t.Run(name, func(t *testing.T) {
			whole := faultState(t, t.TempDir())
			result, err := op(whole)
			ok(t, err)
			after := rowsOf(t, whole.records)
			ok(t, whole.Close())

			st := faultState(t, t.TempDir())
			before := rowsOf(t, st.records)
			sessions, err := st.Load()
			ok(t, err)
			eachFault(t, func(t *testing.T, n int, garble bool) bool {
				arm(n, garble)
				got, err := op(st)
				failed := disarm()
				rows := rowsOf(t, st.records)
				if err == nil {
					if got != result {
						t.Errorf("call %d: the fault is hidden, and the result is %q, want %q", n, got, result)
					}
					if failed && !reflect.DeepEqual(unsealed(rows), unsealed(after)) {
						t.Errorf("call %d: the fault is hidden, and the rows are %v, want %v", n, rows, after)
					}
					ok(t, st.Close())
					st = faultState(t, t.TempDir())
					before = rowsOf(t, st.records)
					return failed
				}
				if !failed {
					t.Fatalf("call %d: %v", n, err)
				}
				if !reflect.DeepEqual(rows, before) {
					t.Errorf("call %d: half done: %v, want %v", n, rows, before)
				}
				cfg, err := st.Load()
				ok(t, err)
				if !reflect.DeepEqual(cfg.Sessions, sessions.Sessions) {
					t.Errorf("call %d: in memory %v, want %v", n, cfg.Sessions, sessions.Sessions)
				}
				return true
			})
			ok(t, st.Close())
		})
	}
}

// The step of a full restore that keeps the data of this computer fails whole,
// and works when the restart tries it again.
func TestSQLitePreserveLocalOutlivesEachFault(t *testing.T) {
	useFaults(t)
	dir := t.TempDir()
	st := faultState(t, dir)
	want := rowsOf(t, st.records)["records utility-log.jsonl/0"]
	before := rowsOf(t, st.records)
	ok(t, st.Close())
	eachFault(t, func(t *testing.T, at int, garble bool) bool {
		staged := t.TempDir()
		other, err := Open(filepath.Join(staged, DatabaseName))
		ok(t, err)
		ok(t, other.CloseForMove())
		arm(at, garble)
		err = PreserveLocal(dir, staged)
		failed := disarm()
		if (err != nil) != failed {
			t.Errorf("call %d: %v", at, err)
		}
		ok(t, PreserveLocal(dir, staged))
		if got := rowsOf(t, newDatabase(t, staged).records)["records utility-log.jsonl/0"]; got != want {
			t.Errorf("call %d: %q, want %q", at, got, want)
		}
		return failed
	})
	if got := rowsOf(t, newDatabase(t, dir).records); !reflect.DeepEqual(got, before) {
		t.Errorf("changed the source: %v", got)
	}
}
