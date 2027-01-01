package web

import (
	"encoding/json"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

var browserSource = filepath.Join("..", "..", "web", "packages", "ui", "src")

// browserSettings is the text of the browser's Settings type, each field on a
// line of its own.
func browserSettings(t *testing.T) string {
	t.Helper()
	types, err := os.ReadFile(filepath.Join(browserSource, "api", "types-platform.ts"))
	noErr(t, err)
	_, settings, ok := strings.Cut(strings.ReplaceAll(string(types), "\r\n", "\n"), "\nexport interface Settings {")
	settings, _, end := strings.Cut(settings, "\n}\n")
	if !ok || !end {
		t.Fatal("no Settings interface in types-platform.ts")
	}
	return settings
}

// A field of store.WebSwitches is all a switch needs in Go: PATCH turns it on
// and off, GET shows it and the settings file keeps it. The browser needs its
// key in the Settings type and in a control that saves it.
func TestEverySwitchIsInTheBrowserAndTheAPI(t *testing.T) {
	t.Parallel()
	settings := browserSettings(t)
	var controls strings.Builder
	noErr(t, filepath.WalkDir(filepath.Join(browserSource, "components"), func(path string, _ fs.DirEntry, err error) error {
		if err != nil || filepath.Ext(path) != ".tsx" {
			return err
		}
		src, err := os.ReadFile(path)
		controls.Write(src)
		return err
	}))
	// save({ key }), save('row', { key: next }), or the row of a switch: patch={(key) => ({ key })}.
	saves := make(map[string]bool)
	for _, m := range regexp.MustCompile(`(?:[sS]ave\((?:'[\w-]+', )?|patch=\{\(\w+\) => \()\{ (\w+)`).FindAllStringSubmatch(controls.String(), -1) {
		saves[m[1]] = true
	}
	ts := newTestServer(t, ServerConfig{})
	shown := func() map[string]any {
		t.Helper()
		w := ts.do(http.MethodGet, "/api/settings", "", withCookie(ts))
		var got map[string]any
		noErr(t, json.Unmarshal(w.Body.Bytes(), &got))
		return got
	}
	for f := range reflect.TypeFor[store.WebSwitches]().Fields() {
		key, _, _ := strings.Cut(f.Tag.Get("json"), ",")
		if !strings.Contains(settings, "\n  "+key+"?: boolean;") {
			t.Errorf("%s: the Settings type in api/types-platform.ts has no %q", f.Name, key+"?: boolean;")
		}
		if !saves[key] {
			t.Errorf("%s: no control in components saves %s", f.Name, key)
		}
		for _, on := range []bool{true, false} {
			body, err := json.Marshal(map[string]bool{key: on})
			noErr(t, err)
			if w := ts.do(http.MethodPatch, "/api/settings", string(body), withCookie(ts)); w.Code != http.StatusOK {
				t.Fatalf("PATCH %s = %d %s", body, w.Code, w.Body)
			}
			cfg, err := ts.m.store.Load()
			noErr(t, err)
			saved := reflect.ValueOf(cfg.WebSettings.WebSwitches).FieldByIndex(f.Index).Bool()
			// A switch that is off is left out.
			if value, has := shown()[key]; saved != on || has != on || on && value != true {
				t.Errorf("after PATCH %s: saved %t, shown %v (%t)", body, saved, value, has)
			}
		}
		if w := ts.do(http.MethodPatch, "/api/settings", `{"`+key+`":null}`, withCookie(ts)); w.Code != http.StatusBadRequest || !strings.Contains(w.Body.String(), key+" must be true or false") {
			t.Errorf("PATCH %s null = %d %s", key, w.Code, w.Body)
		}
	}
}
