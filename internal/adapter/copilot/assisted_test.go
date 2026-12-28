package copilot

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"
)

func (s *fakeSession) SetPermissionMode(_ context.Context, req *rpc.PermissionsSetModeRequest) (*rpc.PermissionsSetModeResult, error) {
	s.mu.Lock()
	if len(s.permModes) == 0 {
		s.sentAtPermMode = len(s.sent)
	}
	s.permModes = append(s.permModes, req)
	s.toolCalls = append(s.toolCalls, "mode "+string(req.Mode))
	hook := s.permMode
	s.mu.Unlock()
	if hook != nil {
		return hook(req)
	}
	return &rpc.PermissionsSetModeResult{Mode: req.Mode, Success: true}, nil
}

func (s *fakeSession) ConfigurePermissions(_ context.Context, req *rpc.PermissionsConfigureParams) (*rpc.PermissionsConfigureResult, error) {
	s.mu.Lock()
	s.configures = append(s.configures, req)
	hook := s.configure
	s.mu.Unlock()
	if hook != nil {
		return hook(req)
	}
	return &rpc.PermissionsConfigureResult{Success: true}, nil
}

func (s *fakeSession) GetPermissionMode(context.Context) (*rpc.PermissionsGetModeResult, error) {
	s.mu.Lock()
	hook := s.getMode
	mode := rpc.PermissionModeManual
	if n := len(s.permModes); n > 0 {
		mode = s.permModes[n-1].Mode
	}
	s.mu.Unlock()
	if hook != nil {
		return hook()
	}
	return &rpc.PermissionsGetModeResult{Mode: mode}, nil
}

func (s *fakeSession) PermissionCapabilities(context.Context) (*rpc.PermissionsCapabilities, error) {
	s.mu.Lock()
	s.permCapReads++
	hook := s.permCaps
	s.mu.Unlock()
	if hook != nil {
		return hook()
	}
	return &rpc.PermissionsCapabilities{AssistedApproval: true}, nil
}

func openAssisted(t *testing.T, fc *fakeClient, model string) (agentapi.Conversation, error) {
	t.Helper()
	return openAssistedConversation(t, fc, "", model)
}

func openAssistedConversation(t *testing.T, fc *fakeClient, convID, model string) (agentapi.Conversation, error) {
	t.Helper()
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	return p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", ConversationID: convID, Workdir: "/work", Events: &recSink{}, AssistedApprovalModel: model, AssistedInstructions: "Require approval for: x."})
}

func TestOpenAppliesAssistedPermissionsWithTheExplicitReviewer(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{}
	conv, err := openAssisted(t, fc, "gpt-6-luna")
	mustOK(t, err)
	fs := fc.sessions[0]
	if len(fs.permModes) != 1 || fs.permModes[0].Mode != rpc.PermissionModeAssisted || fs.permModes[0].AssistedApprovalModel == nil || *fs.permModes[0].AssistedApprovalModel != "gpt-6-luna" || fs.sentAtPermMode != 0 {
		t.Fatalf("set mode = %+v", fs.permModes)
	}
	if len(fs.configures) != 1 || fs.configures[0].AssistedApprovalInstructions == nil || *fs.configures[0].AssistedApprovalInstructions != "Require approval for: x." {
		t.Fatalf("reviewer rules = %+v", fs.configures)
	}
	if !newWebProvider(nil, time.Hour).Capabilities().AssistedPermissions {
		t.Fatal("assisted permissions capability absent")
	}
	mustOK(t, conv.(agentapi.AssistedPermissionSetter).SetAssistedPermissions(context.Background(), ""))
	if last := fs.permModes[1]; last.Mode != rpc.PermissionModeManual || last.AssistedApprovalModel != nil || len(fs.configures) != 1 {
		t.Fatalf("off = %+v, rules sent %d times", last, len(fs.configures))
	}

	// Safe and yolo Tasks never touch the runtime's mode.
	plain := &fakeClient{}
	if _, err := openAssisted(t, plain, ""); err != nil || len(plain.sessions[0].permModes) != 0 {
		t.Fatalf("plain open = %v, modes %d", err, len(plain.sessions[0].permModes))
	}
	// The rules wait for a later change to Assisted.
	later, err := openAssisted(t, &fakeClient{}, "")
	mustOK(t, err)
	mustOK(t, later.(agentapi.AssistedPermissionSetter).SetAssistedPermissions(context.Background(), "gpt-6-luna"))
	if got := later.(*conversation).sess.(*fakeSession).configures; len(got) != 1 || *got[0].AssistedApprovalInstructions != "Require approval for: x." {
		t.Fatalf("reviewer rules after a change = %+v", got)
	}
}

