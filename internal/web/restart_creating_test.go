package web

import (
	"context"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// A restart when idle waits for a Thread that is being made, which no list has
// yet. It would end the creation: a run of a routine is not made again, so a
// one-time routine would be used up.
func TestAnIdleRestartWaitsForAThreadThatIsBeingMade(t *testing.T) {
	t.Parallel()
	for name, begin := range map[string]func(t *testing.T, m *Manager, project string){
		"a run of a routine": func(t *testing.T, m *Manager, project string) {
			r := mustRoutine(t, m, project, hourly("Tonight"))
			_, err := m.features.routines.Fire(r.ID, nil)
			noErr(t, err)
		},
		"the owner's": func(t *testing.T, m *Manager, project string) {
			go func() {
				if _, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Prompt: "go"}); err != nil {
					t.Errorf("create: %v", err)
				}
			}()
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			prov := agenttest.NewProvider("fake", allCaps)
			prov.SetModels(routineModels, nil)
			opening, open := make(chan struct{}, 1), make(chan struct{})
			prov.SetOpenWait(func(ctx context.Context, _ agentapi.OpenRequest) error {
				opening <- struct{}{}
				select {
				case <-open:
					return nil
				case <-ctx.Done():
					return ctx.Err()
				}
			})
			_, w, _ := fakeBinary(t, "v1.0.0")
			m := NewManager(openTestStore(t), []agentapi.Provider{prov})
			m.binary = w
			noErr(t, m.Start(context.Background()))
			t.Cleanup(func() { _ = m.Shutdown(context.Background()) })
			begin(t, m, addProject(t, m, t.TempDir()))
			within(t, "the open of the new Thread", opening)

			st, err := m.RequestRestart(t.Context(), false)
			noErr(t, err)
			if st.Restart != restartPending {
				t.Fatalf("restart = %q while a Thread is being made", st.Restart)
			}
			// The daemon asks once more, for what began after the request.
			if stopped, _ := m.shutdownForRestart(t.Context(), false); stopped {
				t.Fatal("the service stopped while a Thread is being made")
			}
			close(open)
			var made SessionSummary
			waitUntil(t, "the new Thread's prompt", func() bool {
				for _, s := range m.List() {
					made = s
				}
				return prov.Last() != nil && len(prov.Last().Sends()) == 1
			})
			quiet(m, made.ID)
			convOf(t, prov, made).EmitTurn(agentapi.TurnWorking, "")
			if w.status().Restart != restartPending {
				t.Fatalf("restart = %q while the new Thread works", w.status().Restart)
			}
			convOf(t, prov, made).EmitTurn(agentapi.TurnCompleted, "")
			waitUntil(t, "the restart", func() bool { m.tryRestart(); return w.status().Restart == restartRestarting })
		})
	}
}
