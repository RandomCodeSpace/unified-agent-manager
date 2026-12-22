package web

import (
	"fmt"
	"maps"
	"net/http"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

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

// SettingsPatch is a settings change; a nil field changes nothing.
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
// nil puts the default back. UtilityUnlimited lifts the limit without
// forgetting it.
// CompactionThreshold works the same way, store.MinCompactionThreshold to
// store.MaxCompactionThreshold; the default itself is stored as nil.
// SettleCheckMinutes too, one of store.SettleCheckMinutes.
// GitHubMCP reaches open Tasks too (agentapi.GitHubMCPUser).
// ToolsOnDemand reaches the providers at once (agentapi.ToolsOnDemandUser),
// and so do ToolPrograms (agentapi.ToolProgramsUser) and AutoModeRecovery
// (agentapi.AutoModeRecoveryUser).
type SettingsPatch struct {
	TokenPrices       *map[string]map[string]store.WebTokenPrice
	SendDefault       *string
	DefaultProjectDir *string
	Terminal          *bool
	HiddenModels      map[string][]string
	TitleModel        map[string]string
	DecisionModel     *string
	CustomModels      *[]store.WebCustomModel
	TaskDefaults      *TaskDefaults
	UtilityLimit      **int
	UtilityUnlimited  *bool
	// SuggestReplies turns suggested replies on or off.
	SuggestReplies *bool
	// SuggestSettle turns the "can be settled" suggestion on or off.
	SuggestSettle *bool
	// ToolsOnDemand turns loading tools and skills on demand on or off.
	ToolsOnDemand         *bool
	CompactionThreshold   **int
	SettleCheckMinutes    **int
	GitHubMCP             *bool
	ToolPrograms          *bool
	CheckGate             *bool
	FailureRetry          *bool
	RetitleThreads        *bool
	AutoModeRecovery      *bool
	ResumeInterrupted     *bool
	RepoTool              *bool
	SecretInput           *bool
	CheckDigest           *bool
	UAMToolsOnDemand      *bool
	CIFixLoop             *bool
	MergeWhenGreen        *bool
	ReviewFeedback        *bool
	RoutineEvents         *bool
	Backups               *bool
	ThreadMessages        *bool
	HandoffEvidence       *bool
	ProviderIcons         *bool
	Autopilot             *bool
	AllowAllLaunch        *bool
	GitLabAutoInvestigate *bool
	// GitLabMRPrompt sets the merge request description prompt; "" or the
	// default itself puts the default back.
	GitLabMRPrompt *string
	// CommitPrompt sets the commit message instructions the same way.
	CommitPrompt *string
	// GitLabHosts, when not nil, replaces every GitLab host's credential
	// settings; a host left out loses its saved token.
	GitLabHosts *[]GitLabHostPatch
	// OutputStyles replaces the output style library; a default no longer
	// in it is cleared.
	OutputStyles *[]store.WebOutputStyle
	// OutputStyle sets the default style by name; "" keeps the provider's
	// own.
	OutputStyle *string
	// CoAuthor sets the co-author trailer; a name must fit on one line.
	CoAuthor *store.WebCoAuthor
	// WorktreesDir names a folder of earlier worktrees to keep listed
	// (worktreeRoots), "" for none; new worktrees do not go there. A
	// leading ~ is the home folder.
	WorktreesDir *string
	// BranchPrefix sets the prefix of new Thread branches (cleanBranchPrefix);
	// branches made before keep their names.
	BranchPrefix *string
	// TrustedDomains replaces the trusted domains list for agent-made pages
	// (store.CleanTrustedDomains); an empty list clears it.
	TrustedDomains *[]string
	// SpecTools turns reading Spec Kit and OpenSpec on or off;
	// SpecKitEnabled and OpenSpecEnabled choose the workflows it reads.
	SpecTools       *bool
	SpecKitEnabled  *bool
	OpenSpecEnabled *bool
	// SDDSuggestExtensions turns Spec Kit extension suggestions on or off.
	SDDSuggestExtensions *bool
	// SDDStepAgents turns sending steps to agents on or off;
	// SDDStepAgentMap replaces the step agents (cleanStepAgents).
	SDDStepAgents   *bool
	SDDStepAgentMap *map[string]string
	// SDDGitLabIssues turns starting a spec step from a GitLab issue on or off.
	SDDGitLabIssues *bool
	// SDDExtensionSteps turns showing Spec Kit extension steps on or off.
	SDDExtensionSteps *bool
	// SpecAutoRun turns starting the next guided spec step by itself on or
	// off.
	SpecAutoRun *bool
	// SDDSpecsRepo turns a Project's choice of a specs repo on or off.
	SDDSpecsRepo *bool
	// SDDSpecKitConstitution, SDDSpecKitCatalogs and SDDOpenSpecConfig set
	// an org file's default source (spectools.CleanOrgSource); "" clears it.
	SDDSpecKitConstitution *string
	SDDSpecKitCatalogs     *string
	SDDOpenSpecConfig      *string
	// SDDFirst sets the first-step texts, in sddFirstSteps order; "" sends
	// the step alone. SDDFirstReset puts them back to their defaults.
	SDDFirst      [4]*string
	SDDFirstReset [4]bool
}

// setSDD sets the org file default named by its JSON key.
func (p *SettingsPatch) setSDD(key string, value *string) {
	switch key {
	case "sdd_speckit_constitution":
		p.SDDSpecKitConstitution = value
	case "sdd_speckit_catalogs":
		p.SDDSpecKitCatalogs = value
	case "sdd_openspec_config":
		p.SDDOpenSpecConfig = value
	}
}

// cleanSDD checks and trims the org file defaults p sets.
func (p *SettingsPatch) cleanSDD() error {
	for _, f := range []struct {
		key   string
		value *string
	}{{"sdd_speckit_constitution", p.SDDSpecKitConstitution}, {"sdd_speckit_catalogs", p.SDDSpecKitCatalogs}, {"sdd_openspec_config", p.SDDOpenSpecConfig}} {
		if f.value == nil {
			continue
		}
		clean, err := spectools.CleanOrgSource(*f.value)
		if err != nil {
			return newError(http.StatusBadRequest, "%s %s", f.key, err.Error())
		}
		*f.value = clean
	}
	return nil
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
	var projectDir string
	if p.DefaultProjectDir != nil && *p.DefaultProjectDir != "" {
		if err := checkPathText("default_project_dir", *p.DefaultProjectDir); err != nil {
			return Settings{}, err
		}
		projectDir = filepath.Clean(*p.DefaultProjectDir)
		if err := checkDir("default_project_dir", projectDir); err != nil {
			return Settings{}, err
		}
	}
	var worktreesDir string
	if p.WorktreesDir != nil && *p.WorktreesDir != "" {
		var err error
		if worktreesDir, err = m.checkWorktreesDir(*p.WorktreesDir); err != nil {
			return Settings{}, err
		}
	}
	var branchPrefix string
	if p.BranchPrefix != nil {
		var err error
		if branchPrefix, err = cleanBranchPrefix(*p.BranchPrefix); err != nil {
			return Settings{}, err
		}
	}
	var trustedDomains []string
	if p.TrustedDomains != nil {
		var err error
		if trustedDomains, err = store.CleanTrustedDomains(*p.TrustedDomains); err != nil {
			return Settings{}, newError(http.StatusBadRequest, "%s", err.Error())
		}
	}
	if err := p.cleanSDD(); err != nil {
		return Settings{}, err
	}
	var stepAgents map[string]string
	if p.SDDStepAgentMap != nil {
		var err error
		if stepAgents, err = cleanStepAgents("sdd_step_agent_map", *p.SDDStepAgentMap, false); err != nil {
			return Settings{}, err
		}
	}
	if err := p.checkFirstSteps(); err != nil {
		return Settings{}, err
	}
	if p.TokenPrices != nil {
		count := 0
		for provider, models := range *p.TokenPrices {
			if !store.ValidHiddenModel(provider) {
				return Settings{}, newError(http.StatusBadRequest, "invalid pricing provider")
			}
			for model, rates := range models {
				count++
				if !store.ValidTokenPriceModel(model) || !rates.Valid() {
					return Settings{}, newError(http.StatusBadRequest, "token prices require a model ID and non-negative input/output rates; cache rates are optional")
				}
			}
		}
		if count > 1000 || len(*p.TokenPrices) > 100 {
			return Settings{}, newError(http.StatusBadRequest, "too many token prices")
		}
	}
	if p.SendDefault != nil && *p.SendDefault != store.WebSendSteer && *p.SendDefault != store.WebSendQueue {
		return Settings{}, newError(http.StatusBadRequest, "send_default must be %q or %q", store.WebSendSteer, store.WebSendQueue)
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
	if l := p.UtilityLimit; l != nil && *l != nil && **l < 0 {
		return Settings{}, newError(http.StatusBadRequest, "utility_daily_limit must be 0 or more")
	}
	if t := p.CompactionThreshold; t != nil && *t != nil && (**t < store.MinCompactionThreshold || **t > store.MaxCompactionThreshold) {
		return Settings{}, newError(http.StatusBadRequest, "compact_threshold must be %d to %d", store.MinCompactionThreshold, store.MaxCompactionThreshold)
	}
	if c := p.SettleCheckMinutes; c != nil && *c != nil && !slices.Contains(store.SettleCheckMinutes, **c) {
		return Settings{}, newError(http.StatusBadRequest, "settle_check_minutes must be one of %v", store.SettleCheckMinutes)
	}
	var mrPrompt string
	if p.GitLabMRPrompt != nil {
		if mrPrompt = strings.TrimSpace(*p.GitLabMRPrompt); utf8.RuneCountInString(mrPrompt) > maxMRPromptRunes {
			return Settings{}, newError(http.StatusBadRequest, "gitlab_mr_prompt must be at most %d characters", maxMRPromptRunes)
		}
		if mrPrompt == defaultMRPrompt {
			mrPrompt = ""
		}
	}
	var commitPrompt string
	if p.CommitPrompt != nil {
		if commitPrompt = strings.TrimSpace(*p.CommitPrompt); utf8.RuneCountInString(commitPrompt) > maxMRPromptRunes {
			return Settings{}, newError(http.StatusBadRequest, "commit_prompt must be at most %d characters", maxMRPromptRunes)
		}
		if commitPrompt == defaultCommitPrompt {
			commitPrompt = ""
		}
	}
	if p.GitLabHosts != nil {
		if err := checkGitLabHosts(*p.GitLabHosts); err != nil {
			return Settings{}, err
		}
	}
	var outputStyles []store.WebOutputStyle
	if p.OutputStyles != nil {
		var err error
		if outputStyles, err = cleanOutputStyles(*p.OutputStyles); err != nil {
			return Settings{}, err
		}
	}
	var coauthor store.WebCoAuthor
	if p.CoAuthor != nil {
		coauthor = store.WebCoAuthor{Enabled: p.CoAuthor.Enabled, Name: strings.TrimSpace(p.CoAuthor.Name)}
		if utf8.RuneCountInString(coauthor.Name) > maxCoAuthorRunes || strings.ContainsFunc(coauthor.Name, unicode.IsControl) {
			return Settings{}, newError(http.StatusBadRequest, "coauthor name must be one line of at most %d characters", maxCoAuthorRunes)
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
	if p.TokenPrices != nil {
		next.TokenPrices = *p.TokenPrices
	}
	if p.SendDefault != nil {
		next.SendDefault = *p.SendDefault
	}
	if p.Terminal != nil {
		next.Terminal = *p.Terminal
	}
	if p.DefaultProjectDir != nil {
		next.DefaultProjectDir = projectDir
	}
	if p.WorktreesDir != nil {
		next.WorktreesDir = worktreesDir
	}
	if p.BranchPrefix != nil {
		next.BranchPrefix = storedBranchPrefix(branchPrefix)
	}
	if p.TrustedDomains != nil {
		next.TrustedDomains = trustedDomains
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
	if p.SDDSuggestExtensions != nil {
		next.SDDSuggestExtensions = *p.SDDSuggestExtensions
	}
	if p.SDDStepAgents != nil {
		next.SDDStepAgents = *p.SDDStepAgents
	}
	if p.SDDStepAgentMap != nil {
		next.SDDStepAgentMap = stepAgents
	}
	if p.SDDGitLabIssues != nil {
		next.SDDGitLabIssues = *p.SDDGitLabIssues
	}
	if p.SDDExtensionSteps != nil {
		next.SDDExtensionSteps = *p.SDDExtensionSteps
	}
	if p.SpecAutoRun != nil {
		next.SpecAutoRun = *p.SpecAutoRun
	}
	if p.SDDSpecsRepo != nil {
		next.SDDSpecsRepo = *p.SDDSpecsRepo
	}
	if p.SDDSpecKitConstitution != nil {
		next.SDDSpecKitConstitution = *p.SDDSpecKitConstitution
	}
	if p.SDDSpecKitCatalogs != nil {
		next.SDDSpecKitCatalogs = *p.SDDSpecKitCatalogs
	}
	if p.SDDOpenSpecConfig != nil {
		next.SDDOpenSpecConfig = *p.SDDOpenSpecConfig
	}
	p.applyFirstSteps(&next)
	if p.GitLabAutoInvestigate != nil {
		next.GitLabAutoInvestigate = *p.GitLabAutoInvestigate
	}
	if p.GitLabMRPrompt != nil {
		next.GitLabMRPrompt = mrPrompt
	}
	if p.CommitPrompt != nil {
		next.CommitPrompt = commitPrompt
	}
	if p.OutputStyles != nil {
		next.OutputStyles = outputStyles
		if !hasOutputStyle(outputStyles, next.OutputStyle) {
			next.OutputStyle = ""
		}
	}
	if p.OutputStyle != nil {
		name := strings.TrimSpace(*p.OutputStyle)
		if name != "" && !hasOutputStyle(next.OutputStyles, name) {
			return Settings{}, newError(http.StatusBadRequest, msgUnknownOutputName, name)
		}
		next.OutputStyle = name
	}
	if p.CoAuthor != nil {
		next.CoAuthor = coauthor
	}
	if p.GitHubMCP != nil {
		next.GitHubMCP = *p.GitHubMCP
	}
	if p.ToolPrograms != nil {
		next.ToolPrograms = *p.ToolPrograms
	}
	if p.CheckGate != nil {
		next.CheckGate = *p.CheckGate
	}
	if p.FailureRetry != nil {
		next.FailureRetry = *p.FailureRetry
	}
	if p.RetitleThreads != nil {
		next.RetitleThreads = *p.RetitleThreads
	}
	if p.AutoModeRecovery != nil {
		next.AutoModeRecovery = *p.AutoModeRecovery
	}
	if p.ResumeInterrupted != nil {
		next.ResumeInterrupted = *p.ResumeInterrupted
	}
	if p.RepoTool != nil {
		next.RepoTool = *p.RepoTool
	}
	if p.SecretInput != nil {
		next.SecretInput = *p.SecretInput
	}
	if p.CheckDigest != nil {
		next.CheckDigest = *p.CheckDigest
	}
	if p.UAMToolsOnDemand != nil {
		next.UAMToolsOnDemand = *p.UAMToolsOnDemand
	}
	if p.CIFixLoop != nil {
		next.CIFixLoop = *p.CIFixLoop
	}
	if p.MergeWhenGreen != nil {
		next.MergeWhenGreen = *p.MergeWhenGreen
	}
	if p.ReviewFeedback != nil {
		next.ReviewFeedback = *p.ReviewFeedback
	}
	if p.RoutineEvents != nil {
		next.RoutineEvents = *p.RoutineEvents
	}
	if p.Backups != nil {
		next.Backups = *p.Backups
	}
	if p.ThreadMessages != nil {
		next.ThreadMessages = *p.ThreadMessages
	}
	if p.HandoffEvidence != nil {
		next.HandoffEvidence = *p.HandoffEvidence
	}
	if p.ProviderIcons != nil {
		next.ProviderIcons = *p.ProviderIcons
	}
	if p.Autopilot != nil {
		next.Autopilot = *p.Autopilot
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
	if p.SuggestReplies != nil {
		next.SuggestReplies = suggestSetting(*p.SuggestReplies)
	}
	if p.SuggestSettle != nil {
		next.SuggestSettle = suggestSetting(*p.SuggestSettle)
	}
	if p.ToolsOnDemand != nil {
		next.ToolsOnDemand = suggestSetting(*p.ToolsOnDemand)
	}
	if p.UtilityUnlimited != nil {
		next.UtilityUnlimited = *p.UtilityUnlimited
	}
	if p.UtilityLimit != nil {
		next.UtilityDailyLimit = *p.UtilityLimit
	}
	if t := p.CompactionThreshold; t != nil {
		next.CompactionThreshold = *t
		if *t != nil && **t == store.DefaultCompactionThreshold {
			next.CompactionThreshold = nil
		}
	}
	if c := p.SettleCheckMinutes; c != nil {
		next.SettleCheckMinutes = *c
		if *c != nil && **c == store.DefaultSettleCheckMinutes {
			next.SettleCheckMinutes = nil
		}
	}
	customChanged := customKeysChanged || !reflect.DeepEqual(next.CustomModels, current.CustomModels)
	limitChanged := (next.UtilityDailyLimit == nil) != (current.UtilityDailyLimit == nil) || next.UtilityDailyLimit != nil && *next.UtilityDailyLimit != *current.UtilityDailyLimit
	thresholdChanged := next.compactionThreshold() != current.compactionThreshold()
	if decision == current.DecisionModel && p.TokenPrices == nil && next.SendDefault == current.SendDefault && next.DefaultProjectDir == current.DefaultProjectDir && next.WorktreesDir == current.WorktreesDir && next.Terminal == current.Terminal && next.GitHubMCP == current.GitHubMCP && next.ToolPrograms == current.ToolPrograms && next.RoutineEvents == current.RoutineEvents && next.Backups == current.Backups && next.CIFixLoop == current.CIFixLoop && next.MergeWhenGreen == current.MergeWhenGreen && next.ReviewFeedback == current.ReviewFeedback && next.UAMToolsOnDemand == current.UAMToolsOnDemand && next.CheckDigest == current.CheckDigest && next.RepoTool == current.RepoTool && next.SecretInput == current.SecretInput && next.CheckGate == current.CheckGate && next.FailureRetry == current.FailureRetry && next.RetitleThreads == current.RetitleThreads && next.AutoModeRecovery == current.AutoModeRecovery && next.ResumeInterrupted == current.ResumeInterrupted && next.ThreadMessages == current.ThreadMessages && next.HandoffEvidence == current.HandoffEvidence && next.ProviderIcons == current.ProviderIcons && next.Autopilot == current.Autopilot && next.AllowAllLaunch == current.AllowAllLaunch && next.branchPrefix() == current.branchPrefix() && slices.Equal(next.TrustedDomains, current.TrustedDomains) && next.SpecTools == current.SpecTools && next.SpecKitEnabled == current.SpecKitEnabled && next.OpenSpecEnabled == current.OpenSpecEnabled && next.SpecAutoRun == current.SpecAutoRun && next.SDDExtensionSteps == current.SDDExtensionSteps && next.SDDSpecsRepo == current.SDDSpecsRepo && next.SDDSuggestExtensions == current.SDDSuggestExtensions && next.SDDGitLabIssues == current.SDDGitLabIssues && next.SDDStepAgents == current.SDDStepAgents && maps.Equal(next.SDDStepAgentMap, current.SDDStepAgentMap) && next.SDDSpecKitConstitution == current.SDDSpecKitConstitution && next.SDDSpecKitCatalogs == current.SDDSpecKitCatalogs && next.SDDOpenSpecConfig == current.SDDOpenSpecConfig && sameFirstSteps(next, current) && next.GitLabAutoInvestigate == current.GitLabAutoInvestigate && next.GitLabMRPrompt == current.GitLabMRPrompt && next.CommitPrompt == current.CommitPrompt && next.OutputStyle == current.OutputStyle && slices.Equal(next.OutputStyles, current.OutputStyles) && next.CoAuthor == current.CoAuthor && maps.EqualFunc(next.HiddenModels, current.HiddenModels, slices.Equal) && maps.Equal(next.TitleModel, current.TitleModel) && !customChanged && next.TaskDefaults == current.TaskDefaults && !limitChanged && next.UtilityUnlimited == current.UtilityUnlimited && next.suggestReplies() == current.suggestReplies() && next.suggestSettle() == current.suggestSettle() && next.toolsOnDemand() == current.toolsOnDemand() && !thresholdChanged && next.settleCheckMinutes() == current.settleCheckMinutes() && !gitLabHostsChanged {
		if p.GitLabHosts != nil {
			m.glab.forget()
		} else if p.GitLabAutoInvestigate != nil {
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
	var oldRoots []string
	if err := m.store.Update(func(cfg *store.Config) error {
		if p.TokenPrices != nil {
			cfg.WebSettings.TokenPrices = next.TokenPrices
		}
		cfg.WebSettings.SendDefault = next.SendDefault
		cfg.WebSettings.DefaultProjectDir = next.DefaultProjectDir
		cfg.WebSettings.WorktreesDir = next.WorktreesDir
		oldRoots = keptWorktreeRoots(cfg.WebSettings.WorktreeRoots, current.WorktreesDir, next.WorktreesDir)
		cfg.WebSettings.WorktreeRoots = oldRoots
		cfg.WebSettings.BranchPrefix = next.BranchPrefix
		cfg.WebSettings.TrustedDomains = slices.Clone(next.TrustedDomains)
		cfg.WebSettings.SpecToolsOff = !next.SpecTools
		cfg.WebSettings.SpecKitOff = !next.SpecKitEnabled
		cfg.WebSettings.OpenSpecOff = !next.OpenSpecEnabled
		cfg.WebSettings.SDDSuggestExtensions = next.SDDSuggestExtensions
		cfg.WebSettings.SDDStepAgents = next.SDDStepAgents
		cfg.WebSettings.SDDStepAgentMap = maps.Clone(next.SDDStepAgentMap)
		cfg.WebSettings.SDDGitLabIssues = next.SDDGitLabIssues
		cfg.WebSettings.SDDExtensionSteps = next.SDDExtensionSteps
		cfg.WebSettings.SpecAutoRun = next.SpecAutoRun
		cfg.WebSettings.SDDSpecsRepo = next.SDDSpecsRepo
		cfg.WebSettings.SDDSpecKitConstitution = next.SDDSpecKitConstitution
		cfg.WebSettings.SDDSpecKitCatalogs = next.SDDSpecKitCatalogs
		cfg.WebSettings.SDDOpenSpecConfig = next.SDDOpenSpecConfig
		next.saveFirstSteps(&cfg.WebSettings)
		cfg.WebSettings.Terminal = next.Terminal
		cfg.WebSettings.GitHubMCP = next.GitHubMCP
		cfg.WebSettings.ToolPrograms = next.ToolPrograms
		cfg.WebSettings.CheckGate = next.CheckGate
		cfg.WebSettings.FailureRetry = next.FailureRetry
		cfg.WebSettings.RetitleThreads = next.RetitleThreads
		cfg.WebSettings.AutoModeRecovery = next.AutoModeRecovery
		cfg.WebSettings.ResumeInterrupted = next.ResumeInterrupted
		cfg.WebSettings.RepoTool = next.RepoTool
		cfg.WebSettings.SecretInput = next.SecretInput
		cfg.WebSettings.CheckDigest = next.CheckDigest
		cfg.WebSettings.UAMToolsOnDemand = next.UAMToolsOnDemand
		cfg.WebSettings.CIFixLoop = next.CIFixLoop
		cfg.WebSettings.MergeWhenGreen = next.MergeWhenGreen
		cfg.WebSettings.ReviewFeedback = next.ReviewFeedback
		cfg.WebSettings.RoutineEvents = next.RoutineEvents
		cfg.WebSettings.Backups = next.Backups
		cfg.WebSettings.ThreadMessages = next.ThreadMessages
		cfg.WebSettings.HandoffEvidence = next.HandoffEvidence
		cfg.WebSettings.ProviderIcons = next.ProviderIcons
		cfg.WebSettings.Autopilot = next.Autopilot
		cfg.WebSettings.AllowAllLaunch = suggestSetting(next.AllowAllLaunch)
		cfg.WebSettings.GitLabAutoInvestigate = next.GitLabAutoInvestigate
		cfg.WebSettings.GitLabMRPrompt = next.GitLabMRPrompt
		cfg.WebSettings.CommitPrompt = next.CommitPrompt
		cfg.WebSettings.OutputStyles = next.OutputStyles
		cfg.WebSettings.OutputStyle = next.OutputStyle
		cfg.WebSettings.CoAuthor = next.CoAuthor
		cfg.WebSettings.TaskDefaults = store.WebTaskDefaults(next.TaskDefaults)
		cfg.WebSettings.UtilityDailyLimit = next.UtilityDailyLimit
		cfg.WebSettings.UtilityUnlimited = next.UtilityUnlimited
		cfg.WebSettings.SuggestReplies = next.SuggestReplies
		cfg.WebSettings.SuggestSettle = next.SuggestSettle
		cfg.WebSettings.ToolsOnDemand = next.ToolsOnDemand
		cfg.WebSettings.CompactionThreshold = next.CompactionThreshold
		cfg.WebSettings.SettleCheckMinutes = next.SettleCheckMinutes
		cfg.WebSettings.HiddenModels = withProviders(cfg.WebSettings.HiddenModels, hidden)
		cfg.WebSettings.DecisionModel = decision
		cfg.WebSettings.TitleModel = withProviders(cfg.WebSettings.TitleModel, titles)
		if p.CustomModels != nil {
			cfg.WebSettings.CustomModels = slices.Clone(*p.CustomModels)
		}
		if p.GitLabHosts != nil {
			cfg.WebSettings.GitLabHosts = gitLabHosts
		}
		return nil
	}); err != nil {
		return Settings{}, fmt.Errorf("save web settings: %w", err)
	}
	if customChanged {
		m.setCustomModels(*p.CustomModels)
		m.reloadCustomCatalogs()
	}
	if gitLabHostsChanged || p.GitLabHosts != nil {
		m.glab.forget()
	} else if p.GitLabAutoInvestigate != nil {
		m.glab.clearNoAuth("")
	}
	if next.GitHubMCP != current.GitHubMCP {
		m.setGitHubMCP(next.GitHubMCP)
	}
	if next.toolsOnDemand() != current.toolsOnDemand() {
		m.setToolsOnDemand(next.toolsOnDemand())
	}
	if next.ToolPrograms != current.ToolPrograms {
		m.setToolPrograms(next.ToolPrograms)
	}
	if next.AutoModeRecovery != current.AutoModeRecovery {
		m.setAutoModeRecovery(next.AutoModeRecovery)
	}
	m.setGitRules(next)
	m.mu.Lock()
	defer m.mu.Unlock()
	// The settle suggestion in each summary follows the switch: Threads whose
	// suggestion it shows or hides are published again.
	var beforeSettle map[*webSession]SessionSummary
	if next.suggestSettle() != m.settings.suggestSettle() {
		beforeSettle = make(map[*webSession]SessionSummary, len(m.sessions))
		for _, s := range m.sessions {
			beforeSettle[s] = m.summaryLocked(s)
		}
	}
	// A CLI lookup may have landed since current was read (lookSettingsSDD).
	next.SDDFound = m.settings.SDDFound
	m.settings = next
	m.oldWorktreeRoots = oldRoots
	if !next.Terminal {
		m.cancelCommandRunsLocked(errTerminalOff)
	}
	m.broadcastLocked("settings", "", func(seq uint64) any { return settingsEvent{Seq: seq, Settings: next} })
	for s, before := range beforeSettle {
		m.changedLocked(s, before)
	}
	// Spec auto-run turned on: the steps due go (spec_auto.go).
	m.specEvaluateAllLocked()
	return next, nil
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
