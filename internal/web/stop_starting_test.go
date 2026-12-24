package web

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// reopened is a service started again on m's store, whose agent does not
// start: each open waits until it is given up.
func reopened(t *testing.T, m *Manager, st *store.Store, sums ...SessionSummary) (*Manager, *agenttest.Provider, <-chan struct{}) {
	t.Helper()
	noErr(t, m.Shutdown(context.Background()))
	p := agenttest.NewProvider("fake", allCaps)
	for _, sum := range sums {
		p.AddConversation(sum.ConversationID, nil)
	}
	opening := hangOpens(p)
	return startManager(t, st, p), p, opening
}

// stopNow stops the Thread, which must not wait for the agent's start.
func stopNow(t *testing.T, m *Manager, id string) {
	t.Helper()
	began := time.Now()
	if _, err := m.Cancel(id); err != nil {
		t.Fatalf("Stop = %v", err)
	}
	waitUntil(t, "the end of the start", func() bool { return mustSummary(t, m, id).State != StateStarting })
	quiet(m, id)
	if took := time.Since(began); took > 2*time.Second {
		t.Fatalf("Stop took %s", took)
	}
}

// The owner's Stop while the agent starts for a Thread ends the start, and
// what was to be sent is not: it is back where the owner sent it from, the
// box or the paused queue. The next message goes as usual.
func TestStopEndsAStartAndHoldsItsPrompt(t *testing.T) {
	t.Parallel()
	finished := func(t *testing.T) (*Manager, *store.Store, SessionSummary) {
		m, prov, st := newTestManager(t)
		sum, conv := busySession(t, m, prov)
		conv.EmitTurn(agentapi.TurnCompleted, "")
		return m, st, sum
	}
	goesOn := func(t *testing.T, m *Manager, p *agenttest.Provider, sum SessionSummary, queue string) {
		t.Helper()
		if sent := sentIn(p, sum); len(sent) != 0 {
			t.Fatalf("sent %q after the Stop", sent)
		}
		d := detail(t, m, sum.ID)
		if d.State != StateCancelled || d.StopReason != stopOwner || d.Sending || queueTexts(d) != queue || d.QueuePaused != (queue != "") {
			t.Fatalf("state %s (%s), sending %t, queue %q, paused %t; want stopped with %q", d.State, d.StopReason, d.Sending, queueTexts(d), d.QueuePaused, queue)
		}
		p.SetOpenWait(nil)
		mustSubmit(t, m, sum.ID, "again", mustUUID(t), ModeSend, SubmissionAccepted)
		if sent := sentIn(p, sum); len(sent) != 1 || sent[0] != "again" {
			t.Fatalf("sent %q", sent)
		}
	}
	t.Run("a message", func(t *testing.T) {
		t.Parallel()
		m, st, sum := finished(t)
		m, p, opening := reopened(t, m, st, sum)
		done := make(chan error, 1)
		go func() {
			_, err := m.Submit(sum.ID, PromptRequest{Text: "B", RequestID: mustUUID(t), Mode: ModeSend})
			done <- err
		}()
		within(t, "the start", opening)
		stopNow(t, m, sum.ID)
		if err := <-done; statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), "it was not sent") {
			t.Fatalf("the message = %v", err)
		}
		goesOn(t, m, p, sum, "")
	})
	t.Run("a queued message", func(t *testing.T) {
		t.Parallel()
		m, prov, st := newTestManager(t)
		sum, _ := busySession(t, m, prov)
		mustSubmit(t, m, sum.ID, "B", mustUUID(t), ModeQueue, SubmissionQueued)
		mustSubmit(t, m, sum.ID, "C", mustUUID(t), ModeQueue, SubmissionQueued)
		m, p, opening := reopened(t, m, st, sum)
		noErr(t, m.ResumeQueue(sum.ID))
		within(t, "the start", opening)
		stopNow(t, m, sum.ID)
		goesOn(t, m, p, sum, "B,C")
	})
	t.Run("a continuation", func(t *testing.T) {
		t.Parallel()
		m, prov, st := newTestManager(t)
		_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(store.ResumeAlways)})
		noErr(t, err)
		first, _ := busySession(t, m, prov)
		second, _ := busySession(t, m, prov)
		mustSubmit(t, m, first.ID, "C", mustUUID(t), ModeQueue, SubmissionQueued)
		mustSubmit(t, m, second.ID, "C", mustUUID(t), ModeQueue, SubmissionQueued)
		m, p, opening := reopened(t, m, st, first, second)
		// One opens, and the other waits for it: its Stop is as good.
		within(t, "the start", opening)
		waits, opens := first, second
		if mustSummary(t, m, first.ID).State == StateStarting {
			waits, opens = second, first
		}
		if got := mustSummary(t, m, waits.ID); !got.Sending {
			t.Fatal("the page is not told of the continuation that waits")
		}
		if _, err := m.Cancel(waits.ID); err != nil {
			t.Fatal(err)
		}
		stopNow(t, m, opens.ID)
		if mustSummary(t, m, waits.ID).Sending {
			t.Fatal("the page still says that a continuation goes")
		}
		waitUntil(t, "the end of the recovery", func() bool { return allResumed(m) })
		goesOn(t, m, p, opens, "C")
		goesOn(t, m, p, waits, "C")
	})
	t.Run("a Thread that waited for a place", func(t *testing.T) {
		t.Parallel()
		m, _, st, project := limited(t, 1)
		first := launchNamed(t, m, project, "first", nil)
		waitWorks(t, m, first)
		sum := launchNamed(t, m, project, "B", nil)
		wantWaiting(t, m, "limit", sum)
		m, p, opening := reopened(t, m, st, first, sum)
		within(t, "the start", opening)
		stopNow(t, m, sum.ID)
		goesOn(t, m, p, sum, "B")
	})
	t.Run("a routine's run", func(t *testing.T) {
		t.Parallel()
		m, _, st, project := limited(t, 1)
		first := launchNamed(t, m, project, "first", nil)
		waitWorks(t, m, first)
		sum := launchNamed(t, m, project, "B", func(r *CreateRequest) { r.routineID = "routine" })
		wantWaiting(t, m, "limit", sum)
		m, p, opening := reopened(t, m, st, first, sum)
		within(t, "the start", opening)
		stopNow(t, m, sum.ID)
		goesOn(t, m, p, sum, "B")
	})
	for _, by := range []string{"itself", "its creator"} {
		t.Run("a child Thread, by "+by, func(t *testing.T) {
			t.Parallel()
			m, prov, st := newTestManager(t)
			root, conv := busySession(t, m, prov)
			conv.EmitTurn(agentapi.TurnCompleted, "")
			sum, _ := busySession(t, m, prov)
			setSession(m, sum.ID, func(s *webSession) { s.origin.spawnedBy = root.ID; m.dirty[s.id] = struct{}{} })
			mustSubmit(t, m, sum.ID, "B", mustUUID(t), ModeQueue, SubmissionQueued)
			m, p, opening := reopened(t, m, st, root, sum)
			noErr(t, m.ResumeQueue(sum.ID))
			within(t, "the start", opening)
			if by == "itself" {
				stopNow(t, m, sum.ID)
			} else {
				_, err := m.Cancel(root.ID)
				noErr(t, err)
				waitUntil(t, "the end of the start", func() bool { return mustSummary(t, m, sum.ID).State != StateStarting })
				quiet(m, sum.ID)
			}
			goesOn(t, m, p, sum, "B")
		})
	}
	t.Run("an agent that starts all the same", func(t *testing.T) {
		t.Parallel()
		m, st, sum := finished(t)
		m, p, _ := reopened(t, m, st, sum)
		opening, release := make(chan struct{}, 1), make(chan struct{})
		p.SetOpenWait(func(context.Context, agentapi.OpenRequest) error {
			opening <- struct{}{}
			<-release
			return nil
		})
		done := make(chan error, 1)
		go func() {
			_, err := m.Submit(sum.ID, PromptRequest{Text: "B", RequestID: mustUUID(t), Mode: ModeSend})
			done <- err
		}()
		within(t, "the start", opening)
		_, err := m.Cancel(sum.ID)
		noErr(t, err)
		close(release)
		if err := <-done; statusOf(err) != http.StatusConflict {
			t.Fatalf("the message = %v", err)
		}
		goesOn(t, m, p, sum, "")
	})
}

