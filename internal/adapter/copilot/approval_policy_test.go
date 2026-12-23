package copilot

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web"
)

// Which requests UAM answers by itself, through the web service, for each
// approval policy of the runtime, permission mode and sort of request. Every
// request carries the reviewer's approval, so only the policy and the request
// decide. The policy's two permissions are apart: Allow all needs the host's
// own answer, Assisted needs the acceptance of the review.
func TestEachModeFollowsTheApprovalPolicy(t *testing.T) {
	// The service creates a Thread only with a copilot on PATH.
	dir := t.TempDir()
	mustOK(t, os.WriteFile(filepath.Join(dir, "copilot"), []byte("#!/bin/sh\necho 'GitHub Copilot CLI "+minCLIVersion+".'\n"), 0o755))
	t.Setenv("PATH", dir+string(os.PathListSeparator)+os.Getenv("PATH"))
	policies := map[string]*rpc.PermissionApprovalPolicy{
		"no policy":       nil,
		"host and review": {HostAutoApprovalAllowed: true, CanAcceptAssistedApproval: true},
		"host, no review": {HostAutoApprovalAllowed: true},
		"review, no host": {CanAcceptAssistedApproval: true},
		"neither one":     {},
	}
	yes := copilot.Bool(true)
	shell := func(managed, bypass *bool) rpc.PermissionRequest {
		return &rpc.PermissionRequestShell{FullCommandText: "make", ManagedApprovalRequired: managed, RequestSandboxBypass: bypass}
	}
	prompt := func(managed, bypass *bool) rpc.PermissionPromptRequest {
		return &rpc.PermissionPromptRequestCommands{FullCommandText: "make", ManagedApprovalRequired: managed, RequestSandboxBypass: bypass}
	}
	const both, assisted, yolo = "assisted yolo", "assisted", "yolo"
	person := map[string]string{} // a person decides under every policy
	for name, tc := range map[string]struct {
		request rpc.PermissionRequest
		prompt  rpc.PermissionPromptRequest
		// want names the modes that answer under each policy.
		want map[string]string
	}{
		"normal": {shell(nil, nil), prompt(nil, nil), map[string]string{
			"no policy": both, "host and review": both, "host, no review": yolo, "review, no host": assisted}},
		"sandbox": {shell(nil, yes), prompt(nil, yes), map[string]string{
			"no policy": yolo, "host and review": both, "host, no review": yolo, "review, no host": both, "neither one": yolo}},
		"sandbox on the prompt": {shell(nil, nil), prompt(nil, yes), map[string]string{
			"no policy": yolo, "host and review": both, "host, no review": yolo, "review, no host": both, "neither one": yolo}},
		"managed":                {shell(yes, nil), prompt(yes, nil), person},
		"managed on the request": {shell(yes, nil), prompt(nil, nil), person},
		"managed on the prompt":  {shell(nil, nil), prompt(yes, nil), person},
		"managed sandbox":        {shell(nil, yes), prompt(yes, yes), person},
		"unreadable":             {&rpc.RawPermissionRequest{Discriminator: "future", Raw: []byte(`{"kind":"future"}`)}, prompt(nil, nil), person},
		"without a request":      {nil, prompt(nil, nil), person},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			fc := &fakeClient{models: []rpc.Model{{ID: "gpt-6-luna", Name: "Luna"}}}
			st, err := store.Open(filepath.Join(t.TempDir(), "sessions.json"))
			mustOK(t, err)
			p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
			m := web.NewManager(st, []agentapi.Provider{p})
			mustOK(t, m.Start(t.Context()))
			t.Cleanup(func() { _ = m.Shutdown(context.Background()) })
			project, err := m.AddProject(t.TempDir(), "")
			mustOK(t, err)
			reviewed := rpc.PermissionModeAssisted
			for i, mode := range []string{"safe", "assisted", "yolo"} {
				sum, err := m.Create(web.CreateRequest{Provider: p.Name(), ProjectID: project.ID, Mode: mode})
				mustOK(t, err)
				fs := fc.sessions[i]
				for policy, allowed := range policies {
					fs.onEvent(ev("e-"+policy, &rpc.PermissionRequestedData{RequestID: policy, PermissionRequest: tc.request, PromptRequest: tc.prompt, ApprovalPolicy: allowed, PermissionMode: &reviewed,
						AssistedApprovalAssessment: &rpc.AssistedApprovalAssessmentCompleted{Recommendation: rpc.AssistedApprovalCompletedRecommendationApprove}}))
				}
				want := map[string]string{}
				for policy := range policies {
					want[policy] = "pending"
					if slices.Contains(strings.Fields(tc.want[policy]), mode) {
						want[policy] = map[string]string{"assisted": "allowed (assisted review)", "yolo": "allowed (yolo)"}[mode]
					}
				}
				// An answer goes out on its own goroutine: wait for the last
				// one due, then a little for one that must not come.
				got := map[string]string{}
				read := func() bool {
					d, err := m.Detail(sum.ID)
					mustOK(t, err)
					clear(got)
					for _, ix := range d.Interactions {
						got[ix.ID] = cmp.Or(ix.Resolution, string(ix.State))
						if (fs.answer(ix.ID) != nil) != (ix.State == agentapi.InteractionAnswered) {
							got[ix.ID] += fmt.Sprintf(", but the CLI got %T", fs.answer(ix.ID))
						}
					}
					return maps.Equal(got, want)
				}
				for deadline := time.Now().Add(time.Second); !read() && time.Now().Before(deadline); {
					time.Sleep(5 * time.Millisecond)
				}
				time.Sleep(30 * time.Millisecond)
				if !read() {
					t.Errorf("%s: %v, want %v", mode, got, want)
				}
			}
		})
	}
}
