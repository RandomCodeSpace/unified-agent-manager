package store

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
)

// Older versions saved generated subagent summaries; the next save drops
// them while a newer version's field survives.
func TestRetiredSubagentSummariesDropOnSave(t *testing.T) {
	var web WebState
	old := `{"subagent_summaries":[{"agent_id":"child","item_id":"result","digest":"` + strings.Repeat("a", 64) + `","text":"Verified."}],"future_field":{"keep":true}}`
	ok(t, json.Unmarshal([]byte(old), &web))
	web.Update(WebState{Turn: "completed"})
	encoded, err := json.Marshal(web)
	ok(t, err)
	if strings.Contains(string(encoded), "subagent_summaries") || !strings.Contains(string(encoded), `"future_field":{"keep":true}`) {
		t.Fatalf("saved = %s", encoded)
	}
}

// A Task record of an earlier version with the removed planner's retired
// field loads as an ordinary Task, and the next save drops the field.
func TestPlannerRetiredFieldDropsOnSave(t *testing.T) {
	var web WebState
	old := `{"turn":"completed","stage":"settled","retired":"its lane was removed"}`
	ok(t, json.Unmarshal([]byte(old), &web))
	if web.Stage != "settled" {
		t.Fatalf("stage = %q", web.Stage)
	}
	encoded, err := json.Marshal(web)
	ok(t, err)
	if strings.Contains(string(encoded), "retired") || !strings.Contains(string(encoded), `"stage":"settled"`) {
		t.Fatalf("saved = %s", encoded)
	}
}

// A Task record with the removed done-check settle's reviewed item loads,
// and the next save drops the field.
func TestReviewedItemDropsOnSave(t *testing.T) {
	var web WebState
	old := `{"turn":"completed","stage":"settled","settled_by":"reviewed","reviewed_item":"a1"}`
	ok(t, json.Unmarshal([]byte(old), &web))
	encoded, err := json.Marshal(web)
	ok(t, err)
	if strings.Contains(string(encoded), "reviewed_item") || !strings.Contains(string(encoded), `"settled_by":"reviewed"`) {
		t.Fatalf("saved = %s", encoded)
	}
}

// A Task record with the removed done check's verdict loads, and the next
// save drops the field.
func TestDoneVerdictDropsOnSave(t *testing.T) {
	var web WebState
	old := `{"turn":"completed","stage":"active","done":{"item_id":"a1","verdict":"done","by":"model","line":"All tests pass.","at":"2026-10-10T10:00:00Z"}}`
	ok(t, json.Unmarshal([]byte(old), &web))
	if web.Turn != "completed" || len(web.unknown) != 0 {
		t.Fatalf("loaded = %+v", web)
	}
	encoded, err := json.Marshal(web)
	ok(t, err)
	if strings.Contains(string(encoded), `"done"`) || !strings.Contains(string(encoded), `"stage":"active"`) {
		t.Fatalf("saved = %s", encoded)
	}
}

// A saved budget loads as the field, not as a newer version's: a later
// save writes the current budget, also when it was removed or reached.
func TestBudgetSavesItsCurrentValue(t *testing.T) {
	var web WebState
	ok(t, json.Unmarshal([]byte(`{"turn":"working","budget":{"credits":2,"from":5}}`), &web))
	if web.Budget == nil || web.Budget.Credits != 2 || web.Budget.From != 5 {
		t.Fatalf("loaded budget = %+v", web.Budget)
	}
	reached := *web.Budget
	reached.Reached = true
	web.Update(WebState{Turn: "cancelled", Budget: &reached})
	if encoded, _ := json.Marshal(web); !strings.Contains(string(encoded), `"reached":true`) {
		t.Fatalf("reached budget saved as %s", encoded)
	}
	web.Update(WebState{Turn: "cancelled"})
	if encoded, _ := json.Marshal(web); strings.Contains(string(encoded), "budget") {
		t.Fatalf("removed budget saved as %s", encoded)
	}
}

