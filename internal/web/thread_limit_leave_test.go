package web

import (
	"context"
	"net/http"
	"slices"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// A stop of uam, or of the owner, while a routine's run that waited opens its
// conversation again: its first message goes back to the queue, and the run
// starts with its autopilot later.
func TestAStoppedStartKeepsARoutinesFirstMessage(t *testing.T) {
	t.Parallel()
	for _, by := range []string{"uam", "owner"} {
		t.Run(by, func(t *testing.T) {
			t.Parallel()
			m, _, project := newCommandRoutineManager(t)
			setLimit(t, m, 1)
			busy := launchNamed(t, m, project, "busy", nil)
			waitWorks(t, m, busy)
			in := hourly("Unattended")
			in.Autopilot = ptr(true)
			sum := mustSummary(t, m, runNow(t, m, project, mustRoutine(t, m, project, in).ID).TaskID)
			wantWaiting(t, m, "limit", sum)
			st := m.store
			noErr(t, m.Shutdown(context.Background()))
			provider := func() *commandProvider {
				p := &commandProvider{Provider: agenttest.NewProvider("fake", allCaps)}
				p.SetModels(routineModels, nil)
				p.SetCommands([]agentapi.Command{{Name: "autopilot", AllowDuringTurn: true}}, nil)
				p.AddConversation(busy.ConversationID, nil)
				return p
			}
			prov := provider()
			opening, open := make(chan struct{}), make(chan struct{})
			prov.SetOpenHook(func(*agenttest.Conversation) { close(opening); <-open })
			next := startManager(t, st, prov)
			<-opening
			if by == "owner" {
				// A Stop that comes between the open and the command.
				next.mu.Lock()
				s := next.sessions[sum.ID]
				s.stop.seq++
				next.holdStopLocked(s)
				next.mu.Unlock()
				close(open)
				quiet(next, sum.ID)
				if d := detail(t, next, sum.ID); len(d.Queue) != 1 || !d.QueuePaused || d.Waiting.Reason != "" {
					t.Fatalf("after the Stop: %d queued, paused %t, %+v", len(d.Queue), d.QueuePaused, d.Waiting)
				}
				noErr(t, next.ResumeQueue(sum.ID))
			} else {
				stopped := make(chan error, 1)
				go func() { stopped <- next.Shutdown(context.Background()) }()
				waitUntil(t, "the stop", next.isClosed)
				close(open)
				noErr(t, <-stopped)
				prov = provider()
				next = startManager(t, st, prov)
			}
			waitWorks(t, next, sum)
			if got := prov.ran(); !slices.Equal(got, []string{"autopilot on"}) || len(sentIn(prov.Provider, sum)) != 1 {
				t.Fatalf("commands %q, sent %q", got, sentIn(prov.Provider, sum))
			}
		})
	}
}

// A stop of uam while a continuation from the line opens its conversation
// keeps it for the next start: nothing was sent.
func TestAStoppedStartKeepsAContinuation(t *testing.T) {
	t.Parallel()
	m, _, st, project := limited(t, 1)
	_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: ptr(store.ResumeAlways)})
	noErr(t, err)
	cut := launchNamed(t, m, project, "cut", nil)
	waitWorks(t, m, cut)
	noErr(t, m.Shutdown(context.Background()))
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(cut.ConversationID, nil)
	opening, open := make(chan struct{}), make(chan struct{})
	p.SetOpenHook(func(*agenttest.Conversation) { close(opening); <-open })
	next := startManager(t, st, p)
	<-opening
	stopped := make(chan error, 1)
	go func() { stopped <- next.Shutdown(context.Background()) }()
	waitUntil(t, "the stop", next.isClosed)
	close(open)
	noErr(t, <-stopped)
	p = agenttest.NewProvider("fake", allCaps)
	p.AddConversation(cut.ConversationID, nil)
	inTurn(t, startManager(t, st, p), p, step{cut, "UAM restarted during your last turn"})
}

// Start now refuses what it cannot start: a retry, which is no message, and a
// message whose provider is signed out.
func TestStartNowRefusesWhatCannotStart(t *testing.T) {
	t.Parallel()
	m, prov, _, failed, busy := waitingRetry(t)
	noErr(t, m.ClearQueue(failed.ID))
	if err := m.SteerQueued(failed.ID, retryRequestPrefix); statusOf(err) != http.StatusNotFound {
		t.Fatalf("Start now of a retry = %v", err)
	}
	out := launchNamed(t, m, failed.ProjectID, "signed out", nil)
	m.mu.Lock()
	m.sessions[out.ID].provider = "other"
	m.providers["other"] = newAccountProvider(false)
	m.infos["other"] = ProviderInfo{Name: "other", DisplayName: "Other", SignedOut: true, Reason: "Other is signed out."}
	m.startWaitingLocked()
	m.mu.Unlock()
	wantWaiting(t, m, "account", out)
	err := m.SteerQueued(out.ID, detail(t, m, out.ID).Queue[0].RequestID)
	if statusOf(err) != http.StatusConflict {
		t.Fatalf("Start now while signed out = %v", err)
	}
	pause()
	wantWaiting(t, m, "account", out)
	if d := detail(t, m, out.ID); len(d.Queue) != 1 || len(sentIn(prov, busy)) != 1 {
		t.Fatalf("%d queued", len(d.Queue))
	}
}

