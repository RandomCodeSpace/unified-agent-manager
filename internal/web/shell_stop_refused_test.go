package web

import (
	"context"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// A shell the provider refuses to stop while listing it as running is said
// so, once, and then no longer counts as running work.
func TestStopThreadSaysAShellCannotBeStopped(t *testing.T) {
	t.Parallel()
	m, _, _, root, _, wrapped := commandManager(t)
	m.mu.Lock()
	m.backgroundTasksLocked(m.sessions[root.ID], agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "shell", Status: "running"}}})
	m.mu.Unlock()
	calls := 0
	wrapped.shell = func(context.Context, string) (agentapi.BackgroundTasks, error) {
		calls++
		return agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "shell", Status: "running", StopRefused: true}}}, agentapi.ErrBackgroundTaskStopRefused
	}
	// What was seen, a refusal, and not how the shell was started.
	if _, err := m.Cancel(root.ID); err == nil || !strings.Contains(err.Error(), msgShellStopRefused) || strings.Contains(err.Error(), "detached") {
		t.Fatalf("Stop thread = %v", err)
	}
	got := detail(t, m, root.ID)
	if got.BackgroundTasksRunning != 0 || got.BackgroundTasks == nil || len(got.BackgroundTasks.Tasks) != 1 || !got.BackgroundTasks.Tasks[0].StopRefused {
		t.Fatalf("after the refusal: %d running, %+v", got.BackgroundTasksRunning, got.BackgroundTasks)
	}
	if _, err := m.CancelBackgroundTask(root.ID, "shell"); err == nil || !strings.Contains(err.Error(), msgShellStopRefused) {
		t.Fatalf("stop one shell = %v", err)
	}
	if _, err := m.Cancel(root.ID); err == nil || !strings.Contains(err.Error(), "no turn is running") {
		t.Fatalf("second Stop thread = %v", err)
	}
	if calls != 1 {
		t.Fatalf("provider asked %d times", calls)
	}
}