// A CLI that refuses uam's rules for the reviewer fails like a mode refusal.
func TestAssistedRulesRefusedFailsAssisted(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", Workdir: "/work", Events: &recSink{}, AssistedApprovalModel: "gpt-6-luna"})
	mustOK(t, err)
	fs := fc.sessions[0]
	setter := conv.(agentapi.AssistedPermissionSetter)
	fs.configure = func(*rpc.PermissionsConfigureParams) (*rpc.PermissionsConfigureResult, error) {
		return nil, errors.New("invalid instructions")
	}
	if err := setter.SetAssistedPermissions(context.Background(), "gpt-6-luna"); !errors.Is(err, agentapi.ErrUnsupported) || !strings.Contains(err.Error(), "invalid instructions") {
		t.Fatalf("failed configure = %v", err)
	}
}

func TestLiveAssistedNeedsRulesBeforeChangingMode(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{}
	conv, err := openAssisted(t, fc, "")
	mustOK(t, err)
	fs := fc.sessions[0]
	setter := conv.(agentapi.AssistedPermissionSetter)
	for _, result := range []*rpc.PermissionsConfigureResult{nil, {Success: false}} {
		fs.configure = func(*rpc.PermissionsConfigureParams) (*rpc.PermissionsConfigureResult, error) {
			return result, nil
		}
		if err := setter.SetAssistedPermissions(t.Context(), "gpt-6-luna"); !errors.Is(err, agentapi.ErrUnsupported) {
			t.Fatalf("unconfirmed rules = %v, want a definite refusal", err)
		}
		if on, err := setter.AssistedPermissionsOn(t.Context()); err != nil || on || len(fs.permModes) != 0 {
			t.Fatalf("after failed configuration: on %v, err %v, mode calls %d", on, err, len(fs.permModes))
		}
	}
	fs.configure = nil
	mustOK(t, setter.SetAssistedPermissions(t.Context(), "gpt-6-luna"))
	if len(fs.configures) != 3 || len(fs.permModes) != 1 {
		t.Fatalf("retry: %d configurations, %d mode changes", len(fs.configures), len(fs.permModes))
	}
}

func TestOpenFailsWhenTheRuntimeDoesNotApplyAssistedPermissions(t *testing.T) {
	t.Parallel()
	for name, hook := range map[string]func(*rpc.PermissionsSetModeRequest) (*rpc.PermissionsSetModeResult, error){
		"error": func(*rpc.PermissionsSetModeRequest) (*rpc.PermissionsSetModeResult, error) {
			return nil, errors.New("unknown model")
		},
		"other mode": func(*rpc.PermissionsSetModeRequest) (*rpc.PermissionsSetModeResult, error) {
			return &rpc.PermissionsSetModeResult{Mode: rpc.PermissionModeManual, Success: true}, nil
		},
		"not applied": func(req *rpc.PermissionsSetModeRequest) (*rpc.PermissionsSetModeResult, error) {
			return &rpc.PermissionsSetModeResult{Mode: req.Mode}, nil
		},
		"no result": func(*rpc.PermissionsSetModeRequest) (*rpc.PermissionsSetModeResult, error) { return nil, nil },
	} {
		// A session the refused open created is deleted, not left behind;
		// a resumed one is kept.
		for open, convID := range map[string]string{"create": "", "resume": "conv"} {
			t.Run(name+" "+open, func(t *testing.T) {
				fc := &fakeClient{permMode: hook}
				conv, err := openAssistedConversation(t, fc, convID, "gpt-6-luna")
				if err == nil || conv != nil || !strings.Contains(err.Error(), "assisted permissions") {
					t.Fatalf("open = %v, %v", conv, err)
				}
				if fs := fc.sessions[0]; !fs.disconnected || len(fs.sent) != 0 {
					t.Fatalf("refused session stayed open or was used: disconnected %v", fs.disconnected)
				}
				if created := convID == ""; created != slices.Equal(fc.deleted, []string{"s-1"}) || (!created && len(fc.deleted) != 0) {
					t.Fatalf("deleted %v", fc.deleted)
				}
			})
		}
	}
}

