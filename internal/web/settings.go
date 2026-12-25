package web

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"reflect"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Settings returns the web interface's settings.
func (m *Manager) Settings() Settings {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.settings
}

// SettingsPatch is a settings change; a nil field changes nothing. The JSON
// key of a field connects it with its row in valueSettings or ruledSettings.
// HiddenModels replaces the hidden model IDs of each provider it names, and
// only those; an empty list hides none of that provider's models.
// TitleModel
// sets the Utility model of each provider it names: a model ID, or
// store.WebTitleModelNone to opt out; an empty ID unsets it, so the provider
// uses its cheapest priced model again.
//
// CustomModels, when not nil, replaces every custom model; an empty list
// removes them all. TaskDefaults replaces the settings a new Task starts
// with; they are checked as a Task's selection is. Turning Terminal off
// closes every open terminal.
// UtilityLimit sets the daily limit of Utility calls, 0 or more; pointing at
// nil lifts it.
// CompactionThreshold is store.MinCompactionThreshold to
// store.MaxCompactionThreshold; pointing at nil puts the default back, which
// is stored as nil.
// SettleCheckMinutes too, one of store.SettleCheckMinutes.
// BrowserPort too, store.MinBrowserPort to store.MaxBrowserPort.
// ThreadLimit is 1 to store.MaxThreadLimit, or 0 for no limit.
type SettingsPatch struct {
	// Switches turns settings of store.WebSwitches on or off, by JSON key.
	Switches          map[string]bool                            `json:"-"`
	TokenPrices       *map[string]map[string]store.WebTokenPrice `json:"token_prices"`
	SendDefault       *string                                    `json:"send_default"`
	DefaultProjectDir *string                                    `json:"default_project_dir"`
	Terminal          *bool                                      `json:"terminal"`
	HiddenModels      map[string][]string                        `json:"hidden_models"`
	TitleModel        map[string]string                          `json:"title_model"`
	DecisionModel     *string                                    `json:"decision_model"`
	CustomModels      *[]store.WebCustomModel                    `json:"custom_models"`
	TaskDefaults      *TaskDefaults                              `json:"task_defaults"`
	UtilityLimit      **int                                      `json:"utility_daily_limit"`
	// SuggestReplies turns suggested replies on or off.
	SuggestReplies *bool `json:"suggest_replies"`
	// SuggestSettle turns the "can be settled" suggestion on or off.
	SuggestSettle       *bool `json:"suggest_settle"`
	CompactionThreshold **int `json:"compact_threshold"`
	SettleCheckMinutes  **int `json:"settle_check_minutes"`
	BrowserPort         **int `json:"browser_port"`
	ThreadLimit         *int  `json:"thread_limit"`
	FailureRetry        *bool `json:"failure_retry"`
	// SpecKitConstitution and SpecKitExtensions are the company's settings of
	// Spec Kit (speckit.Company); empty for none.
	SpecKitConstitution *string   `json:"spec_kit_constitution"`
	SpecKitExtensions   *[]string `json:"spec_kit_extensions"`
	// ResumeTurns is store.ResumeNever, resumeAllowAll or store.ResumeAlways.
	ResumeTurns    *string `json:"resume_turns"`
	AllowAllLaunch *bool   `json:"allow_all_launch"`
	// GitLabMRPrompt sets the merge request description prompt; "" or the
	// default itself puts the default back.
	GitLabMRPrompt *string `json:"gitlab_mr_prompt"`
	// CommitPrompt sets the commit message instructions the same way.
	CommitPrompt *string `json:"commit_prompt"`
	// GitLabHosts, when not nil, replaces every GitLab host's credential
	// settings; a host left out loses its saved token.
	GitLabHosts *[]GitLabHostPatch `json:"gitlab_hosts"`
	// OutputStyles replaces the output style library; a default no longer
	// in it is cleared.
	OutputStyles *[]store.WebOutputStyle `json:"output_styles"`
	// OutputStyle sets the default style by name; "" keeps the provider's
	// own.
	OutputStyle *string `json:"output_style"`
	// CoAuthor sets the co-author trailer; a name must fit on one line.
	CoAuthor *store.WebCoAuthor `json:"coauthor"`
	// BranchPrefix sets the prefix of new Thread branches (cleanBranchPrefix);
	// branches made before keep their names.
	BranchPrefix *string `json:"branch_prefix"`
	// TrustedDomains replaces the trusted domains list for agent-made pages
	// (store.CleanTrustedDomains); an empty list clears it.
	TrustedDomains *[]string `json:"trusted_domains"`
}

