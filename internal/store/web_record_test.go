package store

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"
)

func writeLegacyV4State(t *testing.T, s *Store, body string) {
	t.Helper()
	raw := `{"schema_version":4,"default_agent":"opencode","profiles":{},"ui":{"sort":"state","peek_width":60}` + body + `}`
	ok(t, os.WriteFile(s.Path(), []byte(raw), 0o600))
}

// webSettingsMap reads the saved web_settings object, or nil when absent.
func webSettingsMap(t *testing.T, path string) map[string]json.RawMessage {
	t.Helper()
	data, err := os.ReadFile(path)
	ok(t, err)
	var decoded struct {
		WebSettings map[string]json.RawMessage `json:"web_settings"`
	}
	ok(t, json.Unmarshal(data, &decoded))
	return decoded.WebSettings
}

func TestWebRecordRoundTripKeepsSurfaceStateAndUnknownFields(t *testing.T) {
	s := openTestStore(t)
	now := time.Now().UTC().Truncate(time.Second)
	ts := now.Format(time.RFC3339)
	writeLegacyV4State(t, s, `,"sessions":{"copilot:0f0e0d0c":{`+
		`"id":"0f0e0d0c-1111-4222-8333-444455556666","agent":"copilot","name":"web task","mode":"safe","workdir":"/tmp/repo",`+
		`"tmux_session":"","created_at":"`+ts+`","last_seen_at":"`+ts+`",`+
		`"pinned":false,"group":"","sort_index":0,"status":"active","provider_session_id":"conv_1",`+
		`"surface":"web","web":{"turn":"working","request_id":"req-1","request_status":"accepted","updated_at":"`+ts+`","detail":"short"},`+
		`"future_field":{"kept":true}}}`)
	cfg, err := s.Load()
	ok(t, err)
	rec := cfg.Sessions["copilot:0f0e0d0c"]
	if rec.Surface != SurfaceWeb || rec.Web == nil {
		t.Fatalf("web fields not loaded: %+v", rec)
	}
	if rec.Web.Turn != "working" || rec.Web.RequestID != "req-1" || rec.Web.RequestStatus != "accepted" || rec.Web.Detail != "short" || !rec.Web.UpdatedAt.Equal(now) {
		t.Fatalf("web state = %+v", *rec.Web)
	}
	ok(t, s.Update(func(*Config) error { return nil }))
	data, err := os.ReadFile(s.Path())
	ok(t, err)
	var decoded struct {
		Sessions map[string]map[string]json.RawMessage `json:"sessions"`
	}
	ok(t, json.Unmarshal(data, &decoded))
	fields := decoded.Sessions["copilot:0f0e0d0c"]
	if string(fields["surface"]) != `"web"` {
		t.Fatalf("surface not persisted: %s", data)
	}
	var web WebState
	if err := json.Unmarshal(fields["web"], &web); err != nil || web.RequestStatus != "accepted" || web.Turn != "working" {
		t.Fatalf("web state not persisted: %s (%v)", fields["web"], err)
	}
	var future map[string]bool
	if err := json.Unmarshal(fields["future_field"], &future); err != nil || !future["kept"] {
		t.Fatalf("unknown record field did not round-trip: %s", data)
	}
}

func TestOlderWebConfigRoundTripsWithoutProjectFields(t *testing.T) {
	s := openTestStore(t)
	writeLegacyV4State(t, s, `,"sessions":{"copilot:0f0e0d0c":{`+
		`"id":"0f0e0d0c-1111-4222-8333-444455556666","agent":"copilot","name":"web task","mode":"safe","workdir":"/tmp/repo",`+
		`"tmux_session":"","created_at":"2026-09-01T00:00:00Z","last_seen_at":"2026-09-01T00:00:00Z",`+
		`"pinned":false,"group":"","sort_index":0,"status":"active","provider_session_id":"conv_1",`+
		`"surface":"web","web":{"turn":"completed","updated_at":"2026-09-01T00:00:00Z"}}}`)
	cfg, err := s.Load()
	ok(t, err)
	if cfg.WebProjects != nil {
		t.Fatalf("projects appeared from nowhere: %+v", cfg.WebProjects)
	}
	if web := cfg.Sessions["copilot:0f0e0d0c"].Web; web == nil || web.ProjectID != "" || web.Model != "" || web.Title != "" || web.Turn != "completed" || web.Stage != "" || !web.SettledAt.IsZero() {
		t.Fatalf("web state = %+v", web)
	}
	ok(t, s.Update(func(*Config) error { return nil }))
	data, err := os.ReadFile(s.Path())
	ok(t, err)
	for _, key := range []string{`"web_projects"`, `"project_id"`, `"model"`, `"title"`, `"stage"`, `"settled_at"`, `"archived_at"`, `"terminal_session"`, `"spawned_by"`} {
		if strings.Contains(string(data), key) {
			t.Fatalf("older config gained %s on save: %s", key, data)
		}
	}
}

