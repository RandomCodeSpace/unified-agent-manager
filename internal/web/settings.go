package web

import (
	"fmt"
	"maps"
	"net/http"
	"reflect"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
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
	ThreadLimit         *int  `json:"thread_limit"`
	FailureRetry        *bool `json:"failure_retry"`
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
	// SpecTools turns reading Spec Kit and OpenSpec on or off;
	// SpecKitEnabled and OpenSpecEnabled choose the workflows it reads.
	SpecTools       *bool `json:"spec_tools"`
	SpecKitEnabled  *bool `json:"speckit_enabled"`
	OpenSpecEnabled *bool `json:"openspec_enabled"`
	// SDDStepAgentMap replaces the step agents (cleanStepAgents).
	SDDStepAgentMap *map[string]string `json:"sdd_step_agent_map"`
	// SpecAutoRun turns starting the next guided spec step by itself on or
	// off.
	SpecAutoRun *bool `json:"spec_auto_run"`
	// SDDSpecKitConstitution, SDDSpecKitCatalogs and SDDOpenSpecConfig set
	// an org file's default source (spectools.CleanOrgSource); "" clears it.
	SDDSpecKitConstitution *string `json:"sdd_speckit_constitution"`
	SDDSpecKitCatalogs     *string `json:"sdd_speckit_catalogs"`
	SDDOpenSpecConfig      *string `json:"sdd_openspec_config"`
	// SDDFirst sets the first-step texts, in sddFirstSteps order; "" sends
	// the step alone. SDDFirstReset puts them back to their defaults.
	SDDFirst      [4]*string `json:"-"`
	SDDFirstReset [4]bool    `json:"-"`
}

// orgSources are the org file defaults by kind.
func (s Settings) orgSources() map[string]string {
	return map[string]string{spectools.OrgConstitution: s.SDDSpecKitConstitution, spectools.OrgExtensionCatalogs: s.SDDSpecKitCatalogs, spectools.OrgOpenSpecConfig: s.SDDOpenSpecConfig}
}

// lookSDD looks the spec-tool CLIs up on PATH; it runs neither.
func lookSDD() SDDFound {
	found := func(name string) bool {
		p, err := specLookPath(name)
		return err == nil && p != ""
	}
	return SDDFound{SpecKit: found(spectools.CLIName(spectools.SpecKit)), OpenSpec: found(spectools.CLIName(spectools.OpenSpec))}
}

// lookSettingsSDD looks the spec-tool CLIs up again, keeps the answer for
// later snapshots and returns the settings with it.
func (m *Manager) lookSettingsSDD() Settings {
	found := lookSDD()
	m.mu.Lock()
	defer m.mu.Unlock()
	m.settings.SDDFound = found
	return m.settings
}

