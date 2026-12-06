package store

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

// ---------------------------------------------------------------------------
// F45 — the atomic write must use a randomly-suffixed temp file in the SAME
// directory (os.CreateTemp(filepath.Dir(path), ...)). The old fixed
// "<path>.tmp.<pid>" name had no O_EXCL/random suffix, so a stale orphan from a
// previously-killed run with the same PID could linger or be silently reused.
// ---------------------------------------------------------------------------

func TestSaveLeavesNoTempOrphan(t *testing.T) {
	dir := t.TempDir()
	s, err := Open(filepath.Join(dir, "sessions.json"))
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if err := s.Update(func(*Config) error { return nil }); err != nil {
		t.Fatalf("Update: %v", err)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		name := e.Name()
		if name == "sessions.json" || name == "sessions.json.lock" {
			continue
		}
		t.Fatalf("unexpected leftover file after Save: %q", name)
	}
}

// A save whose final rename fails removes its temp file.
func TestSaveFailedRenameLeavesNoTempOrphan(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "sessions.json")
	if err := os.Mkdir(path, 0o700); err != nil {
		t.Fatal(err)
	}
	s := &Store{path: path}
	if err := s.saveNoLock(DefaultConfig()); err == nil {
		t.Fatal("saveNoLock replaced a directory")
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		if name := e.Name(); name != "sessions.json" && name != "sessions.json.lock" {
			t.Fatalf("unexpected leftover file after a failed Save: %q", name)
		}
	}
}

func TestSaveDoesNotUsePredictablePidTempName(t *testing.T) {
	// Pre-occupy the OLD predictable "<path>.tmp.<pid>" name with a DIRECTORY.
	// The legacy code opened that exact path with O_CREATE|O_TRUNC|O_WRONLY,
	// which fails on a directory, so Save would error. The fixed code uses
	// os.CreateTemp with a random suffix and never touches the predictable
	// name, so Save succeeds — proving the temp name is no longer predictable.
	dir := t.TempDir()
	path := filepath.Join(dir, "sessions.json")
	predictable := fmt.Sprintf("%s.tmp.%d", path, os.Getpid())
	if err := os.Mkdir(predictable, 0o700); err != nil {
		t.Fatal(err)
	}
	s, err := Open(path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if err := s.Update(func(*Config) error { return nil }); err != nil {
		t.Fatalf("Update must not rely on the predictable PID temp name: %v", err)
	}
	if _, err := s.Load(); err != nil {
		t.Fatalf("Load after Save: %v", err)
	}
}

// A save killed mid-write leaves its temp file; the next Load removes it and
// nothing else.
func TestLoadRemovesTempOrphansOfKilledSaves(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "sessions.json")
	s, err := Open(path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	if err := s.Update(func(*Config) error { return nil }); err != nil {
		t.Fatalf("Update: %v", err)
	}
	backup := path + ".bak.1"
	for _, p := range []string{path + ".tmp.578666143", backup} {
		if err := os.WriteFile(p, []byte("{"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := s.Load(); err != nil {
		t.Fatalf("Load: %v", err)
	}
	if _, err := os.Stat(path + ".tmp.578666143"); !os.IsNotExist(err) {
		t.Fatalf("temp orphan survived Load: %v", err)
	}
	for _, p := range []string{path, backup} {
		if _, err := os.Stat(p); err != nil {
			t.Fatalf("Load removed %s: %v", filepath.Base(p), err)
		}
	}
}