// A Thread that only opens for a page has nothing to hold: Stop ends the
// start, and the Thread is as it was.
func TestStopEndsAStartForAPage(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, conv := busySession(t, m, prov)
	conv.EmitTurn(agentapi.TurnCompleted, "")
	m, p, opening := reopened(t, m, st, sum)
	noErr(t, m.ViewWatch(context.Background(), sum.ID))
	within(t, "the start", opening)
	stopNow(t, m, sum.ID)
	if got := mustSummary(t, m, sum.ID); got.State != StateCompleted || got.StateDetail != "" {
		t.Fatalf("state %s %q", got.State, got.StateDetail)
	}
	p.SetOpenWait(nil)
	noErr(t, m.View(context.Background(), sum.ID))
	if !mustSummary(t, m, sum.ID).Open {
		t.Fatal("the Thread does not open again")
	}
}

// A prompt that waits for a repository write has left the box and started no
// turn: Stop holds it, with nothing else running in the Thread.
func TestStopHoldsAPromptThatWaitsForARepositoryWrite(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	hold := make(chan struct{})
	m.mu.Lock()
	dir := realPath(m.sessions[sum.ID].workdir)
	m.gitWrites = map[string]chan struct{}{dir: hold}
	m.mu.Unlock()
	done := make(chan error, 1)
	go func() {
		_, err := m.Submit(sum.ID, PromptRequest{Text: "B", RequestID: mustUUID(t), Mode: ModeSend})
		done <- err
	}()
	waitUntil(t, "the message on its way", func() bool { return mustSummary(t, m, sum.ID).Sending })
	if _, err := m.Cancel(sum.ID); err != nil {
		t.Fatalf("Stop = %v", err)
	}
	m.mu.Lock()
	delete(m.gitWrites, dir)
	m.mu.Unlock()
	close(hold)
	if err := <-done; statusOf(err) != http.StatusConflict || len(conv.Sends()) != 0 {
		t.Fatalf("the message = %v, sent %q", err, conv.Sends())
	}
	if got := mustSummary(t, m, sum.ID); got.State != StateCancelled || got.StopReason != stopOwner {
		t.Fatalf("state %s (%s)", got.State, got.StopReason)
	}
}

