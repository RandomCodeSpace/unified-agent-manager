package copilot

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
)

// Models lists the models the signed-in account can select: entries with no
// policy or an enabled one. Others are listed by the CLI but not selectable.
// Signed out, the CLI lists none, and only the custom models are offered.
func (p *webProvider) Models(ctx context.Context) ([]agentapi.Model, error) {
	client, err := p.ensureStarted(ctx)
	if err != nil {
		return nil, err
	}
	list, err := client.ListModels(ctx)
	if err != nil && p.signedOut(ctx) {
		p.decisions.Store(&decisionStatus{why: "Copilot is signed out"})
		return customCatalog(p.customModels()), nil
	}
	if err != nil {
		p.poke()
		return nil, fmt.Errorf("list copilot models: %s", errText(err))
	}
	if list == nil {
		list = &rpc.ModelList{}
	}
	p.decisions.Store(defaultDecisionModel(list.DecisionModels))
	out := []agentapi.Model{}
	for _, m := range list.Models {
		if m.ID == "" || (m.Policy != nil && m.Policy.State != rpc.ModelPolicyStateEnabled) {
			continue
		}
		mo := agentapi.Model{ID: m.ID, Name: m.Name, Efforts: append([]string{}, m.SupportedReasoningEfforts...), ContextSizes: []agentapi.ContextSize{}, Media: media(m.Capabilities), CostTier: costTier(m.ModelPickerPriceCategory)}
		if e := orEmpty(m.DefaultReasoningEffort); slices.Contains(mo.Efforts, e) {
			mo.DefaultEffort = e
		}
		mo.Issues, mo.CustomModel = modelIssues(m.Issues), modelCustom(m.CustomModel)
		if m.Billing != nil {
			if d := m.Billing.DiscountPercent; d != nil && *d > 0 && *d <= 100 {
				mo.DiscountPercent = int(*d)
			}
			mo.Prices = prices(m.Billing.TokenPrices)
		}
		if m.ID == fusionModel {
			// Copilot's Auto model is Copilot Fusion; its efforts are Fusion's
			// levels, never the reasoning efforts the entry may list.
			mo.Name = "Fusion"
			fusionLevels(&mo, list.Auto)
		}
		if m.ID != fusionModel && m.Billing != nil && m.Billing.TokenPrices != nil {
			prices := m.Billing.TokenPrices
			if prices.MaxPromptTokens != nil && *prices.MaxPromptTokens > 0 {
				mo.ContextSizes = append(mo.ContextSizes, agentapi.ContextSize{ID: "default", Tokens: *prices.MaxPromptTokens})
			}
			if prices.LongContext != nil && prices.LongContext.MaxPromptTokens != nil && *prices.LongContext.MaxPromptTokens > 0 && len(mo.ContextSizes) > 0 {
				mo.ContextSizes = append(mo.ContextSizes, agentapi.ContextSize{ID: "long_context", Tokens: *prices.LongContext.MaxPromptTokens})
			}
		}
		out = append(out, mo)
	}
	return append(out, customCatalog(p.customModels())...), nil
}

// decisionStatus is the account's decision model, by name, or why it has
// none, and every decision model it offers.
type decisionStatus struct {
	model, why string
	models     *[]agentapi.DecisionModelChoice
}

// defaultDecisionModel is the decision model decisions.ask uses without a
// model: the one marked default, else the first listed.
func defaultDecisionModel(models []rpc.DecisionModelInfo) *decisionStatus {
	i := slices.IndexFunc(models, func(m rpc.DecisionModelInfo) bool { return m.IsDefault && m.ID != "" })
	if i < 0 {
		i = slices.IndexFunc(models, func(m rpc.DecisionModelInfo) bool { return m.ID != "" })
	}
	if i < 0 {
		return &decisionStatus{why: "this account offers no decision model"}
	}
	var choices []agentapi.DecisionModelChoice
	for j, m := range models {
		if m.ID != "" {
			choices = append(choices, agentapi.DecisionModelChoice{ID: m.ID, Name: decisionModelName(m), Default: j == i})
		}
	}
	return &decisionStatus{model: decisionModelName(models[i]), models: &choices}
}