func TestPermissionRequestCarriesOnlyAnAssistedModeReview(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	setter := h.conv.(agentapi.AssistedPermissionSetter)
	mustOK(t, setter.SetAssistedPermissions(context.Background(), "gpt-6-luna"))
	assisted, manual := rpc.PermissionModeAssisted, rpc.PermissionModeManual
	approve := &rpc.AssistedApprovalAssessmentCompleted{Recommendation: rpc.AssistedApprovalCompletedRecommendationApprove, Rationale: copilot.String("  writes \x1b[31mone file  ")}
	// The per-kind verdict is no longer read: only the assessment counts. Its
	// reported reviewer is (TestAssistedReviewKeepsTheReviewerTheRuntimeReports).
	legacy := &rpc.PermissionAssistedApproval{Recommendation: rpc.AssistedApprovalRecommendationApprove}
	send := func(id string, mode *rpc.PermissionMode, a rpc.AssistedApprovalAssessment) agentapi.AssistedReview {
		t.Helper()
		h.fs.onEvent(ev("e-"+id, &rpc.PermissionRequestedData{RequestID: id, PermissionMode: mode, AssistedApprovalAssessment: a, PermissionRequest: &rpc.PermissionRequestWrite{FileName: "a.txt"}, PromptRequest: &rpc.PermissionPromptRequestWrite{FileName: "a.txt", AssistedApproval: legacy}}))
		return h.sink.interaction(id).Assisted
	}
	for name, tc := range map[string]struct {
		mode *rpc.PermissionMode
		a    rpc.AssistedApprovalAssessment
		want agentapi.AssistedReview
	}{
		"approve":         {&assisted, approve, agentapi.AssistedReview{Recommendation: "approve", Model: "gpt-6-luna", Reason: "writes one file", Accept: approveOnce}},
		"escalate":        {&assisted, &rpc.AssistedApprovalAssessmentCompleted{Recommendation: rpc.AssistedApprovalCompletedRecommendationRequireApproval}, agentapi.AssistedReview{Recommendation: "requireApproval", Model: "gpt-6-luna"}},
		"long":            {&assisted, &rpc.AssistedApprovalAssessmentCompleted{Recommendation: rpc.AssistedApprovalCompletedRecommendationRequireApproval, Rationale: copilot.String(strings.Repeat("x", 2*maxAssistedReason))}, agentapi.AssistedReview{Recommendation: "requireApproval", Model: "gpt-6-luna", Reason: clip(strings.Repeat("x", 2*maxAssistedReason), maxAssistedReason)}},
		"excluded":        {&assisted, &rpc.AssistedApprovalAssessmentExcluded{Reason: "sandbox-bypass"}, agentapi.AssistedReview{Recommendation: "excluded", Reason: "sandbox bypass"}},
		"failed":          {&assisted, &rpc.AssistedApprovalAssessmentFailed{Reason: "model_error"}, agentapi.AssistedReview{Recommendation: "error", Reason: "model error"}},
		"failed message":  {&assisted, &rpc.AssistedApprovalAssessmentFailed{Reason: "model_error", Message: copilot.String("the model is unavailable")}, agentapi.AssistedReview{Recommendation: "error", Reason: "the model is unavailable"}},
		"no verdict":      {&assisted, &rpc.AssistedApprovalAssessmentCompleted{}, agentapi.AssistedReview{}},
		"not run":         {&assisted, &rpc.AssistedApprovalAssessmentNotRun{Reason: "not-reached"}, agentapi.AssistedReview{}},
		"unavailable":     {&assisted, &rpc.AssistedApprovalAssessmentUnavailable{}, agentapi.AssistedReview{}},
		"future status":   {&assisted, &rpc.RawAssistedApprovalAssessment{Discriminator: "future", Raw: []byte(`{"status":"future","recommendation":"approve"}`)}, agentapi.AssistedReview{}},
		"no assessment":   {&assisted, nil, agentapi.AssistedReview{}},
		"manual":          {&manual, approve, agentapi.AssistedReview{}},
		"historical mode": {nil, approve, agentapi.AssistedReview{}},
	} {
		if got := send(name, tc.mode, tc.a); got != tc.want {
			t.Errorf("%s: review = %+v, want %+v", name, got, tc.want)
		}
	}
	// The reviewer is the one uam set: none once the session is manual again.
	mustOK(t, setter.SetAssistedPermissions(context.Background(), ""))
	if got := send("left", &assisted, approve); got != (agentapi.AssistedReview{Recommendation: "approve", Reason: "writes one file", Accept: approveOnce}) {
		t.Fatalf("review after leaving assisted = %+v", got)
	}
}