// A store of a version with the first Spec Kit and OpenSpec integration
// loads. A Thread that was in a step, with the next one due, is an ordinary
// Thread, and the next save drops all that the integration kept.
func TestRetiredSpecWorkflowDropsOnSave(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sessions.json")
	ok(t, os.WriteFile(path, []byte(`{"schema_version":4,
		"sessions":{"fake:abc12345":{"id":"abc12345","agent":"fake","web":{"turn":"completed","future_field":1,"peer_led":true,
			"turn_timings":[{"request_id":"r1","spec_auto":{"after":"specify","mode":"yolo"}}],
			"spec":{"mode":"accepted","tool":"speckit","ran":["specify"],"auto_sent":["plan"],"issue":{"iid":3,"url":"https://git.corp.example/a/b/-/issues/3"},
				"pending":{"after":"specify","ran":true,"state":"sending","next":"plan"}}}}},
		"web_projects":{"p1":{"id":"p1","name":"App","dir":"/srv/app","created_at":"2026-12-01T10:00:00Z","future_field":1,"spec_setup_dismissed":true,"spec_suggest":{"catalog":"c"},"step_agents":{"speckit.plan":"reviewer"},
			"specs_repo":{"dir":"/srv/specs","folder":"app"},"specs_repo_note":"n"}},
		"web_settings":{"future_field":1,"spec_tools_off":true,"speckit_off":true,"openspec_off":true,"spec_auto_run":true,"sdd_step_agent_map":{"speckit.plan":"reviewer"},
			"sdd_speckit_constitution":"~/c.md","sdd_speckit_catalogs":"~/e.yml","sdd_openspec_config":"~/o.yaml",
			"sdd_speckit_first_existing":"","sdd_speckit_first_new":"a","sdd_openspec_first_existing":"b","sdd_openspec_first_new":"c",
			"sdd_suggest_extensions":true,"sdd_step_agents":true,"sdd_gitlab_issues":true,"sdd_extension_steps":true,"sdd_specs_repo":true}}`), 0o600))
	s, err := Open(path)
	ok(t, err)
	cfg, err := s.Load()
	ok(t, err)
	if web := cfg.Sessions["fake:abc12345"].Web; web == nil || web.Turn != "completed" || len(web.Queue) != 0 || web.Issue != (WebIssue{}) || len(cfg.WebProjects) != 1 {
		t.Fatalf("loaded %+v and %+v", web, cfg.WebProjects)
	}
	ok(t, s.Update(func(*Config) error { return nil }))
	saved, err := os.ReadFile(path)
	ok(t, err)
	if got := string(saved); regexp.MustCompile(`"(peer_led|spec\w*|sdd_\w*|openspec_\w*|step_agents)"`).MatchString(got) || strings.Count(got, `"future_field"`) != 3 {
		t.Fatalf("saved = %s", got)
	}
}

// Every saved WebState field is known: an unknown key is kept as a newer
// version's field, and its loaded copy would overwrite later changes.
func TestEveryWebStateFieldIsKnown(t *testing.T) {
	for f := range reflect.TypeFor[WebState]().Fields() {
		name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
		if name == "" || name == "-" {
			continue
		}
		if _, ok := knownWebStateFields[name]; !ok {
			t.Errorf("%s (%s) is missing from knownWebStateFields", name, f.Name)
		}
	}
}

func TestEveryWebProjectFieldIsKnown(t *testing.T) {
	for f := range reflect.TypeFor[WebProject]().Fields() {
		name, _, _ := strings.Cut(f.Tag.Get("json"), ",")
		if name == "" || name == "-" {
			continue
		}
		if _, ok := knownWebProjectFields[name]; !ok {
			t.Errorf("%s (%s) is missing from knownWebProjectFields", name, f.Name)
		}
	}
}

// A cleared agent and capture mark stay cleared after a save.
func TestClearedAgentAndNativeChangesStayCleared(t *testing.T) {
	var web WebState
	ok(t, json.Unmarshal([]byte(`{"turn":"completed","agent":"reviewer","native_changes":true}`), &web))
	web.Agent, web.NativeChanges = "", false
	encoded, err := json.Marshal(web)
	ok(t, err)
	if strings.Contains(string(encoded), "reviewer") || strings.Contains(string(encoded), "native_changes") {
		t.Fatalf("saved = %s", encoded)
	}
}

func hasJSONPath(t *testing.T, data []byte, keys ...string) bool {
	t.Helper()
	var current any
	ok(t, json.Unmarshal(data, &current))
	for _, key := range keys {
		object, ok := current.(map[string]any)
		if !ok {
			return false
		}
		current, ok = object[key]
		if !ok {
			return false
		}
	}
	return true
}