func decisionModelName(m rpc.DecisionModelInfo) string {
	return clip(cmp.Or(strings.TrimSpace(displaytext.Sanitize(m.Name)), m.ID), maxAssistedReason)
}

// fusionModel is the catalog ID of Copilot Fusion; the CLI also accepts
// "fusion" but lists and stores "auto".
const fusionModel = "auto"

// fusionEffort prefixes a Fusion level where uam keeps a reasoning effort:
// "fusion-high" is Fusion's High level. Without it Fusion's "high" would be
// the reasoning effort "high" of another model, and a model switch that keeps
// the effort would start the costlier level unasked.
const fusionEffort = "fusion-"

// fusionLevel is the Fusion level effort selects for model: "" for none (the
// provider's default level), and an error for a plain reasoning effort, which
// Fusion rejects. ok is false for any other model.
func fusionLevel(model, effort string) (level string, ok bool, err error) {
	if model != fusionModel {
		return "", false, nil
	}
	level, prefixed := strings.CutPrefix(effort, fusionEffort)
	if effort != "" && (!prefixed || level == "") {
		return "", true, fmt.Errorf("copilot: Fusion has no reasoning effort %q; its levels start with %q", effort, fusionEffort)
	}
	return level, true, nil
}

// fusionLevels lists the Fusion levels (standard, high, max) as efforts, in
// the catalog's order: the ones the account can select, then the ones the
// plan or a policy turns off, with the catalog's reason. A level the catalog
// hides from pickers is left out.
func fusionLevels(m *agentapi.Model, auto *rpc.AutoTierMetadata) {
	m.Efforts, m.DefaultEffort = []string{}, ""
	if auto == nil {
		return
	}
	for _, tier := range auto.Tiers {
		if tier.FusionTier == nil || *tier.FusionTier == "" || tier.Status.PickerVisible != nil && !*tier.Status.PickerVisible {
			continue
		}
		effort := fusionEffort + *tier.FusionTier
		if !tier.Status.Enabled {
			reason := clip(displaytext.Sanitize(cmp.Or(orEmpty(tier.Status.Message), "Not available on this account.")), maxErrorText)
			m.UnavailableEfforts = append(m.UnavailableEfforts, agentapi.UnavailableEffort{Effort: effort, Reason: reason})
			continue
		}
		m.Efforts = append(m.Efforts, effort)
		if tier.ID == auto.DefaultTier {
			m.DefaultEffort = effort
		}
		// The catalog may announce a promotion early or outlive its expiry.
		// Keep the window so the picker can evaluate it when displayed.
		if tier.Billing == nil || tier.Billing.Promo == nil {
			continue
		}
		promo := tier.Billing.Promo
		if d := promo.DiscountPercent; d != nil && *d > 0 && *d <= 100 {
			m.FusionPromos = append(m.FusionPromos, agentapi.FusionPromo{
				Effort: effort, Default: tier.ID == auto.DefaultTier, DiscountPercent: *d,
				StartsAt: orEmpty(promo.StartsAt), EndsAt: orEmpty(promo.EndsAt),
			})
		}
	}
}

// prices copies the catalog's token prices.
func prices(tp *rpc.ModelBillingTokenPrices) *agentapi.Prices {
	if tp == nil {
		return nil
	}
	p := &agentapi.Prices{TierPrices: tierPrices(tp.InputPrice, tp.OutputPrice, tp.CacheReadPrice, tp.CacheWritePrice, tp.MaxPromptTokens)}
	if tp.BatchSize != nil {
		p.BatchSize = *tp.BatchSize
	}
	if lc := tp.LongContext; lc != nil {
		long := tierPrices(lc.InputPrice, lc.OutputPrice, lc.CacheReadPrice, lc.CacheWritePrice, lc.MaxPromptTokens)
		p.LongContext = &long
	}
	return p
}

func tierPrices(input, output, cacheRead, cacheWrite *float64, maxPrompt *int64) agentapi.TierPrices {
	value := func(v *float64) *float64 {
		if v == nil {
			return nil
		}
		c := *v
		return &c
	}
	t := agentapi.TierPrices{Input: value(input), Output: value(output), CacheRead: value(cacheRead), CacheWrite: value(cacheWrite)}
	if maxPrompt != nil {
		t.MaxPromptTokens = *maxPrompt
	}
	return t
}

