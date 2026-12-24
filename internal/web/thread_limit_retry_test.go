package web

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// waitingRetry is a Thread whose turn failed on a rate limit with a message
// queued behind it. Its retry is due while busy works on the only place.
func waitingRetry(t *testing.T) (m *Manager, prov *agenttest.Provider, st *store.Store, failed, busy SessionSummary) {
	t.Helper()
	m, prov, st, project := limited(t, 1)
	failed = launchNamed(t, m, project, "failed", nil)
	waitWorks(t, m, failed)
	conv := convOf(t, prov, failed)
	conv.EmitTurn(agentapi.TurnWorking, "")
	mustSubmit(t, m, failed.ID, "behind", mustUUID(t), ModeQueue, SubmissionQueued)
	busy = launchNamed(t, m, project, "busy", nil)
	failTurn(conv, agentapi.ErrorRateLimit)
	waitWorks(t, m, busy)
	m.mu.Lock()
	m.armRetryLocked(m.sessions[failed.ID], &FailureRetry{At: time.Now(), Attempt: 1, Of: 3})
	m.mu.Unlock()
	waitUntil(t, "the due retry", func() bool { return len(conv.Sends()) != 1 || mustSummary(t, m, failed.ID).Waiting.Retry })
	if sent := conv.Sends(); len(sent) != 1 {
		t.Fatalf("the retry took a place that is not free: %q", sent)
	}
	return m, prov, st, failed, busy
}

// A retry that is due waits for a place like any other turn. It never enters
// the queue, and its turn still has not failed for good. It goes before what
// began later, and what the owner queued follows it.
func TestARetryWaitsForAPlace(t *testing.T) {
	t.Parallel()
	m, prov, _, failed, busy := waitingRetry(t)
	d := detail(t, m, failed.ID)
	if d.State != StateFailed || d.Retry == nil || d.Waiting != (WaitingToStart{Reason: "limit", Limit: 1, Retry: true}) || queueTexts(d) != "behind" || !d.QueuePaused {
		t.Fatalf("the failed Thread: %s, %+v, %+v, %q, paused %t", d.State, d.Retry, d.Waiting, queueTexts(d), d.QueuePaused)
	}
	m.mu.Lock()
	needs := m.needsYouLocked()
	m.mu.Unlock()
	if needs != 0 {
		t.Errorf("%d Threads need the owner while the retry waits", needs)
	}
	late := launchNamed(t, m, failed.ProjectID, "late", func(r *CreateRequest) { r.routineID = "routine" })
	convOf(t, prov, busy).EmitTurn(agentapi.TurnCompleted, "")
	conv := convOf(t, prov, failed)
	if sent := waitSends(t, conv, 2); sent[1] != rateContinuation {
		t.Fatalf("sent %q", sent)
	}
	waitWorks(t, m, failed)
	if d := detail(t, m, failed.ID); d.Retry != nil || queueTexts(d) != "behind" || d.QueuePaused {
		t.Fatalf("after the retry went: %+v, %q, paused %t", d.Retry, queueTexts(d), d.QueuePaused)
	}
	wantWaiting(t, m, "limit", late)
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if sent := waitSends(t, conv, 3); sent[2] != "behind" {
		t.Fatalf("sent %q", sent)
	}
}

// A higher limit, and none, let a waiting retry go.
func TestAWaitingRetryGoesWithAHigherLimit(t *testing.T) {
	t.Parallel()
	for _, n := range []int{0, 2} {
		m, prov, _, failed, busy := waitingRetry(t)
		setLimit(t, m, n)
		if sent := waitSends(t, convOf(t, prov, failed), 2); sent[1] != rateContinuation {
			t.Fatalf("sent %q", sent)
		}
		waitWorks(t, m, failed, busy)
	}
}

// What ends the wait for a retry ends it in the line too. Its queue is
// another matter: the retry waits on without it.
func TestAWaitingRetryGivesWay(t *testing.T) {
	t.Parallel()
	for how, want := range map[string]string{"message": "instead", "stop": "", "switched off": "", "clear": rateContinuation} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			m, prov, _, failed, busy := waitingRetry(t)
			var err error
			switch how {
			case "message":
				mustSubmit(t, m, failed.ID, "instead", mustUUID(t), ModeSend, SubmissionQueued)
			case "stop":
				_, err = m.Cancel(failed.ID)
			case "switched off":
				retryOn(t, m, false)
			case "clear":
				err = m.ClearQueue(failed.ID)
			}
			noErr(t, err)
			if d := detail(t, m, failed.ID); (d.Retry != nil) != (how == "clear") || (d.Waiting.Reason != "") != (want != "") {
				t.Fatalf("after %s: %+v, %+v", how, d.Retry, d.Waiting)
			}
			convOf(t, prov, busy).EmitTurn(agentapi.TurnCompleted, "")
			if want != "" {
				waitWorks(t, m, failed)
			}
			pause()
			if sent := strings.Join(convOf(t, prov, failed).Sends()[1:], ","); sent != want {
				t.Fatalf("sent %q, want %q", sent, want)
			}
		})
	}
}

// Another Thread's message goes after the retry that waits, not in its place.
func TestAPeerMessageGoesAfterAWaitingRetry(t *testing.T) {
	t.Parallel()
	m, prov, _, failed, busy := waitingRetry(t)
	noErr(t, m.ClearQueue(failed.ID))
	m.mu.Lock()
	s := m.sessions[failed.ID]
	before := m.summaryLocked(s)
	s.queue.prompts = append(s.queue.prompts, QueuedPrompt{RequestID: ciRequestPrefix + "1", Text: "from uam", QueuedAt: m.now(), Settings: PromptSettings{Model: s.model, ContextSize: "default"}})
	s.queue.changed = true
	m.changedLocked(s, before)
	m.kickDrainLocked(s)
	m.mu.Unlock()
	pause()
	if d := detail(t, m, failed.ID); d.Retry == nil || d.Waiting.Reason != "limit" {
		t.Fatalf("the retry gave way: %+v, %+v", d.Retry, d.Waiting)
	}
	convOf(t, prov, busy).EmitTurn(agentapi.TurnCompleted, "")
	conv := convOf(t, prov, failed)
	waitSends(t, conv, 2)
	waitWorks(t, m, failed)
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if sent := waitSends(t, conv, 3); sent[1] != rateContinuation || sent[2] != "from uam" {
		t.Fatalf("sent %q", sent)
	}
}

// A restart keeps a retry that waits for a place, its place before what began
// later, and what is queued behind it. It holds no planned restart back.
func TestAWaitingRetrySurvivesARestart(t *testing.T) {
	t.Parallel()
	m, _, st, failed, busy := waitingRetry(t)
	late := launchNamed(t, m, failed.ProjectID, "late", func(r *CreateRequest) { r.routineID = "routine" })
	m.mu.Lock()
	holds := m.holdsRestartLocked(m.sessions[failed.ID])
	m.mu.Unlock()
	if holds {
		t.Error("the waiting retry holds a restart")
	}
	noErr(t, m.Shutdown(context.Background()))
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(failed.ConversationID, nil)
	p.AddConversation(busy.ConversationID, nil)
	next := startManager(t, st, p)
	inTurn(t, next, p, step{failed, rateContinuation}, step{failed, "behind"}, step{late, "late"})
}
