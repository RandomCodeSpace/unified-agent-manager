package copilot

import (
	"fmt"
	"slices"
	"testing"

	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// replaced lists what each EventItemsReplaced names, with the number of
// deltas emitted before it.
func replaced(evs []agentapi.Event) []string {
	var out []string
	deltas := 0
	for _, e := range evs {
		switch e.Kind {
		case agentapi.EventDelta:
			deltas++
		case agentapi.EventItemsReplaced:
			line := fmt.Sprintf("after %d:", deltas)
			for _, ref := range e.Replaced {
				line += " " + ref.AgentID + "/" + ref.ID
			}
			out = append(out, line)
		}
	}
	return out
}

// A model call whose stream broke streams its whole answer again under new
// IDs. The first text of the retry replaces what the broken attempt left, for
// each agent on its own; until then, and when no retry answers, the text
// stays.
func TestRetriedStreamReplacesTheBrokenAttempt(t *testing.T) {
	t.Parallel()
	text := func(id string) rpc.SessionEventData {
		return &rpc.AssistantMessageDeltaData{MessageID: id, DeltaContent: "x"}
	}
	thought := func(id string) rpc.SessionEventData {
		return &rpc.AssistantReasoningDeltaData{ReasoningID: id, DeltaContent: "x"}
	}
	start, retry := &rpc.AssistantTurnStartData{TurnID: "0"}, &rpc.AssistantTurnRetryData{TurnID: "0"}
	reasoned := func(id string) rpc.SessionEventData {
		return &rpc.AssistantReasoningData{ReasoningID: id, Content: "x"}
	}
	message := func(id string) rpc.SessionEventData { return &rpc.AssistantMessageData{MessageID: id, Content: "x"} }
	type step struct {
		agent string
		data  rpc.SessionEventData
	}
	main := func(data ...rpc.SessionEventData) []step {
		var out []step
		for _, d := range data {
			out = append(out, step{"", d})
		}
		return out
	}
	for name, tc := range map[string]struct {
		steps []step
		want  []string
	}{
		"text and reasoning": {main(start, thought("r1"), thought("r1"), text("m1"), retry, thought("r2"), text("m2"), message("m2")), []string{"after 3: /" + reasoningItemID("r1") + " /m1"}},
		"each broken retry":  {main(start, text("m1"), retry, text("m2"), retry, text("m3"), message("m3")), []string{"after 1: /m1", "after 2: /m2"}},
		"answer unstreamed":  {main(start, text("m1"), retry, message("m2")), []string{"after 1: /m1"}},
		"no answer":          {main(start, text("m1"), retry, retry), nil},
		"finished text":      {main(start, text("m1"), message("m1"), start, retry, text("m2")), nil},
		"stopped turn":       {main(start, text("m1"), start, retry, text("m2")), nil},
		// The runtime's record of the whole reasoning can come before the
		// attempt breaks, after its deltas or without any.
		"finished reasoning":            {main(start, thought("r1"), reasoned("r1"), text("m1"), retry, thought("r2"), text("m2")), []string{"after 2: /" + reasoningItemID("r1") + " /m1"}},
		"finished reasoning unstreamed": {main(start, reasoned("r1"), retry, reasoned("r2"), text("m2")), []string{"after 0: /" + reasoningItemID("r1")}},
		"earlier call's reasoning":      {main(start, thought("r1"), text("m1"), message("m1"), reasoned("r1"), retry, text("m2")), nil},
		"other agent": {[]step{{"", start}, {"child", start}, {"", text("m1")}, {"child", text("c1")}, {"child", retry}, {"", text("m1")}, {"child", text("c2")}},
			[]string{"after 3: child/c1"}},
	} {
		h := openWeb(t)
		for i, st := range tc.steps {
			e := ev(fmt.Sprint(name, i), st.data)
			if st.agent != "" {
				e = agentEv(fmt.Sprint(name, i), st.agent, st.data)
			}
			h.fs.onEvent(e)
		}
		if got := replaced(h.sink.all()); !slices.Equal(got, tc.want) {
			t.Errorf("%s: replaced %q, want %q", name, got, tc.want)
		}
	}
}

// The reasoning of a call shows once: from its deltas, or, when the runtime
// streams none, from the message or from the record that follows it (CLI
// 1.0.129 sends both). A broken attempt's reasoning does not stand for the
// retry's.
func TestReasoningOfEachAttemptShowsOnce(t *testing.T) {
	t.Parallel()
	think := "Think hard."
	delta, half := &rpc.AssistantReasoningDeltaData{ReasoningID: "r1", DeltaContent: think}, &rpc.AssistantMessageDeltaData{MessageID: "m1", DeltaContent: "Half"}
	start, retry := &rpc.AssistantTurnStartData{TurnID: "0"}, &rpc.AssistantTurnRetryData{TurnID: "0"}
	message, plain := &rpc.AssistantMessageData{MessageID: "m2", Content: "Whole", ReasoningText: &think}, &rpc.AssistantMessageData{MessageID: "m2", Content: "Whole"}
	record := &rpc.AssistantReasoningData{ReasoningID: "r2", Content: think}
	fromMessage, fromRecord := []string{reasoningItemID("m2")}, []string{reasoningItemID("r2")}
	for name, tc := range map[string]struct {
		data []rpc.SessionEventData
		want []string
	}{
		"in the message":              {[]rpc.SessionEventData{start, message}, fromMessage},
		"in the message, then again":  {[]rpc.SessionEventData{start, message, record}, fromMessage},
		"after the message":           {[]rpc.SessionEventData{start, plain, record}, fromRecord},
		"retry, in the message":       {[]rpc.SessionEventData{start, delta, half, retry, message}, fromMessage},
		"retry, then again":           {[]rpc.SessionEventData{start, delta, half, retry, message, record}, fromMessage},
		"retry, after the message":    {[]rpc.SessionEventData{start, delta, half, retry, plain, record}, fromRecord},
		"other reasoning in a record": {[]rpc.SessionEventData{start, message, &rpc.AssistantReasoningData{ReasoningID: "r2", Content: "More."}}, []string{reasoningItemID("m2"), reasoningItemID("r2")}},
	} {
		h := openWeb(t)
		for i, d := range tc.data {
			h.fs.onEvent(ev(fmt.Sprint(name, i), d))
		}
		var got []string
		for _, e := range h.sink.all() {
			if e.Kind == agentapi.EventItem && e.Item.Kind == agentapi.ItemReasoning {
				got = append(got, e.Item.ID)
			}
		}
		if !slices.Equal(got, tc.want) {
			t.Errorf("%s: reasoning items %q, want %q", name, got, tc.want)
		}
	}
}