// A permission kind this SDK does not know (a new one, or one the CLI
// renamed) still yields its tool call, intention and assisted verdict.
func TestUnknownPermissionKindKeepsToolCallIntentionAndAssistedVerdict(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	mustOK(t, h.conv.(agentapi.AssistedPermissionSetter).SetAssistedPermissions(context.Background(), "gpt-6-luna"))
	var d rpc.PermissionRequestedData
	if err := json.Unmarshal([]byte(`{"requestId":"future","permissionMode":"assisted",
		"assistedApprovalAssessment":{"status":"completed","recommendation":"approve","rationale":"reads one file"},
		"permissionRequest":{"kind":"future-kind","toolCallId":" call_future "},
		"promptRequest":{"kind":"future-kind","toolCallId":"call_future","intention":" Read the notes "}}`), &d); err != nil {
		t.Fatal(err)
	}
	if _, raw := d.PermissionRequest.(*rpc.RawPermissionRequest); !raw {
		t.Fatalf("permission request decoded as %T, want an unknown kind", d.PermissionRequest)
	}
	if _, raw := d.PromptRequest.(*rpc.RawPermissionPromptRequest); !raw {
		t.Fatalf("prompt request decoded as %T, want an unknown kind", d.PromptRequest)
	}
	h.fs.onEvent(ev("e1", &d))
	got := h.sink.interaction("future")
	if want := (agentapi.AssistedReview{Recommendation: "approve", Model: "gpt-6-luna", Reason: "reads one file"}); got.ToolCallID != "call_future" || got.Intention != "Read the notes" || got.Assisted != want {
		t.Fatalf("unknown kind: tool call %q, intention %q, review %+v", got.ToolCallID, got.Intention, got.Assisted)
	}
}

// A reviewer the runtime reports wins over the one uam set, so the web
// gate's model check still refuses a verdict from another reviewer.
func TestAssistedReviewKeepsTheReviewerTheRuntimeReports(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	mustOK(t, h.conv.(agentapi.AssistedPermissionSetter).SetAssistedPermissions(context.Background(), "gpt-6-luna"))
	var d rpc.PermissionRequestedData
	if err := json.Unmarshal([]byte(`{"requestId":"other","permissionMode":"assisted",
		"assistedApprovalAssessment":{"status":"completed","recommendation":"approve","rationale":"fine"},
		"permissionRequest":{"kind":"shell","fullCommandText":"ls","toolCallId":"call_other"},
		"promptRequest":{"kind":"commands","fullCommandText":"ls","toolCallId":"call_other","assistedApproval":{"recommendation":"approve","model":"other-model"}}}`), &d); err != nil {
		t.Fatal(err)
	}
	h.fs.onEvent(ev("e1", &d))
	if got := h.sink.interaction("other").Assisted.Model; got != "other-model" {
		t.Fatalf("review model = %q, want the reported other-model", got)
	}
}

func TestAssistedPermissionsOnReadsTheRuntimeModeBack(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{}
	conv, err := openAssisted(t, fc, "gpt-6-luna")
	mustOK(t, err)
	reader := conv.(agentapi.AssistedPermissionSetter)
	fs := fc.sessions[0]
	for name, tc := range map[string]struct {
		res     *rpc.PermissionsGetModeResult
		err     error
		on      bool
		failure string
	}{
		"assisted":  {res: &rpc.PermissionsGetModeResult{Mode: rpc.PermissionModeAssisted}, on: true},
		"manual":    {res: &rpc.PermissionsGetModeResult{Mode: rpc.PermissionModeManual}},
		"allow-all": {res: &rpc.PermissionsGetModeResult{Mode: rpc.PermissionModeAllowAll}, failure: "allow-all"},
		"no result": {failure: "no permission mode"},
		"error":     {err: errors.New("down"), failure: "get permission mode"},
	} {
		t.Run(name, func(t *testing.T) {
			fs.mu.Lock()
			fs.getMode = func() (*rpc.PermissionsGetModeResult, error) { return tc.res, tc.err }
			fs.mu.Unlock()
			on, err := reader.AssistedPermissionsOn(context.Background())
			if on != tc.on || (err == nil) != (tc.failure == "") || err != nil && !strings.Contains(err.Error(), tc.failure) {
				t.Fatalf("read back = %v, %v", on, err)
			}
		})
	}
	mustOK(t, conv.Close(context.Background()))
	if _, err := reader.AssistedPermissionsOn(context.Background()); !errors.Is(err, agentapi.ErrClosed) {
		t.Fatalf("closed read back = %v", err)
	}
}

