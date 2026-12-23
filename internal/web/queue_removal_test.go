package web

import (
	"context"
	"fmt"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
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
		waitUntil(t, "the message", func() bool {
			_ = m.ResumeQueue(waits.ID) // it may have tried before there was space
			return strings.Join(sentIn(prov, waits), ",") == "waits"
		})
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

// A message whose removal cannot be saved is back as it was: the Thread was not
// settled meanwhile, and the message still has its upload, however old that is.
func TestAMessageThatIsBackKeepsItsThreadAndUploads(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, _ := createSession(t, m, prov)
	att := mustUpload(t, m, sum.ID, "log.txt", []byte("LOG"))
	a := pausedWith(t, m, sum.ID)
	setSession(m, sum.ID, func(s *webSession) {
		s.queue[0].Attachments = []agentapi.Attachment{att}
		s.uploads[att.ID].CreatedAt = time.Now().Add(-uploadExpiry - time.Minute)
	})
	held := func() (held bool) {
		setSession(m, sum.ID, func(s *webSession) { held = s.uploads[att.ID] != nil })
		return held
	}
	free := fillDisk(t, st)
	saved := removing(t, m, sum.ID, a)
	settled := make(chan error, 1)
	go func() {
		_, err := m.Settle(sum.ID)
		settled <- err
	}()
	pause()
	m.sweepUploads()
	wantNoSpace(t, "Remove", saved())
	if err := <-settled; statusOf(err) != http.StatusConflict {
		t.Errorf("Settle while the removal was saved = %v", err)
	}
	if d := detail(t, m, sum.ID); queueTexts(d) != "A" || d.Stage != StageActive || !held() {
		t.Fatalf("queue %q, stage %q, its upload is here %t", queueTexts(d), d.Stage, held())
	}
	free()
	noErr(t, m.CancelQueued(sum.ID, a))
	if m.sweepUploads(); held() {
		t.Fatal("the upload of a removed message stays")
	}
	_, err := m.Settle(sum.ID)
	noErr(t, err)
}

// A check that failed is sent back to the agent only when nothing of the
// owner's waits, which the removal that is being saved decides.
func TestACheckWaitsForARemovalToBeSaved(t *testing.T) {
	t.Parallel()
	for _, full := range []bool{false, true} {
		t.Run(fmt.Sprintf("full=%t", full), func(t *testing.T) {
			t.Parallel()
			m, sum, conv, dir := gateThread(t, true)
			command := "until [ -f go ]; do sleep 0.01; done; touch ended; exit 1"
			_, err := m.patchProject(mustSummary(t, m, sum.ID).ProjectID, projectPatch{CheckCommand: &command})
			noErr(t, err)
			ownerPrompt(t, m, sum, conv, "fix", editItem("e1"))
			waitUntil(t, "the check", func() bool { return gateRunning(m, sum.ID) })
			a := pausedWith(t, m, sum.ID)
			if full {
				fillDisk(t, m.store)
			}
			saved := removing(t, m, sum.ID, a)
			writeFile(t, dir+"/go", "")
			waitUntil(t, "the check's end", func() bool {
				_, err := os.Stat(dir + "/ended")
				return err == nil
			})
			pause()
			early := len(gateNotes(t, m, sum.ID))
			err = saved()
			waitUntil(t, "the check's result", func() bool { return !gateRunning(m, sum.ID) })
			if early != 0 {
				t.Errorf("the check acted before the removal was saved")
			}
			if full {
				wantNoSpace(t, "Remove", err)
				if d := detail(t, m, sum.ID); queueTexts(d) != "A" || len(gateNotes(t, m, sum.ID)) != 0 {
					t.Errorf("queue %q, notes %q", queueTexts(d), gateNotes(t, m, sum.ID))
				}
				return
			}
			noErr(t, err)
			waitUntil(t, "the failure to go back", func() bool { return len(conv.Sends()) == 2 })
		})
	}
}

// checkedProvider answers each check once check returns.
type checkedProvider struct {
	*agenttest.Provider
	check atomic.Pointer[func()]
}

func (p *checkedProvider) Check(ctx context.Context) error {
	if check := p.check.Load(); check != nil {
		(*check)()
	}
	return p.Provider.Check(ctx)
}

// Start now asks the provider first when it could not run: a removal that began
// meanwhile, and is taken back, leaves the message to start.
func TestStartNowWaitsForARemovalAfterItsCheck(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	prov := &checkedProvider{Provider: agenttest.NewProvider("fake", allCaps)}
	m := startManager(t, st, prov)
	setLimit(t, m, 1)
	project := addProject(t, m, t.TempDir())
	first := launchNamed(t, m, project, "first", nil)
	waitWorks(t, m, first)
	waits := launchNamed(t, m, project, "waits", nil)
	id := detail(t, m, waits.ID).Queue[0].RequestID
	checking, answer := make(chan struct{}, 1), make(chan struct{})
	prov.check.Store(new(func() {
		select {
		case checking <- struct{}{}:
		default:
		}
		<-answer
	}))
	m.mu.Lock()
	info := m.infos["fake"]
	info.Available = false
	m.infos["fake"] = info
	m.mu.Unlock()
	pressed := make(chan error, 1)
	go func() { pressed <- m.SteerQueued(waits.ID, id) }()
	<-checking
	free := fillDisk(t, st)
	saved := removing(t, m, waits.ID, id)
	close(answer)
	pause()
	wantNoSpace(t, "Remove", saved())
	free()
	if err := <-pressed; err != nil {
		t.Fatalf("Start now = %v", err)
	}
	waitUntil(t, "the message", func() bool {
		_ = m.ResumeQueue(waits.ID) // it may have tried before there was space
		return strings.Join(sentIn(prov.Provider, waits), ",") == "waits"
	})
}
