package web

import (
	"path/filepath"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// A failed call closes nothing: whatever was denied or answered before, the
// agent may try again, and so may every other Thread.
func TestFailedCallsAreNotRefusedNextTime(t *testing.T) {
	t.Parallel()
	s, other := &webSession{id: "s"}, &webSession{id: "other"}
	m := &Manager{sessions: map[string]*webSession{"s": s, "other": other}}
	for _, tc := range []struct {
		use     agentapi.ToolUse
		failure string
	}{
		{shellUse("ls /etc/ssl"), "denied-by-rules"},
		{agentapi.ToolUse{Tool: "forge-read_issue"}, "denied-by-rules"},
		{agentapi.ToolUse{Tool: "web_fetch", Args: map[string]any{"url": "https://example.com/a"}}, "Error: Failed to fetch https://example.com/a - status code 403"},
		{agentapi.ToolUse{Tool: "web_fetch", Args: map[string]any{"url": "https://example.com/b"}}, "Error: Failed to fetch https://example.com/b - status code 429"},
	} {
		for range 4 {
			m.failedToolUse(t.Context(), s, tc.use, tc.failure)
		}
		for _, thread := range []*webSession{s, other} {
			if got := m.preToolUse(t.Context(), thread, tc.use); got.Deny != "" {
				t.Errorf("%s in %s: %q", tc.use.Tool, thread.id, got.Deny)
			}
		}
	}
}

// UAM refuses no edit in another Project's folder, so Copilot's own request for
// it decides: Safe leaves it to the owner, and Assisted to the review.
func TestAnEditInAnotherProjectIsHeldOrJudged(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		mode, review string
		state        agentapi.InteractionState
	}{
		{"safe", "", agentapi.InteractionPending},
		{"assisted", "requireApproval", agentapi.InteractionPending},
		{"assisted", "approve", agentapi.InteractionAnswered},
	} {
		t.Run(tc.mode+" "+tc.review, func(t *testing.T) {
			t.Parallel()
			m, prov, _ := assistedManager(t)
			sum, conv := createTask(t, m, prov, tc.mode)
			file := filepath.Join(t.TempDir(), "main.go")
			addProject(t, m, filepath.Dir(file))
			use := agentapi.ToolUse{Tool: "edit", Args: map[string]any{"path": file}, ToolCallID: mustUUID(t)}
			if v := m.preToolUse(t.Context(), budgetSession(t, m, sum.ID), use); v.Deny != "" || v.Ask {
				t.Fatalf("before the request: %+v", v)
			}
			mustSubmit(t, m, sum.ID, "work", mustUUID(t), ModeSend, SubmissionAccepted)
			conv.EmitTurn(agentapi.TurnWorking, "")
			ix := reviewed("edit", tc.review, assistedApprovalModel)
			ix.ToolCallID, ix.PathAccess, ix.Paths = use.ToolCallID, "write", []string{file}
			conv.EmitInteraction(ix)
			waitUntil(t, "the request to be "+string(tc.state), func() bool { return interactionOf(t, m, sum.ID, "edit").State == tc.state })
			// A second request that is allowed says that the first one was looked at.
			ix = reviewed("read", "approve", assistedApprovalModel)
			ix.Files = []string{"main.go"}
			conv.EmitInteraction(ix)
			waitUntil(t, "the next request", func() bool {
				return (interactionOf(t, m, sum.ID, "read").State == agentapi.InteractionAnswered) == (tc.mode == "assisted")
			})
			if got := interactionOf(t, m, sum.ID, "edit"); got.State != tc.state || len(conv.Responds()) > 0 != (tc.mode == "assisted") {
				t.Fatalf("the edit = %+v", got)
			}
		})
	}
}