// costTier maps the catalog's relative cost tier; an unknown one is dropped.
func costTier(c *rpc.ModelPickerPriceCategory) string {
	if c == nil {
		return ""
	}
	switch *c {
	case rpc.ModelPickerPriceCategoryLow:
		return agentapi.CostLow
	case rpc.ModelPickerPriceCategoryMedium:
		return agentapi.CostMedium
	case rpc.ModelPickerPriceCategoryHigh:
		return agentapi.CostHigh
	case rpc.ModelPickerPriceCategoryVeryHigh:
		return agentapi.CostVeryHigh
	}
	return ""
}

// media is a model's upload gate from the catalog: images need
// supports.vision, PDFs application/pdf among the vision media types. A
// model that reports neither (auto) gets no gate.
func media(c rpc.ModelCapabilities) *agentapi.Media {
	var vision *bool
	if c.Supports != nil {
		vision = c.Supports.Vision
	}
	var limits *rpc.ModelCapabilitiesLimitsVision
	if c.Limits != nil {
		limits = c.Limits.Vision
	}
	if vision == nil && limits == nil {
		return nil
	}
	md := &agentapi.Media{Images: vision != nil && *vision}
	if limits != nil {
		md.Types = slices.Clone(limits.SupportedMediaTypes)
		md.PDF = slices.Contains(limits.SupportedMediaTypes, "application/pdf")
	}
	return md
}

// SetModel changes all three settings between turns and checks the runtime's
// result before the manager records success.
func (c *conversation) SetModel(ctx context.Context, model, effort, contextSize string) error {
	if err := c.awaitIdle(ctx); err != nil {
		return err
	}
	if c.isClosed() {
		return agentapi.ErrClosed
	}
	// With a custom agent selected, a tool proof can select it again and
	// restore the selection; it must restore this one.
	if c.tools != nil && c.agentSelected() {
		c.tools.proof.Lock()
		defer c.tools.proof.Unlock()
	}
	return c.applyModel(ctx, model, effort, contextSize)
}

