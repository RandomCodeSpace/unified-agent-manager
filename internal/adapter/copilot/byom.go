package copilot

import (
	"cmp"
	"context"
	"fmt"
	"slices"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// SetCustomModels replaces the models brought by the owner. The CLI registers
// them per session as named OpenAI-compatible providers, additive to the
// account's own models (experimental SDK surface, measured on CLI 1.0.88).
func (p *webProvider) SetCustomModels(models []agentapi.CustomModel) {
	p.customMu.Lock()
	defer p.customMu.Unlock()
	p.custom = slices.Clone(models)
	for i := range p.custom {
		p.custom[i].Efforts = slices.Clone(p.custom[i].Efforts)
	}
}

func (p *webProvider) customModels() []agentapi.CustomModel {
	p.customMu.Lock()
	defer p.customMu.Unlock()
	return slices.Clone(p.custom)
}

// customModel returns the custom model whose selection ID is id.
func (p *webProvider) customModel(id string) (agentapi.CustomModel, bool) {
	for _, m := range p.customModels() {
		if m.SelectionID() == id {
			return m, true
		}
	}
	return agentapi.CustomModel{}, false
}

// customKeyErr refuses a custom model with no saved key or populated
// environment variable, so the model fails with a reason instead of
// an unauthenticated request. It is nil for any other model.
func (p *webProvider) customKeyErr(id string) error {
	m, ok := p.customModel(id)
	if !ok || m.APIKey != "" || store.CustomModelKey(m.APIKeyEnv) != "" {
		return nil
	}
	if m.KeyError != "" {
		return fmt.Errorf("custom model %s: the saved key cannot be read; enter it again in Settings, Custom providers", id)
	}
	return fmt.Errorf("custom model %s needs its API key in the environment variable %s, which is not set in the uam web service's environment; export it where the service starts and restart the service", id, m.APIKeyEnv)
}

// byom builds the session registry for models: one provider per Name,
// with its saved key or the one of its key variable, and one model each.
func byom(models []agentapi.CustomModel) ([]copilot.NamedProviderConfig, []copilot.ProviderModelConfig) {
	var providers []copilot.NamedProviderConfig
	var out []copilot.ProviderModelConfig
	for _, m := range models {
		if !slices.ContainsFunc(providers, func(pc copilot.NamedProviderConfig) bool { return pc.Name == m.Name }) {
			providers = append(providers, copilot.NamedProviderConfig{Name: m.Name, Type: "openai", WireAPI: m.WireAPI, BaseURL: m.BaseURL, APIKey: cmp.Or(m.APIKey, store.CustomModelKey(m.APIKeyEnv)), AllowRequestRewrites: m.AllowRequestRewrites})
		}
		out = append(out, copilot.ProviderModelConfig{ID: m.ModelID, Provider: m.Name, Name: cmp.Or(m.DisplayName, m.SelectionID()), Capabilities: customCapabilities(m)})
	}
	return providers, out
}

func customCapabilities(m agentapi.CustomModel) *rpc.ModelCapabilitiesOverride {
	supports := &rpc.ModelCapabilitiesOverrideSupports{Vision: copilot.Bool(m.Vision)}
	if len(m.Efforts) > 0 {
		supports.ReasoningEffort = copilot.Bool(true)
	}
	return &rpc.ModelCapabilitiesOverride{Supports: supports}
}

// Custom models opt in to image input and reasoning levels independently.
func customCatalog(models []agentapi.CustomModel) []agentapi.Model {
	out := make([]agentapi.Model, 0, len(models))
	for _, m := range models {
		out = append(out, agentapi.Model{ID: m.SelectionID(), Name: cmp.Or(m.DisplayName, m.SelectionID()), Efforts: append([]string{}, m.Efforts...), ContextSizes: []agentapi.ContextSize{}, Media: &agentapi.Media{Images: m.Vision}})
	}
	return out
}

// registered records the custom models a session was given and their applied vision settings.
type registered struct {
	providers, models map[string]bool
}

func newRegistered(models []agentapi.CustomModel) registered {
	r := registered{providers: map[string]bool{}, models: map[string]bool{}}
	for _, m := range models {
		r.providers[m.Name], r.models[m.SelectionID()] = true, m.Vision
	}
	return r
}

// registerCustom adds custom model id to the open session when it was
// configured after the session opened, with its provider unless the session
// already has one of that name.
func (c *conversation) registerCustom(ctx context.Context, id string) error {
	m, ok := c.p.customModel(id)
	c.mu.Lock()
	_, registered := c.byom.models[id]
	done := !ok || registered
	hasProvider := c.byom.providers[m.Name]
	c.mu.Unlock()
	if done {
		return nil
	}
	providers, models := byom([]agentapi.CustomModel{m})
	if hasProvider {
		providers = nil
	}
	if err := c.sess.AddProviders(ctx, providers, models); err != nil {
		c.p.poke()
		return fmt.Errorf("register custom model %s: %s", id, errText(err))
	}
	c.mu.Lock()
	c.byom.providers[m.Name], c.byom.models[id] = true, m.Vision
	c.mu.Unlock()
	return nil
}

// refreshCustomVision applies edits before the next idle prompt. The runtime
// rejects duplicate registry entries, so update the selected model's override.
func (c *conversation) refreshCustomVision(ctx context.Context) error {
	c.mu.Lock()
	id, running := c.selected, c.turnRunning
	vision := c.byom.models[id]
	selection := c.selection
	c.mu.Unlock()
	m, ok := c.p.customModel(id)
	if !ok || m.Vision == vision {
		return nil
	}
	if running {
		return fmt.Errorf("vision settings changed; wait for the current turn to finish before sending images")
	}
	effort := ""
	if selection != nil && selection.model == id && slices.Contains(m.Efforts, selection.effort) {
		effort = selection.effort
	}
	return c.SetModel(ctx, id, effort, "default")
}

// addProviders converts the SDK's session config types to the
// session.provider.add request.
func addProviders(providers []copilot.NamedProviderConfig, models []copilot.ProviderModelConfig) *rpc.ProviderAddRequest {
	req := &rpc.ProviderAddRequest{}
	for _, pc := range providers {
		typ := rpc.ProviderConfigType(pc.Type)
		np := rpc.NamedProviderConfig{Name: pc.Name, Type: &typ, BaseURL: pc.BaseURL, AllowRequestRewrites: pc.AllowRequestRewrites}
		if pc.WireAPI != "" {
			wire := rpc.ProviderConfigWireAPI(pc.WireAPI)
			np.WireAPI = &wire
		}
		if pc.APIKey != "" {
			key := pc.APIKey
			np.APIKey = &key
		}
		req.Providers = append(req.Providers, np)
	}
	for _, m := range models {
		name := m.Name
		req.Models = append(req.Models, rpc.ProviderModelConfig{ID: m.ID, Provider: m.Provider, Name: &name, Capabilities: m.Capabilities})
	}
	return req
}

// customSelection maps a BYOK model call's provider-local model back to its
// selection ID, so the turn is not shown as routed to another model. Two
// providers can serve one model ID: the conversation's selected model wins
// when it matches, else the first custom model with that ID.
func (p *webProvider) customSelection(model, selected string) string {
	if m, ok := p.customModel(selected); ok && m.ModelID == model {
		return selected
	}
	for _, m := range p.customModels() {
		if m.ModelID == model {
			return m.SelectionID()
		}
	}
	return model
}