// A runtime that keeps another mode when asked for assisted withdraws the
// capability, with the reason, until a new CLI starts; a failed call does
// not withdraw it.
func TestRefusedAssistedModeIsWithdrawnUntilTheCLIRestarts(t *testing.T) {
	t.Parallel()
	var refuse atomic.Bool
	refuse.Store(true)
	fc := &fakeClient{permMode: func(req *rpc.PermissionsSetModeRequest) (*rpc.PermissionsSetModeResult, error) {
		if refuse.Load() {
			return &rpc.PermissionsSetModeResult{Mode: rpc.PermissionModeManual, Success: true}, nil
		}
		return &rpc.PermissionsSetModeResult{Mode: req.Mode, Success: true}, nil
	}}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	open := func() error {
		_, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", Workdir: "/work", Events: &recSink{}, AssistedApprovalModel: "gpt-6-luna"})
		return err
	}
	if err := open(); !errors.Is(err, agentapi.ErrUnsupported) {
		t.Fatalf("refused open = %v", err)
	}
	if caps := p.Capabilities(); caps.AssistedPermissions || !strings.Contains(caps.AssistedUnavailable, `"manual"`) {
		t.Fatalf("after a refusal: assisted %t, reason %q", caps.AssistedPermissions, caps.AssistedUnavailable)
	}
	refuse.Store(false)
	p.mu.Lock()
	running := p.client
	p.mu.Unlock()
	p.fail(running, "restart")
	if err := open(); err != nil {
		t.Fatalf("open on a new CLI = %v", err)
	}
	if caps := p.Capabilities(); !caps.AssistedPermissions || caps.AssistedUnavailable != "" {
		t.Fatalf("after a restart: assisted %t, reason %q", caps.AssistedPermissions, caps.AssistedUnavailable)
	}

	failing := &fakeClient{permMode: func(*rpc.PermissionsSetModeRequest) (*rpc.PermissionsSetModeResult, error) {
		return nil, errors.New("unknown model")
	}}
	if _, err := openAssisted(t, failing, "gpt-6-luna"); err == nil || errors.Is(err, agentapi.ErrUnsupported) {
		t.Fatalf("failed call = %v", err)
	}
}

// The first open on a CLI reads its permission capabilities: a policy without
// assisted approval withdraws Assisted before any Task asks, an assisted mode
// that applies anyway restores it, and a CLI without the read leaves the offer
// to setMode.
func TestPermissionCapabilitiesInformTheAssistedOffer(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{permCaps: func() (*rpc.PermissionsCapabilities, error) {
		return &rpc.PermissionsCapabilities{AssistedApproval: false}, nil
	}}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	open := func(model string) error {
		_, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", Workdir: "/work", Events: &recSink{}, AssistedApprovalModel: model})
		return err
	}
	mustOK(t, open(""))
	if caps := p.Capabilities(); caps.AssistedPermissions || !strings.Contains(caps.AssistedUnavailable, "policy does not enable assisted approval") {
		t.Fatalf("after a policy without assisted: assisted %t, reason %q", caps.AssistedPermissions, caps.AssistedUnavailable)
	}
	if err := open(""); err != nil || fc.sessions[1].permCapReads != 0 {
		t.Fatalf("second open = %v, reads %d; want one read per CLI", err, fc.sessions[1].permCapReads)
	}

	// setMode is the authority: a mode that applies restores the offer.
	p.mu.Lock()
	p.assistedProbed = false
	p.mu.Unlock()
	mustOK(t, open("gpt-6-luna"))
	if caps := p.Capabilities(); !caps.AssistedPermissions || caps.AssistedUnavailable != "" {
		t.Fatalf("after an applied mode: assisted %t, reason %q", caps.AssistedPermissions, caps.AssistedUnavailable)
	}

	// A failed read leaves the offer to setMode.
	other := &fakeClient{permCaps: func() (*rpc.PermissionsCapabilities, error) { return nil, errors.New("timeout") }}
	op := newWebProvider(func() (sdkClient, error) { return other, nil }, time.Hour)
	t.Cleanup(func() { _ = op.Shutdown(context.Background()) })
	if _, err := op.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", Workdir: "/work", Events: &recSink{}}); err != nil {
		t.Fatalf("failed read: open = %v", err)
	}
	if caps := op.Capabilities(); !caps.AssistedPermissions {
		t.Fatalf("failed read withdrew assisted: %q", caps.AssistedUnavailable)
	}
}
