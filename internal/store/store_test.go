package store

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func openTestStore(t *testing.T) *Store {
	t.Helper()
	s, err := Open(filepath.Join(t.TempDir(), "sessions.json"))
	ok(t, err)
	return s
}

func TestLoadMissingReturnsDefaultConfig(t *testing.T) {
	s := openTestStore(t)
	cfg, err := s.Load()
	ok(t, err)
	if cfg.SchemaVersion != CurrentSchemaVersion || cfg.DefaultAgent != DefaultAgentName || cfg.Sessions == nil {
		t.Fatalf("default config = %+v", cfg)
	}
}

func TestRetiredOpenCodeDefaultPreservesSavedData(t *testing.T) {
	s := openTestStore(t)
	raw := `{"schema_version":4,"default_agent":"opencode","profiles":{"legacy":{"provider":"opencode","mode":"safe"}},"sessions":{"opencode:deadbeef":{"id":"deadbeef","agent":"opencode","session_name":"uam-opencode-deadbeef","provider_session_id":"ses_legacy123","name":"retained work","mode":"safe","status":"active"}},"ui":{"sort":"state","peek_width":60},"future_setting":{"keep":true}}`
	ok(t, os.WriteFile(s.Path(), []byte(raw), 0o600))
	cfg, err := s.Load()
	ok(t, err)
	if cfg.DefaultAgent != DefaultAgentName {
		t.Fatalf("retired default = %q", cfg.DefaultAgent)
	}
	if before, err := os.ReadFile(s.Path()); err != nil || string(before) != raw {
		t.Fatalf("loading rewrote saved data: %v", err)
	}
	ok(t, s.Update(func(*Config) error { return nil }))
	cfg, err = s.Load()
	ok(t, err)
	record := cfg.Sessions["opencode:deadbeef"]
	if len(cfg.Sessions) != 1 || record.Agent != "opencode" || record.Name != "retained work" || record.ProviderSessionID != "ses_legacy123" || record.Mode != ModeSafe {
		t.Fatalf("retired record changed: %+v", record)
	}
	after, err := os.ReadFile(s.Path())
	ok(t, err)
	for _, keys := range [][]string{{"profiles", "legacy", "provider"}, {"ui", "peek_width"}, {"future_setting", "keep"}} {
		if !hasJSONPath(t, after, keys...) {
			t.Fatalf("legacy/unknown path %v dropped: %s", keys, after)
		}
	}
}

func TestSaveLoadRoundTrip(t *testing.T) {
	s := openTestStore(t)
	now := time.Now().UTC().Truncate(time.Second)
	ok(t, s.Update(func(cfg *Config) error {
		cfg.Sessions[Key("claude", "12345678")] = SessionRecord{
			ID:           "12345678-1234-4234-9234-123456789abc",
			Agent:        "claude",
			CommandAlias: "ghcp",
			Name:         "fix tests",
			Mode:         ModeYolo,
			Workdir:      "/tmp/repo",
			SessionName:  "uam-claude-12345678",
			CreatedAt:    now,
			LastSeenAt:   now,
			Pinned:       true,
			Group:        "repo",
			SortIndex:    7,
		}
		return nil
	}))
	loaded, err := s.Load()
	ok(t, err)
	got := loaded.Sessions[Key("claude", "12345678")]
	if got.Name != "fix tests" || got.CommandAlias != "ghcp" || !got.Pinned || got.Group != "repo" || got.SortIndex != 7 {
		t.Fatalf("loaded record mismatch: %+v", got)
	}
}

func TestSessionRecordCommandAliasJSONOmitEmpty(t *testing.T) {
	withoutAlias, err := json.Marshal(SessionRecord{ID: "id", Agent: "fake"})
	ok(t, err)
	if strings.Contains(string(withoutAlias), "command_alias") {
		t.Fatalf("empty command alias should be omitted: %s", withoutAlias)
	}
	withAlias, err := json.Marshal(SessionRecord{ID: "id", Agent: "fake", CommandAlias: "ghcp"})
	ok(t, err)
	if !strings.Contains(string(withAlias), `"command_alias":"ghcp"`) {
		t.Fatalf("command alias should be serialized: %s", withAlias)
	}
}

func TestLoadCorruptJSONBacksUpAndStartsFresh(t *testing.T) {
	s := openTestStore(t)
	ok(t, os.WriteFile(s.Path(), []byte("{bad json"), 0o644))
	cfg, err := s.Load()
	ok(t, err)
	if len(cfg.Sessions) != 0 {
		t.Fatalf("sessions = %d, want 0", len(cfg.Sessions))
	}
	matches, err := filepath.Glob(s.Path() + ".bak.*")
	if err != nil || len(matches) != 1 {
		t.Fatalf("backup matches=%v err=%v", matches, err)
	}
}

