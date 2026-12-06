package store

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// ---------------------------------------------------------------------------
// F33 — newer-schema file must be preserved, not clobbered by an older binary
// ---------------------------------------------------------------------------

func TestLoadNewerSchemaIsPreservedNotClobbered(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "sessions.json")
	// A file written by a FUTURE binary: higher schema + an unknown field.
	future := map[string]any{
		"schema_version": CurrentSchemaVersion + 1,
		"default_agent":  "codex",
		"sessions":       map[string]any{},
		"ui":             map[string]any{"sort": "state", "peek_width": 60},
		"future_only":    map[string]any{"some": "value"},
	}
	data, err := json.MarshalIndent(future, "", "  ")
	ok(t, err)
	ok(t, os.WriteFile(path, data, 0o600))
	original, err := os.ReadFile(path)
	ok(t, err)

	s, err := Open(path)
	if err != nil {
		t.Fatalf("Open: %v", err)
	}
	cfg, err := s.Load()
	if err != nil {
		t.Fatalf("Load must not error on newer schema: %v", err)
	}
	if !cfg.ReadOnly {
		t.Fatal("newer-schema config must be flagged read-only")
	}
	// A write attempt against a read-only config must be refused (no clobber).
	if err := s.Update(func(c *Config) error { c.DefaultAgent = "claude"; return nil }); err == nil {
		t.Fatal("Update must refuse to write a read-only (newer-schema) config")
	}
	// The on-disk file must be byte-identical (unknown field intact).
	after, err := os.ReadFile(path)
	ok(t, err)
	if !bytes.Equal(original, after) {
		t.Fatalf("newer-schema file mutated on disk:\nbefore=%s\nafter=%s", original, after)
	}
}

func TestEqualSchemaUnknownFieldsPreserved(t *testing.T) {
	// Same schema version but carries an unknown top-level field.
	doc := map[string]any{
		"schema_version": CurrentSchemaVersion,
		"default_agent":  "claude",
		"sessions":       map[string]any{},
		"ui":             map[string]any{"group_by_dir": false, "sort": "state", "peek_width": 60},
		"experimental":   "keep-me",
	}
	s := openTestStore(t)
	data, err := json.MarshalIndent(doc, "", "  ")
	ok(t, err)
	ok(t, os.WriteFile(s.Path(), data, 0o600))

	cfg, err := s.Load()
	ok(t, err)
	if cfg.ReadOnly {
		t.Fatal("equal-schema config must NOT be read-only")
	}
	ok(t, s.Update(func(*Config) error { return nil }))
	after, err := os.ReadFile(s.Path())
	ok(t, err)
	var m map[string]json.RawMessage
	if err := json.Unmarshal(after, &m); err != nil {
		t.Fatalf("re-saved file is not valid JSON: %v", err)
	}
	if _, ok := m["experimental"]; !ok {
		t.Fatalf("unknown field 'experimental' dropped on round-trip: %s", after)
	}
}

func TestNormalConfigMarshalsByteIdentical(t *testing.T) {
	// A config with NO unknown fields must marshal byte-for-byte the same as it
	// did before the overflow machinery was introduced.
	cfg := DefaultConfig()
	cfg.Sessions[Key("claude", "abcd1234")] = SessionRecord{
		ID: "abcd1234", Agent: "claude", Name: "t", Mode: ModeYolo, Status: StatusActive,
	}

	got, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		t.Fatalf("MarshalIndent: %v", err)
	}
	// Round-trip through unmarshal then marshal again must be stable.
	var back Config
	if err := json.Unmarshal(got, &back); err != nil {
		t.Fatalf("Unmarshal: %v", err)
	}
	again, err := json.MarshalIndent(back, "", "  ")
	if err != nil {
		t.Fatalf("MarshalIndent (2): %v", err)
	}
	if !bytes.Equal(got, again) {
		t.Fatalf("round-trip not stable:\nfirst=%s\nsecond=%s", got, again)
	}
}

// ---------------------------------------------------------------------------
// F44 — normalize() must clamp/coerce invalid enum/range values, never drop
// ---------------------------------------------------------------------------

