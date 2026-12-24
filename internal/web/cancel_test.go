package web

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/routines"
)

func TestLimitStopLeavesSpawnedThreadsRunning(t *testing.T) {
	t.Parallel()
	for _, cause := range []string{stopBudget, stopTimeLimit} {
		t.Run(cause, func(t *testing.T) {
			m, prov, _ := newTestManager(t)
			root, parent := busySession(t, m, prov)
			child, worker := busySession(t, m, prov)
			m.mu.Lock()
			m.sessions[child.ID].origin.spawnedBy = root.ID
			m.mu.Unlock()
			if _, err := m.cancelBecause(root.ID, cause, "limit reached"); err != nil {
				t.Fatal(err)
			}
			if parent.Cancels() != 1 || worker.Cancels() != 0 {
				t.Fatalf("parent cancels %d, child cancels %d", parent.Cancels(), worker.Cancels())
			}
		})
	}
}

func TestStopAcceptsAlreadyEndedWork(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name        string
		providerErr error
		wantErr     bool
	}{
		{"inactive", agentapi.ErrBackgroundTaskInactive, false},
		{"missing", agentapi.ErrBackgroundTaskNotFound, false},
		{"rpc failure", errors.New("RPC failed"), true},
		{"refused while still running", agentapi.ErrBackgroundTaskInactive, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m, _, _, root, _, wrapped := commandManager(t)
			m.mu.Lock()
			m.backgroundTasksLocked(m.sessions[root.ID], agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "shell", Status: "running"}}})
			m.mu.Unlock()
			wrapped.shell = func(context.Context, string) (agentapi.BackgroundTasks, error) {
				after := agentapi.BackgroundTasks{Known: true}
				if tc.name == "refused while still running" {
					after.Tasks = []agentapi.BackgroundTask{{ID: "shell", Status: "running"}}
				}
				return after, tc.providerErr
			}
			if _, err := m.Cancel(root.ID); (err != nil) != tc.wantErr {
				t.Fatalf("Stop returned %v", err)
			}
		})
	}
	t.Run("subagent disappears during cancel", func(t *testing.T) {
		m, prov, _ := newTestManager(t)
		root, conv := createSession(t, m, prov)
		conv.EmitSubagent(agentapi.Subagent{ID: "worker", Status: agentapi.SubagentRunning})
		conv.SetCancelSubagentHook(func(context.Context, string) error {
			m.mu.Lock()
			delete(m.sessions[root.ID].subagents.index, "worker")
			m.sessions[root.ID].subagents.all = nil
			m.mu.Unlock()
			return errors.New("already gone")
		})
		if _, err := m.Cancel(root.ID); err != nil {
			t.Fatal(err)
		}
	})
}

func TestRoutineDeadlineWithUnknownShells(t *testing.T) {
	t.Parallel()
	for _, tasks := range [][]agentapi.BackgroundTask{nil, {{ID: "old", Status: "running"}}} {
		m, _, _, root, _, wrapped := commandManager(t)
		m.mu.Lock()
		m.backgroundTasksLocked(m.sessions[root.ID], agentapi.BackgroundTasks{Tasks: tasks})
		m.mu.Unlock()
		calls := 0
		wrapped.shell = func(context.Context, string) (agentapi.BackgroundTasks, error) {
			calls++
			return agentapi.BackgroundTasks{Tasks: tasks}, errors.New("list unavailable")
		}
		now := m.now()
		state := func(limited bool) routines.ThreadState {
			return core{m}.RunProgress(routines.Run{Thread: root.ID, Now: now, Started: now.Add(-time.Minute), Limit: time.Minute, Limited: limited}).State
		}
		if got := state(false); got != routines.ThreadWorks {
			t.Fatalf("at the deadline: %v", got)
		}
		_ = core{m}.StopRun(root.ID, "time limit")
		if calls != len(tasks) {
			t.Errorf("provider re-reads %d, want %d", calls, len(tasks))
		}
		// The end of a run that was stopped at its limit.
		switch got := state(true); got {
		case routines.ThreadDone, routines.ThreadStopped, routines.ThreadUnsent:
		default:
			t.Errorf("after the deadline: %v", got)
		}
		if (core{m}).RunThread(root.ID, true).Busy {
			t.Error("stale shell list blocks next run")
		}
	}
}