// The first message of a new Thread is held too. Its draft is gone with the
// answer that made the Thread, so it waits in the paused queue.
func TestStopKeepsANewThreadsFirstMessage(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	dir := t.TempDir()
	project := addProject(t, m, dir)
	hold := make(chan struct{})
	m.mu.Lock()
	m.gitWrites = map[string]chan struct{}{realPath(dir): hold}
	m.mu.Unlock()
	made := make(chan SessionSummary, 1)
	go func() {
		sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Prompt: "B", RequestID: mustUUID(t)})
		if err != nil {
			t.Error(err)
		}
		made <- sum
	}()
	waitUntil(t, "the first message on its way", func() bool { l := m.List(); return len(l) == 1 && l[0].Sending })
	if _, err := m.Cancel(m.List()[0].ID); err != nil {
		t.Fatalf("Stop = %v", err)
	}
	m.mu.Lock()
	m.gitWrites = nil
	m.mu.Unlock()
	close(hold)
	sum := <-made
	quiet(m, sum.ID)
	waitUntil(t, "the pause", func() bool { return detail(t, m, sum.ID).QueuePaused })
	if d := detail(t, m, sum.ID); queueTexts(d) != "B" || d.State != StateCancelled || len(prov.Last().Sends()) != 0 {
		t.Fatalf("queue %q, state %s, sent %q", queueTexts(d), d.State, prov.Last().Sends())
	}
	noErr(t, m.ResumeQueue(sum.ID))
	waitUntil(t, "the first message", func() bool { return strings.Join(prov.Last().Sends(), ",") == "B" })
}

// allResumed reports whether the start has looked at every interrupted Thread.
func allResumed(m *Manager) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range m.sessions {
		if s.resume.interrupted != nil || s.opening != nil || s.limit.starting {
			return false
		}
	}
	return true
}