// UpdateSettings applies p. An invalid value is refused with 400 and changes
// nothing. A change is stored and sent as a settings frame; no change writes
// nothing. Hidden models are a display preference: nothing else checks them.
// A Utility model must be one the provider lists now, and the provider must
// have the titles capability; neither is needed to unset it or opt out.
func (m *Manager) UpdateSettings(p SettingsPatch) (Settings, error) {
	for _, v := range valueSettings {
		if err := v.clean(m, &p); err != nil {
			return Settings{}, err
		}
	}
	if err := p.checkFirstSteps(); err != nil {
		return Settings{}, err
	}
	hidden := make(map[string][]string, len(p.HiddenModels))
	for provider, ids := range p.HiddenModels {
		if m.providers[provider] == nil {
			return Settings{}, newError(http.StatusBadRequest, msgUnknownProvider, clipRunes(displaytext.Sanitize(provider), maxDetailRunes))
		}
		if slices.ContainsFunc(ids, func(id string) bool { return !store.ValidHiddenModel(id) }) {
			return Settings{}, newError(http.StatusBadRequest, "a hidden model ID must be 1 to %d bytes without control characters", store.MaxHiddenModelBytes)
		}
		ids = slices.Clone(ids)
		slices.Sort(ids)
		if ids = slices.Compact(ids); len(ids) > store.MaxHiddenModels {
			return Settings{}, newError(http.StatusBadRequest, "at most %d models of a provider can be hidden", store.MaxHiddenModels)
		}
		hidden[provider] = ids
	}
	for provider := range p.TitleModel {
		if m.providers[provider] == nil {
			return Settings{}, newError(http.StatusBadRequest, msgUnknownProvider, clipRunes(displaytext.Sanitize(provider), maxDetailRunes))
		}
	}
	if p.GitLabHosts != nil {
		if err := checkGitLabHosts(*p.GitLabHosts); err != nil {
			return Settings{}, err
		}
	}
	var defaults TaskDefaults
	if p.TaskDefaults != nil {
		var err error
		if defaults, err = m.taskDefaults(*p.TaskDefaults); err != nil {
			return Settings{}, err
		}
	}
	m.settingsMu.Lock()
	defer m.settingsMu.Unlock()
	customKeysChanged := false
	if p.CustomModels != nil {
		cfg, err := m.store.Load()
		if err != nil {
			return Settings{}, fmt.Errorf("load custom model settings: %w", err)
		}
		list := slices.Clone(*p.CustomModels)
		for i := range list {
			list[i].Efforts = slices.Clone(list[i].Efforts)
			c := &list[i]
			if c.APIKeyEnv != "" || c.APIKey != "" {
				continue
			}
			// Keep unreadable keys sealed until the key file is restored.
			for _, saved := range cfg.WebSettings.CustomModels {
				if saved.Name == c.Name && saved.BaseURL == c.BaseURL && saved.WireAPI == c.WireAPI && saved.APIKeyEnv == "" {
					c.APIKey, c.SealedKey, c.KeyError = saved.APIKey, saved.SealedKey, saved.KeyError
					break
				}
			}
		}
		if err := store.ValidCustomModels(list); err != nil {
			return Settings{}, newError(http.StatusBadRequest, "%s", err.Error())
		}
		customKeysChanged = !reflect.DeepEqual(list, cfg.WebSettings.CustomModels)
		p.CustomModels = &list
	}
	var gitLabHosts []store.WebGitLabHost
	gitLabHostsChanged := false
	if p.GitLabHosts != nil {
		cfg, err := m.store.Load()
		if err != nil {
			return Settings{}, fmt.Errorf("load GitLab settings: %w", err)
		}
		gitLabHosts = mergeGitLabHosts(*p.GitLabHosts, cfg.WebSettings.GitLabHosts)
		gitLabHostsChanged = !slices.Equal(gitLabHosts, cfg.WebSettings.GitLabHosts)
	}
	m.mu.Lock()
	current := m.settings
	decision := current.DecisionModel
	models := current.CustomModels
	if p.CustomModels != nil {
		models = customModelsView(*p.CustomModels)
	}
	if p.DecisionModel != nil {
		decision = *p.DecisionModel
		if !m.validDecisionModelLocked(decision, models) {
			m.mu.Unlock()
			return Settings{}, newError(http.StatusBadRequest, "choose a listed decision model")
		}
	} else if p.CustomModels != nil && strings.HasPrefix(decision, "custom:") {
		old, _ := customDecisionModel(current.CustomModels, decision)
		updated, ok := customDecisionModel(models, decision)
		if !ok || old.BaseURL != updated.BaseURL || old.SystemOne != updated.SystemOne || (!old.SystemOne && old.WireAPI != updated.WireAPI) {
			decision = ""
		}
	}
	for provider, ids := range hidden {
		info := m.infos[provider]
		if listed := info.Models; len(listed) > 0 && !slices.ContainsFunc(listed, func(mo agentapi.Model) bool { _, found := slices.BinarySearch(ids, mo.ID); return !found }) {
			m.mu.Unlock()
			return Settings{}, newError(http.StatusBadRequest, "at least one %s model must stay visible", info.DisplayName)
		}
	}
	for provider, model := range p.TitleModel {
		info := m.infos[provider]
		switch {
		case model == "", model == store.WebTitleModelNone:
		case m.titlerLocked(provider) == nil:
			m.mu.Unlock()
			return Settings{}, newError(http.StatusBadRequest, "%s cannot title threads with a model", m.providers[provider].DisplayName())
		case !slices.ContainsFunc(info.Models, func(mo agentapi.Model) bool { return mo.ID == model }):
			m.mu.Unlock()
			return Settings{}, newError(http.StatusBadRequest, "%s does not offer model %q", info.DisplayName, clipRunes(displaytext.Sanitize(model), maxDetailRunes))
		}
	}
	m.mu.Unlock()
	titles := p.TitleModel
	if p.CustomModels != nil {
		titles = withoutRemovedCustom(current, *p.CustomModels, hidden, titles)
	}
	next := current
	next.DecisionModel = decision
	_, investigate := p.Switches["gitlab_auto_investigate"]
	for key, on := range p.Switches {
		if !next.Set(key, on) {
			return Settings{}, newError(http.StatusBadRequest, "unknown setting %q", key)
		}
	}
	for _, v := range valueSettings {
		v.apply(&p, &next)
	}
	if p.SpecTools != nil {
		next.SpecTools = *p.SpecTools
	}
	if p.SpecKitEnabled != nil {
		next.SpecKitEnabled = *p.SpecKitEnabled
	}
	if p.OpenSpecEnabled != nil {
		next.OpenSpecEnabled = *p.OpenSpecEnabled
	}
	// The switch on reads at least one workflow. Off, it keeps the choices.
	if next.SpecTools && !next.SpecKitEnabled && !next.OpenSpecEnabled {
		return Settings{}, newError(http.StatusBadRequest, "spec_tools needs speckit_enabled or openspec_enabled on")
	}
	p.applyFirstSteps(&next)
	if p.OutputStyles != nil && !hasOutputStyle(next.OutputStyles, next.OutputStyle) {
		next.OutputStyle = ""
	}
	if p.OutputStyle != nil {
		name := strings.TrimSpace(*p.OutputStyle)
		if name != "" && !hasOutputStyle(next.OutputStyles, name) {
			return Settings{}, newError(http.StatusBadRequest, msgUnknownOutputName, name)
		}
		next.OutputStyle = name
	}
	if p.AllowAllLaunch != nil {
		next.AllowAllLaunch = *p.AllowAllLaunch
	}
	if len(hidden) > 0 {
		next.HiddenModels = withProviders(current.HiddenModels, hidden)
	}
	if len(titles) > 0 {
		next.TitleModel = withProviders(current.TitleModel, titles)
	}
	if p.CustomModels != nil {
		next.CustomModels = models
	}
	if p.GitLabHosts != nil {
		next.GitLabHosts = gitLabHostsView(gitLabHosts)
	}
	if p.TaskDefaults != nil {
		next.TaskDefaults = defaults
	}
	customChanged := customKeysChanged || !reflect.DeepEqual(next.CustomModels, current.CustomModels)
	sameValues := !slices.ContainsFunc(valueSettings, func(v valueSetting) bool { return !v.same(&next, &current) })
	if sameValues && p.TokenPrices == nil && next.WebSwitches == current.WebSwitches && decision == current.DecisionModel && next.AllowAllLaunch == current.AllowAllLaunch && next.SpecTools == current.SpecTools && next.SpecKitEnabled == current.SpecKitEnabled && next.OpenSpecEnabled == current.OpenSpecEnabled && sameFirstSteps(next, current) && next.OutputStyle == current.OutputStyle && maps.EqualFunc(next.HiddenModels, current.HiddenModels, slices.Equal) && maps.Equal(next.TitleModel, current.TitleModel) && !customChanged && next.TaskDefaults == current.TaskDefaults && !gitLabHostsChanged {
		if p.GitLabHosts != nil {
			m.glab.forget()
		} else if investigate {
			m.glab.clearNoAuth("")
		}
		return current, nil
	}
	if current.specsRepoEnabled() && !next.specsRepoEnabled() {
		// The switch going off takes each Project's specs folder back from
		// its live Threads now, as SetProjectSpecsRepo does; projectMu keeps
		// a new choice out until the switch is off.
		m.projectMu.Lock()
		defer m.projectMu.Unlock()
		m.mu.Lock()
		dirs := map[string]string{}
		for id, p := range m.projects {
			if p.SpecsRepo != nil && !p.Scratch {
				dirs[id] = specsOf(p.SpecsRepo).Dir
			}
		}
		m.mu.Unlock()
		locked, live, err := m.detachSpecsThreads(dirs)
		defer func() {
			for _, s := range locked {
				s.op.Unlock()
			}
		}()
		if err != nil {
			return Settings{}, err
		}
		defer func() {
			for _, conv := range live {
				m.closeConversation(conv)
			}
		}()
	}
	var saved store.WebSettings
	if err := m.store.Update(func(cfg *store.Config) error {
		for _, v := range valueSettings {
			v.save(&next, &cfg.WebSettings)
		}
		cfg.WebSettings.WebSwitches = next.WebSwitches
		cfg.WebSettings.SpecToolsOff = !next.SpecTools
		cfg.WebSettings.SpecKitOff = !next.SpecKitEnabled
		cfg.WebSettings.OpenSpecOff = !next.OpenSpecEnabled
		next.saveFirstSteps(&cfg.WebSettings)
		cfg.WebSettings.AllowAllLaunch = suggestSetting(next.AllowAllLaunch)
		cfg.WebSettings.OutputStyle = next.OutputStyle
		cfg.WebSettings.TaskDefaults = store.WebTaskDefaults(next.TaskDefaults)
		cfg.WebSettings.HiddenModels = withProviders(cfg.WebSettings.HiddenModels, hidden)
		cfg.WebSettings.DecisionModel = decision
		cfg.WebSettings.TitleModel = withProviders(cfg.WebSettings.TitleModel, titles)
		if p.CustomModels != nil {
			cfg.WebSettings.CustomModels = slices.Clone(*p.CustomModels)
		}
		if p.GitLabHosts != nil {
			cfg.WebSettings.GitLabHosts = gitLabHosts
		}
		saved = cfg.WebSettings
		return nil
	}); err != nil {
		return Settings{}, fmt.Errorf("save web settings: %w", err)
	}
	m.configureProviders(saved)
	if customChanged {
		m.reloadCustomCatalogs()
	}
	if gitLabHostsChanged || p.GitLabHosts != nil {
		m.glab.forget()
	} else if investigate {
		m.glab.clearNoAuth("")
	}
	// Last, once mu is free again; settingsMu keeps the changes in their order.
	defer func() { m.features.terminal.SettingsChanged(next.Terminal) }()
	m.mu.Lock()
	defer m.mu.Unlock()
	// The settle suggestion, the spec step's issue and the branch to ship into
	// in each summary follow their switches: Threads that show or hide one are
	// published again.
	var before map[*webSession]SessionSummary
	if old := m.settings; next.suggestSettle() != old.suggestSettle() || next.SpecTools != old.SpecTools || next.SpecKitEnabled != old.SpecKitEnabled || next.OpenSpecEnabled != old.OpenSpecEnabled || next.Ship != old.Ship {
		before = make(map[*webSession]SessionSummary, len(m.sessions))
		for _, s := range m.sessions {
			before[s] = m.summaryLocked(s)
		}
	}
	// A CLI lookup may have landed since current was read (lookSettingsSDD).
	next.SDDFound = m.settings.SDDFound
	reviewed := m.settings.ShipReview
	next.RemoteNotice = m.settings.RemoteNotice && !next.KeepRemoteBranches
	m.settings = next
	if !next.Ship {
		m.endShipsLocked()
	}
	if reviewed && !next.ShipReview {
		m.endShipReviewsLocked()
	}
	m.broadcastLocked("settings", "", func(seq uint64) any { return settingsEvent{Seq: seq, Settings: next} })
	for s, sum := range before {
		m.changedLocked(s, sum)
	}
	if !next.retriesFailures() {
		m.endRetriesLocked()
	}
	// Spec auto-run turned on: the steps due go (spec_auto.go).
	m.specEvaluateAllLocked()
	// A higher limit, or none, has room for Threads that wait.
	m.startWaitingLocked()
	return next, nil
}

