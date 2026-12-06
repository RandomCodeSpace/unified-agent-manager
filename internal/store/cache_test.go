package store

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

// wholeEncoding is the state file as a save wrote it before session records
// were encoded one by one: the whole Config through one encoder.
func wholeEncoding(t *testing.T, cfg Config) string {
	t.Helper()
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetIndent("", "  ")
	ok(t, enc.Encode(cfg))
	return buf.String()
}

// coldLoad loads path with a Store that remembers nothing.
func coldLoad(t *testing.T, path string) Config {
	t.Helper()
	s, err := Open(path)
	ok(t, err)
	cfg, err := s.Load()
	ok(t, err)
	return cfg
}

// settle makes a file old enough for a load to remember it.
func settle(t *testing.T, path string) {
	t.Helper()
	old := time.Now().Add(-time.Hour)
	ok(t, os.Chtimes(path, old, old))
}

// A Store that remembers the file must write, byte for byte, and then load
// what a Store that reads and encodes the whole file every time does.
func TestRememberedStoreMatchesFullLoadAndEncode(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sessions.json")
	seed := benchConfig(6)
	seed.Profiles["work"] = Profile{}
	var future SessionRecord
	ok(t, json.Unmarshal([]byte(`{"id":"future","agent":"copilot","mode":"safe","profile":"work","future_field":{"a":"<b>"},"client_id":"runtime","web":{"turn":"working","updated_at":"2026-11-01T09:00:00Z","future_web":[1,2],"done":true}}`), &future))
	seed.Sessions["copilot:<&>\u2028"] = future
	raw := wholeEncoding(t, seed)
	ok(t, os.WriteFile(path, []byte(strings.Replace(raw, "{", `{"future_top": {"keep": "<this>"},`, 1)), 0o600))

	s, err := Open(path)
	ok(t, err)
	first := Key("copilot", "00000000-0000-4000-8000-000000000000")
	now := time.Now() // with a monotonic reading, as a caller's times have
	steps := map[string]func(*Config) error{
		"1 nothing": func(*Config) error { return nil },
		"2 change one record": func(cfg *Config) error {
			rec := cfg.Sessions[first]
			rec.Web.Turn = "working"
			rec.Web.TurnTimings[0].Changes.Files = 99
			rec.LastSeenAt = now
			cfg.Sessions[first] = rec
			return nil
		},
		"3 add and delete records": func(cfg *Config) error {
			rec := cfg.Sessions[first]
			rec.ID, rec.Web = "added", nil
			cfg.Sessions["copilot:added"] = rec
			delete(cfg.Sessions, Key("copilot", "00000001-0000-4000-8000-000000000001"))
			return nil
		},
		"4 change only the settings": func(cfg *Config) error {
			cfg.WebSettings.SendDefault = WebSendSteer
			cfg.WebSettings.CustomModels = []WebCustomModel{{Name: "acme", BaseURL: "https://acme.example/v1", ModelID: "m1", APIKeyEnv: "UAM_BYOM_ACME"}}
			return nil
		},
		"5 drop a profile a record names": func(cfg *Config) error {
			delete(cfg.Profiles, "work")
			return nil
		},
		"6 write what the next load cleans": func(cfg *Config) error {
			rec := cfg.Sessions[first]
			rec.PR = &PRRecord{URL: "not a pull request"}
			cfg.Sessions[first] = rec
			return nil
		},
		"7 leave the cleaned record alone": func(*Config) error { return nil },
		"8 write what the next load drops": func(cfg *Config) error {
			cfg.Sessions["copilot:bad"] = SessionRecord{ID: "bad id; rm -rf", Agent: "copilot", Mode: ModeSafe}
			return nil
		},
		"9 empty the sessions": func(cfg *Config) error {
			clear(cfg.Sessions)
			return nil
		},
	}
	for _, name := range []string{"1 nothing", "2 change one record", "3 add and delete records", "4 change only the settings", "5 drop a profile a record names", "6 write what the next load cleans", "7 leave the cleaned record alone", "8 write what the next load drops", "9 empty the sessions"} {
		want := coldLoad(t, path)
		ok(t, steps[name](&want))
		ok(t, s.Update(steps[name]))
		if got := readState(t, path); got != wholeEncoding(t, normalize(want)) {
			t.Fatalf("%s: the file differs from the whole encoding:\n%s", name, got)
		}
		got, err := s.Load()
		ok(t, err)
		if cold := coldLoad(t, path); !reflect.DeepEqual(got, cold) {
			t.Fatalf("%s: the Store returned\n%+v\na load of the file returns\n%+v", name, got, cold)
		}
	}
	if !strings.Contains(raw, "future_field") || !strings.Contains(raw, `\u003cb\u003e`) {
		t.Fatalf("the seed lost its unknown fields: %s", raw)
	}
}