func TestWebProjectsAndTaskFieldsPersist(t *testing.T) {
	s := openTestStore(t)
	now := time.Now().UTC().Truncate(time.Second)
	project := WebProject{ID: "7d0c5a4e-1111-4222-8333-444455556666", Name: "repo", Dir: "/tmp/repo", CreatedAt: now}
	ok(t, s.Update(func(cfg *Config) error {
		cfg.WebProjects = map[string]WebProject{project.ID: project}
		cfg.Sessions["copilot:0f0e0d0c"] = SessionRecord{
			ID: "0f0e0d0c-1111-4222-8333-444455556666", Agent: "copilot", Mode: ModeSafe, Workdir: "/tmp/repo",
			Status: StatusActive, Surface: SurfaceWeb, ProviderSessionID: "conv_1",
			Web: &WebState{
				Turn: "idle", UpdatedAt: now, ProjectID: project.ID, Model: "gpt-5-mini", Effort: "high", ContextSize: "long_context", Title: "Fix the build",
				Stage: "archived", SettledAt: now.Add(-time.Hour), ArchivedAt: now, TerminalSession: "0da22111-1111-4222-8333-444455556666",
				SpawnedBy: "5a0b1c2d-1111-4222-8333-444455556666",
			},
		}
		return nil
	}))
	cfg, err := s.Load()
	ok(t, err)
	if got := cfg.WebProjects[project.ID]; got.ID != project.ID || got.Name != project.Name || got.Dir != project.Dir || !got.CreatedAt.Equal(project.CreatedAt) {
		t.Fatalf("project = %+v, want %+v", got, project)
	}
	web := cfg.Sessions["copilot:0f0e0d0c"].Web
	if web == nil || web.ProjectID != project.ID || web.Model != "gpt-5-mini" || web.Effort != "high" || web.ContextSize != "long_context" || web.Title != "Fix the build" ||
		web.Stage != "archived" || !web.SettledAt.Equal(now.Add(-time.Hour)) || !web.ArchivedAt.Equal(now) || web.TerminalSession != "0da22111-1111-4222-8333-444455556666" ||
		web.SpawnedBy != "5a0b1c2d-1111-4222-8333-444455556666" {
		t.Fatalf("web state = %+v", web)
	}
	data, err := os.ReadFile(s.Path())
	ok(t, err)
	if !hasJSONPath(t, data, "web_projects") || len(cfg.unknown) != 0 {
		t.Fatalf("web_projects not a modeled top-level field: unknown=%v file=%s", cfg.unknown, data)
	}
}

// A newer uam may add fields inside web state and projects; saving here must
// keep them, also after a writer changed the modeled fields.
func TestNestedWebUnknownFieldsRoundTrip(t *testing.T) {
	s := openTestStore(t)
	writeLegacyV4State(t, s, `,"web_projects":{"p1":{"id":"p1","name":"repo","dir":"/tmp/repo","created_at":"2026-09-01T00:00:00Z","archived":true}},`+
		`"sessions":{"copilot:0f0e0d0c":{`+
		`"id":"0f0e0d0c-1111-4222-8333-444455556666","agent":"copilot","name":"","mode":"safe","workdir":"/tmp/repo",`+
		`"tmux_session":"","created_at":"2026-09-01T00:00:00Z","last_seen_at":"2026-09-01T00:00:00Z",`+
		`"pinned":false,"group":"","sort_index":0,"status":"active","provider_session_id":"conv_1",`+
		`"surface":"web","web":{"turn":"idle","updated_at":"2026-09-01T00:00:00Z","project_id":"p1","sort":{"pinned":3}}}}`)
	ok(t, s.Update(func(cfg *Config) error {
		p := cfg.WebProjects["p1"]
		p.Name = "renamed"
		cfg.WebProjects["p1"] = p
		rec := cfg.Sessions["copilot:0f0e0d0c"]
		web := *rec.Web
		web.Update(WebState{Turn: "completed", ProjectID: "p1", Title: "t"})
		rec.Web = &web
		cfg.Sessions["copilot:0f0e0d0c"] = rec
		return nil
	}))
	data, err := os.ReadFile(s.Path())
	ok(t, err)
	var decoded struct {
		WebProjects map[string]map[string]json.RawMessage `json:"web_projects"`
		Sessions    map[string]struct {
			Web map[string]json.RawMessage `json:"web"`
		} `json:"sessions"`
	}
	ok(t, json.Unmarshal(data, &decoded))
	project := decoded.WebProjects["p1"]
	if string(project["archived"]) != "true" || string(project["name"]) != `"renamed"` {
		t.Fatalf("project fields after save: %s", data)
	}
	web := decoded.Sessions["copilot:0f0e0d0c"].Web
	var sort map[string]int
	if err := json.Unmarshal(web["sort"], &sort); err != nil || sort["pinned"] != 3 || string(web["turn"]) != `"completed"` || string(web["title"]) != `"t"` {
		t.Fatalf("web fields after save: %s", data)
	}
}

