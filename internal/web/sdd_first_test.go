package web

import (
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func sddFirstGet(t *testing.T, ts *testServer) map[string]any {
	t.Helper()
	var got map[string]any
	noErr(t, json.Unmarshal(ts.want(t, http.StatusOK, http.MethodGet, "/api/settings", "", withCookie(ts)).Body.Bytes(), &got))
	return got
}

// The first-step texts start at their defaults, keep an explicit empty
// value apart from the default through a restart, and reset to it.
func TestSDDFirstStepSettings(t *testing.T) {
	noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	got := sddFirstGet(t, ts)
	want := map[string]any{
		"sdd_speckit_first_existing":  defaultSpecKitFirstExisting,
		"sdd_speckit_first_new":       "",
		"sdd_openspec_first_existing": defaultOpenSpecFirstExisting,
		"sdd_openspec_first_new":      "",
	}
	for key, value := range want {
		if got[key] != value {
			t.Errorf("default %s = %#v", key, got[key])
		}
	}
	if !strings.HasPrefix(defaultSpecKitFirstExisting, "Review the repository structure, README, and CI configuration.") || !strings.HasPrefix(defaultOpenSpecFirstExisting, "Read the repository structure") {
		t.Fatal("defaults changed")
	}

	w := ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"sdd_speckit_first_existing":"","sdd_openspec_first_new":"Describe the idea.\n\tKeep it short."}`, auth)
	var saved Settings
	noErr(t, json.Unmarshal(w.Body.Bytes(), &saved))
	if saved.SDDSpecKitFirstExisting != "" || saved.SDDOpenSpecFirstNew != "Describe the idea.\n\tKeep it short." || saved.SDDOpenSpecFirstExisting != defaultOpenSpecFirstExisting {
		t.Fatalf("PATCH = %s", w.Body)
	}
	cfg, err := ts.m.store.Load()
	noErr(t, err)
	if v := cfg.WebSettings.SDDSpecKitFirstExisting; v == nil || *v != "" || cfg.WebSettings.SDDSpecKitFirstNew != nil {
		t.Fatalf("stored %+v", cfg.WebSettings)
	}
	reloaded := startManager(t, ts.m.store, ts.prov).Settings()
	if reloaded.SDDSpecKitFirstExisting != "" || reloaded.SDDOpenSpecFirstNew != "Describe the idea.\n\tKeep it short." || reloaded.SDDOpenSpecFirstExisting != defaultOpenSpecFirstExisting {
		t.Fatalf("after a restart = %+v", reloaded)
	}

	// The same value again changes nothing; the default typed in is kept as
	// the owner's.
	before, _ := ts.m.store.Load()
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"sdd_speckit_first_existing":""}`, auth)
	if after, _ := ts.m.store.Load(); *after.WebSettings.SDDSpecKitFirstExisting != *before.WebSettings.SDDSpecKitFirstExisting {
		t.Fatal("no-op PATCH changed the store")
	}
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"sdd_speckit_first_new":""}`, auth)
	if cfg, _ := ts.m.store.Load(); cfg.WebSettings.SDDSpecKitFirstNew == nil {
		t.Fatal("an explicit empty value equal to the default was not kept")
	}

	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"sdd_first_reset":["speckit_existing","openspec_new","speckit_new"]}`, auth)
	if got := sddFirstGet(t, ts); got["sdd_speckit_first_existing"] != defaultSpecKitFirstExisting || got["sdd_openspec_first_new"] != "" {
		t.Fatalf("reset = %v", got)
	}
	if cfg, _ := ts.m.store.Load(); cfg.WebSettings.SDDSpecKitFirstExisting != nil || cfg.WebSettings.SDDOpenSpecFirstNew != nil || cfg.WebSettings.SDDSpecKitFirstNew != nil {
		t.Fatalf("reset stored %+v", cfg.WebSettings)
	}
}

// A first-step text over 4000 bytes, not UTF-8 or with control characters
// other than newline and tab is refused, naming the field.
func TestSDDFirstStepValidation(t *testing.T) {
	noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	ok := strings.Repeat("é", 2000)
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"sdd_openspec_first_existing":"`+ok+`"}`, auth)
	for body, want := range map[string]string{
		`{"sdd_openspec_first_existing":"` + ok + `x"}`:                   "sdd_openspec_first_existing must be at most 4000 bytes",
		`{"sdd_speckit_first_new":"a\u0000b"}`:                            "sdd_speckit_first_new must not contain control characters",
		`{"sdd_speckit_first_new":"a\rb"}`:                                "sdd_speckit_first_new must not contain control characters",
		`{"sdd_speckit_first_existing":null}`:                             "sdd_speckit_first_existing must be a string",
		`{"sdd_first_reset":["speckit_old"]}`:                             "sdd_first_reset names unknown text speckit_old",
		`{"sdd_first_reset":null}`:                                        "sdd_first_reset must be a list",
		"{\"sdd_speckit_first_new\":\"a\xffb\"}":                          "sdd_speckit_first_new must be valid UTF-8",
		`{"sdd_first_reset":"speckit_new"}`:                               "sdd_first_reset must be a list",
		`{"sdd_first_reset":["speckit_new"],"sdd_speckit_first_new":"x"}`: "sdd_speckit_first_new cannot be set and reset",
	} {
		if w := ts.want(t, http.StatusBadRequest, http.MethodPatch, "/api/settings", body, auth); !strings.Contains(w.Body.String(), want) {
			t.Errorf("PATCH %s = %s, want %q", body[:min(len(body), 60)], w.Body, want)
		}
	}
	bad := "a\xffb"
	if _, err := ts.m.UpdateSettings(SettingsPatch{SDDFirst: [4]*string{nil, &bad}}); err == nil || !strings.Contains(err.Error(), "sdd_speckit_first_new must be valid UTF-8") {
		t.Fatalf("invalid UTF-8 = %v", err)
	}
	if got := ts.m.Settings().SDDOpenSpecFirstExisting; got != ok {
		t.Fatal("a refused PATCH changed the text")
	}
}

// sddFirstDefaults is the JSON of the first-step texts in Settings at
// their defaults, and the spec auto-run switch on, as the settings routes
// and frames end.
const sddFirstDefaults = `,"sdd_speckit_first_existing":"` + defaultSpecKitFirstExisting + `","sdd_speckit_first_new":"","sdd_openspec_first_existing":"` + defaultOpenSpecFirstExisting + `","sdd_openspec_first_new":"","spec_auto_run":false`
