package web

import (
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// A page hears of a new plan version, or of a plan in another file, once.
func TestPlanEventTellsThePageOfAChangeOnly(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	sub, _, err := m.Subscribe(sum.ID)
	noErr(t, err)
	conv.Emit(agentapi.Event{Kind: agentapi.EventPlanPath, PlanVersion: 3})
	conv.Emit(agentapi.Event{Kind: agentapi.EventPlanPath, PlanVersion: 3})
	conv.Emit(agentapi.Event{Kind: agentapi.EventPlanPath})
	conv.EmitItem(agentapi.Item{ID: "last", Kind: agentapi.ItemAssistant, Text: "done"})
	frames := 0
	for f := nextFrame(t, sub); f.event != "item"; f = nextFrame(t, sub) {
		if f.event != "plan_version" {
			continue
		}
		var version uint64
		var id string
		decodeField(t, f, "plan_version", &version)
		decodeField(t, f, "session_id", &id)
		if frames++; version != 3 || id != sum.ID {
			t.Fatalf("plan version %d of %q", version, id)
		}
	}
	if frames != 1 {
		t.Fatalf("%d plan frames, want 1", frames)
	}
}

// The provider that ends during a wrap-up leaves the handoff with uam's facts.
func TestProviderExitEndsTheWrapUp(t *testing.T) {
	t.Parallel()
	m, prov := startUsageManager(t, nil, nil)
	sum, conv := budgetThread(t, m, prov, t.TempDir())
	reportUnits(conv, 7.1)
	wrapping(t, m, conv, sum.ID)
	conv.Exit("crashed")
	if h := handoffOf(t, m, sum.ID); h.ReplyID != "" || h.NoReply != "the conversation ended" {
		t.Fatalf("handoff = %+v", h)
	}
	if d := detail(t, m, sum.ID); d.State != StateFailed || d.StateDetail != "the provider runtime exited: crashed" {
		t.Fatalf("after the exit = %s (%s)", d.State, d.StateDetail)
	}
}