// Task defaults are one setting shared by every browser: absent loads as
// unset, a value survives a save, and invalid stored values are cleared.
func TestWebTaskDefaultsRoundTripAndLoadClean(t *testing.T) {
	s := openTestStore(t)
	write := func(settings string) {
		t.Helper()
		writeLegacyV4State(t, s, `,"web_settings":`+settings)
	}
	write(`{"send_default":"steer"}`)
	cfg, err := s.Load()
	if err != nil || cfg.WebSettings.TaskDefaults != (WebTaskDefaults{}) {
		t.Fatalf("absent task defaults loaded as %+v, %v", cfg.WebSettings.TaskDefaults, err)
	}
	want := WebTaskDefaults{Provider: "copilot", Model: "gpt-5", Effort: "high", ContextSize: "long_context", Mode: "yolo"}
	ok(t, s.Update(func(cfg *Config) error {
		cfg.WebSettings.TaskDefaults = want
		return nil
	}))
	var saved WebTaskDefaults
	if raw := webSettingsMap(t, s.Path())["task_defaults"]; json.Unmarshal(raw, &saved) != nil || saved != want {
		t.Fatalf("task defaults after save = %s", raw)
	}
	if cfg, err = s.Load(); err != nil || cfg.WebSettings.TaskDefaults != want {
		t.Fatalf("task defaults after reload = %+v, %v", cfg.WebSettings.TaskDefaults, err)
	}
	for name, tc := range map[string]struct {
		raw  string
		want WebTaskDefaults
	}{
		"unset context size": {`{"provider":"copilot","model":"","effort":"","context_size":"","mode":"safe"}`, WebTaskDefaults{Provider: "copilot", ContextSize: "default", Mode: "safe"}},
		"assisted":           {`{"provider":"copilot","model":"a","effort":"","context_size":"default","mode":"assisted"}`, WebTaskDefaults{Provider: "copilot", Model: "a", ContextSize: "default", Mode: "assisted"}},
		"noprovider":         {`{"provider":"","model":"a","effort":"","context_size":"default","mode":"safe"}`, WebTaskDefaults{}},
		"badmodel":           {`{"provider":"copilot","model":"a\u001b","effort":"","context_size":"default","mode":"safe"}`, WebTaskDefaults{}},
		"badsize":            {`{"provider":"copilot","model":"a","effort":"","context_size":"huge","mode":"safe"}`, WebTaskDefaults{}},
		"badmode":            {`{"provider":"copilot","model":"a","effort":"","context_size":"default","mode":"auto"}`, WebTaskDefaults{}},
		"nomode":             {`{"provider":"copilot","model":"a","effort":"","context_size":"default"}`, WebTaskDefaults{}},
	} {
		write(`{"task_defaults":` + tc.raw + `}`)
		if cfg, err = s.Load(); err != nil || cfg.WebSettings.TaskDefaults != tc.want {
			t.Fatalf("%s task defaults after load = %+v, %v, want %+v", name, cfg.WebSettings.TaskDefaults, err, tc.want)
		}
	}
}

// The removed planner's switch, draw.io editor setting, subagent model
// allowlist and tool settings of earlier versions are no longer settings: a
// file that has them still loads, and the next save drops the keys. The
// folder of earlier worktrees stays.
func TestRetiredWebSettingsDropOnSave(t *testing.T) {
	s := openTestStore(t)
	writeLegacyV4State(t, s, `,"web_settings":{"planner":true,"drawio":{"origin":"https://embed.diagrams.net","enabled":true},"subagent_models":{"copilot":["a"]},"tools_on_demand":false,"uam_tools_on_demand":true,"tool_programs":true,"repo_tool":true,"check_digest":true,"github_mcp":true,"worktrees_dir":"/old/trees"}`)
	_, err := s.Load()
	ok(t, err)
	ok(t, s.Update(func(cfg *Config) error { cfg.WebSettings.SendDefault = WebSendQueue; return nil }))
	data, err := os.ReadFile(s.Path())
	settings := webSettingsMap(t, s.Path())
	if err != nil || string(settings["send_default"]) != `"queue"` || string(settings["worktrees_dir"]) != `"/old/trees"` {
		t.Fatalf("settings after save: %s, %v", data, err)
	}
	for _, key := range []string{"planner", "drawio", "subagent_models", "tools_on_demand", "uam_tools_on_demand", "tool_programs", "repo_tool", "check_digest", "github_mcp"} {
		if _, kept := settings[key]; kept {
			t.Errorf("the save kept %s: %s", key, data)
		}
	}
}