// settingsChange is one run of UpdateSettings: what is asked for, in its kept
// form, and the settings before and after it.
type settingsChange struct {
	patch SettingsPatch
	// hidden and titles are the hidden models and the Utility model of each
	// provider that the change names.
	hidden   map[string][]string
	titles   map[string]string
	defaults TaskDefaults
	// gitLabHosts are the hosts to save, with the saved tokens they keep.
	gitLabHosts []store.WebGitLabHost
	// The keys are not in Settings, so a change of one shows only here.
	customKeysChanged, gitLabHostsChanged bool
	current, next                         Settings
}

// UpdateSettings applies p. An invalid value is refused with 400 and changes
// nothing. A change is stored and sent as a settings frame; no change writes
// nothing. Hidden models are a display preference: nothing else checks them.
// A Utility model must be one the provider lists now, and the provider must
// have the titles capability; neither is needed to unset it or opt out.
func (m *Manager) UpdateSettings(p SettingsPatch) (Settings, error) {
	c := settingsChange{patch: p}
	if err := m.cleanSettings(&c); err != nil {
		return Settings{}, err
	}
	m.settingsMu.Lock()
	defer m.settingsMu.Unlock()
	if err := m.keepSavedCustomKeys(&c); err != nil {
		return Settings{}, err
	}
	if err := m.keepSavedGitLabTokens(&c); err != nil {
		return Settings{}, err
	}
	m.mu.Lock()
	err := m.startSettingsChangeLocked(&c)
	m.mu.Unlock()
	if err != nil {
		return Settings{}, err
	}
	if err := c.apply(); err != nil {
		return Settings{}, err
	}
	if c.changesNothing() {
		m.askGitLabAgain(&c)
		return c.current, nil
	}
	saved, err := m.saveSettings(&c)
	if err != nil {
		return Settings{}, err
	}
	m.configureProviders(saved)
	if c.customModelsChanged() {
		m.reloadCustomCatalogs()
	}
	m.askGitLabAgain(&c)
	// Last, once mu is free again; settingsMu keeps the changes in their order.
	defer func() {
		m.features.terminal.SettingsChanged(c.next.Terminal)
		m.features.browser.SettingsChanged(c.next.MyBrowser, c.next.browserPort() == c.current.browserPort())
		m.features.serverBrowser.SettingsChanged(c.next.ServerBrowser, c.next.ServerBrowserNoSandbox == c.current.ServerBrowserNoSandbox)
		m.features.computer.SettingsChanged(c.next.MyComputer)
	}()
	m.mu.Lock()
	defer m.mu.Unlock()
	m.useSettingsLocked(&c)
	return c.next, nil
}

// cleanSettings checks what needs no saved settings, and brings it to its kept
// form.
func (m *Manager) cleanSettings(c *settingsChange) error {
	p := &c.patch
	for _, v := range valueSettings {
		if err := v.clean(m, p); err != nil {
			return err
		}
	}
	var err error
	if c.hidden, err = m.cleanHiddenModels(p.HiddenModels); err != nil {
		return err
	}
	for provider := range p.TitleModel {
		if m.providers[provider] == nil {
			return newError(http.StatusBadRequest, msgUnknownProvider, clipRunes(displaytext.Sanitize(provider), maxDetailRunes))
		}
	}
	if p.GitLabHosts != nil {
		if err := checkGitLabHosts(*p.GitLabHosts); err != nil {
			return err
		}
	}
	if p.TaskDefaults != nil {
		c.defaults, err = m.taskDefaults(*p.TaskDefaults)
	}
	return err
}