func TestNormalizeRejectsUnknownStatus(t *testing.T) {
	cfg := Config{
		SchemaVersion: CurrentSchemaVersion,
		Sessions: map[string]SessionRecord{
			"claude:weird001": {ID: "weird001", Agent: "claude", Status: Status("bananas")},
		},
	}
	got := normalize(cfg)
	rec, ok := got.Sessions["claude:weird001"]
	if !ok {
		t.Fatalf("normalize dropped the record with unknown status: %+v", got.Sessions)
	}
	if rec.Status != StatusActive {
		t.Fatalf("status = %q, want %q (unknown status must coerce to Active, never Closed)", rec.Status, StatusActive)
	}
}

func TestNormalizeCoercesUnknownOrEmptyModeToSafe(t *testing.T) {
	cfg := Config{
		SchemaVersion: CurrentSchemaVersion,
		Sessions: map[string]SessionRecord{
			"claude:weirdmod": {ID: "weirdmod", Agent: "claude", Mode: Mode("turbo"), Status: StatusActive},
			"claude:nomode":   {ID: "nomode", Agent: "claude", Status: StatusActive},
			"claude:yolo":     {ID: "yolo", Agent: "claude", Mode: ModeYolo, Status: StatusActive},
		},
	}
	got := normalize(cfg)
	for _, key := range []string{"claude:weirdmod", "claude:nomode"} {
		if rec := got.Sessions[key]; rec.Mode != ModeSafe {
			t.Fatalf("%s mode = %q, want %q (unknown/empty mode must fail closed to safe)", key, rec.Mode, ModeSafe)
		}
	}
	if rec := got.Sessions["claude:yolo"]; rec.Mode != ModeYolo {
		t.Fatalf("valid yolo mode = %q, want %q (valid modes must survive)", rec.Mode, ModeYolo)
	}
}

func TestLoadNewerSchemaStillDropsInvalidAndCoercesRecords(t *testing.T) {
	future := map[string]any{
		"schema_version": CurrentSchemaVersion + 1,
		"default_agent":  "claude",
		"sessions": map[string]any{
			"claude:bad;id":   map[string]any{"id": "bad;id", "agent": "claude", "status": "active", "mode": "yolo"},
			"claude:weirdmod": map[string]any{"id": "weirdmod", "agent": "claude", "status": "active", "mode": "turbo"},
		},
		"ui": map[string]any{"sort": "state", "peek_width": 60},
	}
	s := openTestStore(t)
	data, err := json.MarshalIndent(future, "", "  ")
	ok(t, err)
	ok(t, os.WriteFile(s.Path(), data, 0o600))
	cfg, err := s.Load()
	ok(t, err)
	if !cfg.ReadOnly {
		t.Fatal("newer-schema config must stay read-only")
	}
	if _, ok := cfg.Sessions["claude:bad;id"]; ok {
		t.Fatal("unsafe record must be dropped even on a newer-schema load")
	}
	if rec := cfg.Sessions["claude:weirdmod"]; rec.Mode != ModeSafe {
		t.Fatalf("mode = %q, want %q (newer-schema load must still coerce)", rec.Mode, ModeSafe)
	}
	after, err := os.ReadFile(s.Path())
	ok(t, err)
	if !bytes.Equal(data, after) {
		t.Fatalf("newer-schema file mutated on disk:\nbefore=%s\nafter=%s", data, after)
	}
}

func TestNormalizeNeverDropsSessions(t *testing.T) {
	cfg := Config{
		SchemaVersion: CurrentSchemaVersion,
		Sessions: map[string]SessionRecord{
			"a:1": {ID: "1", Agent: "a", Status: Status("x"), Mode: Mode("y")},
			"b:2": {ID: "2", Agent: "b", Status: StatusClosedByUser, Mode: ModeSafe},
			"c:3": {ID: "3", Agent: "c"},
		},
	}
	got := normalize(cfg)
	if len(got.Sessions) != 3 {
		t.Fatalf("sessions = %d, want 3 (normalize must never delete records)", len(got.Sessions))
	}
	// The deliberately-closed record must NOT be flipped to Active.
	if got.Sessions["b:2"].Status != StatusClosedByUser {
		t.Fatalf("b:2 status = %q, want %q (valid closed status must survive)", got.Sessions["b:2"].Status, StatusClosedByUser)
	}
}