// The switches of what is always on now stay in the file as an earlier version
// saved them, on or off, so that version reads its own values again. A new file
// has none of them, which that version reads as off.
func TestSwitchesOfWhatIsAlwaysOnStayForAnEarlierVersion(t *testing.T) {
	// The fields as that version reads them.
	type earlier struct {
		Terminal        bool   `json:"terminal"`
		ServerBrowser   bool   `json:"server_browser"`
		TokenWarning    bool   `json:"token_warning"`
		SecretInput     bool   `json:"secret_input"`
		HandoffEvidence bool   `json:"handoff_evidence"`
		KeepCache       bool   `json:"keep_cache"`
		ProviderIcons   bool   `json:"provider_icons"`
		SendDefault     string `json:"send_default"`
	}
	all := earlier{true, true, true, true, true, true, true, WebSendSteer}
	some := earlier{Terminal: true, KeepCache: true, SendDefault: WebSendSteer}
	for name, old := range map[string]*earlier{"all on": &all, "some on": &some, "a new file": nil} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			var want earlier
			if old != nil {
				want = *old
				raw, err := json.Marshal(old)
				ok(t, err)
				ok(t, os.WriteFile(filepath.Join(dir, "sessions.json"), []byte(`{"schema_version":4,"web_settings":`+string(raw)+`}`), 0o600))
			}
			// The database takes over the file, and each start reads what the last one saved.
			for _, send := range []string{WebSendQueue, WebSendSteer, WebSendQueue} {
				s, err := Open(filepath.Join(dir, DatabaseName))
				ok(t, err)
				ok(t, s.Update(func(cfg *Config) error { cfg.WebSettings.SendDefault = send; return nil }))
				cfg, err := s.Load()
				ok(t, err)
				saved, err := json.Marshal(cfg.WebSettings)
				ok(t, err)
				var got earlier
				ok(t, json.Unmarshal(saved, &got))
				if want.SendDefault = send; got != want {
					t.Errorf("an earlier version reads %+v, want %+v", got, want)
				}
				ok(t, s.Close())
			}
		})
	}
}

// Per-Project defaults from before the setting migrate into it on load: the
// newest Project's valid ones when the setting is unset, never over a set one;
// every Project loses them and the next save writes none.
func TestWebProjectDefaultsMigrateIntoSettings(t *testing.T) {
	s := openTestStore(t)
	project := func(id, created, defaults string) string {
		return `"` + id + `":{"id":"` + id + `","name":"x","dir":"/tmp/` + id + `","created_at":"` + created + `","archived":true,"defaults":` + defaults + `}`
	}
	projects := `"web_projects":{` + strings.Join([]string{
		project("old", "2026-09-01T00:00:00Z", `{"provider":"copilot","model":"old","effort":"","context_size":"default","mode":"safe"}`),
		project("new", "2026-09-20T00:00:00Z", `{"provider":"copilot","model":"new","effort":"high","context_size":"","mode":"yolo"}`),
		project("newest-invalid", "2026-09-24T00:00:00Z", `{"provider":"","model":"bad","effort":"","context_size":"default","mode":"safe"}`),
		`"none":{"id":"none","name":"x","dir":"/tmp/none","created_at":"2026-09-25T00:00:00Z"}`,
	}, ",") + `}`
	writeLegacyV4State(t, s, `,`+projects)
	cfg, err := s.Load()
	ok(t, err)
	if got := cfg.WebSettings.TaskDefaults; got != (WebTaskDefaults{Provider: "copilot", Model: "new", Effort: "high", ContextSize: "default", Mode: "yolo"}) {
		t.Fatalf("migrated task defaults = %+v", got)
	}
	for id, p := range cfg.WebProjects {
		if p.LegacyDefaults != (WebTaskDefaults{}) {
			t.Fatalf("project %s kept defaults after load: %+v", id, p.LegacyDefaults)
		}
	}
	ok(t, s.Update(func(*Config) error { return nil }))
	data, err := os.ReadFile(s.Path())
	ok(t, err)
	var decoded struct {
		WebProjects map[string]map[string]json.RawMessage `json:"web_projects"`
	}
	if err := json.Unmarshal(data, &decoded); err != nil || len(decoded.WebProjects) != 4 {
		t.Fatalf("store after migration: %s, %v", data, err)
	}
	for id, p := range decoded.WebProjects {
		if _, has := p["defaults"]; has || (id != "none" && string(p["archived"]) != "true") {
			t.Fatalf("project %s after migration: %s", id, data)
		}
	}
	var migrated WebTaskDefaults
	if raw := webSettingsMap(t, s.Path())["task_defaults"]; json.Unmarshal(raw, &migrated) != nil || migrated.Model != "new" {
		t.Fatalf("task defaults after migration = %s", raw)
	}
	// A set setting is kept over the Projects' defaults.
	writeLegacyV4State(t, s, `,"web_settings":{"task_defaults":{"provider":"copilot","model":"chosen","effort":"","context_size":"default","mode":"safe"}},`+projects)
	if cfg, err = s.Load(); err != nil || cfg.WebSettings.TaskDefaults.Model != "chosen" {
		t.Fatalf("set task defaults after load = %+v, %v", cfg.WebSettings.TaskDefaults, err)
	}
}