// cleanHiddenModels returns the hidden models of each provider sorted, each
// once.
func (m *Manager) cleanHiddenModels(asked map[string][]string) (map[string][]string, error) {
	hidden := make(map[string][]string, len(asked))
	for provider, ids := range asked {
		if m.providers[provider] == nil {
			return nil, newError(http.StatusBadRequest, msgUnknownProvider, clipRunes(displaytext.Sanitize(provider), maxDetailRunes))
		}
		if slices.ContainsFunc(ids, func(id string) bool { return !store.ValidHiddenModel(id) }) {
			return nil, newError(http.StatusBadRequest, "a hidden model ID must be 1 to %d bytes without control characters", store.MaxHiddenModelBytes)
		}
		ids = slices.Clone(ids)
		slices.Sort(ids)
		if ids = slices.Compact(ids); len(ids) > store.MaxHiddenModels {
			return nil, newError(http.StatusBadRequest, "at most %d models of a provider can be hidden", store.MaxHiddenModels)
		}
		hidden[provider] = ids
	}
	return hidden, nil
}

// keepSavedCustomKeys gives each custom model that comes without a key the one
// that is saved for the same connection.
func (m *Manager) keepSavedCustomKeys(c *settingsChange) error {
	if c.patch.CustomModels == nil {
		return nil
	}
	cfg, err := m.store.Load()
	if err != nil {
		return fmt.Errorf("load custom model settings: %w", err)
	}
	list := slices.Clone(*c.patch.CustomModels)
	for i := range list {
		list[i].Efforts = slices.Clone(list[i].Efforts)
		model := &list[i]
		if model.APIKeyEnv != "" || model.APIKey != "" {
			continue
		}
		// Keep unreadable keys sealed until the key file is restored.
		for _, saved := range cfg.WebSettings.CustomModels {
			if saved.Name == model.Name && saved.BaseURL == model.BaseURL && saved.WireAPI == model.WireAPI && saved.APIKeyEnv == "" {
				model.APIKey, model.SealedKey, model.KeyError = saved.APIKey, saved.SealedKey, saved.KeyError
				break
			}
		}
	}
	if err := store.ValidCustomModels(list); err != nil {
		return newError(http.StatusBadRequest, "%s", err.Error())
	}
	c.customKeysChanged = !reflect.DeepEqual(list, cfg.WebSettings.CustomModels)
	c.patch.CustomModels = &list
	return nil
}

// keepSavedGitLabTokens gives each GitLab host that comes without a token the
// one that is saved for it.
func (m *Manager) keepSavedGitLabTokens(c *settingsChange) error {
	if c.patch.GitLabHosts == nil {
		return nil
	}
	cfg, err := m.store.Load()
	if err != nil {
		return fmt.Errorf("load GitLab settings: %w", err)
	}
	c.gitLabHosts = mergeGitLabHosts(*c.patch.GitLabHosts, cfg.WebSettings.GitLabHosts)
	c.gitLabHostsChanged = !slices.Equal(c.gitLabHosts, cfg.WebSettings.GitLabHosts)
	return nil
}

// startSettingsChangeLocked starts c.next from the settings now, and checks
// the models of the change against those the providers list now.
func (m *Manager) startSettingsChangeLocked(c *settingsChange) error {
	c.current = m.settings
	c.next = c.current
	if c.patch.CustomModels != nil {
		c.next.CustomModels = customModelsView(*c.patch.CustomModels)
	}
	if err := m.setDecisionModelLocked(c); err != nil {
		return err
	}
	if err := m.checkOneModelVisibleLocked(c.hidden); err != nil {
		return err
	}
	return m.checkTitleModelsLocked(c.patch.TitleModel)
}

// setDecisionModelLocked takes the decision model that is asked for. Without
// one it clears a custom one that the change removes or gives another
// connection.
func (m *Manager) setDecisionModelLocked(c *settingsChange) error {
	models := c.next.CustomModels
	if c.patch.DecisionModel != nil {
		c.next.DecisionModel = *c.patch.DecisionModel
		if !m.validDecisionModelLocked(c.next.DecisionModel, models) {
			return newError(http.StatusBadRequest, "choose a listed decision model")
		}
		return nil
	}
	decision := c.current.DecisionModel
	if c.patch.CustomModels == nil || !strings.HasPrefix(decision, "custom:") {
		return nil
	}
	old, _ := customDecisionModel(c.current.CustomModels, decision)
	updated, ok := customDecisionModel(models, decision)
	if !ok || old.BaseURL != updated.BaseURL || old.SystemOne != updated.SystemOne || (!old.SystemOne && old.WireAPI != updated.WireAPI) {
		c.next.DecisionModel = ""
	}
	return nil
}

