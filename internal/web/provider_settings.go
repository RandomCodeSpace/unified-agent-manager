package web

import (
	"log/slog"
	"maps"
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// withoutRemovedCustom extends a settings change that sets the custom models
// to list: a custom model it removes is no longer hidden (hidden gains the
// provider's list without it), nor a title model (the returned title change
// clears it).
func withoutRemovedCustom(current Settings, list []store.WebCustomModel, hidden map[string][]string, titles map[string]string) map[string]string {
	removed := func(id string) bool {
		return slices.ContainsFunc(current.CustomModels, func(c CustomModel) bool { return c.Name+"/"+c.ModelID == id }) &&
			!slices.ContainsFunc(list, func(c store.WebCustomModel) bool { return customChat(c.Role) && c.Name+"/"+c.ModelID == id })
	}
	prune := func(current, change map[string][]string) {
		for provider, ids := range current {
			if c, ok := change[provider]; ok {
				ids = c
			}
			if kept := slices.DeleteFunc(slices.Clone(ids), removed); len(kept) != len(ids) {
				change[provider] = kept
			}
		}
	}
	prune(current.HiddenModels, hidden)
	out := maps.Clone(titles)
	if out == nil {
		out = map[string]string{}
	}
	for provider, model := range current.TitleModel {
		if change, ok := titles[provider]; ok {
			model = change
		}
		if removed(model) {
			out[provider] = ""
		}
	}
	for provider, model := range titles {
		if removed(model) {
			out[provider] = ""
		}
	}
	return out
}

// savedCustomKey reuses a key only for the same provider connection. Changing
// an endpoint or provider name requires entering the key again.
func savedCustomKey(list []store.WebCustomModel, name, baseURL, wireAPI string) string {
	for _, c := range list {
		if c.Name == name && c.BaseURL == baseURL && c.WireAPI == wireAPI && c.APIKeyEnv == "" {
			return c.APIKey
		}
	}
	return ""
}

// customModelsView is the settings view of stored custom models: each says
// whether a saved or environment key is available, never its value.
func customModelsView(list []store.WebCustomModel) []CustomModel {
	if len(list) == 0 {
		return nil
	}
	out := make([]CustomModel, 0, len(list))
	for _, c := range list {
		out = append(out, CustomModel{Name: c.Name, DisplayName: c.DisplayName, BaseURL: c.BaseURL, ModelID: c.ModelID, Vision: c.Vision, Efforts: slices.Clone(c.Efforts), Role: c.Role, SystemOne: c.SystemOne, WireAPI: c.WireAPI, APIKeyEnv: c.APIKeyEnv, KeyPresent: c.APIKey != "" || store.CustomModelKey(c.APIKeyEnv) != "", KeyError: c.KeyError})
	}
	return out
}

// providerSettings are the saved settings that the providers apply.
func providerSettings(saved store.WebSettings) agentapi.ProviderSettings {
	models := make([]agentapi.CustomModel, 0, len(saved.CustomModels))
	for _, c := range saved.CustomModels {
		if !customChat(c.Role) {
			continue
		}
		models = append(models, agentapi.CustomModel{Name: c.Name, DisplayName: c.DisplayName, BaseURL: c.BaseURL, ModelID: c.ModelID, Vision: c.Vision, Efforts: slices.Clone(c.Efforts), WireAPI: c.WireAPI, APIKeyEnv: c.APIKeyEnv, APIKey: c.APIKey, KeyError: c.KeyError})
	}
	rules, providerCoAuthor := Settings{CommitPrompt: saved.CommitPrompt, GitLabMRPrompt: saved.GitLabMRPrompt, CoAuthor: saved.CoAuthor}.gitRules()
	return agentapi.ProviderSettings{CustomModels: models, HiddenModels: saved.HiddenModels, AutoModeRecovery: saved.AutoModeRecovery, GitRules: rules, ProviderCoAuthor: providerCoAuthor, AgentPrompt: agentPrompt(saved)}
}

// configureProviders gives every provider the saved settings.
func (m *Manager) configureProviders(saved store.WebSettings) {
	settings := providerSettings(saved)
	for _, name := range m.order {
		m.providers[name].Configure(settings)
	}
}

// reloadCustomCatalogs reloads the catalog of each available provider, so a
// change of the custom models is selectable at once. A failed load
// keeps the old catalog and marks it stale for the next /api/meta.
func (m *Manager) reloadCustomCatalogs() {
	for _, name := range m.order {
		p := m.providers[name]
		m.mu.Lock()
		available := m.infos[name].Available || m.infos[name].SignedOut
		m.mu.Unlock()
		if !available {
			continue
		}
		models, err := loadModels(m.ctx, p)
		m.mu.Lock()
		if err != nil {
			m.logLater(slog.LevelWarn, "reload web provider models failed", "provider", name, "error", err)
			m.modelsAt[name] = time.Time{}
		} else {
			info := m.infos[name]
			info.Models = models
			m.infos[name] = info
			m.modelsAt[name] = m.now()
		}
		m.mu.Unlock()
	}
}

// withProviders returns a copy of current with each provider in change set
// to its value, or removed for an empty one; nil when none is left.
func withProviders[V string | []string](current, change map[string]V) map[string]V {
	out := maps.Clone(current)
	if out == nil {
		out = map[string]V{}
	}
	for provider, ids := range change {
		if len(ids) == 0 {
			delete(out, provider)
		} else {
			out[provider] = ids
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}
