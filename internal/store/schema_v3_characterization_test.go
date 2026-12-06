package store

import (
	"bytes"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func copyV3Fixture(t *testing.T) (string, []byte) {
	t.Helper()
	fixture, err := os.ReadFile(filepath.Join("testdata", "schema-v3-full.json"))
	ok(t, err)
	path := filepath.Join(t.TempDir(), "sessions.json")
	ok(t, os.WriteFile(path, fixture, 0o600))
	return path, fixture
}

func TestSchemaV3BaselineLoadsCurrentRecordsAndTopLevelUnknown(t *testing.T) {
	path, original := copyV3Fixture(t)
	s, err := Open(path)
	ok(t, err)

	cfg, err := s.Load()
	ok(t, err)
	ok(t, s.Update(func(*Config) error { return nil }))

	if cfg.SchemaVersion != CurrentSchemaVersion {
		t.Fatalf("schema = %d, want %d", cfg.SchemaVersion, CurrentSchemaVersion)
	}
	record, found := cfg.Sessions["claude:12345678"]
	if !found {
		t.Fatal("schema-v3 session was dropped")
	}
	if record.ID != "12345678-1234-4234-9234-123456789abc" || record.ProviderSessionID != "provider_session_12345678" {
		t.Fatalf("schema-v3 identity changed: %+v", record)
	}
	if record.CommandAlias != "claude-local" || record.Name != "preserve every field" || record.Prompt != "characterize schema v3" || record.Mode != ModeSafe || record.Workdir != "/tmp/schema-v3-worktree" || record.SessionName != "uam-claude-12345678" || record.Status != StatusActive {
		t.Fatalf("schema-v3 metadata changed: %+v", record)
	}
	if record.CreatedAt.Format("2006-01-02T15:04:05Z") != "2025-01-02T03:04:05Z" || record.LastSeenAt.Format("2006-01-02T15:04:05Z") != "2025-02-03T04:05:06Z" {
		t.Fatalf("schema-v3 timestamps changed: %+v", record)
	}
	if record.LastExitCode == nil || *record.LastExitCode != 23 || !record.Pinned || record.Group != "migration" || record.SortIndex != 17 {
		t.Fatalf("schema-v3 exit/order fields changed: %+v", record)
	}
	backups, err := filepath.Glob(path + ".bak.*")
	if err != nil || len(backups) != 1 {
		t.Fatalf("migration backups=%v err=%v", backups, err)
	}
	if backup, err := os.ReadFile(backups[0]); err != nil || !bytes.Equal(backup, original) {
		t.Fatalf("backup differs from v3 input: err=%v got=%s want=%s", err, backup, original)
	}
	after, err := os.ReadFile(path)
	ok(t, err)
	for _, pathKeys := range [][]string{
		{"top_level_extension"},
		{"ui", "peek_width"},
		{"sessions", "claude:12345678", "pr", "number"},
		{"sessions", "claude:12345678", "session_extension"},
	} {
		if !hasJSONPath(t, after, pathKeys...) {
			t.Fatalf("field %v was dropped: %s", pathKeys, after)
		}
	}
}

func TestSchemaV3BaselineCreatesBackupBeforeOlderMigration(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sessions.json")
	original := []byte(`{"schema_version":2,"sessions":{}}`)
	ok(t, os.WriteFile(path, original, 0o600))
	s, err := Open(path)
	ok(t, err)

	_, err = s.Load()
	ok(t, err)

	backups, err := filepath.Glob(path + ".bak.*")
	if err != nil || len(backups) != 1 {
		t.Fatalf("migration backups=%v err=%v", backups, err)
	}
	backup, err := os.ReadFile(backups[0])
	ok(t, err)
	if !bytes.Equal(backup, original) {
		t.Fatalf("backup differs from original: got=%s want=%s", backup, original)
	}
}

func TestMigrationFailurePreservesOriginal(t *testing.T) {
	for _, tc := range []struct {
		name           string
		failBackup     bool
		failWrite      bool
		expectBackup   bool
		wantErrMessage string
	}{
		{"write failure", false, true, true, "injected migration write failure"},
		{"backup failure", true, false, false, "injected migration backup failure"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			path, original := copyV3Fixture(t)
			s, err := Open(path)
			ok(t, err)
			injected := errors.New(tc.wantErrMessage)
			if tc.failBackup {
				s.migrationBackup = func() error { return injected }
				s.migrationWrite = func(Config) error {
					t.Fatal("migration write ran after backup failure")
					return nil
				}
			}
			if tc.failWrite {
				s.migrationWrite = func(Config) error {
					backups, globErr := filepath.Glob(path + ".bak.*")
					if globErr != nil || len(backups) != 1 {
						t.Fatalf("backup must exist before write: backups=%v err=%v", backups, globErr)
					}
					return injected
				}
			}
			_, loadErr := s.Load()
			if !errors.Is(loadErr, injected) {
				t.Fatalf("Load error=%v, want %v", loadErr, injected)
			}
			after, err := os.ReadFile(path)
			ok(t, err)
			if !bytes.Equal(after, original) {
				t.Fatalf("failed migration changed original: got=%s want=%s", after, original)
			}
		})
	}
}

func TestMigrationRetryIgnoresInterruptedTempState(t *testing.T) {
	path, original := copyV3Fixture(t)
	staleTemp := path + ".tmp.interrupted"
	ok(t, os.WriteFile(staleTemp, []byte("partial migration"), 0o600))
	first, err := Open(path)
	ok(t, err)
	first.migrationWrite = func(Config) error { return errors.New("interrupted") }
	if _, err := first.Load(); err == nil {
		t.Fatal("injected interruption unexpectedly succeeded")
	}
	if failedBytes, err := os.ReadFile(path); err != nil || !bytes.Equal(failedBytes, original) {
		t.Fatalf("interrupted attempt changed the original: %v", err)
	}
	second, err := Open(path)
	ok(t, err)
	cfg, err := second.Load()
	ok(t, err)
	if cfg.SchemaVersion != CurrentSchemaVersion || len(cfg.Sessions) != 1 {
		t.Fatalf("retry did not complete migration: %+v", cfg)
	}
	if stale, err := os.ReadFile(staleTemp); err != nil || string(stale) != "partial migration" {
		t.Fatalf("stale temp was reused: data=%q err=%v", stale, err)
	}
}

func TestSchemaV3BaselineQuarantinesMalformedJSON(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sessions.json")
	original := []byte("{malformed")
	ok(t, os.WriteFile(path, original, 0o600))
	s, err := Open(path)
	ok(t, err)

	cfg, err := s.Load()
	ok(t, err)
	if len(cfg.Sessions) != 0 {
		t.Fatalf("quarantine returned sessions: %+v", cfg.Sessions)
	}
	backups, err := filepath.Glob(path + ".bak.*")
	if err != nil || len(backups) != 1 {
		t.Fatalf("quarantine backups=%v err=%v", backups, err)
	}
	if quarantined, err := os.ReadFile(backups[0]); err != nil || !bytes.Equal(quarantined, original) {
		t.Fatalf("quarantine changed malformed bytes: err=%v got=%q want=%q", err, quarantined, original)
	}
}