// checkOneModelVisibleLocked refuses to hide every model that a provider lists.
func (m *Manager) checkOneModelVisibleLocked(hidden map[string][]string) error {
	for provider, ids := range hidden {
		info := m.infos[provider]
		if listed := info.Models; len(listed) > 0 && !slices.ContainsFunc(listed, func(mo agentapi.Model) bool { _, found := slices.BinarySearch(ids, mo.ID); return !found }) {
			return newError(http.StatusBadRequest, "at least one %s model must stay visible", info.DisplayName)
		}
	}
	return nil
}

// checkTitleModelsLocked refuses a Utility model that its provider does not
// list or cannot use for titles.
func (m *Manager) checkTitleModelsLocked(titles map[string]string) error {
	for provider, model := range titles {
		info := m.infos[provider]
		switch {
		case model == "", model == store.WebTitleModelNone:
		case m.titlerLocked(provider) == nil:
			return newError(http.StatusBadRequest, "%s cannot title threads with a model", m.providers[provider].DisplayName())
		case !slices.ContainsFunc(info.Models, func(mo agentapi.Model) bool { return mo.ID == model }):
			return newError(http.StatusBadRequest, "%s does not offer model %q", info.DisplayName, clipRunes(displaytext.Sanitize(model), maxDetailRunes))
		}
	}
	return nil
}

// apply puts the values of the change in c.next.
func (c *settingsChange) apply() error {
	p, next := &c.patch, &c.next
	c.titles = p.TitleModel
	if p.CustomModels != nil {
		c.titles = withoutRemovedCustom(c.current, *p.CustomModels, c.hidden, c.titles)
	}
	for key, on := range p.Switches {
		if !next.Set(key, on) {
			return newError(http.StatusBadRequest, "unknown setting %q", key)
		}
	}
	for _, v := range valueSettings {
		v.apply(p, next)
	}
	if err := p.applyOutputStyle(next); err != nil {
		return err
	}
	if p.AllowAllLaunch != nil {
		next.AllowAllLaunch = *p.AllowAllLaunch
	}
	if len(c.hidden) > 0 {
		next.HiddenModels = withProviders(c.current.HiddenModels, c.hidden)
	}
	if len(c.titles) > 0 {
		next.TitleModel = withProviders(c.current.TitleModel, c.titles)
	}
	if p.GitLabHosts != nil {
		next.GitLabHosts = gitLabHostsView(c.gitLabHosts)
	}
	if p.TaskDefaults != nil {
		next.TaskDefaults = c.defaults
	}
	return nil
}

// applyOutputStyle sets the default output style, which must be in the
// library. A default that the change takes out of the library is cleared.
func (p *SettingsPatch) applyOutputStyle(next *Settings) error {
	if p.OutputStyles != nil && !hasOutputStyle(next.OutputStyles, next.OutputStyle) {
		next.OutputStyle = ""
	}
	if p.OutputStyle != nil {
		name := strings.TrimSpace(*p.OutputStyle)
		if name != "" && !hasOutputStyle(next.OutputStyles, name) {
			return newError(http.StatusBadRequest, msgUnknownOutputName, name)
		}
		next.OutputStyle = name
	}
	return nil
}

func (c *settingsChange) customModelsChanged() bool {
	return c.customKeysChanged || !reflect.DeepEqual(c.next.CustomModels, c.current.CustomModels)
}

// changesNothing reports whether there is nothing to save.
func (c *settingsChange) changesNothing() bool {
	next, current := &c.next, &c.current
	sameValues := !slices.ContainsFunc(valueSettings, func(v valueSetting) bool { return !v.same(next, current) })
	return sameValues &&
		next.WebSwitches == current.WebSwitches &&
		next.DecisionModel == current.DecisionModel &&
		next.AllowAllLaunch == current.AllowAllLaunch &&
		next.OutputStyle == current.OutputStyle &&
		maps.EqualFunc(next.HiddenModels, current.HiddenModels, slices.Equal) &&
		maps.Equal(next.TitleModel, current.TitleModel) &&
		!c.customModelsChanged() &&
		next.TaskDefaults == current.TaskDefaults &&
		!c.gitLabHostsChanged
}

