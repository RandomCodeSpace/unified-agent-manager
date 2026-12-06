package web

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestLimitStopLeavesSpawnedThreadsRunning(t *testing.T) {
	t.Parallel()
	for _, cause := range []string{stopBudget, stopTimeLimit} {
		t.Run(cause, func(t *testing.T) {
			m, prov, _ := newTestManager(t)
			root, parent := busySession(t, m, prov)
			child, worker := busySession(t, m, prov)
			m.mu.Lock()
			m.sessions[child.ID].spawnedBy = root.ID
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
			delete(m.sessions[root.ID].subIdx, "worker")
			m.sessions[root.ID].subagents = nil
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
		r := store.WebRoutine{MaxMinutes: 1, Runs: []store.WebRoutineRun{{TaskID: root.ID}}}
		now := m.now()
		run := activeRun{taskID: root.ID, started: now.Add(-time.Minute)}
		if _, _, stop := m.runOutcome(&r, &run, now); !stop {
			t.Fatal("deadline did not request Stop")
		}
		_, _ = m.cancelBecause(root.ID, stopTimeLimit, "time limit")
		if calls != len(tasks) {
			t.Errorf("provider re-reads %d, want %d", calls, len(tasks))
		}
		if end, _, _ := m.runOutcome(&r, &run, now); end != RunTimeLimit {
			t.Errorf("deadline outcome %q", end)
		}
		r.Runs[0].Outcome = RunTimeLimit
		if m.lastRunBusy(&r) {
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
		m.sessions[child.ID].spawnedBy = root.ID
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
	m.sessions[child.ID].spawnedBy = root.ID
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
		m.sessions[child.ID].spawnedBy = root.ID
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
