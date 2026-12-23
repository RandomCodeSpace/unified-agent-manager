package web

import (
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// fillDisk leaves the disk of st's folder without space until the returned
// func is called.
func fillDisk(t *testing.T, st *store.Store) (free func()) {
	t.Helper()
	free = atomicfile.FailWrites(filepath.Dir(st.Path()), syscall.ENOSPC)
	t.Cleanup(free)
	return free
}

// wantNoSpace checks that err is an answer which says that the disk is full.
func wantNoSpace(t *testing.T, what string, err error) {
	t.Helper()
	if err == nil || !strings.Contains(err.Error(), "no space left on device") {
		t.Fatalf("%s on a full disk = %v; want the reason", what, err)
	}
}

// On a full disk nothing that was saved is lost, each change that cannot be
// saved says so, and the page shows the reason. With space again the service
// goes on, without a restart.
func TestAFullDiskLosesNothing(t *testing.T) {
	t.Parallel()
	m, prov, st, project := newRoutineManager(t)
	sum, conv := busySession(t, m, prov)
	mustSubmit(t, m, sum.ID, "A", mustUUID(t), ModeQueue, SubmissionQueued)
	mustRoutine(t, m, project, hourly("Night check"))
	_, err := m.UpdateSettings(SettingsPatch{ThreadLimit: new(3)})
	noErr(t, err)
	noErr(t, m.flush())
	good, err := os.ReadFile(st.Path())
	noErr(t, err)

	free := fillDisk(t, st)
	_, err = m.UpdateSettings(SettingsPatch{ThreadLimit: new(5)})
	wantNoSpace(t, "a setting", err)
	if n := m.Settings().ThreadLimit; n != 3 {
		t.Fatalf("limit = %d after a failed save", n)
	}
	_, err = m.Submit(sum.ID, PromptRequest{Text: "B", RequestID: mustUUID(t), Mode: ModeQueue})
	wantNoSpace(t, "a queued message", err)
	_, err = m.CreateRoutine(project, hourly("Second"))
	wantNoSpace(t, "a routine", err)
	_, err = m.Create(CreateRequest{Provider: "fake", ProjectID: project, Prompt: "new", RequestID: mustUUID(t)})
	wantNoSpace(t, "a new Thread", err)
	// The turn ends, and its queue's message cannot be reserved: it is not
	// sent, and waits.
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the message back in the queue", func() bool {
		d := detail(t, m, sum.ID)
		return queueTexts(d) == "A" && d.QueuePaused
	})
	if sent := conv.Sends(); len(sent) != 1 {
		t.Fatalf("sent %q without a record", sent)
	}
	if got := saveError(m); !strings.Contains(got, "no space left on device") {
		t.Fatalf("the page is told %q", got)
	}
	if got, err := os.ReadFile(st.Path()); err != nil || string(got) != string(good) {
		t.Fatalf("the state file changed on a full disk (%v)", err)
	}
	if left, _ := filepath.Glob(filepath.Join(filepath.Dir(st.Path()), "*.tmp*")); len(left) != 0 {
		t.Fatalf("temporary files left: %q", left)
	}
	// A crash now loses only what came after the last good save.
	copied := crashCopy(t, st)

	free()
	noErr(t, m.ResumeQueue(sum.ID))
	waitUntil(t, "the message", func() bool { return strings.Join(conv.Sends(), ",") == "first,A" })
	waitUntil(t, "a good save", func() bool { return saveError(m) == "" })
	_, err = m.UpdateSettings(SettingsPatch{ThreadLimit: new(5)})
	noErr(t, err)

	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(sum.ConversationID, nil)
	next := startManager(t, copied, p)
	if d := detail(t, next, sum.ID); queueTexts(d) != "A" || d.State != StateInterrupted || next.Settings().ThreadLimit != 3 || len(next.AllRoutines()) != 1 {
		t.Fatalf("after a crash: queue %q, state %s, limit %d, %d routines", queueTexts(d), d.State, next.Settings().ThreadLimit, len(next.AllRoutines()))
	}
}

func saveError(m *Manager) string {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.saveError
}