func TestWebSettingsRoundTrip(t *testing.T) {
	s := openTestStore(t)
	writeLegacyV4State(t, s, ``)
	ok(t, s.Update(func(cfg *Config) error {
		if cfg.WebSettings.SendDefault != "" {
			t.Fatalf("absent settings loaded as %+v", cfg.WebSettings)
		}
		cfg.DefaultAgent = "claude"
		return nil
	}))
	if got := webSettingsMap(t, s.Path()); got != nil {
		t.Fatalf("an unrelated write added web_settings: %v", got)
	}

	writeLegacyV4State(t, s, `,"web_settings":{"send_default":"steer","later_setting":"gpt-5-mini","title_model":{"copilot":"gpt-6-luna"}}`)
	ok(t, s.Update(func(cfg *Config) error {
		if cfg.WebSettings.SendDefault != WebSendSteer || cfg.WebSettings.TitleModel["copilot"] != "gpt-6-luna" {
			t.Fatalf("stored settings loaded as %+v", cfg.WebSettings)
		}
		cfg.WebSettings.SendDefault = WebSendQueue
		return nil
	}))
	got := webSettingsMap(t, s.Path())
	var titles map[string]string
	if err := json.Unmarshal(got["title_model"], &titles); err != nil || string(got["send_default"]) != `"queue"` || string(got["later_setting"]) != `"gpt-5-mini"` || titles["copilot"] != "gpt-6-luna" || len(titles) != 1 {
		t.Fatalf("web_settings after save = %s, %v", got, err)
	}
	if cfg, err := s.Load(); err != nil || cfg.WebSettings.SendDefault != WebSendQueue {
		t.Fatalf("send default after reload = %+v, %v", cfg.WebSettings, err)
	}

	for _, value := range []string{`"interrupt"`, `""`, `"Steer"`} {
		writeLegacyV4State(t, s, `,"web_settings":{"send_default":`+value+`}`)
		cfg, err := s.Load()
		var want string
		ok(t, json.Unmarshal([]byte(value), &want))
		if err != nil || cfg.WebSettings.SendDefault != want {
			t.Fatalf("send default %s loaded as %+v, %v", value, cfg.WebSettings, err)
		}
		ok(t, s.Update(func(cfg *Config) error {
			cfg.DefaultAgent = "claude"
			return nil
		}))
		if got := webSettingsMap(t, s.Path()); want != "" && string(got["send_default"]) != value {
			t.Fatalf("unrelated write changed unknown send default %s: %v", value, got)
		}
	}
}

