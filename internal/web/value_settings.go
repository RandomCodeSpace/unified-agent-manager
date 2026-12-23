package web

import (
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// valueSettings are the settings with a value, one row each: the key, what
// PATCH takes and the limits. The key also names the setting's fields in
// SettingsPatch, Settings and store.WebSettings. They are checked in this
// order. A setting that is only on or off is a switch (store.WebSwitches).
var valueSettings = []valueSetting{
	value("default_project_dir", beText, cleanProjectDir),
	valueAs("branch_prefix", beText, storedBranchPrefix, loadedStoredPrefix, func(_ *Manager, _, v string) (string, error) { return cleanBranchPrefix(v) }),
	valueAs("trusted_domains", "be a list of domains", as[[]string], slices.Clone[[]string], cleanTrustedDomains),
	value("sdd_speckit_constitution", beText, cleanOrgSource),
	value("sdd_speckit_catalogs", beText, cleanOrgSource),
	value("sdd_openspec_config", beText, cleanOrgSource),
	valueAs("sdd_step_agent_map", "map step keys to agent IDs", as[map[string]string], loadedStepAgents,
		func(_ *Manager, key string, v map[string]string) (map[string]string, error) {
			return cleanStepAgents(key, v, false)
		}).orNull(),
	value("token_prices", "map providers and models to input/output prices and optional cache prices", cleanTokenPrices),
	valueAs("send_default", beText, as[string], loadedSendDefault, cleanSendDefault).orNull(),
	value("utility_daily_limit", beWholeOrNull, cleanUtilityLimit).orNull().savedBy(loadUtilityLimit, saveUtilityLimit),
	wholeOr("compact_threshold", store.DefaultCompactionThreshold, checkCompactThreshold),
	wholeOr("settle_check_minutes", store.DefaultSettleCheckMinutes, checkSettleMinutes),
	value("thread_limit", beWholeOrNull, cleanThreadLimit).orNull(),
	value("resume_turns", beResumeTurns, cleanResumeTurns),
	value("gitlab_mr_prompt", beText, cleanPrompt(defaultMRPrompt)),
	value("commit_prompt", beText, cleanPrompt(defaultCommitPrompt)),
	value("output_styles", "be a list of {name, text}", func(_ *Manager, _ string, v []store.WebOutputStyle) ([]store.WebOutputStyle, error) {
		return cleanOutputStyles(v)
	}),
	value("coauthor", "be an object with enabled and name", cleanCoAuthor),
	value[bool]("terminal", beTrueOrFalse, nil),
	value[bool]("spec_auto_run", beTrueOrFalse, nil),
	// On by default: nil while on.
	valueAs[bool]("suggest_replies", beTrueOrFalse, suggestSetting, loadedSuggestion, nil),
	valueAs[bool]("suggest_settle", beTrueOrFalse, suggestSetting, loadedSuggestion, nil),
	valueAs[bool]("failure_retry", beTrueOrFalse, suggestSetting, loadedSuggestion, nil),
}

// ruledSettings are the settings whose rule needs others, the providers or the
// saved keys, or whose saved form is another one. Here is only what PATCH
// takes; UpdateSettings checks and keeps them. The first-step texts are in
// sdd_first.go.
var ruledSettings = []settingInput{
	input[string]("output_style", beText),
	input[bool]("spec_tools", beTrueOrFalse),
	input[bool]("speckit_enabled", beTrueOrFalse),
	input[bool]("openspec_enabled", beTrueOrFalse),
	input[bool]("allow_all_launch", beTrueOrFalse),
	input[TaskDefaults]("task_defaults", "be an object with provider, model, effort, context_size and mode"),
	input[string]("decision_model", beText),
	// key_present, token_present and token_error are output only; any other
	// unknown entry key is ignored.
	input[[]store.WebCustomModel]("custom_models", "be a list of custom models"),
	input[[]GitLabHostPatch]("gitlab_hosts", "be a list of GitLab hosts"),
}

// What PATCH takes, after "<key> must".
const (
	beText        = "be a string"
	beTrueOrFalse = "be true or false"
	beWholeOrNull = "be a whole number or null" // null puts the default back, or ends the limit
)

var beResumeTurns = fmt.Sprintf("be %q, %q or %q", store.ResumeNever, resumeAllowAll, store.ResumeAlways)

// settingInput is a setting as PATCH takes it.
type settingInput struct {
	key, want string
	null      bool // null is a value
	// decode sets the value in p; false means that raw has another form.
	decode func(p *SettingsPatch, raw json.RawMessage) bool
}

// valueSetting is a row of valueSettings. A change goes through clean, apply,
// same and save in turn; a start only loads. Settings shares its lists and
// maps with the state file's record: replace one, never change it in place.
type valueSetting struct {
	settingInput
	// clean checks the value p sets, if any, and brings it to its kept form.
	clean func(m *Manager, p *SettingsPatch) error
	apply func(p *SettingsPatch, next *Settings)
	same  func(a, b *Settings) bool
	save  func(s *Settings, w *store.WebSettings)
	load  func(w *store.WebSettings, s *Settings)
}

func (v valueSetting) orNull() valueSetting {
	v.null = true
	return v
}

// savedBy is v for a setting whose saved form is not one field of its own.
func (v valueSetting) savedBy(load func(*store.WebSettings, *Settings), save func(*Settings, *store.WebSettings)) valueSetting {
	v.load, v.save = load, save
	return v
}

func input[P any](key, want string) settingInput {
	set := settingField[SettingsPatch, *P](key)
	return settingInput{key: key, want: want, decode: func(p *SettingsPatch, raw json.RawMessage) bool {
		v := new(P)
		*set(p) = v
		return json.Unmarshal(raw, v) == nil
	}}
}

// value is the row of a setting that is kept as PATCH takes it. clean, when
// not nil, returns the value to keep or why it is refused.
func value[V any](key, want string, clean func(m *Manager, key string, v V) (V, error)) valueSetting {
	return valueAs(key, want, as[V], as[V], clean)
}

// valueAs is the row of a setting that PATCH takes as a P and that is kept as
// a V. loaded brings a saved V to a form this version uses.
func valueAs[P, V any](key, want string, kept func(P) V, loaded func(V) V, clean func(m *Manager, key string, v P) (P, error)) valueSetting {
	set, shown, saved := settingField[SettingsPatch, *P](key), settingField[Settings, V](key), settingField[store.WebSettings, V](key)
	return valueSetting{
		settingInput: input[P](key, want),
		clean: func(m *Manager, p *SettingsPatch) error {
			if *set(p) == nil || clean == nil {
				return nil
			}
			v, err := clean(m, key, **set(p))
			*set(p) = &v // the caller's value stays as it is
			return err
		},
		apply: func(p *SettingsPatch, next *Settings) {
			if v := *set(p); v != nil {
				*shown(next) = kept(*v)
			}
		},
		same: func(a, b *Settings) bool { return sameValue(*shown(a), *shown(b)) },
		save: func(s *Settings, w *store.WebSettings) { *saved(w) = *shown(s) },
		load: func(w *store.WebSettings, s *Settings) { *shown(s) = loaded(*saved(w)) },
	}
}

func as[V any](v V) V { return v }

// wholeOr is the row of a whole number with the default def, which is nil in
// Settings also when the settings file or PATCH has it as a number.
func wholeOr(key string, def int, check func(key string, n int) error) valueSetting {
	kept := func(v *int) *int {
		if v != nil && *v == def {
			return nil
		}
		return v
	}
	return valueAs(key, beWholeOrNull, kept, kept, func(_ *Manager, key string, v *int) (*int, error) {
		if v == nil {
			return nil, nil
		}
		return v, check(key, *v)
	}).orNull()
}

// settingField finds the field of S with the JSON key. It panics at start for
// a row without its field, or with one of another type.
func settingField[S, V any](key string) func(*S) *V {
	of, want := reflect.TypeFor[S](), reflect.TypeFor[V]()
	for _, f := range reflect.VisibleFields(of) {
		if name, _, _ := strings.Cut(f.Tag.Get("json"), ","); name == key && f.Type == want {
			return func(s *S) *V { return reflect.ValueOf(s).Elem().FieldByIndex(f.Index).Addr().Interface().(*V) }
		}
	}
	panic(fmt.Sprintf("setting %s: %s has no field of type %s with this key", key, of, want))
}

// sameValue compares two values; an empty list or map is as none.
func sameValue(a, b any) bool {
	empty := func(v any) bool {
		r := reflect.ValueOf(v)
		return (r.Kind() == reflect.Slice || r.Kind() == reflect.Map) && r.Len() == 0
	}
	return reflect.DeepEqual(a, b) || empty(a) && empty(b)
}

// decode sets the setting key to raw, as PATCH takes it. It refuses a key it
// does not know, so a misspelt setting is an error rather than a silent no-op.
func (p *SettingsPatch) decode(key string, raw json.RawMessage) error {
	null := string(raw) == "null"
	bad := func(want string) error { return newError(http.StatusBadRequest, "%s must %s", key, want) }
	take := func(in settingInput) error {
		if null && !in.null || !in.decode(p, raw) {
			return bad(in.want)
		}
		return nil
	}
	if i := slices.IndexFunc(valueSettings, func(v valueSetting) bool { return v.key == key }); i >= 0 {
		return take(valueSettings[i].settingInput)
	}
	if i := slices.IndexFunc(ruledSettings, func(in settingInput) bool { return in.key == key }); i >= 0 {
		return take(ruledSettings[i])
	}
	if i := sddFirstIndex(key); i >= 0 {
		// Decoding would turn invalid UTF-8 into U+FFFD and save it.
		if !utf8.Valid(raw) {
			return bad("be valid UTF-8")
		}
		p.SDDFirst[i] = new(string)
		if null || json.Unmarshal(raw, p.SDDFirst[i]) != nil {
			return bad(beText)
		}
		return nil
	}
	switch {
	case key == "sdd_first_reset":
		var names []string
		if json.Unmarshal(raw, &names) != nil || names == nil {
			return bad("be a list of first-step text names")
		}
		for _, name := range names {
			i := sddResetIndex(name)
			if i < 0 {
				return newError(http.StatusBadRequest, "sdd_first_reset names unknown text %s", name)
			}
			p.SDDFirstReset[i] = true
		}
	case key == "hidden_models":
		if p.HiddenModels = hiddenModelsBody(raw); p.HiddenModels == nil {
			return bad("map providers to lists of model IDs")
		}
	case key == "title_model":
		if json.Unmarshal(raw, &p.TitleModel) != nil || p.TitleModel == nil {
			return bad("map providers to model IDs")
		}
	case store.IsWebSwitch(key):
		var on bool
		if null || json.Unmarshal(raw, &on) != nil {
			return bad(beTrueOrFalse)
		}
		if p.Switches == nil {
			p.Switches = map[string]bool{}
		}
		p.Switches[key] = on
	default:
		return newError(http.StatusBadRequest, "unknown setting %q", key)
	}
	return nil
}

func cleanProjectDir(_ *Manager, key, dir string) (string, error) {
	if dir == "" {
		return "", nil
	}
	if err := checkPathText(key, dir); err != nil {
		return "", err
	}
	dir = filepath.Clean(dir)
	return dir, checkDir(key, dir)
}

// loadedStoredPrefix is a saved branch prefix, nil for the default and for one
// that is invalid.
func loadedStoredPrefix(saved *string) *string {
	if saved == nil {
		return nil
	}
	return storedBranchPrefix(loadedBranchPrefix(*saved, store.DefaultBranchPrefix))
}

func cleanTrustedDomains(_ *Manager, _ string, list []string) ([]string, error) {
	list, err := store.CleanTrustedDomains(list)
	if err != nil {
		return nil, newError(http.StatusBadRequest, "%s", err.Error())
	}
	return list, nil
}

func cleanOrgSource(_ *Manager, key, source string) (string, error) {
	source, err := spectools.CleanOrgSource(source)
	if err != nil {
		return "", newError(http.StatusBadRequest, "%s %s", key, err.Error())
	}
	return source, nil
}

func cleanTokenPrices(_ *Manager, _ string, prices map[string]map[string]store.WebTokenPrice) (map[string]map[string]store.WebTokenPrice, error) {
	count := 0
	for provider, models := range prices {
		if !store.ValidHiddenModel(provider) {
			return nil, newError(http.StatusBadRequest, "invalid pricing provider")
		}
		for model, rates := range models {
			count++
			if !store.ValidTokenPriceModel(model) || !rates.Valid() {
				return nil, newError(http.StatusBadRequest, "token prices require a model ID and non-negative input/output rates; cache rates are optional")
			}
		}
	}
	if count > 1000 || len(prices) > 100 {
		return nil, newError(http.StatusBadRequest, "too many token prices")
	}
	return prices, nil
}

func cleanSendDefault(_ *Manager, key, v string) (string, error) {
	if v != store.WebSendSteer && v != store.WebSendQueue {
		return "", newError(http.StatusBadRequest, "%s must be %q or %q", key, store.WebSendSteer, store.WebSendQueue)
	}
	return v, nil
}

func loadedSendDefault(saved string) string {
	if saved != store.WebSendQueue {
		return store.WebSendSteer
	}
	return saved
}

func cleanUtilityLimit(_ *Manager, key string, limit *int) (*int, error) {
	if limit != nil && *limit < 0 {
		return nil, newError(http.StatusBadRequest, "%s must be 0 or more", key)
	}
	return limit, nil
}

func checkCompactThreshold(key string, percent int) error {
	if percent < store.MinCompactionThreshold || percent > store.MaxCompactionThreshold {
		return newError(http.StatusBadRequest, "%s must be %d to %d", key, store.MinCompactionThreshold, store.MaxCompactionThreshold)
	}
	return nil
}

func checkSettleMinutes(key string, minutes int) error {
	if !slices.Contains(store.SettleCheckMinutes, minutes) {
		return newError(http.StatusBadRequest, "%s must be one of %v", key, store.SettleCheckMinutes)
	}
	return nil
}

func cleanThreadLimit(_ *Manager, key string, n int) (int, error) {
	if n < 0 || n > store.MaxThreadLimit {
		return 0, newError(http.StatusBadRequest, "%s must be 1 to %d, or 0 for no limit", key, store.MaxThreadLimit)
	}
	return n, nil
}

// cleanResumeTurns keeps the default, resumeAllowAll, as "".
func cleanResumeTurns(_ *Manager, key, v string) (string, error) {
	switch v {
	case store.ResumeNever, store.ResumeAlways:
		return v, nil
	case resumeAllowAll:
		return "", nil
	}
	return "", newError(http.StatusBadRequest, "%s must %s", key, beResumeTurns)
}

// cleanPrompt checks instructions for agents; the default itself is kept as "".
func cleanPrompt(def string) func(*Manager, string, string) (string, error) {
	return func(_ *Manager, key, prompt string) (string, error) {
		if prompt = strings.TrimSpace(prompt); utf8.RuneCountInString(prompt) > maxMRPromptRunes {
			return "", newError(http.StatusBadRequest, "%s must be at most %d characters", key, maxMRPromptRunes)
		}
		if prompt == def {
			return "", nil
		}
		return prompt, nil
	}
}

func cleanCoAuthor(_ *Manager, key string, c store.WebCoAuthor) (store.WebCoAuthor, error) {
	if c.Name = strings.TrimSpace(c.Name); utf8.RuneCountInString(c.Name) > maxCoAuthorRunes || strings.ContainsFunc(c.Name, unicode.IsControl) {
		return c, newError(http.StatusBadRequest, "%s name must be one line of at most %d characters", key, maxCoAuthorRunes)
	}
	return c, nil
}

func loadedSuggestion(saved *bool) *bool { return suggestSetting(saved == nil || *saved) }
