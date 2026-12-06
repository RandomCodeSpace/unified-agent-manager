package store

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDefaultPathBranches(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("UAM_CONFIG_DIR", "")
	t.Setenv("XDG_CONFIG_HOME", dir)
	if got := DefaultPath(); got != filepath.Join(dir, "uam", "sessions.json") {
		t.Fatalf("xdg path=%s", got)
	}
	// Without either variable the user config directory under HOME is used,
	// and without HOME a relative directory.
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv("HOME", dir)
	if base, err := os.UserConfigDir(); err != nil || !strings.HasPrefix(base, dir) || DefaultPath() != filepath.Join(base, "uam", "sessions.json") {
		t.Fatalf("home path=%s (user config dir %s, %v)", DefaultPath(), base, err)
	}
	t.Setenv("HOME", "")
	if got := DefaultPath(); got != filepath.Join(".uam", "sessions.json") {
		t.Fatalf("fallback path=%s", got)
	}
}

func TestPathsUpdateAndHelpers(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("UAM_CONFIG_DIR", dir)
	if got := DefaultPath(); got != filepath.Join(dir, "sessions.json") {
		t.Fatalf("path=%s", got)
	}
	s, err := Open("")
	ok(t, err)
	if s.Path() != filepath.Join(dir, "sessions.json") {
		t.Fatal(s.Path())
	}
	if ShortID("123456789") != "12345678" || Key("Claude", "abcdefghi") != "claude:abcdefgh" {
		t.Fatal("helpers")
	}
	ok(t, s.Update(func(cfg *Config) error {
		cfg.Sessions["a:old"] = SessionRecord{ID: "old", Agent: "a", SessionName: "missing"}
		return nil
	}))
	cfg, err := s.Load()
	ok(t, err)
	if _, found := cfg.Sessions["a:old"]; !found {
		t.Fatalf("saved record missing: %+v", cfg.Sessions)
	}
}

func TestOpenAndSaveErrors(t *testing.T) {
	file := filepath.Join(t.TempDir(), "file")
	ok(t, os.WriteFile(file, []byte("x"), 0o644))
	if _, err := Open(filepath.Join(file, "sessions.json")); err == nil {
		t.Fatal("expected open mkdir error")
	}
	s := &Store{path: filepath.Join(file, "sessions.json")}
	if err := s.Update(func(*Config) error { return nil }); err == nil {
		t.Fatal("expected update mkdir error")
	}
}

func TestNormalizeMigrateBackupMoveAside(t *testing.T) {
	dir := t.TempDir()
	s := &Store{path: filepath.Join(dir, "sessions.json")}
	cfg := normalize(Config{})
	if cfg.SchemaVersion != CurrentSchemaVersion || cfg.DefaultAgent != "copilot" || cfg.Sessions == nil {
		t.Fatalf("bad normalize %+v", cfg)
	}
	old := Config{SchemaVersion: 0}
	if migrated := migrate(old); migrated.SchemaVersion != CurrentSchemaVersion {
		t.Fatalf("bad migrate %+v", migrated)
	}
	ok(t, os.WriteFile(s.path, []byte("ok"), 0o644))
	ok(t, s.copyBackup())
	if matches, _ := filepath.Glob(filepath.Join(dir, "sessions.json.bak.*")); len(matches) == 0 {
		t.Fatal("no backup")
	}
	if _, err := s.moveAside(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(s.path); !os.IsNotExist(err) {
		t.Fatalf("file still exists/stat err %v", err)
	}
}