// applyModel switches to the complete selection and records it as the one
// agent changes keep.
func (c *conversation) applyModel(ctx context.Context, model, effort, contextSize string) error {
	if err := c.p.customKeyErr(model); err != nil {
		return err
	}
	if err := c.registerCustom(ctx, model); err != nil {
		return err
	}
	if err := c.limitModels(ctx, model); err != nil {
		return err
	}
	// The model the change leaves, or did not get, is an exception no more.
	defer func() {
		if !c.isClosed() {
			_ = c.limitModels(ctx, "")
		}
	}()
	tier := rpc.ContextTier(contextSize)
	req := &rpc.ModelSwitchToRequest{ModelID: model, ContextTier: &tier, RunCompactionPreflight: copilot.Bool(true)}
	custom, isCustom := c.p.customModel(model)
	if isCustom {
		req.ModelCapabilities = customCapabilities(custom)
	}
	level, fusion, err := fusionLevel(model, effort)
	if err != nil {
		return err
	}
	switch {
	case level != "":
		// Fusion takes a level, and rejects a reasoning effort.
		tier := rpc.FusionTier(level)
		req.FusionTier = &tier
	case fusion:
		// A switch that names no level keeps the session's last one, so
		// Default asks for the provider's default level explicitly.
		var providerDefault *rpc.AutoTier
		req.AutoTier = &providerDefault
	case effort != "":
		req.ReasoningEffort = &effort
	}
	res, err := c.sess.SwitchModel(ctx, req)
	if err != nil {
		c.p.poke()
		// Only a JSON-RPC rejection proves that nothing changed.
		if !isRPCError(err) {
			return c.selectionUncertain(ctx, fmt.Errorf("model switch outcome is unknown: %s", errText(err)))
		}
		return fmt.Errorf("copilot model switch: %s", errText(err))
	}
	if res == nil {
		return c.selectionUncertain(ctx, errors.New("model switch returned no result"))
	}
	status := ""
	if res.Status != nil {
		status = *res.Status
	}
	if status == "confirmation_required" {
		// The SDK holds a switch that needs compaction and changes nothing.
		// A reopen applies a selection saved while the conversation was
		// closed, so the advice names the previous model, which can compact.
		return errors.New("the conversation does not fit the new model's context without compacting; with the previous model selected, run /compact, then choose this model again, or start a new thread")
	}
	if status == "cancelled" {
		return fmt.Errorf("copilot model switch %s; the selection was not applied", status)
	}
	if (res.Deferred != nil && *res.Deferred) || status != "applied" || res.PersistenceError != nil {
		return c.selectionUncertain(ctx, fmt.Errorf("model switch did not confirm a durable immediate selection (status %q)", status))
	}
	if res.ModelID != nil && *res.ModelID != model {
		return c.selectionUncertain(ctx, errors.New("model switch returned a different model"))
	}
	if state := res.ModelState; state != nil {
		// A Fusion level is reported as the routing preference it stands for,
		// staged for the next turn, never as a reasoning effort.
		staged := state.PendingAutoTier != nil || state.AutoTier != nil || state.ActivatingAutoTier != nil
		wrongEffort := effort != "" && (fusion && !staged || !fusion && (state.ReasoningEffort == nil || *state.ReasoningEffort != effort))
		if (state.ModelID != nil && *state.ModelID != model) || (state.ContextTier != nil && *state.ContextTier != tier) || wrongEffort {
			return c.selectionUncertain(ctx, errors.New("model switch returned different settings"))
		}
		if contextSize == "long_context" && state.ContextTier == nil {
			return c.selectionUncertain(ctx, errors.New("model switch did not confirm the context size"))
		}
	} else if contextSize == "long_context" || effort != "" {
		return c.selectionUncertain(ctx, errors.New("model switch did not report the selected settings"))
	}
	if effort == "" {
		// switchTo rejects an empty effort, while omitting it preserves the
		// current effort on a same-model switch. This RPC explicitly resets it.
		if err := c.sess.SetEffort(ctx, ""); err != nil {
			return c.selectionUncertain(ctx, fmt.Errorf("model changed but resetting effort failed: %s", errText(err)))
		}
	}
	// The old report describes the old selection; wait for a fresh one.
	c.mu.Lock()
	c.usage = agentapi.Context{}
	c.dropCacheLocked()
	c.selected = model
	c.selection = &modelSelection{model: model, effort: effort, contextSize: contextSize}
	if isCustom {
		c.byom.models[model] = custom.Vision
	}
	c.mu.Unlock()
	return nil
}

// An uncertain or partial switch must not let the next prompt run with the
// old displayed settings. Reopening reapplies the Task's durable selection.
func (c *conversation) selectionUncertain(ctx context.Context, err error) error {
	reason := clip(displaytext.Sanitize(err.Error()), maxErrorText)
	c.mu.Lock()
	if !c.closed {
		// A restore after an agent change that failed leaves the agent's
		// model: its notices show.
		for _, it := range c.tr.modelNotices() {
			c.emitLocked(agentapi.Event{Kind: agentapi.EventItem, Item: &it})
		}
		c.emitLocked(agentapi.Event{Kind: agentapi.EventExit, Error: reason})
	}
	c.mu.Unlock()
	_ = c.Close(ctx)
	return fmt.Errorf("copilot model settings: %s", reason)
}

// maxModelIssues bounds the warnings kept for one model.
const maxModelIssues = 8

// modelIssues are the provider's warnings for a model, as display text.
func modelIssues(in []rpc.ModelMessage) []agentapi.ModelIssue {
	var out []agentapi.ModelIssue
	for _, i := range in[:min(len(in), maxModelIssues)] {
		issue := agentapi.ModelIssue{Code: clip(displaytext.Sanitize(i.Code), 128), Message: clip(displaytext.Sanitize(i.Message), maxErrorText)}
		if issue.Code != "" || issue.Message != "" {
			out = append(out, issue)
		}
	}
	return out
}

// modelCustom is the ownership of an organization's or enterprise's custom
// model. The name of its configured API key is left out.
func modelCustom(c *rpc.ModelCustomModel) *agentapi.ModelCustomModel {
	if c == nil {
		return nil
	}
	label := func(s *string) string { return clip(displaytext.Sanitize(deref(s)), 256) }
	return &agentapi.ModelCustomModel{Provider: label(c.Provider), OwnerType: label(c.OwnerType), OwnerName: label(c.OwnerName)}
}