func TestMigrateOlderSchemas(t *testing.T) {
	cases := []struct {
		name  string
		doc   map[string]any
		check func(t *testing.T, cfg Config)
	}{
		{
			name: "v0 creates backup",
			doc:  map[string]any{"schema_version": 0, "sessions": map[string]any{}},
		},
		{
			name: "v1 backfills status active",
			doc: map[string]any{
				"schema_version": 1,
				"sessions": map[string]any{
					"claude:abcd1234": map[string]any{"id": "abcd1234", "agent": "claude", "tmux_session": "uam-claude-abcd1234"},
				},
			},
			check: func(t *testing.T, cfg Config) {
				rec, found := cfg.Sessions["claude:abcd1234"]
				if !found || rec.Status != StatusActive {
					t.Fatalf("migrated v1 session = %+v (found=%v)", rec, found)
				}
			},
		},
		{
			name: "v2 preserves command alias",
			doc: map[string]any{
				"schema_version": 2,
				"sessions": map[string]any{
					"copilot:abcd1234": map[string]any{
						"id": "abcd1234", "agent": "copilot", "command_alias": "ghcp",
						"tmux_session": "uam-copilot-abcd1234", "workdir": "/tmp/repo", "status": "active",
					},
				},
			},
			check: func(t *testing.T, cfg Config) {
				if rec := cfg.Sessions["copilot:abcd1234"]; rec.CommandAlias != "ghcp" {
					t.Fatalf("command alias = %q, want ghcp", rec.CommandAlias)
				}
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := openTestStore(t)
			data, err := json.Marshal(tc.doc)
			ok(t, err)
			ok(t, os.WriteFile(s.Path(), data, 0o600))
			cfg, err := s.Load()
			ok(t, err)
			if cfg.SchemaVersion != CurrentSchemaVersion {
				t.Fatalf("schema = %d, want %d", cfg.SchemaVersion, CurrentSchemaVersion)
			}
			matches, err := filepath.Glob(s.Path() + ".bak.*")
			if err != nil || len(matches) != 1 {
				t.Fatalf("backups = %v, err = %v", matches, err)
			}
			if tc.check != nil {
				tc.check(t, cfg)
			}
		})
	}
}

func TestStoreUpdateIsAtomicUnderConcurrency(t *testing.T) {
	// Concurrent writers each inserting a distinct session key must not lose each other's writes.
	const writers = 20
	s := openTestStore(t)
	var wg sync.WaitGroup
	for i := range writers {
		wg.Go(func() {
			key := Key("claude", fmt.Sprintf("sess%04d", i))
			if err := s.Update(func(cfg *Config) error {
				cfg.Sessions[key] = SessionRecord{ID: key, Agent: "claude"}
				return nil
			}); err != nil {
				t.Errorf("Update(%s): %v", key, err)
			}
		})
	}
	wg.Wait()

	cfg, err := s.Load()
	ok(t, err)
	if len(cfg.Sessions) != writers {
		t.Fatalf("sessions = %d, want %d (lost writes)", len(cfg.Sessions), writers)
	}
	for i := range writers {
		key := Key("claude", fmt.Sprintf("sess%04d", i))
		if _, found := cfg.Sessions[key]; !found {
			t.Errorf("missing key %q after concurrent updates", key)
		}
	}
}

func TestUpdateSerializesConcurrentWriters_Race(t *testing.T) {
	// Concurrent writers performing a read-modify-write on the SAME key must serialize.
	const writers = 25
	s := openTestStore(t)
	key := Key("claude", "shared00")
	ok(t, s.Update(func(cfg *Config) error {
		cfg.Sessions[key] = SessionRecord{ID: "shared00", Agent: "claude"}
		return nil
	}))

	var wg sync.WaitGroup
	for range writers {
		wg.Go(func() {
			if err := s.Update(func(cfg *Config) error {
				rec := cfg.Sessions[key]
				rec.SortIndex++
				cfg.Sessions[key] = rec
				return nil
			}); err != nil {
				t.Errorf("Update: %v", err)
			}
		})
	}
	wg.Wait()

	cfg, err := s.Load()
	ok(t, err)
	if got := cfg.Sessions[key].SortIndex; got != writers {
		t.Fatalf("SortIndex = %d, want %d (lost read-modify-write updates)", got, writers)
	}
}

func TestNormalizeBackfillsStatusForExistingSessions(t *testing.T) {
	cfg := Config{
		SchemaVersion: CurrentSchemaVersion,
		Sessions: map[string]SessionRecord{
			"claude:deadbeef": {ID: "deadbeef", Agent: "claude"},
		},
	}
	if got := normalize(cfg).Sessions["claude:deadbeef"].Status; got != StatusActive {
		t.Fatalf("status = %q, want %q", got, StatusActive)
	}
}

// A limit of working Threads outside its bounds is none.
func TestLoadClearsAnInvalidThreadLimit(t *testing.T) {
	for stored, want := range map[int]int{0: 0, 1: 1, MaxThreadLimit: MaxThreadLimit, MaxThreadLimit + 1: 0, -1: 0} {
		s := openTestStore(t)
		ok(t, os.WriteFile(s.Path(), fmt.Appendf(nil, `{"schema_version":%d,"web_settings":{"thread_limit":%d}}`, CurrentSchemaVersion, stored), 0600))
		cfg, err := s.Load()
		ok(t, err)
		if cfg.WebSettings.ThreadLimit != want {
			t.Errorf("stored %d loads as %d, want %d", stored, cfg.WebSettings.ThreadLimit, want)
		}
	}
}
