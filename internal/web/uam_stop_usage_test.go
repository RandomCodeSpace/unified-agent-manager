package web

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// An agent stops a Thread it started with all that works below it. That wakes
// nobody, and unlike the owner's Stop it does not hold the Thread.
func TestAnAgentStopsAThreadItStarted(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	parent, conv := createTask(t, m, prov, "yolo")
	conv.EmitTurn(agentapi.TurnWorking, "")
	child, childConv := spawnOK(t, m, prov, conv, "call", fmt.Sprintf(`{"project":%q,"prompt":"work","wake":true}`, parent.ProjectID))
	childConv.EmitTurn(agentapi.TurnWorking, "")
	below, belowConv := spawnOK(t, m, prov, childConv, "call2", fmt.Sprintf(`{"project":%q,"prompt":"work","wake":true}`, parent.ProjectID))
	belowConv.EmitTurn(agentapi.TurnWorking, "")
	stop := func(id string) string { return fmt.Sprintf(`{"op":"stop","args":{"id":%q}}`, id) }

	uamRefused(t, conv, `{"op":"stop"}`, "id is required")
	for _, id := range []string{parent.ID, below.ID, "missing"} {
		uamRefused(t, conv, stop(id), "only threads you started")
	}
	sub, err := conv.CallTool(t.Context(), agentapi.HostToolCall{Name: uamToolName, AgentID: "sub", Arguments: []byte(stop(child.ID))})
	noErr(t, err)
	if !sub.Failed || !strings.Contains(sub.Text, "a subagent cannot") {
		t.Fatalf("subagent = %+v", sub)
	}

	var row uamTaskRow
	uamReadJSON(t, conv, stop(child.ID), &row)
	for _, c := range []*agenttest.Conversation{childConv, belowConv} {
		if c.Cancels() != 1 {
			t.Fatalf("cancels = %d", c.Cancels())
		}
		c.EmitTurn(agentapi.TurnCancelled, "")
	}
	for _, id := range []string{child.ID, below.ID} {
		got := mustSummary(t, m, id)
		if got.State != StateCancelled || got.StopReason != stopThread || !strings.HasPrefix(got.StateDetail, "Stopped by the thread ") || got.QueuePaused {
			t.Fatalf("stopped = %+v", got)
		}
	}
	runTurn(conv, "p1", "stopped it")
	time.Sleep(50 * time.Millisecond)
	if n := len(conv.Sends()); n != 0 {
		t.Fatalf("the stop woke the thread that did it: %q", conv.Sends())
	}
	uamRefused(t, conv, stop(child.ID), "no turn is running")

	// The next message starts it again.
	before := len(childConv.Sends())
	if res := sendTo(t, conv, "again", child.ID, "do this instead"); res.Failed {
		t.Fatalf("message after the stop = %+v", res)
	}
	if got := waitSends(t, childConv, before+1)[before]; !strings.Contains(got, "do this instead") {
		t.Fatalf("sent = %q", got)
	}
}

func TestUAMUsage(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	a, conv := createSession(t, m, prov)
	other, otherBase := createSession(t, m, prov)
	type answer struct {
		ID      string           `json:"id"`
		Live    bool             `json:"live"`
		Credits float64          `json:"credits"`
		Prompts int              `json:"prompts"`
		Models  []uamModelUsage  `json:"models"`
		Unknown bool             `json:"tokens_unknown"`
		Agents  []map[string]any `json:"subagents"`
	}
	setSession(m, other.ID, func(s *webSession) { s.projectID = a.ProjectID })
	// Without an open reader only the saved credits are known.
	setSession(m, a.ID, func(s *webSession) { s.usage.total = &agentapi.Usage{AIUnits: 4} })
	var got answer
	uamReadJSON(t, conv, `{"op":"usage"}`, &got)
	if got.ID != a.ID || got.Live || !got.Unknown || got.Credits != 4 || got.Models != nil {
		t.Fatalf("own, unread = %+v", got)
	}

	c := attachUsageMetricsReader(m, other.ID, otherBase)
	c.metrics.Models[0].Output, c.metrics.Models[0].Reasoning = 20, new(int64(5))
	for i := range uamUsageAgents + 3 {
		c.metrics.Agents = append(c.metrics.Agents, agentapi.UsageMetricAgent{ID: fmt.Sprint(i), Name: "explore", AIUnits: float64(i), Models: []agentapi.UsageMetricModel{{Model: "small", Input: 10, Output: 1}}})
	}
	got = answer{}
	uamReadJSON(t, conv, fmt.Sprintf(`{"op":"usage","args":{"id":%q}}`, other.ID), &got)
	if !got.Live || got.Prompts != 1 || got.Credits != 9 || len(got.Models) != 1 || got.Models[0].Input != 100 || got.Models[0].CacheRead != 80 || got.Models[0].Output != 20 || *got.Models[0].Reasoning != 5 {
		t.Fatalf("live = %+v", got)
	}
	if len(got.Agents) != uamUsageAgents || got.Agents[0]["credits"] != float64(uamUsageAgents+2) || got.Agents[0]["tokens"] != float64(11) {
		t.Fatalf("subagents = %+v", got.Agents)
	}

	// Another project's Thread needs the read right, or the owner's tag.
	setSession(m, other.ID, func(s *webSession) { s.projectID = "elsewhere" })
	read := fmt.Sprintf(`{"op":"usage","args":{"id":%q}}`, other.ID)
	uamRefused(t, conv, read, "thread is unavailable in your project")
	setSession(m, a.ID, func(s *webSession) { s.peers.tagged = []string{other.ID} })
	uamReadJSON(t, conv, read, &got)
	uamRefused(t, conv, fmt.Sprintf(`{"op":"task","args":{"id":%q}}`, other.ID), "thread is unavailable in your project")

	// The totals of all Threads.
	m.mu.Lock()
	m.recordTokensLocked("fake", agentapi.TokenUsage{Model: "big", Input: 1000, Output: 50, Time: m.now()})
	m.mu.Unlock()
	var total struct {
		Period string      `json:"period"`
		Usage  TokenPeriod `json:"usage"`
	}
	uamReadJSON(t, conv, `{"op":"usage","args":{"period":"today"}}`, &total)
	if total.Period != "today" || total.Usage.Total.Total != 1050 || len(total.Usage.Models) != 1 || total.Usage.Models[0].Model != "big" {
		t.Fatalf("today = %+v", total)
	}
	uamRefused(t, conv, `{"op":"usage","args":{"period":"year"}}`, "period must be")
	uamRefused(t, conv, fmt.Sprintf(`{"op":"usage","args":{"id":%q,"period":"today"}}`, other.ID), "not both")
}