// Existing schema-v4 files containing retired TUI-era keys ("profiles", "ui",
// "default_profile", "pr", "profile", "profile_overrides", "exit", "overrides")
// load cleanly and round-trip verbatim through the unknown-field overflow.
func TestLegacyTUIFieldsRoundTripVerbatim(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sessions.json")
	doc := []byte(`{"schema_version":4,"default_profile":"focused","profiles":{"focused":{"mouse":"off","back_detach":false,"profile_extension":{"value":7}}},"ui":{"group_by_dir":true,"sort":"state","peek_width":80},"sessions":{"claude:abc12345":{"id":"abc12345","agent":"claude","tmux_session":"uam-claude-abc12345","profile":"focused","profile_overrides":{"back_detach":false},"pr":{"url":"https://github.com/o/r/pull/42","number":42},"exit":{"code":0},"overrides":{"k":"v"},"session_extension":{"value":9}}}}`)
	ok(t, os.WriteFile(path, doc, 0o600))
	s, err := Open(path)
	ok(t, err)
	cfg, err := s.Load()
	ok(t, err)
	if _, found := cfg.Sessions["claude:abc12345"]; !found {
		t.Fatalf("session dropped: %+v", cfg.Sessions)
	}
	ok(t, s.Update(func(*Config) error { return nil }))
	after, err := os.ReadFile(path)
	ok(t, err)
	for _, keys := range [][]string{
		{"default_profile"},
		{"profiles", "focused", "profile_extension"},
		{"ui", "peek_width"},
		{"sessions", "claude:abc12345", "profile"},
		{"sessions", "claude:abc12345", "profile_overrides", "back_detach"},
		{"sessions", "claude:abc12345", "pr", "number"},
		{"sessions", "claude:abc12345", "exit", "code"},
		{"sessions", "claude:abc12345", "overrides", "k"},
		{"sessions", "claude:abc12345", "session_extension"},
	} {
		if !hasJSONPath(t, after, keys...) {
			t.Fatalf("legacy/unknown key %v dropped: %s", keys, after)
		}
	}
}

func TestRuntimeClientStateIsNotPersisted(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sessions.json")
	doc := []byte(`{"schema_version":4,"sessions":{"claude:abc12345":{"id":"abc12345","agent":"claude","tmux_session":"uam-claude-abc12345","session_extension":"keep","client_id":"client-1","controller_id":"client-1","requested_role":"controller","assigned_role":"controller","terminal_width":120,"terminal_height":40,"capabilities":["framed_output"],"negotiated_protocol_version":2}}}`)
	ok(t, os.WriteFile(path, doc, 0o600))
	s, err := Open(path)
	ok(t, err)
	ok(t, s.Update(func(*Config) error { return nil }))
	after, err := os.ReadFile(path)
	ok(t, err)
	for _, field := range runtimeKeys {
		if hasJSONPath(t, after, "sessions", "claude:abc12345", field) {
			t.Fatalf("runtime field %q persisted: %s", field, after)
		}
	}
	if !hasJSONPath(t, after, "sessions", "claude:abc12345", "session_extension") {
		t.Fatalf("legitimate unknown field was dropped with runtime state: %s", after)
	}
}

func TestRuntimeClientStateAtConfigRootIsNotPersisted(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sessions.json")
	runtimeFields := []string{
		"client_id", "client_ids", "client_role", "controller", "controller_id",
		"controller_client_id", "controller_role", "role", "requested_role", "assigned_role",
		"terminal_width", "terminal_height", "terminal_columns", "terminal_rows",
		"terminal_dimensions", "terminal_size", "capability", "capabilities",
		"capability_response", "capability_responses", "protocol_version",
		"negotiated_protocol_version",
	}
	doc := map[string]any{
		"schema_version": 4,
		"sessions":       map[string]any{},
		"root_extension": map[string]any{"preserve": true},
	}
	for _, field := range runtimeFields {
		doc[field] = "forbidden-runtime-state"
	}
	data, err := json.Marshal(doc)
	ok(t, err)
	ok(t, os.WriteFile(path, data, 0o600))
	s, err := Open(path)
	ok(t, err)
	ok(t, s.Update(func(*Config) error { return nil }))
	after, err := os.ReadFile(path)
	ok(t, err)
	for _, field := range runtimeFields {
		if hasJSONPath(t, after, field) {
			t.Errorf("root runtime field %q persisted: %s", field, after)
		}
	}
	if !hasJSONPath(t, after, "root_extension") {
		t.Fatalf("legitimate root unknown field was dropped: %s", after)
	}
}
