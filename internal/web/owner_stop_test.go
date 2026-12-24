package web

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"sync/atomic"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// stopSeqOf is the Thread's count of stops: one more for each stop uam made,
// its abort of a turn the provider started included.
func stopSeqOf(m *Manager, id string) uint64 {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sessions[id].stop.seq
}

// After the owner's Stop, a turn the provider starts by itself (a background
// shell it tracks ended) is stopped at once and recorded; the owner's next
// message starts a turn as usual.
func TestOwnerStopAbortsATurnTheProviderStartsItself(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name string
		live bool
	}{{"stop turn", true}, {"stop thread", false}} {
		t.Run(tc.name, func(t *testing.T) {
			m, prov, _ := newTestManager(t)
			sum, conv := busySession(t, m, prov)
			if !tc.live {
				conv.EmitTurn(agentapi.TurnCompleted, "")
				conv.EmitSubagent(agentapi.Subagent{ID: "worker", Status: agentapi.SubagentRunning})
			}
			if _, err := m.Cancel(sum.ID); err != nil {
				t.Fatal(err)
			}
			if tc.live {
				conv.EmitTurn(agentapi.TurnCancelled, "")
			}
			stops := conv.Cancels()
			if got := mustSummary(t, m, sum.ID); got.State != StateCancelled || got.StopReason != stopOwner {
				t.Fatalf("after Stop = %s (%s)", got.State, got.StopReason)
			}

			conv.EmitTurn(agentapi.TurnWorking, "") // the provider's own turn
			waitUntil(t, "the turn's abort", func() bool { return conv.Cancels() == stops+1 })
			conv.EmitTurn(agentapi.TurnCancelled, "")
			got := detail(t, m, sum.ID)
			if got.State != StateCancelled || got.StopReason != stopOwner || got.StateDetail != uninvitedStopDetail {
				t.Fatalf("after the provider's turn = %s (%s) %q", got.State, got.StopReason, got.StateDetail)
			}
			if !slices.ContainsFunc(got.Items, func(it agentapi.Item) bool { return it.Kind == agentapi.ItemNotice && it.Text == uninvitedStopDetail }) {
				t.Fatalf("no record of the stopped turn: %+v", got.Items)
			}
			if len(conv.Sends()) != 1 {
				t.Fatalf("sends = %v", conv.Sends())
			}

			// A second one is stopped too; the owner's message is not.
			conv.EmitTurn(agentapi.TurnWorking, "")
			waitUntil(t, "the second abort", func() bool { return conv.Cancels() == stops+2 })
			conv.EmitTurn(agentapi.TurnCancelled, "")
			mustSubmit(t, m, sum.ID, "carry on", mustUUID(t), ModeSend, SubmissionAccepted)
			conv.EmitTurn(agentapi.TurnWorking, "")
			conv.EmitTurn(agentapi.TurnCompleted, "")
			seq := stopSeqOf(m, sum.ID)
			conv.EmitTurn(agentapi.TurnWorking, "") // the owner let it go on
			if got := mustSummary(t, m, sum.ID); got.State != StateWorking || stopSeqOf(m, sum.ID) != seq {
				t.Fatalf("after the owner's message = %s, stopped again %v", got.State, stopSeqOf(m, sum.ID) != seq)
			}
		})
	}
}

// Only the owner's Stop holds the Thread: a limit's stop leaves the
// provider's later turns to the limit's own checks, and a prompt the
// provider surely refused leaves the owner's Stop standing.
func TestOwnerStopLatchScope(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	if _, err := m.cancelBecause(sum.ID, stopTimeLimit, "time limit"); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnCancelled, "")
	seq := stopSeqOf(m, sum.ID)
	conv.EmitTurn(agentapi.TurnWorking, "")
	if stopSeqOf(m, sum.ID) != seq {
		t.Fatal("a time-limit stop aborted the provider's next turn")
	}
	conv.EmitTurn(agentapi.TurnCompleted, "")

	sum, conv = busySession(t, m, prov)
	if _, err := m.Cancel(sum.ID); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnCancelled, "")
	stops := conv.Cancels()
	conv.SetSendHook(func(context.Context, string) error { return errors.New("refused") })
	mustSubmit(t, m, sum.ID, "lost", mustUUID(t), ModeSend, SubmissionRejected)
	conv.EmitTurn(agentapi.TurnWorking, "")
	waitUntil(t, "the abort after a refused prompt", func() bool { return conv.Cancels() == stops+1 })
}