// The Stop of a Thread ends the retry of a child too, due or not: the child
// does not go on by itself, and a Thread that starts after it says so.
func TestAStopEndsTheRetryOfAChild(t *testing.T) {
	t.Parallel()
	for _, due := range []bool{true, false} {
		m, prov, _, project := limited(t, 0)
		parent := launchNamed(t, m, project, "parent", nil)
		waitWorks(t, m, parent)
		child := launchNamed(t, m, project, "child", func(r *CreateRequest) { r.spawnedBy = parent.ID })
		waitWorks(t, m, child)
		failTurn(convOf(t, prov, child), agentapi.ErrorRateLimit)
		waitUntil(t, "the retry", func() bool { return pendingRetry(m, child.ID) != nil })
		after := launchNamed(t, m, project, "after", func(r *CreateRequest) { r.StartAfter = child.ID })
		setLimit(t, m, 1)
		if due {
			fireRetry(t, m, child.ID)
			if got := mustSummary(t, m, child.ID); !got.Waiting.Retry {
				t.Fatalf("the due retry does not wait: %+v", got.Waiting)
			}
		}
		_, err := m.Cancel(parent.ID)
		noErr(t, err)
		if got := mustSummary(t, m, child.ID); got.Retry != nil || got.State != StateCancelled || got.Waiting.Reason != "" {
			t.Fatalf("due %t: the child is %s, %+v, %+v", due, got.State, got.Retry, got.Waiting)
		}
		waitUntil(t, "how the child ended", func() bool { return mustSummary(t, m, after.ID).Waiting.Ended == "stopped" })
	}
}

// The Thread to start after belongs to the first message: once that left the
// queue unsent, the next message starts at once.
func TestTheStartAfterEndsWithItsMessage(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"cancel", "clear", "settle", "archive"} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			m, _, st := newTestManager(t)
			first := launchNamed(t, m, addProject(t, m, t.TempDir()), "first", nil)
			waitWorks(t, m, first)
			w, err := m.Create(CreateRequest{Provider: "fake", ProjectID: first.ProjectID, StartAfter: first.ID})
			noErr(t, err)
			_, err = m.Cancel(first.ID)
			noErr(t, err)
			q := mustUUID(t)
			if how == "cancel" || how == "clear" {
				mustSubmit(t, m, w.ID, "a", q, ModeSend, SubmissionQueued)
			}
			switch how {
			case "cancel":
				// While another message waits, the Thread still has not started.
				b := mustUUID(t)
				mustSubmit(t, m, w.ID, "b", b, ModeSend, SubmissionQueued)
				noErr(t, m.CancelQueued(w.ID, q))
				if got := mustSummary(t, m, w.ID); got.Waiting.Reason != "thread" {
					t.Fatalf("with a message left: %+v", got.Waiting)
				}
				noErr(t, m.CancelQueued(w.ID, b))
			case "clear":
				noErr(t, m.ClearQueue(w.ID))
			case "settle":
				_, err = m.Settle(w.ID)
				noErr(t, err)
				_, err = m.Reopen(w.ID)
			case "archive":
				_, err = m.Archive(w.ID)
				noErr(t, err)
				_, err = m.Unarchive(w.ID)
			}
			noErr(t, err)
			mustSubmit(t, m, w.ID, "next", mustUUID(t), ModeSend, SubmissionAccepted)
			noErr(t, m.flush())
			if rec, _ := loadRecord(t, st, "fake", w.ID); rec.Web.StartAfter != nil {
				t.Fatal("the choice is still saved")
			}
		})
	}
}

// A new Thread whose first message waited, and was stopped or removed, has
// nothing on record: it opens after a restart all the same.
func TestAnUnusedThreadOpensAfterARestart(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"stopped", "removed"} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			m, _, st, project := limited(t, 1)
			busy := launchNamed(t, m, project, "busy", nil)
			waitWorks(t, m, busy)
			w := launchNamed(t, m, project, "waits", nil)
			if how == "stopped" {
				_, err := m.Cancel(w.ID)
				noErr(t, err)
			} else {
				noErr(t, m.CancelQueued(w.ID, detail(t, m, w.ID).Queue[0].RequestID))
			}
			noErr(t, m.Shutdown(context.Background()))
			p := agenttest.NewProvider("fake", allCaps)
			next := startManager(t, st, p)
			want := "waits"
			if how == "stopped" {
				noErr(t, next.ResumeQueue(w.ID))
			} else {
				want = "again"
				mustSubmit(t, next, w.ID, want, mustUUID(t), ModeSend, SubmissionAccepted)
			}
			waitWorks(t, next, w)
			if sent := sentIn(p, w); !slices.Equal(sent, []string{want}) {
				t.Fatalf("sent %q", sent)
			}
		})
	}
}

// The place a worktree's setup keeps is for the message it ran for: once that
// left the queue unsent, a later one waits like any other.
func TestThePlaceOfASetupEndsWithItsMessage(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"cancel", "clear"} {
		m, _, _, project := limited(t, 1)
		busy := launchNamed(t, m, project, "busy", nil)
		waitWorks(t, m, busy)
		w := launchNamed(t, m, project, "set up", nil)
		m.mu.Lock()
		m.sessions[w.ID].limit.placed = true // the setup ended; no drain ran yet
		var err error
		if how == "cancel" {
			err = m.cancelQueuedLocked(w.ID, m.sessions[w.ID].queue.prompts[0].RequestID)
		} else {
			err = m.clearQueueLocked(w.ID)
		}
		m.mu.Unlock()
		noErr(t, err)
		mustSubmit(t, m, w.ID, "later", mustUUID(t), ModeSend, SubmissionQueued)
		pause()
		wantWaiting(t, m, "limit", w)
	}
}