// Model list/map settings load clean (deduped, bounded, without invalid
// entries) and round-trip alongside those entries and keys a newer uam wrote.
func TestWebModelSettingsLoadClean(t *testing.T) {
	manyAsc := make([]string, MaxHiddenModels+5)
	for i := range manyAsc {
		manyAsc[i] = strconv.Quote(fmt.Sprintf("m%03d", i))
	}
	longID := strconv.Quote(strings.Repeat("x", MaxHiddenModelBytes+1))
	longModel := strconv.Quote(strings.Repeat("x", maxWebModelBytes+1))

	t.Run("hidden models", func(t *testing.T) {
		s := openTestStore(t)
		writeLegacyV4State(t, s, `,"web_settings":{"later_setting":"t","hidden_models":{`+
			`"copilot":["b","a","b","","bad\u0007",`+longID+`],"empty":[""],"":["a"],"many":[`+strings.Join(manyAsc, ",")+`]}}`)
		cfg, err := s.Load()
		ok(t, err)
		if h := cfg.WebSettings.HiddenModels; len(h) != 2 || strings.Join(h["copilot"], ",") != "a,b" || len(h["many"]) != MaxHiddenModels || h["many"][0] != "m000" {
			t.Fatalf("loaded hidden models = %v", h)
		}
		ok(t, s.Update(func(cfg *Config) error {
			cfg.WebSettings.HiddenModels["copilot"] = []string{"c"}
			return nil
		}))
		got := webSettingsMap(t, s.Path())
		var hidden map[string][]string
		if err := json.Unmarshal(got["hidden_models"], &hidden); err != nil || string(got["later_setting"]) != `"t"` || len(hidden) != 4 || len(hidden["copilot"]) != 4 || hidden["copilot"][0] != "c" || len(hidden["many"]) != len(manyAsc) {
			t.Fatalf("saved web_settings = %s, %v", got, err)
		}
	})

	t.Run("title models", func(t *testing.T) {
		s := openTestStore(t)
		dirty := `"empty":"","":"m","bell":"a\u0007","long":` + longModel
		writeLegacyV4State(t, s, `,"web_settings":{"title_model":{"copilot":"gpt-6-luna",`+dirty+`}}`)
		cfg, err := s.Load()
		ok(t, err)
		if got := cfg.WebSettings.TitleModel; len(got) != 1 || got["copilot"] != "gpt-6-luna" {
			t.Fatalf("loaded title models = %v", got)
		}
		writeLegacyV4State(t, s, `,"web_settings":{"title_model":{`+dirty+`}}`)
		if cfg, err := s.Load(); err != nil || cfg.WebSettings.TitleModel != nil {
			t.Fatalf("only invalid title models loaded as %v, %v", cfg.WebSettings.TitleModel, err)
		}
	})

	t.Run("custom models", func(t *testing.T) {
		s := openTestStore(t)
		writeLegacyV4State(t, s, `,"web_settings":{"later_setting":"t","custom_models":[`+
			`{"name":"acme","display_name":"Acme Coder","base_url":"https://llm.example/v1","model_id":"coder","vision":true,"efforts":["low","high"],"api_key_env":"UAM_BYOM_ACME"},`+
			`{"name":"acme","base_url":"https://other.example/v1","model_id":"other","api_key_env":"UAM_BYOM_ACME"},`+
			`{"name":"bad/name","base_url":"https://llm.example/v1","model_id":"m","api_key_env":"UAM_BYOM_K"},`+
			`{"name":"acme","display_name":"Dup","base_url":"https://llm.example/v1","model_id":"coder","api_key_env":"UAM_BYOM_ACME"},`+
			`{"name":"local","base_url":"http://127.0.0.1:8080/v1","model_id":"org/m","wire_api":"responses","api_key_env":"UAM_BYOM_LOCAL"}]}`)
		cfg, err := s.Load()
		ok(t, err)
		loaded := cfg.WebSettings.CustomModels
		if len(loaded) != 2 || loaded[0].DisplayName != "Acme Coder" || !loaded[0].Vision || loaded[1].Vision || loaded[1].Name != "local" || loaded[1].WireAPI != "responses" || loaded[1].ModelID != "org/m" {
			t.Fatalf("loaded custom models = %+v", loaded)
		}
		ok(t, s.Update(func(cfg *Config) error {
			cfg.WebSettings.CustomModels = cfg.WebSettings.CustomModels[:1]
			return nil
		}))
		got := webSettingsMap(t, s.Path())
		var models []WebCustomModel
		if err := json.Unmarshal(got["custom_models"], &models); err != nil || string(got["later_setting"]) != `"t"` || len(models) != 3 || !reflect.DeepEqual(models[0], loaded[0]) || models[1].ModelID != "other" || models[2].Name != "bad/name" {
			t.Fatalf("saved web_settings = %s, %v", got, err)
		}
	})
}

