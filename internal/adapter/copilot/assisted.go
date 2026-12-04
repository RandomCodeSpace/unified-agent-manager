package copilot

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"
)

// maxAssistedReason bounds the reviewer's reason a permission request shows.
const maxAssistedReason = 1000

// assistedRules are uam's restrictions, appended to the Assisted reviewer's
// system prompt.
const assistedRules = "Require approval for: reading files outside the working directory that hold credentials (~/.ssh, ~/.config/uam, ~/.copilot, .env, *.pem, *token*); git push to main or master and any force push; deleting files outside the working directory; sending repository contents to a network host not named in the user's request."

type permissionModeSession interface {
	SetPermissionMode(ctx context.Context, req *rpc.PermissionsSetModeRequest) (*rpc.PermissionsSetModeResult, error)
	GetPermissionMode(ctx context.Context) (*rpc.PermissionsGetModeResult, error)
	ConfigurePermissions(ctx context.Context, req *rpc.PermissionsConfigureParams) (*rpc.PermissionsConfigureResult, error)
}

type permissionCapabilitiesSession interface {
	PermissionCapabilities(ctx context.Context) (*rpc.PermissionsCapabilities, error)
}

func (a sdkSessionAdapter) PermissionCapabilities(ctx context.Context) (*rpc.PermissionsCapabilities, error) {
	return a.s.RPC.Permissions.GetCapabilities(ctx)
}

// readAssistedPolicy reads session.permissions.getCapabilities once per CLI,
// at its first open, and withdraws Assisted when the session's feature or
// managed policy does not enable it, before any Task asks for the mode. The
// answer is per session, but the policy is the CLI's, so one read stands for
// the CLI. A setMode refusal still decides: a CLI without the method, or a
// failed read, leaves the offer to it.
func (c *conversation) readAssistedPolicy(ctx context.Context) {
	reader, ok := c.sess.(permissionCapabilitiesSession)
	c.p.mu.Lock()
	read := ok && c.p.client == c.client && !c.p.assistedProbed
	c.p.mu.Unlock()
	if !read {
		return
	}
	res, err := reader.PermissionCapabilities(ctx)
	if rpcErr, isRPC := errors.AsType[*copilot.RPCError](err); err != nil && (!isRPC || rpcErr.Code != -32601) {
		log.Warn("read copilot permission capabilities failed", "error", errText(err))
		return
	}
	c.p.mu.Lock()
	if c.p.client == c.client {
		c.p.assistedProbed = true
	}
	c.p.mu.Unlock()
	if err == nil && res != nil && !res.AssistedApproval {
		_ = c.refuseAssisted("the Copilot CLI's policy does not enable assisted approval" + autoApprovalHint)
	}
}

func (a sdkSessionAdapter) ConfigurePermissions(ctx context.Context, req *rpc.PermissionsConfigureParams) (*rpc.PermissionsConfigureResult, error) {
	return a.s.RPC.Permissions.Configure(ctx, req)
}

func (a sdkSessionAdapter) SetPermissionMode(ctx context.Context, req *rpc.PermissionsSetModeRequest) (*rpc.PermissionsSetModeResult, error) {
	return a.s.RPC.Permissions.SetMode(ctx, req)
}

func (a sdkSessionAdapter) GetPermissionMode(ctx context.Context) (*rpc.PermissionsGetModeResult, error) {
	return a.s.RPC.Permissions.GetMode(ctx)
}

// SetAssistedPermissions sets session.permissions.setMode to assisted with
// approvalModel as the explicit reviewer, never the runtime's default, or
// to manual when approvalModel is "". The returned post-mutation mode must
// be the one asked for.
func (c *conversation) SetAssistedPermissions(ctx context.Context, approvalModel string) error {
	if c.isClosed() {
		return agentapi.ErrClosed
	}
	setter, ok := c.sess.(permissionModeSession)
	if !ok {
		return agentapi.ErrUnsupported
	}
	req := &rpc.PermissionsSetModeRequest{Mode: rpc.PermissionModeManual}
	if approvalModel != "" {
		req.Mode, req.AssistedApprovalModel = rpc.PermissionModeAssisted, copilot.String(approvalModel)
	}
	res, err := setter.SetPermissionMode(ctx, req)
	if err != nil {
		var rpcErr *copilot.RPCError
		if errors.As(err, &rpcErr) && rpcErr.Code == -32601 {
			if approvalModel != "" {
				return c.refuseAssisted("the Copilot CLI has no assisted permission mode" + autoApprovalHint)
			}
			return agentapi.ErrUnsupported
		}
		return fmt.Errorf("set permission mode: %s", errText(err))
	}
	if approvalModel != "" && res != nil && res.Mode != "" && res.Mode != req.Mode {
		return c.refuseAssisted(fmt.Sprintf("the Copilot CLI kept permission mode %q instead of assisted", res.Mode) + autoApprovalHint)
	}
	if res == nil || !res.Success || res.Mode != req.Mode {
		got := ""
		if res != nil {
			got = string(res.Mode)
		}
		return fmt.Errorf("the runtime did not apply permission mode %s (reports %q)", req.Mode, got)
	}
	c.mu.Lock()
	c.assistedModel = approvalModel
	c.mu.Unlock()
	if approvalModel == "" {
		return nil
	}
	// The CLI forgets the instructions on resume, so every assisted open sends them.
	cres, err := setter.ConfigurePermissions(ctx, &rpc.PermissionsConfigureParams{AssistedApprovalInstructions: copilot.String(assistedRules)})
	if err != nil {
		var rpcErr *copilot.RPCError
		if errors.As(err, &rpcErr) && rpcErr.Code == -32601 {
			// Assisted without uam's rules is not offered: the session goes
			// back to manual and Assisted is withdrawn while this CLI runs.
			refused := c.refuseAssisted("the Copilot CLI cannot give the Assisted reviewer uam's approval rules; update the Copilot CLI")
			if _, err := setter.SetPermissionMode(ctx, &rpc.PermissionsSetModeRequest{Mode: rpc.PermissionModeManual}); err != nil {
				return fmt.Errorf("return to manual permissions: %s", errText(err))
			}
			return refused
		}
		return fmt.Errorf("configure assisted approval instructions: %s", errText(err))
	}
	if cres == nil || !cres.Success {
		return errors.New("the runtime did not apply the assisted approval instructions")
	}
	// The mode applied: an earlier policy read that withdrew it was stale.
	c.p.mu.Lock()
	if c.p.client == c.client {
		c.p.assistedRefused.Store(nil)
	}
	c.p.mu.Unlock()
	return nil
}