// Nothing of uam's own starts a turn in a Thread the owner stopped: another
// Thread's message and a wake wait in a paused queue until the owner
// resumes it.
func TestOwnerStopHoldsTurnsUamWouldStart(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	if _, err := m.Cancel(sum.ID); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnCancelled, "")
	m.mu.Lock()
	s := m.sessions[sum.ID]
	s.family.childNotes = append(s.family.childNotes, store.WebChildNote{Text: "uam thread: done", Wake: true})
	s.queue.prompts = append(s.queue.prompts, QueuedPrompt{RequestID: wakeRequestPrefix + mustUUID(t), Text: wakePrompt, QueuedAt: m.now(),
		Settings: PromptSettings{Model: s.model, Effort: s.effort, ContextSize: cmp.Or(s.contextSize, "default")}})
	m.kickDrainLocked(s)
	m.mu.Unlock()
	waitUntil(t, "the held queue", func() bool { return detail(t, m, sum.ID).QueuePaused })
	if got := mustSummary(t, m, sum.ID); got.Queued != 1 || got.State != StateCancelled || len(conv.Sends()) != 1 {
		t.Fatalf("held = %d queued, %s, sends %v", got.Queued, got.State, conv.Sends())
	}
	if err := m.ResumeQueue(sum.ID); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the resumed wake", func() bool { return len(conv.Sends()) == 2 })
	seq := stopSeqOf(m, sum.ID)
	conv.EmitTurn(agentapi.TurnWorking, "")
	if got := mustSummary(t, m, sum.ID); got.State != StateWorking || stopSeqOf(m, sum.ID) != seq {
		t.Fatalf("resumed = %s, stopped again %v", got.State, stopSeqOf(m, sum.ID) != seq)
	}
}

// Resuming the queue lifts the owner's Stop only when its prompt is sent: a
// refused one leaves the Thread stopped.
func TestOwnerStopStaysWhenTheResumedPromptIsRefused(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	if _, err := m.Cancel(sum.ID); err != nil {
		t.Fatal(err)
	}
	conv.EmitTurn(agentapi.TurnCancelled, "")
	m.mu.Lock()
	s := m.sessions[sum.ID]
	s.family.childNotes = append(s.family.childNotes, store.WebChildNote{Text: "uam thread: done", Wake: true})
	s.queue.prompts = append(s.queue.prompts, QueuedPrompt{RequestID: wakeRequestPrefix + mustUUID(t), Text: wakePrompt, QueuedAt: m.now(),
		Settings: PromptSettings{Model: s.model, Effort: s.effort, ContextSize: cmp.Or(s.contextSize, "default")}})
	m.kickDrainLocked(s)
	m.mu.Unlock()
	waitUntil(t, "the held queue", func() bool { return detail(t, m, sum.ID).QueuePaused })
	var refused atomic.Int32
	conv.SetSendHook(func(context.Context, string) error {
		refused.Add(1)
		return errors.New("refused")
	})
	if err := m.ResumeQueue(sum.ID); err != nil {
		t.Fatal(err)
	}
	waitUntil(t, "the refused send", func() bool { return refused.Load() == 1 })
	waitUntil(t, "the drain to settle", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return s.queue.sending == nil
	})
	stops := conv.Cancels()
	conv.EmitTurn(agentapi.TurnWorking, "")
	waitUntil(t, "the abort after a refused resumed prompt", func() bool { return conv.Cancels() == stops+1 })
}
