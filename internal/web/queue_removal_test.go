package web

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// removing takes reqID out of the queue of the Thread id and returns while
// that is still being saved, until saved is called, which returns the answer.
func removing(t *testing.T, m *Manager, id, reqID string) (saved func() error) {
	t.Helper()
	m.persistMu.Lock()
	removed := make(chan error, 1)
	go func() { removed <- m.CancelQueued(id, reqID) }()
	waitUntil(t, "the removal", func() bool {
		return !slices.ContainsFunc(detail(t, m, id).Queue, func(q QueuedPrompt) bool { return q.RequestID == reqID })
	})
	return func() error {
		m.persistMu.Unlock()
		return <-removed
	}
}

// pausedWith is an idle Thread whose paused queue holds the owner's message A.
func pausedWith(t *testing.T, m *Manager, id string) (reqID string) {
	t.Helper()
	reqID = mustUUID(t)
	setSession(m, id, func(s *webSession) {
		s.queue = []QueuedPrompt{{RequestID: reqID, Text: "A", QueuedAt: m.now(), Settings: PromptSettings{ContextSize: "default"}}}
		s.queuePaused = true
	})
	return reqID
}

// A message whose removal is not saved yet still counts as one that waits, as
// it is back when the save fails: a Thread that starts after this one, uam's
// own turns and a merge wait. They go once the removal is saved.
func TestAQueueIsNotEmptyBeforeItsRemovalIsSaved(t *testing.T) {
	t.Parallel()
	for _, full := range []bool{false, true} {
		t.Run(fmt.Sprintf("full=%t", full), func(t *testing.T) {
			t.Parallel()
			m, prov, st, project := limited(t, 0)
			first := launchNamed(t, m, project, "first", nil)
			waitWorks(t, m, first)
			after := launchNamed(t, m, project, "after", func(r *CreateRequest) { r.StartAfter = first.ID })
			a := mustUUID(t)
			mustSubmit(t, m, first.ID, "A", a, ModeQueue, SubmissionQueued)
			setSession(m, first.ID, func(s *webSession) { s.queuePaused = true })
			convOf(t, prov, first).EmitTurn(agentapi.TurnCompleted, "")
			if full {
				t.Cleanup(fillDisk(t, st))
			}
			saved := removing(t, m, first.ID, a)
			pause()
			blocked, open, waiting := "", false, mustSummary(t, m, after.ID).Waiting
			setSession(m, first.ID, func(s *webSession) { blocked, open = m.idleBlockedLocked(s), m.specAutoOpenLocked(s) })
			err := saved()
			if blocked != "prompts queued" || open || waiting.Thread != first.ID {
				t.Errorf("while it was saved: blocked %q, open for a step %t, the thread after it waits %+v", blocked, open, waiting)
			}
			if full {
				wantNoSpace(t, "Remove", err)
				if w := mustSummary(t, m, after.ID).Waiting; w.Thread != first.ID || len(sentIn(prov, after)) != 0 {
					t.Fatalf("with A back: waits %+v, sent %q", w, sentIn(prov, after))
				}
				return
			}
			noErr(t, err)
			waitUntil(t, "the thread after it", func() bool { return strings.Join(sentIn(prov, after), ",") == "after" })
			setSession(m, first.ID, func(s *webSession) { blocked, open = m.idleBlockedLocked(s), m.specAutoOpenLocked(s) })
			if blocked != "" || !open {
				t.Fatalf("once saved: blocked %q, open for a step %t", blocked, open)
			}
		})
	}
}

// The step that is due goes once the removal of the owner's message is saved,
// not before.
func TestASpecStepWaitsForARemovalToBeSaved(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: "/speckit-specify", RequestID: mustUUID(t)}); err != nil || sub.Status != SubmissionAccepted {
		t.Fatalf("prompt = %+v, %v", sub, err)
	}
	a := pausedWith(t, m, sum.ID)
	stepTurn(conv, "/speckit-specify", "speckit-specify", "Spec written.")
	waitSpec(t, m, sum.ID, "the step that is due", func(s *store.WebSpec) bool { return s.Pending != nil })
	saved := removing(t, m, sum.ID, a)
	pause()
	got := mustSummary(t, m, sum.ID)
	noErr(t, saved())
	if got.Queued != 0 || got.Sending || busy(got.State) {
		t.Fatalf("while the removal was saved = %+v", got)
	}
	if sends := waitLongSends(t, conv, 2); sends[1] != "/speckit-clarify" {
		t.Fatalf("sends = %q", sends)
	}
}

// A message sent while a removal is saved waits for what the queue is then.
func TestAMessageWaitsForARemovalToBeSaved(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	a := pausedWith(t, m, sum.ID)
	saved := removing(t, m, sum.ID, a)
	sent := make(chan Submission, 1)
	go func() {
		sub, _ := m.Submit(sum.ID, PromptRequest{Text: "C", RequestID: mustUUID(t), Mode: ModeQueue})
		sent <- sub
	}()
	pause()
	got := mustSummary(t, m, sum.ID)
	noErr(t, saved())
	if got.Sending || busy(got.State) || got.Queued != 0 {
		t.Fatalf("while the removal was saved = %+v", got)
	}
	if sub := <-sent; sub.Status != SubmissionAccepted || strings.Join(conv.Sends(), ",") != "C" {
		t.Fatalf("C = %+v, sends %q", sub, conv.Sends())
	}
}

// Start now and Send now act on the queue as it is once the removal is
// decided: on the message that is back, and on one behind it at its own place.
func TestSendAndStartNowWaitForARemovalToBeSaved(t *testing.T) {
	t.Parallel()
	press := func(m *Manager, id, reqID string) <-chan error {
		pressed := make(chan error, 1)
		go func() { pressed <- m.SteerQueued(id, reqID) }()
		return pressed
	}
	t.Run("Start now", func(t *testing.T) {
		t.Parallel()
		m, prov, st, project := limited(t, 1)
		first := launchNamed(t, m, project, "first", nil)
		waitWorks(t, m, first)
		waits := launchNamed(t, m, project, "waits", nil)
		id := detail(t, m, waits.ID).Queue[0].RequestID
		free := fillDisk(t, st)
		saved := removing(t, m, waits.ID, id)
		pressed := press(m, waits.ID, id)
		pause()
		wantNoSpace(t, "Remove", saved())
		if err := <-pressed; err != nil {
			t.Fatalf("Start now on the message that is back = %v", err)
		}
		free()
		_ = m.ResumeQueue(waits.ID) // it may have tried before there was space
		waitUntil(t, "the message", func() bool { return strings.Join(sentIn(prov, waits), ",") == "waits" })
	})
	t.Run("Send now", func(t *testing.T) {
		t.Parallel()
		m, prov, st := newTestManager(t)
		sum, conv, ids := sendNowSession(t, m, prov, "A", "B")
		fillDisk(t, st)
		saved := removing(t, m, sum.ID, ids[0])
		pressed := press(m, sum.ID, ids[1])
		pause()
		sending := mustSummary(t, m, sum.ID).Sending
		wantNoSpace(t, "Remove", saved())
		if err := <-pressed; statusOf(err) != http.StatusServiceUnavailable {
			t.Fatalf("Send now = %v", err)
		}
		if d := detail(t, m, sum.ID); sending || queueTexts(d) != "A,B" || len(conv.Steers()) != 0 {
			t.Fatalf("sent before the removal was saved %t, queue %q, steers %q", sending, queueTexts(d), conv.Steers())
		}
	})
}
