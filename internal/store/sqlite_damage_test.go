package store

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// damage writes over the middle of the closed database in dir.
func damage(t *testing.T, dir string) {
	t.Helper()
	f, err := os.OpenFile(filepath.Join(dir, DatabaseName), os.O_RDWR, 0)
	ok(t, err)
	info, err := f.Stat()
	ok(t, err)
	_, err = f.WriteAt([]byte(strings.Repeat("damaged!", 200<<10/8)), info.Size()/2)
	ok(t, err)
	ok(t, f.Close())
}

func TestSQLiteTellsOfDamagedPages(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, DatabaseName)
	s, err := Open(path)
	ok(t, err)
	for _, name := range []string{"a", "b", "c", "d"} {
		ok(t, s.Records().Write(filepath.Join(dir, "web-attachments", name+".json"), "", []byte(strings.Repeat(name, 200<<10))))
	}
	if found, err := s.Records().Damage(t.Context()); found != "" || err != nil {
		t.Fatalf("a good database: %q, %v", found, err)
	}
	ended, end := context.WithCancel(t.Context())
	end()
	if found, err := s.Records().Damage(ended); found != "" || !errors.Is(err, context.Canceled) {
		t.Fatalf("a check that ended: %q, %v", found, err)
	}
	ok(t, s.Close())

	damage(t, dir)
	s, err = Open(path)
	ok(t, err)
	t.Cleanup(func() { _ = s.Close() })
	if _, err := s.Load(); err != nil {
		t.Fatalf("the damage reaches the threads, so the start tells of it: %v", err)
	}
	if found, err := s.Records().Damage(t.Context()); found == "" || err != nil {
		t.Fatalf("a damaged database: %q, %v", found, err)
	}
}
