package web

import (
	"slices"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// The provider names the items of a broken attempt that a retry replaces:
// its unfinished text and its reasoning, finished or not, leave the Thread and
// its viewers. Nothing else does: a finished message, another agent's items,
// or the reasoning of an earlier call.
func TestReplacedItemsLeaveTheThread(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	conv.EmitDelta("thought", agentapi.ItemReasoning, "Thinking")
	conv.EmitDelta("half", agentapi.ItemAssistant, "The first")
	conv.EmitDelta("half", agentapi.ItemAssistant, " half")
	conv.Emit(agentapi.Event{Kind: agentapi.EventDelta, Delta: &agentapi.Delta{ItemID: "half", AgentID: "child", Kind: agentapi.ItemAssistant, Text: "other agent"}})
	conv.EmitItem(agentapi.Item{ID: "done", Kind: agentapi.ItemAssistant, Text: "Finished"})
	conv.EmitItem(agentapi.Item{ID: "earlier", Kind: agentapi.ItemReasoning, Text: "Thought before"})
	conv.EmitItem(agentapi.Item{ID: "reasoned", Kind: agentapi.ItemReasoning, Text: "Thought through"})
	sub, _, err := m.Subscribe(sum.ID)
	noErr(t, err)
	defer m.Unsubscribe(sub)
	conv.Emit(agentapi.Event{Kind: agentapi.EventItemsReplaced, Replaced: []agentapi.ItemRef{{ID: "done"}}}) // no frame: a finished message
	conv.Emit(agentapi.Event{Kind: agentapi.EventItemsReplaced, Replaced: []agentapi.ItemRef{{ID: "thought"}, {ID: "half"}, {ID: "done"}, {ID: "reasoned"}, {ID: "unknown"}}})
	conv.EmitDelta("whole", agentapi.ItemAssistant, "The first half and the rest")

	frame := frameOf(t, sub, "items_trimmed")
	var items []trimmedItem
	decodeField(t, frame, "items", &items)
	var replaced bool
	decodeField(t, frame, "replaced", &replaced)
	if want := []trimmedItem{{ID: "thought"}, {ID: "half"}, {ID: "reasoned"}}; !slices.Equal(items, want) || !replaced {
		t.Fatalf("frame removes %+v, replaced %v; want %+v", items, replaced, want)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[sum.ID]
	var got []string
	bytes := 0
	for i, it := range s.items.all {
		got = append(got, it.AgentID+"/"+it.ID)
		bytes += itemSize(it)
		if s.items.index[itemKey(it.AgentID, it.ID)] != i {
			t.Errorf("%s is indexed at %d, want %d", it.ID, s.items.index[itemKey(it.AgentID, it.ID)], i)
		}
	}
	if want := []string{"child/half", "/done", "/earlier", "/whole"}; !slices.Equal(got, want) || s.items.bytes != bytes || s.items.truncated {
		t.Fatalf("items = %q with %d bytes counted as %d, truncated %v; want %q", got, bytes, s.items.bytes, s.items.truncated, want)
	}
}
