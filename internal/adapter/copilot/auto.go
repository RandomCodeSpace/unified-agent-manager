package copilot

import (
	"crypto/rand"
	"fmt"
	"math"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// SetAutoModeRecovery turns the offer to recover a rate-limited request on or
// off (agentapi.ProviderSettings.AutoModeRecovery).
func (p *webProvider) SetAutoModeRecovery(on bool) { p.autoRecovery.Store(on) }

// autoModeRecoveryFlag is the CLI experiment that offers active-request
// recovery. CLI 1.0.125 and 1.0.127 report the capability only with it, and
// the SDK fails an open that enrolls without the capability ("the runtime
// does not support AutoModeRecovery", probed 2026-12-15).
const autoModeRecoveryFlag = "AUTO_MODE_RECOVERY"

// autoModeRecovery is what an open or a resume sends: the experiment flag
// and the enrollment, which the SDK needs again on every resume. Both are
// left out while the switch is off. confirmAuto answers the offer and never
// sends or rewinds the request, as enrollment requires.
func (p *webProvider) autoModeRecovery() (copilot.SessionExperimentOptions, bool) {
	if !p.autoRecovery.Load() {
		return copilot.SessionExperimentOptions{}, false
	}
	return copilot.SessionExperimentOptions{Flags: map[string]bool{autoModeRecoveryFlag: true}}, true
}

// confirmAuto is deliberately a question, never a permission. The SDK owns
// the model switch; this callback consents to this request only.
func (c *conversation) confirmAuto(req copilot.AutoModeSwitchRequest, inv copilot.AutoModeSwitchInvocation) (copilot.AutoModeSwitchResponse, error) {
	text := "Switch to Fusion for this request? Copilot will choose the models; usage and cost may differ."
	if req.RetryAfterSeconds != nil {
		n := *req.RetryAfterSeconds
		if n >= 0 && !math.IsNaN(n) && !math.IsInf(n, 0) {
			text += fmt.Sprintf(" The provider reports a rate-limit reset in %g seconds.", n)
		}
	}
	in := &interaction{
		Interaction: agentapi.Interaction{
			ID: "auto-" + rand.Text(), Kind: agentapi.InteractionQuestion,
			Title: "Fusion fallback", State: agentapi.InteractionPending, Time: time.Now(),
			Questions: []agentapi.Question{{Text: text, Choices: []string{"No", "Yes"}}},
		},
		reply: make(chan userReply, 1), auto: true,
	}
	c.mu.Lock()
	if c.closed || c.sess == nil || inv.SessionID != c.id || c.silentRunsLocked() {
		c.mu.Unlock()
		return rpc.AutoModeSwitchResponseNo, nil
	}
	c.pending[in.ID] = in
	c.rateReset = resetAt(req.RetryAfterSeconds)
	c.emitInteractionLocked(in)
	c.mu.Unlock()
	if c.hooks.Unattended != nil && c.hooks.Unattended() {
		wait := 10 * time.Minute
		if n := req.RetryAfterSeconds; n != nil && *n >= 0 && *n < wait.Seconds() {
			wait = max(2*time.Minute, time.Duration(*n*float64(time.Second)))
		}
		timer := time.AfterFunc(wait, func() {
			c.mu.Lock()
			defer c.mu.Unlock()
			if c.pending[in.ID] == in {
				delete(c.pending, in.ID)
				in.State, in.Resolution = agentapi.InteractionExpired, "Declined after the unattended wait"
				c.emitInteractionLocked(in)
				in.reply <- userReply{err: errDeclined}
			}
		})
		defer timer.Stop()
	}
	r := <-in.reply
	c.mu.Lock()
	current := !c.closed && in.State == agentapi.InteractionAnswered
	c.mu.Unlock()
	// With a list the CLI would replace Fusion's choices: no list, or no Fusion.
	if current && r.err == nil && !r.resp.WasFreeform && r.resp.Answer == "Yes" && c.limitModels(c.ctx, fusionModel) == nil {
		return rpc.AutoModeSwitchResponseYes, nil
	}
	return rpc.AutoModeSwitchResponseNo, nil
}

// The SDK callback has no native RequestID, so requested/completed native
// notifications cannot safely identify or settle one of these questions.
// Only its private reply, or the normal interaction lifecycle, releases it.
func (c *conversation) expireAutoLocked() {
	for id, in := range c.pending {
		if !in.auto {
			continue
		}
		delete(c.pending, id)
		in.State = agentapi.InteractionExpired
		c.emitInteractionLocked(in)
		in.reply <- userReply{err: errNoUser}
	}
}

func selectionID(raw string, limit int) bool {
	return raw != "" && len(raw) <= limit && utf8.ValidString(raw) && strings.IndexFunc(raw, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) < 0
}

func (c *conversation) autoModelSelectionLocked(d *rpc.SessionModelChangeData) {
	if d.Cause == nil || *d.Cause != "rate_limit_auto_switch" || !selectionID(d.NewModel, 120) {
		return
	}
	// A native receipt from before a later manual selection is stale.
	if d.PreviousModel != nil && *d.PreviousModel != "" && c.selected != "" && *d.PreviousModel != c.selected {
		return
	}
	selection := &agentapi.ModelSelection{Model: strings.Clone(d.NewModel)}
	if d.ReasoningEffort != nil && (*d.ReasoningEffort == "" || selectionID(*d.ReasoningEffort, 64)) {
		v := strings.Clone(*d.ReasoningEffort)
		selection.Effort = &v
	}
	if d.ContextTier != nil && (*d.ContextTier == rpc.ContextTierDefault || *d.ContextTier == rpc.ContextTierLongContext) {
		v := strings.Clone(string(*d.ContextTier))
		selection.ContextSize = &v
	}
	c.selected = selection.Model
	c.emitLocked(agentapi.Event{Kind: agentapi.EventModelSelection, ModelSelection: selection})
}
