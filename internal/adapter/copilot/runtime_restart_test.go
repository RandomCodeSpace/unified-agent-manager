package copilot

import (
	"context"
	"testing"
	"time"

	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// A runtime restart ends a running turn as stopped with the note and exits
// its conversation detached, exits an idle conversation as on an idle close,
// stops the CLI, clears the stall count, and lets the next open start a new
// CLI.
func TestWebRestartRuntimeStopsRunningTurnsAndKeepsIdleOnes(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	startTurn(t, h)
	h.fs.onEvent(ev("ts-1", &rpc.AssistantTurnStartData{TurnID: "0"}))
	idle := &recSink{}
	if _, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-2", Workdir: "/work", Events: idle}); err != nil {
		t.Fatal(err)
	}
	h.p.stalls.Store(2)
	if err := h.p.RestartRuntime(context.Background(), "restarted"); err != nil {
		t.Fatal(err)
	}
	evs := h.sink.all()
	n := len(evs)
	if states := turnStates(h.sink); len(states) != 2 || states[1] != agentapi.TurnCancelled || evs[n-2].Turn == nil || evs[n-2].Turn.Error != "restarted" {
		t.Fatalf("running turn's states = %v, last turn %+v", states, evs[n-2].Turn)
	}
	if exit := evs[n-1]; exit.Kind != agentapi.EventExit || !exit.Detached || exit.Error != "restarted" {
		t.Fatalf("running conversation's exit = %+v", exit)
	}
	if ie := idle.all(); len(ie) != 1 || ie[0].Kind != agentapi.EventExit || ie[0].Detached {
		t.Fatalf("idle conversation's events = %+v", ie)
	}
	h.fc.mu.Lock()
	stopped := h.fc.stopped
	h.fc.mu.Unlock()
	if stopped != 1 || h.p.RuntimeStalls() != 0 {
		t.Fatalf("CLI stops = %d, stalls = %d", stopped, h.p.RuntimeStalls())
	}
	if _, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-3", Workdir: "/work", Events: &recSink{}}); err != nil {
		t.Fatal(err)
	}
	if started, _ := h.fc.counts(); started != 2 {
		t.Fatalf("CLI starts after the restart = %d", started)
	}
}

// With no CLI running a restart does nothing.
func TestWebRestartRuntimeWithoutACLIDoesNothing(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	if err := p.RestartRuntime(context.Background(), "restarted"); err != nil {
		t.Fatal(err)
	}
	if started, _ := fc.counts(); started != 0 {
		t.Fatalf("CLI starts = %d", started)
	}
}