func TestValidCustomModels(t *testing.T) {
	valid := WebCustomModel{Name: "acme", BaseURL: "https://llm.example/v1", ModelID: "coder", APIKeyEnv: "UAM_BYOM_ACME"}
	ok(t, ValidCustomModels([]WebCustomModel{valid}))
	with := func(f func(*WebCustomModel)) WebCustomModel { m := valid; f(&m); return m }
	ok(t, ValidCustomModel(with(func(m *WebCustomModel) { m.Role = "decision" })))
	ok(t, ValidCustomModel(with(func(m *WebCustomModel) { m.Role = "chat-decision"; m.Vision = true })))
	ok(t, ValidCustomModel(with(func(m *WebCustomModel) {
		m.Role, m.WireAPI = "chat-decision", "responses"
		m.Efforts = []string{"none", "minimal", "low", "medium", "high", "xhigh", "max"}
	})))
	for name, m := range map[string]WebCustomModel{
		"unknown effort":      with(func(m *WebCustomModel) { m.Efforts = []string{"fusion-high"} }),
		"duplicate effort":    with(func(m *WebCustomModel) { m.Efforts = []string{"low", "low"} }),
		"none on completions": with(func(m *WebCustomModel) { m.Efforts = []string{"none"} }),
		"decision effort":     with(func(m *WebCustomModel) { m.Role = "decision"; m.Efforts = []string{"high"} }),
		"slash name":          with(func(m *WebCustomModel) { m.Name = "a/b" }),
		"empty name":          with(func(m *WebCustomModel) { m.Name = "" }),
		"long name":           with(func(m *WebCustomModel) { m.Name = strings.Repeat("a", MaxCustomModelNameBytes+1) }),
		"ftp url":             with(func(m *WebCustomModel) { m.BaseURL = "ftp://llm.example/v1" }),
		"no host":             with(func(m *WebCustomModel) { m.BaseURL = "https:///v1" }),
		"userinfo":            with(func(m *WebCustomModel) { m.BaseURL = "https://user:pw@llm.example/v1" }),
		"query":               with(func(m *WebCustomModel) { m.BaseURL = "https://llm.example/v1?key=x" }),
		"fragment":            with(func(m *WebCustomModel) { m.BaseURL = "https://llm.example/v1#x" }),
		"long url": with(func(m *WebCustomModel) {
			m.BaseURL = "https://llm.example/" + strings.Repeat("a", MaxCustomModelURLBytes)
		}),
		"empty model":         with(func(m *WebCustomModel) { m.ModelID = "" }),
		"spaced model":        with(func(m *WebCustomModel) { m.ModelID = "a b" }),
		"wire api":            with(func(m *WebCustomModel) { m.WireAPI = "chat" }),
		"chat system one":     with(func(m *WebCustomModel) { m.SystemOne = true }),
		"unknown role":        with(func(m *WebCustomModel) { m.Role = "unknown" }),
		"vision without chat": with(func(m *WebCustomModel) { m.Role = "decision"; m.Vision = true }),
		"env digit":           with(func(m *WebCustomModel) { m.APIKeyEnv = "1KEY" }),
		"env no prefix":       with(func(m *WebCustomModel) { m.APIKeyEnv = "GITHUB_TOKEN" }),
		"env bare prefix":     with(func(m *WebCustomModel) { m.APIKeyEnv = "UAM_BYOM_" }),
		"env dash":            with(func(m *WebCustomModel) { m.APIKeyEnv = "UAM_BYOM_MY-KEY" }),
		"env empty":           with(func(m *WebCustomModel) { m.APIKeyEnv = "" }),
		"control in name":     with(func(m *WebCustomModel) { m.DisplayName = "a\u0007" }),
	} {
		if ValidCustomModels([]WebCustomModel{m}) == nil {
			t.Errorf("%s: %+v accepted", name, m)
		}
	}
	if ValidCustomModels([]WebCustomModel{valid, valid}) == nil {
		t.Error("duplicate selection ID accepted")
	}
	if ValidCustomModels([]WebCustomModel{valid, with(func(m *WebCustomModel) { m.ModelID = "x"; m.APIKeyEnv = "UAM_BYOM_OTHER" })}) == nil {
		t.Error("one provider with two key variables accepted")
	}
	many := make([]WebCustomModel, MaxCustomModels+1)
	for i := range many {
		many[i] = with(func(m *WebCustomModel) { m.ModelID = fmt.Sprintf("m%d", i) })
	}
	if ValidCustomModels(many) == nil {
		t.Error("too many custom models accepted")
	}
}

func TestCustomModelDirectKeyValidation(t *testing.T) {
	model := WebCustomModel{Name: "direct", BaseURL: "https://llm.example/v1", ModelID: "m", APIKey: "fixture-key"}
	ok(t, ValidCustomModel(model))
	for _, key := range []string{strings.Repeat("k", MaxCustomModelKeyBytes+1), "line\nbreak", "nul\x00byte"} {
		bad := model
		bad.APIKey = key
		if err := ValidCustomModel(bad); err == nil {
			t.Fatal("invalid direct key accepted")
		}
	}
	both := model
	both.APIKeyEnv = "UAM_BYOM_DIRECT"
	if err := ValidCustomModel(both); err == nil {
		t.Fatal("both key sources accepted")
	}
	other := model
	other.ModelID, other.APIKey = "second", "different-key"
	if err := ValidCustomModels([]WebCustomModel{model, other}); err == nil {
		t.Fatal("inconsistent provider keys accepted")
	}
}