func TestLiveStopPreservesDetachedWork(t *testing.T) {
	t.Parallel()
	m, _, _, root, conv, wrapped := commandManager(t)
	conv.EmitSubagent(agentapi.Subagent{ID: "detached", Status: agentapi.SubagentRunning})
	m.mu.Lock()
	m.backgroundTasksLocked(m.sessions[root.ID], agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "server", Status: "running"}}})
	m.mu.Unlock()
	conv.EmitTurn(agentapi.TurnCompleted, "")
	mustSubmit(t, m, root.ID, "next", mustUUID(t), ModeSend, SubmissionAccepted)
	shells := 0
	wrapped.shell = func(context.Context, string) (agentapi.BackgroundTasks, error) {
		shells++
		return agentapi.BackgroundTasks{Known: true}, nil
	}
	if _, err := m.Cancel(root.ID); err != nil {
		t.Fatal(err)
	}
	if conv.Cancels() != 1 || len(conv.SubagentCancels()) != 0 || shells != 0 {
		t.Fatalf("foreground %d, detached subagents %v, shells %d", conv.Cancels(), conv.SubagentCancels(), shells)
	}
}

func TestOwnerStopJoinsConcurrentChildren(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	root, parent := busySession(t, m, prov)
	entered := make(chan struct{}, 2)
	release := make(chan struct{})
	for range 2 {
		child, conv := busySession(t, m, prov)
		m.mu.Lock()
		m.sessions[child.ID].origin.spawnedBy = root.ID
		m.mu.Unlock()
		conv.SetCancelHook(func(context.Context) error {
			if parent.Cancels() != 1 {
				t.Error("child stopped before parent")
			}
			entered <- struct{}{}
			<-release
			return nil
		})
	}
	done := make(chan error, 1)
	go func() { _, err := m.Cancel(root.ID); done <- err }()
	for range 2 {
		select {
		case <-entered:
		case <-time.After(time.Second):
			close(release)
			err := <-done
			t.Fatalf("sibling stop waited for the first to finish (Cancel: %v)", err)
		}
	}
	select {
	case err := <-done:
		close(release)
		t.Fatalf("Stop returned before children finished (Cancel: %v)", err)
	default:
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestOwnerStopPreservesReopeningCreatorState(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	root, _ := createSession(t, m, prov)
	child, conv := busySession(t, m, prov)
	m.mu.Lock()
	s := m.sessions[root.ID]
	s.opening = make(chan struct{})
	m.sessions[child.ID].origin.spawnedBy = root.ID
	base := s.base
	m.mu.Unlock()
	_, err := m.Cancel(root.ID)
	m.mu.Lock()
	got := s.base
	m.finishOpeningLocked(s)
	m.mu.Unlock()
	if err != nil || conv.Cancels() != 1 || got != base {
		t.Fatalf("reopening base %q, want %q; child cancels %d, stop %v", got, base, conv.Cancels(), err)
	}
}

func TestStoppedAndCountedShellsAgree(t *testing.T) {
	t.Parallel()
	m, _, _, root, _, wrapped := commandManager(t)
	snapshot := agentapi.BackgroundTasks{Known: true}
	for _, status := range []string{"running", "idle", "completed", "failed", "cancelled"} {
		snapshot.Tasks = append(snapshot.Tasks, agentapi.BackgroundTask{ID: status, Status: status})
	}
	m.mu.Lock()
	m.backgroundTasksLocked(m.sessions[root.ID], snapshot)
	count := m.sessions[root.ID].runningBackgroundTasks()
	m.mu.Unlock()
	calls := 0
	wrapped.shell = func(context.Context, string) (agentapi.BackgroundTasks, error) {
		calls++
		return snapshot, nil
	}
	if _, err := m.Cancel(root.ID); err != nil || count != calls {
		t.Fatalf("counted %d, stopped %d, error %v", count, calls, err)
	}
}

// A child's stop that panics fails the owner's Stop; it does not end uam,
// and the others are still stopped.
func TestOwnerStopSurvivesAPanickingChild(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	root, _ := busySession(t, m, prov)
	var calm interface{ Cancels() int }
	for i := range 2 {
		child, conv := busySession(t, m, prov)
		m.mu.Lock()
		m.sessions[child.ID].origin.spawnedBy = root.ID
		m.mu.Unlock()
		if i == 0 {
			conv.SetCancelHook(func(context.Context) error { panic("child cancel") })
		} else {
			calm = conv
		}
	}
	if _, err := m.Cancel(root.ID); err == nil {
		t.Fatal("Stop with a panicking child returned no error")
	}
	if calm.Cancels() != 1 {
		t.Fatalf("the other child was cancelled %d times", calm.Cancels())
	}
}

// TestStopReplyPrecedesTheBackgroundSubagentEnd covers the owner's Stop while
// a background subagent waits on permission after its turn completed. The
// reply is read before the provider ends the subagent, and the session frame
// that ends it keeps the reply's updated_at: a subagent's end is not Thread
// activity. Only that later frame says no subagent runs, so a browser must
// not apply the reply over it.
func TestStopReplyPrecedesTheBackgroundSubagentEnd(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	mustSubmit(t, m, sum.ID, "delegate", mustUUID(t), ModeSend, SubmissionAccepted)
	conv.EmitSubagent(agentapi.Subagent{ID: "guard", Status: agentapi.SubagentRunning, Background: true})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	ask := agentapi.Interaction{ID: "ask", Kind: agentapi.InteractionPermission, Title: "Run shell command", AgentID: "guard", State: agentapi.InteractionPending}
	conv.EmitInteraction(ask)
	sub, _, err := m.Subscribe(sum.ID)
	if err != nil {
		t.Fatal(err)
	}
	// Copilot's abort withdraws the request at once and ends the subagent later.
	conv.SetCancelHook(func(context.Context) error {
		expired := ask
		expired.State, expired.Resolution = agentapi.InteractionExpired, "Cancelled"
		conv.EmitInteraction(expired)
		return nil
	})
	reply, err := m.Cancel(sum.ID)
	if err != nil {
		t.Fatal(err)
	}
	if reply.State != StateCompleted || reply.SubagentsRunning != 1 {
		t.Fatalf("Stop reply = %s with %d subagents running, want completed with the subagent still running", reply.State, reply.SubagentsRunning)
	}
	conv.EmitSubagent(agentapi.Subagent{ID: "guard", Status: agentapi.SubagentCancelled, Background: true})
	last := nextSession(t, sub)
	for last.SubagentsRunning != 0 {
		last = nextSession(t, sub)
	}
	if last.State != StateCompleted || !last.UpdatedAt.Equal(reply.UpdatedAt) {
		t.Fatalf("frame after the subagent's end = %s at %v, want completed at the reply's %v", last.State, last.UpdatedAt, reply.UpdatedAt)
	}
	if d := detail(t, m, sum.ID); d.SubagentsRunning != 0 || d.State != StateCompleted {
		t.Fatalf("detail = %s with %d subagents running", d.State, d.SubagentsRunning)
	}
}

// The owner's Stop between the turns of a wrap-up ends it with uam's facts
// alone, and no wrap-up prompt goes.
func TestStopEndsAWrapUpBetweenItsTurns(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	s := budgetSession(t, m, sum.ID)
	m.mu.Lock()
	s.budget.wrap = &budgetWrap{why: "Stopped at its budget"}
	m.mu.Unlock()
	_, err := m.Cancel(sum.ID)
	noErr(t, err)
	waitUntil(t, "the handoff", func() bool { return detail(t, m, sum.ID).Handoff != nil })
	if d := detail(t, m, sum.ID); d.Handoff.NoReply != "you stopped the wrap-up" || d.StopReason != stopOwner || conv.Cancels() != 0 || len(conv.Sends()) != 0 {
		t.Fatalf("handoff %+v, stopped by %q, cancels %d, sends %v", d.Handoff, d.StopReason, conv.Cancels(), conv.Sends())
	}
}

// A Stop that cannot end a subagent says so, and the Thread stays stopped.
func TestStopTellsOfASubagentThatStillRuns(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	conv.EmitSubagent(agentapi.Subagent{ID: "worker", Status: agentapi.SubagentRunning})
	conv.SetCancelSubagentHook(func(context.Context, string) error { return errors.New("provider refused") })
	if _, err := m.Cancel(sum.ID); err == nil || !strings.Contains(err.Error(), "provider refused") {
		t.Fatalf("Stop = %v", err)
	}
	if !turnIsStopped(m, sum.ID, conv) {
		t.Fatal("the failed cancel lifted the Stop")
	}
}

// A Thread that was settled or deleted as its Stop waited has nothing to stop.
func TestStopOfAThreadPutAwayDoesNothing(t *testing.T) {
	t.Parallel()
	for name, change := range map[string]func(*webSession){
		"settled": func(s *webSession) { s.stage = StageSettled },
		"deleted": func(s *webSession) { s.removed = true },
	} {
		t.Run(name, func(t *testing.T) {
			m, prov, _ := newTestManager(t)
			sum, conv := busySession(t, m, prov)
			s := budgetSession(t, m, sum.ID)
			m.mu.Lock()
			change(s)
			m.mu.Unlock()
			if stopped, err := m.stopThread(s, stopOwner, "", true); stopped || err != nil || conv.Cancels() != 0 || m.stopMarkOf(s) != 0 {
				t.Fatalf("stopped %t, %v, cancels %d", stopped, err, conv.Cancels())
			}
		})
	}
}
