package store

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// newerState is a state file of this schema with, in each list, one entry
// this version reads and one a newer version could have written.
const newerState = `{
  "schema_version": 4,
  "default_agent": "copilot",
  "sessions": {},
  "web_projects": {
    "p1": {"id": "p1", "name": "one", "dir": "/work/one", "created_at": "2026-12-01T00:00:00Z"},
    "p2": {"id": "p2", "name": "far", "dir": "ssh://build/work", "created_at": "2026-12-01T00:00:00Z", "host": {"port": 22}}
  },
  "web_routines": {
    "r1": {"id": "r1", "project_id": "p1", "name": "daily", "prompt": "go", "provider": "copilot", "model": "", "schedule": {"kind": "daily", "time": "09:00", "weekday": 0}, "enabled": true, "mode": "safe", "max_runs_per_day": 1, "max_minutes": 30, "created_at": "2026-12-01T00:00:00Z"},
    "r2": {"id": "r2", "project_id": "p1", "name": "on tag", "prompt": "ship <it>", "provider": "copilot", "model": "", "schedule": {"kind": "tag_pushed", "pattern": "v*"}, "enabled": true, "mode": "safe", "max_runs_per_day": 1, "max_minutes": 30, "created_at": "2026-12-01T00:00:00Z"},
    "r3": {"id": "r3", "project_id": "p2", "name": "far daily", "prompt": "go", "provider": "copilot", "model": "", "schedule": {"kind": "daily", "time": "09:00", "weekday": 0}, "enabled": true, "mode": "safe", "max_runs_per_day": 1, "max_minutes": 30, "created_at": "2026-12-01T00:00:00Z"},
    "r4": {"id": "r4", "project_id": "removed", "name": "left over", "prompt": "go", "provider": "copilot", "model": "", "schedule": {"kind": "tag_pushed"}, "enabled": true, "mode": "safe", "max_runs_per_day": 1, "max_minutes": 30, "created_at": "2026-12-01T00:00:00Z"}
  },
  "web_message_pairs": {
    "a:b": {"id": "a:b", "a": "a", "b": "b", "state": "allowed", "used": 0, "limit": 3, "messages": [], "updated_at": "2026-12-01T00:00:00Z"},
    "c:d": {"id": "c:d", "a": "c", "b": "d", "state": "scheduled", "used": 0, "limit": 3, "messages": [], "updated_at": "2026-12-01T00:00:00Z", "until": "2027-01-01T00:00:00Z"}
  },
  "web_branches": {"/work/one/.git": ["uam/a", "uam/new kind"]},
  "web_settings": {
    "hidden_models": {"copilot": ["m1"], "other": [""]},
    "title_model": {"copilot": "small", "": "any"},
    "custom_models": [
      {"name": "far", "base_url": "https://far.example/v1", "model_id": "x", "wire_api": "streams", "api_key_env": "UAM_BYOM_FAR", "region": "eu"},
      {"name": "lab", "base_url": "https://lab.example/v1", "model_id": "m", "api_key_env": "UAM_BYOM_LAB"}
    ],
    "trusted_domains": ["example.com", "[2001:db8::1]"]
  }
}`