// askGitLabAgain ends the waits after a refused sign-in: all of them for new
// credentials, those of the background reads for the investigation switch.
func (m *Manager) askGitLabAgain(c *settingsChange) {
	if c.patch.GitLabHosts != nil {
		m.gitLabForget()
	} else if _, investigate := c.patch.Switches["gitlab_auto_investigate"]; investigate {
		m.host.RetrySignIn("")
	}
}

// saveSettings writes c.next and returns the settings as saved, keys included.
func (m *Manager) saveSettings(c *settingsChange) (store.WebSettings, error) {
	next := &c.next
	var saved store.WebSettings
	err := m.store.Update(func(cfg *store.Config) error {
		w := &cfg.WebSettings
		for _, v := range valueSettings {
			v.save(next, w)
		}
		w.WebSwitches = next.WebSwitches
		w.AllowAllLaunch = suggestSetting(next.AllowAllLaunch)
		w.OutputStyle = next.OutputStyle
		w.TaskDefaults = store.WebTaskDefaults(next.TaskDefaults)
		w.HiddenModels = withProviders(w.HiddenModels, c.hidden)
		w.DecisionModel = next.DecisionModel
		w.TitleModel = withProviders(w.TitleModel, c.titles)
		if c.patch.CustomModels != nil {
			w.CustomModels = slices.Clone(*c.patch.CustomModels)
		}
		if c.patch.GitLabHosts != nil {
			w.GitLabHosts = c.gitLabHosts
		}
		saved = *w
		return nil
	})
	if err != nil {
		return store.WebSettings{}, fmt.Errorf("save web settings: %w", err)
	}
	return saved, nil
}

// useSettingsLocked makes c.next the settings, tells every page, and does what
// a switch that changed asks for.
func (m *Manager) useSettingsLocked(c *settingsChange) {
	next, old := &c.next, m.settings
	// The settle suggestion and the branch to ship into in each summary follow
	// their switches: Threads that show or hide one are published again.
	var before map[*webSession]SessionSummary
	if next.suggestSettle() != old.suggestSettle() || next.Ship != old.Ship {
		before = make(map[*webSession]SessionSummary, len(m.sessions))
		for _, s := range m.sessions {
			before[s] = m.summaryLocked(s)
		}
	}
	next.RemoteNotice = old.RemoteNotice && !next.KeepRemoteBranches
	m.settings = *next
	if !next.Ship {
		m.endShipsLocked()
	}
	if old.ShipReview && !next.ShipReview {
		m.endShipReviewsLocked()
	}
	m.broadcastLocked("settings", "", func(seq uint64) any { return settingsEvent{Seq: seq, Settings: *next} })
	for s, sum := range before {
		m.changedLocked(s, sum)
	}
	if !next.retriesFailures() {
		m.endRetriesLocked()
	}
	// A higher limit, or none, has room for Threads that wait.
	m.startWaitingLocked()
}

// loadedSettings are the settings the state file holds.
func loadedSettings(w store.WebSettings) Settings {
	s := Settings{WebSwitches: w.WebSwitches, RemoteNotice: !w.RemoteNoticeAt.IsZero() && !w.RemoteNoticeClosed && !w.KeepRemoteBranches, HiddenModels: w.HiddenModels, TitleModel: w.TitleModel, DecisionModel: w.DecisionModel, CustomModels: customModelsView(w.CustomModels),
		TaskDefaults: TaskDefaults(w.TaskDefaults), AllowAllLaunch: w.AllowAllLaunch == nil || *w.AllowAllLaunch, OutputStyle: w.OutputStyle, GitLabHosts: gitLabHostsView(w.GitLabHosts)}
	for _, v := range valueSettings {
		v.load(&w, &s)
	}
	return s
}

func (s *Server) handleSettings(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.m.Settings())
}

func (s *Server) handleUpdateSettings(w http.ResponseWriter, r *http.Request) {
	var body map[string]json.RawMessage
	if !decodeBody(w, r, &body) {
		return
	}
	var patch SettingsPatch
	for key, raw := range body {
		if err := patch.decode(key, raw); err != nil {
			writeFailure(w, err)
			return
		}
	}
	respond(w, http.StatusOK)(s.m.UpdateSettings(patch))
}
