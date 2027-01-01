package web

import (
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// The list hears what the Threads do in one frame for all of them, however
// often their steps change; a Thread that waits for the owner or that ended
// has no step.
func TestDoingFramesSayWhatTheThreadsAtWorkDo(t *testing.T) {
	defer func(d time.Duration) { doingDelay = d }(doingDelay)
	doingDelay = 400 * time.Millisecond
	m, prov, _ := newTestManager(t)
	a, convA := createSession(t, m, prov)
	b, convB := createSession(t, m, prov)
	sub, snapshot, err := m.Subscribe("")
	noErr(t, err)
	defer m.Unsubscribe(sub)
	if f := parseFrame(t, snapshot); string(f.data["doing"]) != "{}" {
		t.Fatalf("snapshot doing = %s", f.data["doing"])
	}
	next := func() map[string]Doing {
		t.Helper()
		var got map[string]Doing
		decodeField(t, frameOf(t, sub, "doing"), "doing", &got)
		return got
	}
	convA.EmitTurn(agentapi.TurnWorking, "")
	convB.EmitTurn(agentapi.TurnWorking, "")
	convA.Emit(phaseEvent(&agentapi.Phase{Tool: "view", Detail: "a.go", ToolSince: time.Unix(1, 0)}))
	next()

	start := time.Now()
	for range 20 {
		convA.Emit(phaseEvent(&agentapi.Phase{Calls: 1, CallsSince: time.Unix(2, 0)}))
		convA.Emit(phaseEvent(&agentapi.Phase{Tool: "bash", Detail: "go test ./...", ToolSince: time.Unix(3, 0)}))
	}
	convB.Emit(phaseEvent(&agentapi.Phase{Calls: 1, CallsSince: time.Unix(2, 0)}))
	got := next()
	if want := (Doing{Kind: PhaseLocal, Tool: "bash", Detail: "go test ./..."}); got[a.ID] != want || got[b.ID].Kind != PhaseModel {
		t.Fatalf("doing = %+v", got)
	}
	if waited := time.Since(start); waited < doingDelay/2 {
		t.Fatalf("the next frame came after %v", waited)
	}
	raw := func() string {
		t.Helper()
		sub, snapshot, err := m.Subscribe("")
		noErr(t, err)
		defer m.Unsubscribe(sub)
		return string(parseFrame(t, snapshot).data["doing"])
	}
	if s := raw(); s == "{}" {
		t.Fatal("the snapshot of a later page has no steps")
	}

	convB.Emit(phaseEvent(&agentapi.Phase{Calls: 2, Subagents: 2, CallsSince: time.Unix(4, 0)}))
	if got = next(); got[b.ID].By != PhaseBySubagent {
		t.Fatalf("a Thread that waits for its subagents does %+v", got[b.ID])
	}

	convB.Emit(phaseEvent(nil))
	convA.EmitTurn(agentapi.TurnCompleted, "")
	if got = next(); len(got) != 0 {
		t.Fatalf("doing after the end = %+v", got)
	}
}
