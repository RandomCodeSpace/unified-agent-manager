package store

import (
	"strings"
	"testing"
)

// The SDD org file defaults survive a save and a load, and are left out of
// the file when unset.
func TestSDDSettingsRoundTrip(t *testing.T) {
	cfg := loadRaw(t, `{"web_settings":{"sdd_speckit_constitution":"~/corp/constitution.md","sdd_speckit_catalogs":"https://git.corp.example/catalogs.yml","sdd_openspec_config":"/etc/corp/config.yaml"}}`)
	w := cfg.WebSettings
	if w.SDDSpecKitConstitution != "~/corp/constitution.md" || w.SDDSpecKitCatalogs != "https://git.corp.example/catalogs.yml" || w.SDDOpenSpecConfig != "/etc/corp/config.yaml" {
		t.Fatalf("loaded %+v", w)
	}
	b, err := w.MarshalJSON()
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"sdd_speckit_constitution":"~/corp/constitution.md"`, `"sdd_speckit_catalogs":`, `"sdd_openspec_config":`} {
		if !strings.Contains(string(b), key) {
			t.Errorf("marshal lacks %s: %s", key, b)
		}
	}
	if b, err := (WebSettings{}).MarshalJSON(); err != nil || strings.Contains(string(b), "sdd_") {
		t.Fatalf("empty = %s, %v", b, err)
	}
}