// settled_by is a modeled field: it loads, and clearing it is saved rather
// than restored from the record read.
func TestWebStateKeepsSettledBy(t *testing.T) {
	s := openTestStore(t)
	const key = "copilot:0f0e0d0c"
	set := func(by string) {
		t.Helper()
		ok(t, s.Update(func(cfg *Config) error {
			rec := cfg.Sessions[key]
			if rec.Web == nil {
				rec = SessionRecord{ID: "0f0e0d0c-1111-4222-8333-444455556666", Agent: "copilot", Mode: ModeSafe, Workdir: "/tmp/repo",
					Status: StatusActive, Surface: SurfaceWeb, ProviderSessionID: "conv_1", Web: &WebState{Turn: "idle", Stage: "settled"}}
			}
			web := *rec.Web
			web.SettledBy = by
			rec.Web.Update(web)
			cfg.Sessions[key] = rec
			return nil
		}))
	}
	for _, by := range []string{"auto", ""} {
		set(by)
		cfg, err := s.Load()
		ok(t, err)
		web := cfg.Sessions[key].Web
		if web == nil || web.SettledBy != by || len(web.unknown) != 0 {
			t.Fatalf("stored %q loaded as %+v", by, web)
		}
	}
}

// A file from before the worktree setup loads with none of it, and the
// setup's fields are known ones: cleared, they leave the file.
func TestWorktreeSetupFieldsPersistAndClear(t *testing.T) {
	s := openTestStore(t)
	writeLegacyV4State(t, s, `,"web_projects":{"p1":{"id":"p1","name":"P","dir":"/tmp/repo","created_at":"2026-01-01T00:00:00Z","check_command":"make test"}},`+
		`"sessions":{"copilot:0f0e0d0c":{"id":"0f0e0d0c-1111-4222-8333-444455556666","agent":"copilot","name":"t","mode":"safe","workdir":"/tmp/wt",`+
		`"created_at":"2026-01-01T00:00:00Z","last_seen_at":"2026-01-01T00:00:00Z","status":"active","provider_session_id":"conv_1","surface":"web",`+
		`"web":{"turn":"idle","updated_at":"2026-01-01T00:00:00Z","project_id":"p1","place":{"mode":"worktree","branch":"uam/x","worktree":"/tmp/wt"}}}}`)
	load := func() (WebProject, WebPlace) {
		t.Helper()
		cfg, err := s.Load()
		ok(t, err)
		return cfg.WebProjects["p1"], *cfg.Sessions["copilot:0f0e0d0c"].Web.Place
	}
	old := WebPlace{Mode: "worktree", Branch: "uam/x", Worktree: "/tmp/wt"}
	if p, place := load(); p.SetupCommand != "" || p.CheckCommand != "make test" || place != old {
		t.Fatalf("old file = %+v, %+v", p, place)
	}
	set := func(command string, place WebPlace) {
		t.Helper()
		ok(t, s.Update(func(cfg *Config) error {
			p := cfg.WebProjects["p1"]
			p.SetupCommand = command
			cfg.WebProjects["p1"] = p
			*cfg.Sessions["copilot:0f0e0d0c"].Web.Place = place
			return nil
		}))
	}
	full := old
	full.PortBase, full.SetupDue, full.SetupNote, full.CopyNote = 20010, true, "note", "copy"
	full.Prepared = &[]WebPreparedFile{{Path: ".env", Hash: "abc"}}
	set("npm ci", full)
	if p, place := load(); p.SetupCommand != "npm ci" || !reflect.DeepEqual(place, full) {
		t.Fatalf("saved = %+v, %+v", p, place)
	}
	set("", old)
	if _, place := load(); place != old {
		t.Fatalf("cleared = %+v", place)
	}
	data, err := os.ReadFile(s.Path())
	ok(t, err)
	for _, key := range []string{"setup_command", "port_base", "setup_due", "setup_note", "copy_note", "prepared"} {
		if strings.Contains(string(data), key) {
			t.Errorf("%s stays in the file", key)
		}
	}
}

// The old on of resuming interrupted turns becomes Always, and its off,
// which was never written, the default; an unknown value is the default too.
func TestResumeSettingOfEarlierVersions(t *testing.T) {
	for raw, want := range map[string]string{
		`"resume_interrupted":true`:                        ResumeAlways,
		`"resume_interrupted":false`:                       "",
		`"resume_interrupted":true,"resume_turns":"never"`: ResumeNever,
		`"resume_turns":"always"`:                          ResumeAlways,
		`"resume_turns":"tomorrow"`:                        "",
	} {
		s := openTestStore(t)
		writeLegacyV4State(t, s, `,"web_settings":{`+raw+`}`)
		cfg, err := s.Load()
		ok(t, err)
		if cfg.WebSettings.ResumeTurns != want {
			t.Errorf("%s loaded as %q, want %q", raw, cfg.WebSettings.ResumeTurns, want)
		}
		ok(t, s.Update(func(cfg *Config) error { cfg.WebSettings.SendDefault = WebSendQueue; return nil }))
		settings := webSettingsMap(t, s.Path())
		if _, old := settings["resume_interrupted"]; old || want != "" && string(settings["resume_turns"]) != `"`+want+`"` {
			t.Errorf("%s saved as %v", raw, settings)
		}
	}
}
