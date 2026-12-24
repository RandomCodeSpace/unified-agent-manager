package web

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// The edit is on disk before it is reported, as a queued prompt is: a service
// that dies right after never sends the old words.
func TestEditQueuedIsSavedBeforeItIsReported(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, _ := busySession(t, m, prov)
	id := mustUUID(t)
	mustSubmit(t, m, sum.ID, "old words", id, ModeQueue, SubmissionQueued)
	if err := m.EditQueued(sum.ID, id, "new words"); err != nil {
		t.Fatal(err)
	}
	// Read with no flush in between, as a kill would leave it.
	rec, _ := loadRecord(t, st, prov.Name(), sum.ID)
	if saved := string(rec.Web.Queue); !strings.Contains(saved, "new words") || strings.Contains(saved, "old words") {
		t.Fatalf("saved queue after the edit = %s", saved)
	}
	// An edit that cannot be saved is refused and the prompt keeps its words.
	dir := filepath.Dir(st.Path())
	if err := os.Chmod(dir, 0o500); err != nil {
		t.Fatal(err)
	}
	err := m.EditQueued(sum.ID, id, "never saved")
	if chmodErr := os.Chmod(dir, 0o700); chmodErr != nil {
		t.Fatal(chmodErr)
	}
	if statusOf(err) != http.StatusServiceUnavailable {
		t.Fatalf("edit that could not be saved = %v, want 503", err)
	}
	if d := detail(t, m, sum.ID); queueTexts(d) != "new words" {
		t.Fatalf("queue after the refused edit = %+v", d.Queue)
	}
	if err := m.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	prov2 := agenttest.NewProvider("fake", allCaps)
	prov2.AddConversation(sum.ConversationID, nil)
	if d := detail(t, startManager(t, st, prov2), sum.ID); queueTexts(d) != "new words" {
		t.Fatalf("queue after the restart = %+v", d.Queue)
	}
}

func TestEditQueuedReplacesTheOwnersTextWhereItWaits(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	first, second := mustUUID(t), mustUUID(t)
	mustSubmit(t, m, sum.ID, "first", first, ModeQueue, SubmissionQueued)
	mustSubmit(t, m, sum.ID, "second", second, ModeQueue, SubmissionQueued)
	if err := m.EditQueued(sum.ID, first, "first, edited"); err != nil {
		t.Fatal(err)
	}
	if d := detail(t, m, sum.ID); queueTexts(d) != "first, edited,second" || d.Queue[0].RequestID != first {
		t.Fatalf("queue after edit = %+v", d.Queue)
	}
	for name, tc := range map[string]struct {
		id, text string
		status   int
	}{
		"empty":     {first, "  ", http.StatusBadRequest},
		"oversized": {first, strings.Repeat("x", maxPromptBytes+1), http.StatusRequestEntityTooLarge},
		"unknown":   {mustUUID(t), "x", http.StatusNotFound},
	} {
		if err := m.EditQueued(sum.ID, tc.id, tc.text); statusOf(err) != tc.status {
			t.Fatalf("%s edit = %v, want %d", name, err, tc.status)
		}
	}
	// Another Thread's message is not the owner's to reword.
	m.mu.Lock()
	m.sessions[sum.ID].queue.prompts[1].From = &store.TurnPeer{}
	m.mu.Unlock()
	if err := m.EditQueued(sum.ID, second, "reworded"); statusOf(err) != http.StatusConflict {
		t.Fatalf("edit of a peer message = %v, want 409", err)
	}
	if d := detail(t, m, sum.ID); queueTexts(d) != "first, edited,second" {
		t.Fatalf("refused edits changed the queue: %+v", d.Queue)
	}
	// The next turn gets the edited text; once sent it can no longer be edited.
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitLastSubmission(t, m, sum.ID, first)
	if sends := conv.Sends(); sends[len(sends)-1] != "first, edited" {
		t.Fatalf("sent = %q", sends)
	}
	if err := m.EditQueued(sum.ID, first, "too late"); statusOf(err) != http.StatusConflict {
		t.Fatalf("edit of a sent prompt = %v, want 409", err)
	}
}