// loadedSettings are the settings the state file holds.
func loadedSettings(w store.WebSettings) Settings {
	s := Settings{WebSwitches: w.WebSwitches, RemoteNotice: !w.RemoteNoticeAt.IsZero() && !w.RemoteNoticeClosed && !w.KeepRemoteBranches, HiddenModels: w.HiddenModels, TitleModel: w.TitleModel, DecisionModel: w.DecisionModel, CustomModels: customModelsView(w.CustomModels),
		TaskDefaults: TaskDefaults(w.TaskDefaults), AllowAllLaunch: w.AllowAllLaunch == nil || *w.AllowAllLaunch, OutputStyle: w.OutputStyle, GitLabHosts: gitLabHostsView(w.GitLabHosts), SDDFound: lookSDD()}
	for _, v := range valueSettings {
		v.load(&w, &s)
	}
	s.loadSpecTools(w)
	s.loadFirstSteps(&w)
	return s
}

// Old stores only set SpecToolsOff. Keep both workflows selected in that
// case. With neither selected, the master stays off until a tool is chosen.
func (s *Settings) loadSpecTools(cfg store.WebSettings) {
	s.SpecKitEnabled, s.OpenSpecEnabled = !cfg.SpecKitOff, !cfg.OpenSpecOff
	s.SpecTools = !cfg.SpecToolsOff && (s.SpecKitEnabled || s.OpenSpecEnabled)
	s.SDDSpecsRepo = cfg.SDDSpecsRepo
}

func (s Settings) specsRepoEnabled() bool {
	return s.SpecTools && s.SDDSpecsRepo
}

// specEnabled reports whether UAM reads tool's workflow: the switch is on
// and the workflow is chosen.
func (s Settings) specEnabled(tool string) bool {
	switch tool {
	case spectools.SpecKit:
		return s.SpecTools && s.SpecKitEnabled
	case spectools.OpenSpec:
		return s.SpecTools && s.OpenSpecEnabled
	default:
		return false
	}
}

// specLabel is tool's name for the owner.
func specLabel(tool string) string {
	if tool == spectools.SpecKit {
		return "Spec Kit"
	}
	return "OpenSpec"
}

// threadSpecEnabled reports whether UAM reads a Thread's workflow, saved
// as spec. A Thread on a workflow that is off keeps its record and reads
// nothing: it does not move to the other tool in the same folder.
func (s Settings) threadSpecEnabled(spec *store.WebSpec) bool {
	return s.SpecTools && (spec == nil || spec.Tool == "" || s.specEnabled(spec.Tool))
}
