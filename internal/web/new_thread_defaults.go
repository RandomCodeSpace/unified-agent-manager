package web

import (
	"cmp"
	"slices"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// newTaskSelectionLocked is the provider and model the browser's New task
// starts with (NewThreadDefaults). The caller holds mu.
func (m *Manager) newTaskSelectionLocked() (provider, model string) {
	infos := make([]ProviderInfo, len(m.order))
	for i, name := range m.order {
		infos[i] = m.infos[name]
	}
	d := NewThreadDefaults(infos, m.settings)
	return d.Provider, d.Model
}

// NewThreadDefaults is what the browser's New thread page starts with
// (resolveTaskDefaults in web/packages/ui/src/api.ts): the Task defaults'
// provider when it is available, else the first available one; their model
// when that provider shows it, with their effort and context size where the
// model offers them, else auto, else the first model shown, else the
// provider's default. A model hidden in Settings is not shown.
func NewThreadDefaults(providers []ProviderInfo, s Settings) TaskDefaults {
	d := s.TaskDefaults
	out := TaskDefaults{Provider: d.Provider, ContextSize: "default", Mode: cmp.Or(d.Mode, string(store.ModeSafe))}
	if len(providers) == 0 {
		return out
	}
	i := slices.IndexFunc(providers, func(p ProviderInfo) bool { return p.Name == d.Provider && p.Available })
	if i < 0 {
		i = max(slices.IndexFunc(providers, func(p ProviderInfo) bool { return p.Available }), 0)
	}
	p := providers[i]
	out.Provider = p.Name
	shown := slices.DeleteFunc(slices.Clone(p.Models), func(mo agentapi.Model) bool { return slices.Contains(s.HiddenModels[p.Name], mo.ID) })
	offered := func(id string) int {
		return slices.IndexFunc(shown, func(mo agentapi.Model) bool { return mo.ID == id })
	}
	if i := offered(d.Model); d.Model != "" && i >= 0 {
		out.Model = d.Model
		if slices.Contains(shown[i].Efforts, d.Effort) {
			out.Effort = d.Effort
		}
		if p.Capabilities.ContextSize && slices.ContainsFunc(shown[i].ContextSizes, func(c agentapi.ContextSize) bool { return c.ID == d.ContextSize }) {
			out.ContextSize = d.ContextSize
		}
		return out
	}
	if offered("auto") >= 0 {
		out.Model = "auto"
	} else if len(shown) > 0 {
		out.Model = shown[0].ID
	}
	return out
}

// enabledModelsLocked is the provider's models the owner has not hidden in
// Settings, in the provider's order: the ones an agent may pick for a Thread
// it starts. The caller holds mu.
func (m *Manager) enabledModelsLocked(provider string) []agentapi.Model {
	var out []agentapi.Model
	for _, mo := range m.infos[provider].Models {
		if !slices.Contains(m.settings.HiddenModels[provider], mo.ID) {
			out = append(out, mo)
		}
	}
	return out
}
