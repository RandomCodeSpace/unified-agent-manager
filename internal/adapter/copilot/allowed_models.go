package copilot

import (
	"context"
	"fmt"
	"maps"
	"slices"

	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

func (a sdkSessionAdapter) SetAllowedModels(ctx context.Context, ids []string) error {
	_, err := a.s.RPC.Model.SetAllowedModels(ctx, &rpc.ModelSetAllowedModelsRequest{AllowedModels: ids})
	return err
}

// SetHiddenModels replaces the models the owner hid. A session hears of it
// with its next message.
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

// limitModels tells the CLI which models may run in the session when the
// owner hid one (experimental session.model.setAllowedModels). The CLI then
// offers the agent no other model for a subagent, and a subagent whose agent
// has another one runs on the Thread's model. next is a model the session is
// about to change to.
//
// The conversation says once that a list was not applied. The error is for a
// caller that needs a model the last list may not have: it is nil when the
// session cannot have one, so a CLI without the function limits nothing.
func (c *conversation) limitModels(ctx context.Context, next string) error {
	ctx, cancel := context.WithTimeout(ctx, webCheckTimeout)
	defer cancel()
	told, limited, err := c.applyLimit(ctx, next)
	if err == nil {
		return nil
	}
	log.Warn("copilot model list not applied", "conversation", c.id, "error", err)
	if !told {
		// Not waited for: a CLI that does not answer holds this up too.
		c.goOwned("copilot model list notice", nil, func(context.Context) {
			c.logNotice("Copilot did not update the list of the models that may run here. The last list can still apply: " + errText(err))
		})
	}
	if !limited {
		return nil
	}
	return fmt.Errorf("copilot did not update the list of the models that may run: %s", errText(err))
}

// applyLimit reads what the session uses and sets the list for it, one at a
// time, so that no older reading wins. told is whether the last one failed
// too, limited whether the session can have a list.
func (c *conversation) applyLimit(ctx context.Context, next string) (told, limited bool, err error) {
	c.limiting.Lock()
	defer c.limiting.Unlock()
	ids, err := c.allowedModels(ctx, next)
	c.mu.Lock()
	told = c.limitFailed
	// After a failure the CLI can have either list, so the next one is sent.
	same := !told && slices.Equal(ids, c.allowed)
	c.mu.Unlock()
	if err == nil && !same {
		err = c.sess.SetAllowedModels(ctx, ids)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.limitFailed = err != nil
	switch {
	case err == nil:
		c.allowed, c.limited = ids, ids != nil
	case ids != nil && !isRPCError(err):
		c.limited = true // it can have arrived; an error the CLI answers with means that it did not apply
	}
	return told, c.limited, err
}

// allowedModels are the models that may run in the session, sorted; nil for
// all of them. The CLI replaces a model that is not on the list with the
// first one on it, so the list also has the models the Thread itself uses:
// its own, next and the reviewer of Assisted. Fusion's choices would be
// replaced too, so a Thread on Fusion has no list, and no other list has
// Fusion. Probed on CLI 1.0.129.
func (c *conversation) allowedModels(ctx context.Context, next string) ([]string, error) {
	hidden := c.p.hiddenModels()
	if len(hidden) == 0 || next == fusionModel {
		return nil, nil
	}
	current, err := c.sess.CurrentModel(ctx)
	if err != nil {
		return nil, fmt.Errorf("read the current model: %w", err)
	}
	// Empty before the first message of a Thread that chose none: the CLI
	// then takes one of the list.
	own := ""
	if current != nil {
		own = deref(current.ModelID)
	}
	if own == fusionModel {
		return nil, nil
	}
	models, err := c.p.Models(ctx) // the CLI keeps them, so this is a local call
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	registered, reviewer := maps.Clone(c.byom.models), c.reviewer
	c.mu.Unlock()
	var ids []string
	limit := false
	for _, m := range models {
		// The CLI refuses a list with a custom model the session does not have.
		_, has := registered[m.ID]
		_, custom := c.p.customModel(m.ID)
		switch {
		case custom && !has, m.ID == fusionModel:
		case slices.Contains(hidden, m.ID):
			limit = true
		default:
			ids = append(ids, m.ID)
		}
	}
	if !limit {
		return nil, nil
	}
	for _, id := range []string{own, next, reviewer} {
		if id != "" {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return slices.Compact(ids), nil // nil when nothing is left: the CLI refuses an empty list
}

// mayReview puts the model that can review requests from now on, "" for
// none, on the session's list.
func (c *conversation) mayReview(ctx context.Context, model string) error {
	c.mu.Lock()
	c.reviewer = model
	c.mu.Unlock()
	return c.limitModels(ctx, "")
}