func TestStoreRemembersItsOwnSavesOnly(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sessions.json")
	s, err := Open(path)
	ok(t, err)
	ok(t, s.Save(benchConfig(3)))
	if s.remembered() == nil {
		t.Fatal("a save was not remembered")
	}
	// Records of the last snapshot keep their bytes: only the changed one is encoded.
	before := s.snap.recs
	key := Key("copilot", "00000001-0000-4000-8000-000000000001")
	ok(t, s.Update(func(cfg *Config) error {
		rec := cfg.Sessions[key]
		rec.Name = "renamed"
		cfg.Sessions[key] = rec
		return nil
	}))
	for k, text := range s.snap.recs {
		if same := &text[0] == &before[k][0]; same == (k == key) {
			t.Fatalf("record %s: bytes reused = %v", k, same)
		}
	}

	// Another Store's save, at the same size, is a different file.
	other, err := Open(path)
	ok(t, err)
	ok(t, other.Update(func(cfg *Config) error {
		rec := cfg.Sessions[key]
		rec.Name = "replaced"
		cfg.Sessions[key] = rec
		return nil
	}))
	cfg, err := s.Load()
	ok(t, err)
	if cfg.Sessions[key].Name != "replaced" {
		t.Fatalf("name = %q after another Store's save", cfg.Sessions[key].Name)
	}

	// So is a write in place.
	ok(t, s.Save(cfg))
	ok(t, os.WriteFile(path, []byte(strings.Replace(readState(t, path), "replaced", "in place", 1)), 0o600))
	if cfg, err = s.Load(); err != nil || cfg.Sessions[key].Name != "in place" {
		t.Fatalf("name = %q, %v after a write in place", cfg.Sessions[key].Name, err)
	}
	// A file just written by someone else can change again unseen: not remembered.
	if s.remembered() != nil {
		t.Fatal("remembered a file another writer just wrote")
	}
	settle(t, path)
	if _, err = s.Load(); err != nil || s.remembered() == nil {
		t.Fatalf("did not remember a settled file: %v", err)
	}

	// A failed save forgets the file, and so does its removal.
	ok(t, os.Chmod(filepath.Dir(path), 0o500))
	err = s.Save(cfg)
	ok(t, os.Chmod(filepath.Dir(path), 0o700))
	if err == nil || s.snap != nil {
		t.Fatalf("save into a read-only directory: err = %v, remembered = %v", err, s.snap != nil)
	}
	settle(t, path)
	if _, err = s.Load(); err != nil || s.remembered() == nil {
		t.Fatalf("did not remember the file again: %v", err)
	}
	ok(t, os.Remove(path))
	if cfg, err = s.Load(); err != nil || len(cfg.Sessions) != 0 || s.snap != nil {
		t.Fatalf("after removal: %d sessions, %v, remembered = %v", len(cfg.Sessions), err, s.snap != nil)
	}
}

// A caller owns the Config it gets: nothing it changes reaches the next load.
func TestLoadedConfigSharesNothingWithTheStore(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sessions.json")
	s, err := Open(path)
	ok(t, err)
	seed := benchConfig(2)
	seed.WebSettings.HiddenModels = map[string][]string{"copilot": {"a", "b"}}
	ok(t, s.Save(seed))
	var kept *Config
	ok(t, s.Update(func(cfg *Config) error {
		kept = cfg
		return nil
	}))
	loaded, err := s.Load()
	ok(t, err)
	for _, cfg := range []*Config{kept, &loaded} {
		for key, rec := range cfg.Sessions {
			rec.Web.Turn = "changed"
			rec.Web.TurnTimings[0].Changes.Files = -1
			rec.Web.Suggestions.Replies[0] = "changed"
			*rec.Web.Place = WebPlace{}
			delete(cfg.Sessions, key)
		}
		cfg.WebSettings.HiddenModels["copilot"][0] = "changed"
		cfg.WebProjects["project00"] = WebProject{}
	}
	again, err := s.Load()
	ok(t, err)
	if cold := coldLoad(t, path); !reflect.DeepEqual(again, cold) {
		t.Fatalf("a caller's changes reached the Store:\n%+v\nthe file holds\n%+v", again, cold)
	}
}

// clone copies pointers, slices, maps and structs; a Config must hold nothing else that refers.
func TestCloneCoversEveryConfigType(t *testing.T) {
	seen := map[reflect.Type]bool{}
	var walk func(reflect.Type, string)
	walk = func(typ reflect.Type, path string) {
		if seen[typ] {
			return
		}
		seen[typ] = true
		switch typ.Kind() {
		case reflect.Pointer, reflect.Slice:
			walk(typ.Elem(), path+"[]")
		case reflect.Map:
			if hasRefs(typ.Key()) {
				t.Errorf("%s: clone shares the map keys of %s", path, typ)
			}
			walk(typ.Elem(), path+"[]")
		case reflect.Struct:
			for i := range typ.NumField() {
				if f := typ.Field(i); f.IsExported() {
					walk(f.Type, path+"."+f.Name)
				}
			}
		case reflect.Interface, reflect.Array, reflect.Chan, reflect.Func, reflect.UnsafePointer:
			t.Errorf("%s: clone does not copy a %s", path, typ)
		}
	}
	walk(reflect.TypeFor[Config](), "Config")
}

func TestRememberedKeysFollowTheKeyFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sessions.json")
	s, err := Open(path)
	ok(t, err)
	cfg := benchConfig(2)
	cfg.WebSettings.CustomModels = []WebCustomModel{testCustomModel()}
	ok(t, s.Save(cfg))
	// The key file is new: it could change again unseen, so nothing is remembered yet.
	if s.snap != nil {
		t.Fatal("remembered keys decrypted with a key file written just now")
	}
	settle(t, s.keyPath())
	for range 2 {
		ok(t, s.Update(func(cfg *Config) error {
			cfg.WebSettings.SendDefault = WebSendSteer
			return nil
		}))
		got, err := s.Load()
		ok(t, err)
		if s.remembered() == nil || got.WebSettings.CustomModels[0].APIKey != testPlainKey {
			t.Fatalf("remembered = %v, model = %+v", s.snap != nil, got.WebSettings.CustomModels[0])
		}
		if state := readState(t, path); strings.Contains(state, testPlainKey) || !strings.Contains(state, sealedKeyPrefix) {
			t.Fatalf("the key is not sealed in the file: %s", state)
		}
	}
	// Another key in the file's place: the remembered key no longer stands.
	ok(t, os.WriteFile(s.keyPath(), []byte(strings.Repeat("ab", 32)+"\n"), 0o600))
	got, err := s.Load()
	ok(t, err)
	if m := got.WebSettings.CustomModels[0]; m.APIKey != "" || m.SealedKey == "" || m.KeyError == "" {
		t.Fatalf("model after the key file changed: %+v", m)
	}
}

// Two Stores on one file, as two processes are: no update may be lost to
// what either remembers.
func TestTwoStoresLoseNoUpdate(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sessions.json")
	first, err := Open(path)
	ok(t, err)
	ok(t, first.Save(benchConfig(2)))
	second, err := Open(path)
	ok(t, err)
	key := Key("copilot", "00000000-0000-4000-8000-000000000000")
	const each = 40
	var wg sync.WaitGroup
	for _, s := range []*Store{first, second, first, second} {
		wg.Go(func() {
			for range each {
				if err := s.Update(func(cfg *Config) error {
					rec := cfg.Sessions[key]
					rec.SortIndex++
					cfg.Sessions[key] = rec
					return nil
				}); err != nil {
					t.Error(err)
				}
				if _, err := s.Load(); err != nil {
					t.Error(err)
				}
			}
		})
	}
	wg.Wait()
	for _, cfg := range []Config{coldLoad(t, path), must(first.Load())(t), must(second.Load())(t)} {
		if got := cfg.Sessions[key].SortIndex; got != 4*each {
			t.Fatalf("sort index = %d, want %d", got, 4*each)
		}
	}
}

func must(cfg Config, err error) func(*testing.T) Config {
	return func(t *testing.T) Config {
		t.Helper()
		ok(t, err)
		return cfg
	}
}

// The one decode must leave what the two decodes it replaced left: the
// modeled fields, and the unknown ones only.
func TestDecodeKnownMatchesTwoDecodes(t *testing.T) {
	for _, data := range []string{
		`{}`, `null`, ` { "turn" : "done" } `,
		`{"turn":"done","future":{"turn":1},"list":["turn",{"future":2}]}`,
		`{"turn":"done","retired":true,"done":1,"subagent_summaries":[]}`,
		`{"Turn":"case","turn":"done"}`, `{"tu\u0072n":"escaped"}`, `{"fu\"ture":1,"a\\":2}`,
		`{"turn":"a","turn":"b","future":1,"future":2}`, `{"detail":"\"turn\": {[","title":"}]"}`,
		`{"turn":1}`, `{"turn":"done"`, `[]`, `"text"`, `7`, ``, `{"turn":"done"} trailing`,
	} {
		var want WebState
		var alias webStateAlias
		wantErr := json.Unmarshal([]byte(data), &alias)
		if wantErr == nil {
			want = WebState(alias)
			want.unknown, wantErr = decodeUnknownJSON([]byte(data), knownWebStateFields)
		}
		got := WebState{Turn: "before", unknown: map[string]json.RawMessage{"before": nil}}
		if wantErr != nil {
			want = got
		}
		err := got.UnmarshalJSON([]byte(data))
		if (err == nil) != (wantErr == nil) || err != nil && err.Error() != wantErr.Error() || !reflect.DeepEqual(got, want) {
			t.Errorf("%s:\n got %+v, %v\nwant %+v, %v", data, got, err, want, wantErr)
		}
	}
	var cfg Config
	cfg.ReadOnly = true
	if err := json.Unmarshal([]byte(`{"schema_version":4,"ReadOnly":false,"client_id":"x"}`), &cfg); err != nil || !cfg.ReadOnly || len(cfg.unknown) != 1 {
		t.Fatalf("config = %+v, %v", cfg, err)
	}
}
