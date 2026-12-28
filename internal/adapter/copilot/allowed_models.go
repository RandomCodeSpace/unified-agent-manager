package copilot

import (
	"context"
	"fmt"
	"slices"

	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

func (a sdkSessionAdapter) SetAllowedModels(ctx context.Context, ids []string) error {
	_, err := a.s.RPC.Model.SetAllowedModels(ctx, &rpc.ModelSetAllowedModelsRequest{AllowedModels: ids})
	return err
}

// SetHiddenModels replaces the models the owner hid. A session hears of it
// before its next message.
func (p *webProvider) SetHiddenModels(ids []string) {
	p.customMu.Lock()
	defer p.customMu.Unlock()
	p.hidden = slices.Clone(ids)
}

func (p *webProvider) hiddenModels() []string {
	p.customMu.Lock()
	defer p.customMu.Unlock()
	return p.hidden // replaced, never changed
}

// accountModels are the IDs Models last listed for the account, without the
// custom models.
func (p *webProvider) accountModels(ctx context.Context) ([]string, error) {
	if p.account.Load() == nil {
		if _, err := p.Models(ctx); err != nil {
			return nil, err
		}
	}
	return *p.account.Load(), nil
}

// limitModels tells the CLI which models may run in the session when the
// owner hid one (experimental session.model.setAllowedModels). The CLI then
// offers the agent no other model for a subagent, and a subagent whose agent
// has another one runs on the Thread's model. next is a model the session is
// about to use. A failure leaves the last list, and the conversation says so.
func (c *conversation) limitModels(ctx context.Context, next string) {
	ids, err := c.allowedModels(ctx, next)
	c.mu.Lock()
	same := slices.Equal(ids, c.allowed)
	c.mu.Unlock()
	if err == nil && !same {
		err = c.sess.SetAllowedModels(ctx, ids)
	}
	c.mu.Lock()
	first := err != nil && !c.limitFailed
	if c.limitFailed = err != nil; err == nil {
		c.allowed = ids
	}
	c.mu.Unlock()
	if err != nil {
		log.Warn("copilot model list not applied", "conversation", c.id, "error", err)
	}
	if first {
		c.logNotice("Copilot did not take the list of the visible models, so a subagent can use a hidden model: " + errText(err))
	}
}

// allowedModels are the models that may run in the session, sorted; nil for
// all of them. The CLI replaces a model that is not on the list with the
// first one on it, so the list also has the models the Thread itself uses:
// its own, next and the reviewer of Assisted. Fusion's choices would be
// replaced too, so a Thread on Fusion has no list, and no other list has
// Fusion. Probed on CLI 1.0.129.
func (c *conversation) allowedModels(ctx context.Context, next string) ([]string, error) {
	hidden := c.p.hiddenModels()
	if len(hidden) == 0 {
		return nil, nil
	}
	current, err := c.sess.CurrentModel(ctx)
	if err != nil {
		return nil, fmt.Errorf("read the current model: %w", err)
	}
	if current == nil || deref(current.ModelID) == "" || *current.ModelID == fusionModel || next == fusionModel {
		return nil, nil
	}
	account, err := c.p.accountModels(ctx)
	if err != nil {
		return nil, err
	}
	ids := slices.Clone(account)
	c.mu.Lock()
	// The CLI refuses a list with a custom model the session does not have.
	for _, m := range c.p.customModels() {
		if _, ok := c.byom.models[m.SelectionID()]; ok {
			ids = append(ids, m.SelectionID())
		}
	}
	used := []string{*current.ModelID, next, c.assistedModel}
	c.mu.Unlock()
	isHidden := func(id string) bool { return slices.Contains(hidden, id) }
	if !slices.ContainsFunc(ids, isHidden) {
		return nil, nil
	}
	ids = slices.DeleteFunc(ids, func(id string) bool { return id == fusionModel || isHidden(id) })
	for _, id := range used {
		if id != "" {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return slices.Compact(ids), nil
}
