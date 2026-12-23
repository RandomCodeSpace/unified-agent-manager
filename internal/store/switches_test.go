package store

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// switchKeys are the keys of the switches uam saved before WebSwitches held
// them. Saved files have them, so none may change; a new switch need not
// be listed. failure_retry and resume_interrupted were switches too: they are
// settings that are on by default now, and still load
// (TestResumeSettingOfEarlierVersions).
var switchKeys = strings.Fields(`utility_unlimited check_gate retitle_threads auto_mode_recovery
	secret_input ci_fix_loop review_feedback merge_when_green routine_events backups
	thread_messages handoff_evidence provider_icons autopilot gitlab_auto_investigate sdd_suggest_extensions
	sdd_step_agents sdd_gitlab_issues sdd_extension_steps sdd_specs_repo`)

// savedSettings reads the web settings in the file at path, by key.
func savedSettings(t *testing.T, path string) map[string]any {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var file struct {
		WebSettings map[string]any `json:"web_settings"`
	}
	if err := json.Unmarshal(data, &file); err != nil {
		t.Fatal(err)
	}
	return file.WebSettings
}

// A saved switch loads, one turned off is off after a restart too, and a key of
// a newer version stays as it is.
func TestWebSwitchesKeepTheirSavedForm(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "sessions.json")
	want := map[string]any{"send_default": WebSendQueue, "later_switch": true, "later": map[string]any{"a": 1.0}}
	for _, key := range switchKeys {
		want[key] = true
	}
	open := func() *Store {
		t.Helper()
		st, err := Open(path)
		if err != nil {
			t.Fatal(err)
		}
		return st
	}
	if err := open().Update(func(c *Config) error { c.WebSettings.SendDefault = WebSendQueue; return nil }); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var file map[string]any
	if err := json.Unmarshal(data, &file); err != nil {
		t.Fatal(err)
	}
	file["web_settings"] = want
	if data, err = json.Marshal(file); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	on := func(cfg Config, key string) bool {
		t.Helper()
		if !IsWebSwitch(key) {
			t.Fatalf("%s is no switch any more", key)
		}
		return reflect.ValueOf(cfg.WebSettings.WebSwitches).Field(webSwitchFields[key]).Bool()
	}
	for _, key := range switchKeys {
		if err := open().Update(func(c *Config) error {
			if !on(*c, key) {
				t.Errorf("%s: the saved switch did not load", key)
			}
			if !c.WebSettings.Set(key, false) {
				t.Errorf("%s is no switch", key)
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		cfg, err := open().Load()
		if err != nil {
			t.Fatal(err)
		}
		if on(cfg, key) {
			t.Errorf("%s was turned off and is on again after a restart", key)
		}
		delete(want, key)
		if got := savedSettings(t, path); !reflect.DeepEqual(got, want) {
			t.Fatalf("%s off: saved %v, want %v", key, got, want)
		}
	}
	if err := open().Update(func(c *Config) error { c.WebSettings.Set("check_gate", true); return nil }); err != nil {
		t.Fatal(err)
	}
	want["check_gate"] = true
	if got := savedSettings(t, path); !reflect.DeepEqual(got, want) {
		t.Fatalf("on again: saved %v, want %v", got, want)
	}
	if cfg, err := open().Load(); err != nil || cfg.WebSettings.Set("later_switch", false) {
		t.Fatalf("a key of a newer version counts as a switch (%v)", err)
	}
}

// Each switch is a boolean that is left out while it is off, under a key that
// no other setting has.
func TestWebSwitchesHaveOneForm(t *testing.T) {
	t.Parallel()
	settings := reflect.TypeFor[WebSettings]()
	for f := range reflect.TypeFor[WebSwitches]().Fields() {
		key, options, _ := strings.Cut(f.Tag.Get("json"), ",")
		if key == "" || options != "omitempty" || f.Type.Kind() != reflect.Bool {
			t.Errorf("%s %s `%s`: want a bool with json:\"<key>,omitempty\"", f.Name, f.Type, f.Tag)
		}
		for i := range settings.NumField() {
			other := settings.Field(i)
			if name, _, _ := strings.Cut(other.Tag.Get("json"), ","); name == key || other.Name == f.Name {
				t.Errorf("%s is also the field %s of WebSettings, which hides the switch", f.Name, other.Name)
			}
		}
	}
}