func openNewerState(t *testing.T) (*Store, *bytes.Buffer) {
	t.Helper()
	var logs bytes.Buffer
	previous := log.SetLogger(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { log.SetLogger(previous) })
	path := filepath.Join(t.TempDir(), "sessions.json")
	if err := os.WriteFile(path, []byte(newerState), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	return s, &logs
}

// stateLists is the state file's lists, decoded without this version's types.
func stateLists(t *testing.T, data []byte) map[string]any {
	t.Helper()
	var file map[string]any
	if err := json.Unmarshal(data, &file); err != nil {
		t.Fatal(err)
	}
	return file
}

// Going back to an earlier version with the same schema loses nothing: the
// entries it cannot read are out of the app's sight and still in the file,
// unchanged, after every save.
func TestSavesKeepEntriesANewerVersionWrote(t *testing.T) {
	s, logs := openNewerState(t)
	for i := range 3 {
		if err := s.Update(func(cfg *Config) error {
			if len(cfg.WebProjects) != 1 || len(cfg.WebRoutines) != 1 || len(cfg.WebMessagePairs) != 1 || len(cfg.WebSettings.CustomModels) != 1 || len(cfg.WebSettings.TrustedDomains) != 1 {
				t.Fatalf("an unreadable entry reached the app: %+v", cfg)
			}
			p := cfg.WebProjects["p1"]
			p.Name = strings.Repeat("x", i+1)
			cfg.WebProjects["p1"] = p
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	data, err := os.ReadFile(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	got, want := stateLists(t, data), stateLists(t, []byte(newerState))
	// Expected: the change made, the routine of a removed Project gone, and
	// the readable entries first in an array.
	want["web_projects"].(map[string]any)["p1"].(map[string]any)["name"] = "xxx"
	delete(want["web_routines"].(map[string]any), "r4")
	settings := want["web_settings"].(map[string]any)
	models := settings["custom_models"].([]any)
	models[0], models[1] = models[1], models[0]
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("saved file:\n%s", data)
	}

	if text := s.Unreadable(); text != "1 Utility model choice, 1 custom model, 1 hidden model, 1 message permission, 1 project, 2 routines, 1 saved branch name and 1 trusted domain" {
		t.Fatalf("told the owner %q", text)
	}
	if n := strings.Count(logs.String(), "a saved entry cannot be used by this version"); n != 9 {
		t.Fatalf("%d log lines, want one for each of 9 entries:\n%s", n, logs)
	}

	// The same file in another Store, as after a restart.
	again, err := Open(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := again.Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Unreadable("web_routines") != 2 || cfg.Unreadable("web_settings", "custom_models") != 1 || again.Unreadable() != s.Unreadable() {
		t.Fatalf("after a restart: %q", again.Unreadable())
	}
}

// An entry the owner made anew replaces the unreadable one of the same name.
func TestANewEntryReplacesTheUnreadableOne(t *testing.T) {
	s, _ := openNewerState(t)
	fresh := WebCustomModel{Name: "far", BaseURL: "https://far.example/v2", ModelID: "x", APIKeyEnv: "UAM_BYOM_FAR"}
	if err := s.Update(func(cfg *Config) error {
		cfg.WebSettings.CustomModels = append(cfg.WebSettings.CustomModels, fresh)
		cfg.WebRoutines["r2"] = cfg.WebRoutines["r1"]
		r := cfg.WebRoutines["r2"]
		r.ID = "r2"
		cfg.WebRoutines["r2"] = r
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.Update(func(*Config) error { return nil }); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	if text := string(data); strings.Contains(text, "tag_pushed") || strings.Contains(text, `"streams"`) || !strings.Contains(text, "far.example/v2") {
		t.Fatalf("saved file:\n%s", data)
	}
	if got := s.Unreadable(); !strings.Contains(got, "1 routine,") || strings.Contains(got, "custom model") {
		t.Fatalf("told the owner %q", got)
	}
}

// A copy without keys carries no key of a model this version cannot read.
func TestStripUnreadableKeys(t *testing.T) {
	data := []byte(`{"schema_version":4,"sessions":{},"web_settings":{"custom_models":[{"name":"far","base_url":"https://far.example","model_id":"x","wire_api":"streams","api_key":"enc1:c2VjcmV0","region":"eu"}]}}`)
	var cfg Config
	if err := cfg.UnmarshalJSON(data); err != nil {
		t.Fatal(err)
	}
	SetUnreadableAside(&cfg, data)
	if len(cfg.WebSettings.CustomModels) != 0 || cfg.Unreadable("web_settings", "custom_models") != 1 {
		t.Fatalf("not set aside: %+v", cfg.WebSettings)
	}
	full, err := json.Marshal(cfg)
	if err != nil || !strings.Contains(string(full), "c2VjcmV0") {
		t.Fatalf("with keys = %s, %v", full, err)
	}
	copied := cfg
	copied.StripUnreadableKeys("enc1:")
	out, err := json.Marshal(copied)
	if err != nil || strings.Contains(string(out), "c2VjcmV0") || !strings.Contains(string(out), `"region":"eu"`) {
		t.Fatalf("without keys = %s, %v", out, err)
	}
	if again, _ := json.Marshal(cfg); !bytes.Equal(again, full) {
		t.Fatal("stripping a copy changed the original")
	}
}
