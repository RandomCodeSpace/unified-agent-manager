package web

import (
	"encoding/json"
	"net/http"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// savedValues is a value other than the default for each row of valueSettings,
// as the settings file has it. Saved files have these keys and forms, so none
// may change; a new row need not be here.
const savedValues = `{"token_prices":{"fake":{"m":{"input":1,"output":2,"cache_read":0.5}}},"send_default":"queue","default_project_dir":"/srv/code","terminal":true,
	"utility_daily_limit":7,"suggest_replies":false,"suggest_settle":false,"settle_check_minutes":30,"compact_threshold":60,"gitlab_mr_prompt":"Two lines.","commit_prompt":"One line.",
	"output_styles":[{"name":"A","text":"t"}],"coauthor":{"enabled":true,"name":"Ada"},"branch_prefix":"team/","trusted_domains":["a.example"],"sdd_step_agent_map":{"speckit.analyze":"reviewer"},
	"spec_auto_run":true,"sdd_speckit_constitution":"~/c.md","sdd_speckit_catalogs":"~/e.yml","sdd_openspec_config":"https://a.example/c.yaml",
	"thread_limit":3,"resume_turns":"never","failure_retry":false}`

func TestValueSettingsKeepTheirSavedForm(t *testing.T) {
	t.Parallel()
	for name, saved := range map[string]string{"set": savedValues, "defaults": `{"send_default":"steer"}`, "no daily limit": `{"send_default":"steer","utility_unlimited":true}`} {
		var from, to store.WebSettings
		noErr(t, json.Unmarshal([]byte(saved), &from))
		settings := loadedSettings(from)
		for _, v := range valueSettings {
			v.save(&settings, &to)
		}
		data, err := json.Marshal(to)
		noErr(t, err)
		var got, want map[string]any
		noErr(t, json.Unmarshal(data, &got))
		noErr(t, json.Unmarshal([]byte(saved), &want))
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%s: saved again as %s", name, data)
		}
	}
}

// A settings file can hold a default as a value. PATCH with that default, as
// a value or as null, then changes nothing.
func TestASavedDefaultIsNoChange(t *testing.T) {
	t.Parallel()
	const saved = `{"send_default":"steer","utility_daily_limit":400,"compact_threshold":80,"settle_check_minutes":15,"thread_limit":0,"branch_prefix":"uam/",
		"suggest_replies":true,"suggest_settle":true,"failure_retry":true,"terminal":false,"spec_auto_run":false,"trusted_domains":[],"sdd_step_agent_map":{}}`
	var from store.WebSettings
	noErr(t, json.Unmarshal([]byte(saved), &from))
	var values map[string]json.RawMessage
	noErr(t, json.Unmarshal([]byte(saved), &values))
	for _, key := range []string{"compact_threshold", "settle_check_minutes"} {
		values[key+" as null"] = json.RawMessage("null")
	}
	current := loadedSettings(from)
	for name, raw := range values {
		key, _, _ := strings.Cut(name, " ")
		row := valueSettings[slices.IndexFunc(valueSettings, func(v valueSetting) bool { return v.key == key })]
		var p SettingsPatch
		noErr(t, p.decode(key, raw))
		noErr(t, row.clean(nil, &p))
		next := current
		if row.apply(&p, &next); !row.same(&next, &current) {
			t.Errorf("%s: %s is a change of the saved default", name, raw)
		}
	}
}

// Every setting GET answers is a switch, has a row, or has a rule that is
// named here, and is in the browser's Settings type. What PATCH takes has a
// row or is named here too.
func TestEverySettingHasOnePlace(t *testing.T) {
	t.Parallel()
	rows := map[string]int{}
	for _, v := range valueSettings {
		rows[v.key]++
	}
	for _, in := range ruledSettings {
		rows[in.key]++
	}
	unnamed := []string{"Switches", "HiddenModels", "TitleModel", "SDDFirst", "SDDFirstReset"} // decode takes them itself
	inPatch := map[string]bool{}
	for _, f := range reflect.VisibleFields(reflect.TypeFor[SettingsPatch]()) {
		key := f.Tag.Get("json")
		inPatch[key] = true
		if key == "" && !slices.Contains(unnamed, f.Name) || key != "" && rows[key] != 1 {
			t.Errorf("SettingsPatch.%s: %d rows take the key %q, want one in valueSettings or ruledSettings", f.Name, rows[key], key)
		}
	}

	places := map[string]int{"hidden_models": 1, "title_model": 1, "sdd_found": 1} // decode, and output only
	for key, n := range rows {
		places[key] = n
		if !inPatch[key] {
			t.Errorf("%s has a row but no field in SettingsPatch", key)
		}
	}
	for _, f := range sddFirstSteps {
		places[f.key]++
	}
	inBrowser := browserSettings(t)
	seen := map[string]bool{}
	for _, f := range reflect.VisibleFields(reflect.TypeFor[Settings]()) {
		if f.Anonymous || !f.IsExported() {
			continue // the fields of an embedded struct follow it
		}
		key, _, _ := strings.Cut(f.Tag.Get("json"), ",")
		seen[key] = true
		n := places[key]
		if store.IsWebSwitch(key) {
			n++
		}
		if n != 1 {
			t.Errorf("Settings.%s: %d places take the key %q, want one: a row in valueSettings or ruledSettings, or a field of store.WebSwitches", f.Name, n, key)
		}
		if !regexp.MustCompile(`\n  ` + key + `\??: `).MatchString(inBrowser) {
			t.Errorf("Settings.%s: the Settings type in api/types-platform.ts has no %q", f.Name, key)
		}
	}
	for key := range places {
		if !seen[key] {
			t.Errorf("%s has a row but no field in Settings", key)
		}
	}
}

// A value of another form is refused by its name, before anything is changed.
func TestPatchRefusesAnotherForm(t *testing.T) {
	t.Parallel()
	inputs := slices.Clone(ruledSettings)
	for _, v := range valueSettings {
		inputs = append(inputs, v.settingInput)
	}
	for _, in := range inputs {
		var p SettingsPatch
		err := p.decode(in.key, json.RawMessage(`[[1]]`))
		if statusOf(err) != http.StatusBadRequest || err.Error() != in.key+" must "+in.want {
			t.Errorf("%s: another form = %v", in.key, err)
		}
		if err := p.decode(in.key, json.RawMessage(`null`)); (err == nil) != in.null {
			t.Errorf("%s: null = %v", in.key, err)
		}
	}
	for _, key := range []string{"sdd_found", "worktrees_dir", "Terminal", ""} {
		var p SettingsPatch
		if err := p.decode(key, json.RawMessage(`true`)); statusOf(err) != http.StatusBadRequest || !strings.Contains(err.Error(), "unknown setting") {
			t.Errorf("%q = %v", key, err)
		}
	}
}

// A change gets its own copy: checking it does not change the caller's.
func TestPatchKeepsTheCallersValue(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	domains, prompt := []string{"b.example", "a.example"}, " Be brief. "
	got, err := m.UpdateSettings(SettingsPatch{TrustedDomains: &domains, CommitPrompt: &prompt})
	noErr(t, err)
	if got.CommitPrompt != "Be brief." || prompt != " Be brief. " || domains[0] != "b.example" {
		t.Fatalf("kept %q, caller has %q and %q", got.CommitPrompt, prompt, domains)
	}
}