// autoApprovalHint ends a mode refusal's reason. UAM starts the CLI with its
// AUTO_APPROVAL feature flag; a refusal means this CLI or its managed policy
// does not apply it.
const autoApprovalHint = "; Assisted needs the CLI's AUTO_APPROVAL feature flag, which this CLI or its policy did not apply"

// refuseAssisted withdraws assisted permissions, for reason, while the CLI
// that refused them runs, so Tasks are not offered a mode it does not apply.
func (c *conversation) refuseAssisted(reason string) error {
	c.p.mu.Lock()
	if c.p.client == c.client {
		c.p.assistedRefused.Store(&reason)
	}
	c.p.mu.Unlock()
	return fmt.Errorf("%w: %s", agentapi.ErrUnsupported, reason)
}

// AssistedPermissionsOn reads session.permissions.getMode back: true for
// assisted, false for manual. Any other mode is an error: UAM never sets it.
func (c *conversation) AssistedPermissionsOn(ctx context.Context) (bool, error) {
	if c.isClosed() {
		return false, agentapi.ErrClosed
	}
	getter, ok := c.sess.(permissionModeSession)
	if !ok {
		return false, agentapi.ErrUnsupported
	}
	res, err := getter.GetPermissionMode(ctx)
	if err != nil {
		var rpcErr *copilot.RPCError
		if errors.As(err, &rpcErr) && rpcErr.Code == -32601 {
			return false, agentapi.ErrUnsupported
		}
		return false, fmt.Errorf("get permission mode: %s", errText(err))
	}
	switch {
	case res == nil:
		return false, errors.New("the runtime reported no permission mode")
	case res.Mode == rpc.PermissionModeAssisted:
		return true, nil
	case res.Mode == rpc.PermissionModeManual:
		return false, nil
	}
	return false, fmt.Errorf("the runtime reports permission mode %q", res.Mode)
}

// reasonWords turns a runtime reason code such as "sandbox-bypass" or
// "model_error" into words.
var reasonWords = strings.NewReplacer("-", " ", "_", " ")

// assistedReview returns the runtime's assessment of a permission request it
// evaluated in assisted mode, else the zero review: one the reviewer did not
// reach has none. The assessment names no reviewer: a verdict carries the
// reviewer the prompt request reports, else model, the reviewer uam set for
// the session, so a runtime that used another reviewer still fails the
// web gate's model check.
func assistedReview(d *rpc.PermissionRequestedData, model string) agentapi.AssistedReview {
	if d.PermissionMode == nil || *d.PermissionMode != rpc.PermissionModeAssisted {
		return agentapi.AssistedReview{}
	}
	if reported := strings.TrimSpace(readPermissionFields(d.PromptRequest).AssistedApproval.Model); reported != "" {
		model = reported
	}
	var r agentapi.AssistedReview
	switch a := d.AssistedApprovalAssessment.(type) {
	case *rpc.AssistedApprovalAssessmentCompleted:
		r = agentapi.AssistedReview{Recommendation: string(a.Recommendation), Model: model, Reason: deref(a.Rationale)}
	case *rpc.AssistedApprovalAssessmentExcluded:
		r = agentapi.AssistedReview{Recommendation: "excluded", Reason: reasonWords.Replace(a.Reason)}
	case *rpc.AssistedApprovalAssessmentFailed:
		r = agentapi.AssistedReview{Recommendation: "error", Reason: cmp.Or(deref(a.Message), reasonWords.Replace(a.Reason))}
	}
	r.Recommendation = clip(displaytext.Sanitize(r.Recommendation), maxAssistedReason)
	if r.Recommendation == "" {
		return agentapi.AssistedReview{}
	}
	r.Reason = clip(strings.TrimSpace(displaytext.Sanitize(r.Reason)), maxAssistedReason)
	return r
}
