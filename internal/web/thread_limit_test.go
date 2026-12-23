package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func setLimit(t *testing.T, m *Manager, n int) {
	t.Helper()
	_, err := m.UpdateSettings(SettingsPatch{ThreadLimit: &n})
	noErr(t, err)
}

// limited is a manager with a limit of n working Threads and one Project.
func limited(t *testing.T, n int) (*Manager, *agenttest.Provider, *store.Store, string) {
	t.Helper()
	m, prov, st := newTestManager(t)
	setLimit(t, m, n)
	return m, prov, st, addProject(t, m, t.TempDir())
}

// launchNamed creates a Thread with its first message, which names it.
func launchNamed(t *testing.T, m *Manager, project, prompt string, edit func(*CreateRequest)) SessionSummary {
	t.Helper()
	req := CreateRequest{Provider: "fake", ProjectID: project, Prompt: prompt, RequestID: mustUUID(t)}
	if edit != nil {
		edit(&req)
	}
	sum, err := m.Create(req)
	noErr(t, err)
	return sum
}

func convOf(t *testing.T, prov *agenttest.Provider, sum SessionSummary) *agenttest.Conversation {
	t.Helper()
	list := prov.Conversations()
	for i := len(list) - 1; i >= 0; i-- {
		if list[i].Request().SessionID == sum.ID {
			return list[i]
		}
	}
	t.Fatalf("no conversation of %s", sum.ID)
	return nil
}

func sentIn(prov *agenttest.Provider, sum SessionSummary) []string {
	var sent []string
	for _, c := range prov.Conversations() {
		if c.Request().SessionID == sum.ID {
			sent = append(sent, c.Sends()...)
		}
	}
	return sent
}

// waitWorks waits until each Thread works, with its prompt at the provider.
func waitWorks(t *testing.T, m *Manager, sums ...SessionSummary) {
	t.Helper()
	for _, s := range sums {
		waitUntil(t, "a turn in "+s.Title, func() bool {
			m.mu.Lock()
			defer m.mu.Unlock()
			got := m.sessions[s.ID]
			return got.state() == StateWorking && !got.starting && got.queueSending == nil && got.shownWaiting == (WaitingToStart{})
		})
		quiet(m, s.ID) // the send has returned
	}
}

func wantWaiting(t *testing.T, m *Manager, reason string, sums ...SessionSummary) {
	t.Helper()
	for _, s := range sums {
		if got := mustSummary(t, m, s.ID); got.Waiting.Reason != reason || got.State == StateWorking || got.QueuePaused {
			t.Fatalf("%s: waiting %+v, state %s, paused %t; want it to wait for %q", s.Title, got.Waiting, got.State, got.QueuePaused, reason)
		}
	}
}

// pause lets the drains that may still run end, before a check that nothing
// more happened.
func pause() { time.Sleep(30 * time.Millisecond) }

func TestThreadLimitSetting(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	patch := func(body string, status int) string {
		t.Helper()
		return ts.want(t, status, http.MethodPatch, "/api/settings", body, withCookie(ts)).Body.String()
	}
	if ts.m.Settings().ThreadLimit != 0 {
		t.Fatal("a limit is set by default")
	}
	for _, bad := range []string{`21`, `-1`, `"4"`, `1.5`} {
		patch(`{"thread_limit":`+bad+`}`, http.StatusBadRequest)
	}
	if got := patch(`{"thread_limit":4}`, http.StatusOK); !strings.Contains(got, `"thread_limit":4`) {
		t.Fatalf("settings = %s", got)
	}
	if cfg, err := ts.m.store.Load(); err != nil || cfg.WebSettings.ThreadLimit != 4 {
		t.Fatalf("stored = %d, %v", cfg.WebSettings.ThreadLimit, err)
	}
	if got := patch(`{"thread_limit":null}`, http.StatusOK); strings.Contains(got, "thread_limit") {
		t.Fatalf("settings = %s", got)
	}
}

// Rules 3, 4 and 6: every kind of new turn waits while no place is free, what
// the owner typed starts first, then the oldest, and a turn's end starts the
// next one.
func TestThreadLimitHoldsNewTurnsInOrder(t *testing.T) {
	t.Parallel()
	m, prov, _, project := limited(t, 1)
	first := launchNamed(t, m, project, "first", nil)
	waitWorks(t, m, first)
	routine := launchNamed(t, m, project, "routine run", func(r *CreateRequest) { r.routineID = "routine" })
	child := launchNamed(t, m, project, "child", func(r *CreateRequest) { r.spawnedBy = first.ID })
	owner := launchNamed(t, m, project, "owner's new Thread", nil)
	later := launchNamed(t, m, project, "owner's later Thread", nil)
	all := []SessionSummary{owner, later, routine, child}
	wantWaiting(t, m, "limit", all...)
	if owner.Title != "owner's new Thread" {
		t.Errorf("a waiting Thread is titled %q", owner.Title)
	}
	// The queue shows the message, and what the owner adds goes behind it.
	mustSubmit(t, m, owner.ID, "and then", mustUUID(t), ModeSend, SubmissionQueued)
	if d := detail(t, m, owner.ID); queueTexts(d) != "owner's new Thread,and then" || !d.Queue[0].Waits || !d.Queue[1].Waits {
		t.Fatalf("queue = %+v", d.Queue)
	}
	noErr(t, m.CancelQueued(owner.ID, detail(t, m, owner.ID).Queue[1].RequestID))

	// The queued message of the first Thread is newer than the others.
	mustSubmit(t, m, first.ID, "queued", mustUUID(t), ModeQueue, SubmissionQueued)
	running := first
	for _, next := range []SessionSummary{owner, later, first, routine, child} {
		convOf(t, prov, running).EmitTurn(agentapi.TurnCompleted, "")
		waitWorks(t, m, next)
		pause()
		n := 0
		for _, s := range append(all, first) {
			if mustSummary(t, m, s.ID).State == StateWorking {
				n++
			}
		}
		if n != 1 {
			t.Fatalf("%d Threads work after %q started, want 1", n, next.Title)
		}
		running = next
	}
	convOf(t, prov, running).EmitTurn(agentapi.TurnCompleted, "")
	for _, s := range all {
		if sent := sentIn(prov, s); len(sent) != 1 {
			t.Errorf("%s was sent %q", s.Title, sent)
		}
	}
}

// Rule 2: a Thread that waits for the owner gives its place back, and goes on
// at once above the limit. Subagents and background commands take no place.
func TestThreadLimitCountsOnlyWorkingTurns(t *testing.T) {
	t.Parallel()
	m, prov, _, project := limited(t, 1)
	asks := launchNamed(t, m, project, "asks", nil)
	waitWorks(t, m, asks)
	conv := convOf(t, prov, asks)
	second := launchNamed(t, m, project, "second", nil)
	third := launchNamed(t, m, project, "third", nil)
	wantWaiting(t, m, "limit", second, third)
	conv.EmitInteraction(permissionRequest("p1"))
	waitWorks(t, m, second)
	pause()
	wantWaiting(t, m, "limit", third)
	_, err := m.Answer(asks.ID, "p1", agentapi.Answer{Decision: "allow"})
	noErr(t, err)
	if got := mustSummary(t, m, asks.ID); got.State != StateWorking {
		t.Fatalf("the answered Thread is %s, want working above the limit", got.State)
	}
	// Two work with a limit of one: one end frees no place.
	conv.EmitTurn(agentapi.TurnCompleted, "")
	pause()
	wantWaiting(t, m, "limit", third)
	// Nor does background work keep one.
	convOf(t, prov, second).EmitSubagent(agentapi.Subagent{ID: "sub", Background: true, Status: agentapi.SubagentRunning})
	convOf(t, prov, second).EmitTurn(agentapi.TurnCompleted, "")
	waitWorks(t, m, third)
}

// Rule 2: the reply to a Thread's message and the end of a Thread it started
// go on with its work, so they start its turn above the limit. Another
// Thread's message is a new turn, and waits.
func TestThreadLimitLetsWaitedForWorkGoOn(t *testing.T) {
	t.Parallel()
	m, prov, _, project := limited(t, 1)
	parent := launchNamed(t, m, project, "parent", nil)
	waitWorks(t, m, parent)
	child := launchNamed(t, m, project, "child", func(r *CreateRequest) { r.spawnedBy, r.wakeCreator = parent.ID, true })
	// The parent ends its turn to wait for its child, which then has room.
	convOf(t, prov, parent).EmitTurn(agentapi.TurnCompleted, "")
	waitWorks(t, m, child)
	other := launchNamed(t, m, project, "other", nil)
	// The child's end wakes the parent, which goes before the line.
	convOf(t, prov, child).EmitTurn(agentapi.TurnCompleted, "")
	waitWorks(t, m, parent)
	pause()
	wantWaiting(t, m, "limit", other)
	m.mu.Lock()
	p := m.sessions[parent.ID]
	m.mu.Unlock()
	m.takeChildNotes(p) // as its turn does
	convOf(t, prov, parent).EmitTurn(agentapi.TurnCompleted, "")
	waitWorks(t, m, other)

	m.mu.Lock()
	m.enqueuePeerLocked(p, &store.TurnPeer{Pair: "none", Message: mustUUID(t), From: other.ID}, "message", "message")
	wait := m.mayStartLocked(p, &p.queue[len(p.queue)-1])
	reply := m.mayStartLocked(p, &QueuedPrompt{RequestID: replyRequestPrefix + "x"}) // above the limit
	m.mu.Unlock()
	if wait || !reply {
		t.Fatalf("a message may start: %t, want false; a reply: %t, want true", wait, reply)
	}
}

// Rule 5: Start now goes above the limit, for the prompt that waits only.
func TestThreadLimitStartNow(t *testing.T) {
	t.Parallel()
	m, prov, _, project := limited(t, 1)
	first := launchNamed(t, m, project, "first", nil)
	waitWorks(t, m, first)
	second := launchNamed(t, m, project, "second", nil)
	third := launchNamed(t, m, project, "third", nil)
	if err := m.SteerQueued(third.ID, mustUUID(t)); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("Start now of another prompt = %v, want 400", err)
	}
	noErr(t, m.SteerQueued(third.ID, detail(t, m, third.ID).Queue[0].RequestID))
	waitWorks(t, m, third)
	pause()
	wantWaiting(t, m, "limit", second)
	// Both have to end before the next one has a place.
	convOf(t, prov, third).EmitTurn(agentapi.TurnCompleted, "")
	pause()
	wantWaiting(t, m, "limit", second)
	convOf(t, prov, first).EmitTurn(agentapi.TurnCompleted, "")
	waitWorks(t, m, second)
}

// Rule 6: a stop, a deletion, a failed start and a higher limit free a place,
// and a lower limit stops nothing.
func TestThreadLimitStartsTheNextWhenAPlaceGetsFree(t *testing.T) {
	t.Parallel()
	m, prov, _, project := limited(t, 4)
	var work, wait []SessionSummary
	for i := range 4 {
		work = append(work, launchNamed(t, m, project, fmt.Sprintf("works %d", i), nil))
	}
	waitWorks(t, m, work...)
	for i := range 6 {
		wait = append(wait, launchNamed(t, m, project, fmt.Sprintf("waits %d", i), nil))
	}
	wantWaiting(t, m, "limit", wait...)

	// Stopped by the owner.
	convOf(t, prov, work[0]).SetCancelHook(func(context.Context) error {
		go convOf(t, prov, work[0]).EmitTurn(agentapi.TurnCancelled, "")
		return nil
	})
	_, err := m.Cancel(work[0].ID)
	noErr(t, err)
	waitWorks(t, m, wait[0])

	// The next one's start fails: the one after it starts.
	convOf(t, prov, wait[1]).SetSendHook(func(context.Context, string) error { return errors.New("no") })
	convOf(t, prov, work[1]).EmitTurn(agentapi.TurnFailed, "broken")
	waitWorks(t, m, wait[2])
	if got := mustSummary(t, m, wait[1].ID); got.Waiting.Reason != "" || got.State == StateWorking {
		t.Fatalf("the Thread that did not start: %+v, %s", got.Waiting, got.State)
	}

	// 4 -> 1: nothing stops, and three ends start nothing.
	setLimit(t, m, 1)
	waitWorks(t, m, work[2], work[3], wait[0], wait[2])
	for _, s := range []SessionSummary{work[2], work[3], wait[0]} {
		convOf(t, prov, s).EmitTurn(agentapi.TurnCompleted, "")
	}
	pause()
	wantWaiting(t, m, "limit", wait[3], wait[4], wait[5])
	// And back: two more start, then off starts the rest.
	setLimit(t, m, 3)
	waitWorks(t, m, wait[3], wait[4])
	pause()
	wantWaiting(t, m, "limit", wait[5])
	setLimit(t, m, 0)
	waitWorks(t, m, wait[5])
}

// Two places that get free at the same time start exactly two Threads, also
// while the line itself changes: a waiting Thread is archived and deleted.
func TestThreadLimitTwoPlacesAtOnce(t *testing.T) {
	t.Parallel()
	for range 5 {
		m, prov, _, project := limited(t, 2)
		a, b := launchNamed(t, m, project, "a", nil), launchNamed(t, m, project, "b", nil)
		waitWorks(t, m, a, b)
		var wait []SessionSummary
		for i := range 5 {
			wait = append(wait, launchNamed(t, m, project, fmt.Sprintf("waits %d", i), nil))
		}
		var wg sync.WaitGroup
		for _, s := range []SessionSummary{a, b} {
			conv := convOf(t, prov, s)
			wg.Go(func() { conv.EmitTurn(agentapi.TurnCompleted, "") })
		}
		gone := wait[0]
		wg.Go(func() {
			if m.ClearQueue(gone.ID) == nil {
				if _, err := m.Archive(gone.ID); err == nil {
					_ = m.Delete(gone.ID)
				}
			}
		})
		wg.Wait()
		working := func() (n int) {
			for _, s := range m.List() {
				if s.State == StateWorking {
					n++
				}
			}
			return n
		}
		started := func() (n int) {
			for _, s := range wait {
				n += len(sentIn(prov, s))
			}
			return n
		}
		waitUntil(t, "two started Threads", func() bool { return working() == 2 && started() == 2 })
		pause()
		if working() != 2 || started() != 2 {
			t.Fatalf("%d Threads work and %d started, want 2", working(), started())
		}
	}
}

// Rule 8: a Thread that something else holds is skipped, and keeps what it
// holds.
func TestThreadLimitSkipsHeldThreads(t *testing.T) {
	t.Parallel()
	m, prov, _, project := limited(t, 1)
	first := launchNamed(t, m, project, "first", nil)
	waitWorks(t, m, first)
	names := []string{"stopped", "over budget", "signed out", "next"}
	var wait []SessionSummary
	for _, name := range names {
		wait = append(wait, launchNamed(t, m, project, name, nil))
	}
	stopped, budget, out, next := wait[0], wait[1], wait[2], wait[3]
	_, err := m.Cancel(stopped.ID)
	noErr(t, err)
	if got := mustSummary(t, m, stopped.ID); got.State != StateCancelled || !got.QueuePaused || got.Waiting.Reason != "" {
		t.Fatalf("a stopped waiting Thread: %s, paused %t, %+v", got.State, got.QueuePaused, got.Waiting)
	}
	m.mu.Lock()
	m.sessions[budget.ID].budget.Reached = true
	// The provider of one Thread alone is signed out.
	m.sessions[out.ID].provider = "other"
	m.infos["other"] = ProviderInfo{Name: "other", SignedOut: true}
	m.startWaitingLocked()
	m.mu.Unlock()
	wantWaiting(t, m, "account", out)
	convOf(t, prov, first).EmitTurn(agentapi.TurnCompleted, "")
	waitWorks(t, m, next)
	pause()
	for _, s := range []SessionSummary{stopped, budget, out} {
		if sent := sentIn(prov, s); len(sent) != 0 {
			t.Errorf("%s was sent %q", s.Title, sent)
		}
	}
	// Resumed by the owner, the stopped Thread waits its turn again.
	noErr(t, m.ResumeQueue(stopped.ID))
	waitUntil(t, "the resumed Thread to wait", func() bool { return mustSummary(t, m, stopped.ID).Waiting.Reason == "limit" })
	convOf(t, prov, next).EmitTurn(agentapi.TurnCompleted, "")
	waitWorks(t, m, stopped)
}

// A paused queue stays paused: a new message to its Thread waits before it,
// starts, and leaves the rest to the owner.
func TestThreadLimitLeavesAPausedQueueAlone(t *testing.T) {
	t.Parallel()
	m, prov, _, project := limited(t, 1)
	sum := launchNamed(t, m, project, "fails", nil)
	waitWorks(t, m, sum)
	conv := convOf(t, prov, sum)
	mustSubmit(t, m, sum.ID, "held", mustUUID(t), ModeQueue, SubmissionQueued)
	conv.EmitTurn(agentapi.TurnFailed, "broken")
	other := launchNamed(t, m, project, "other", nil)
	waitWorks(t, m, other)
	mustSubmit(t, m, sum.ID, "new", mustUUID(t), ModeSend, SubmissionQueued)
	got := detail(t, m, sum.ID)
	if queueTexts(got) != "new,held" || !got.QueuePaused || got.Waiting.Reason != "limit" {
		t.Fatalf("queue %s, paused %t, waiting %+v", queueTexts(got), got.QueuePaused, got.Waiting)
	}
	convOf(t, prov, other).EmitTurn(agentapi.TurnCompleted, "")
	waitWorks(t, m, sum)
	conv.EmitTurn(agentapi.TurnCompleted, "")
	pause()
	if got := detail(t, m, sum.ID); queueTexts(got) != "held" || !got.QueuePaused || len(conv.Sends()) != 2 {
		t.Fatalf("queue %s, paused %t, sends %q", queueTexts(got), got.QueuePaused, conv.Sends())
	}
}

// A runtime that ends an idle conversation does not fail a Thread that waits:
// its turn opens the conversation again.
func TestWaitingThreadSurvivesItsIdleRuntime(t *testing.T) {
	t.Parallel()
	m, prov, _, project := limited(t, 1)
	first := launchNamed(t, m, project, "first", nil)
	waitWorks(t, m, first)
	second := launchNamed(t, m, project, "second", nil)
	convOf(t, prov, second).Exit("idle")
	wantWaiting(t, m, "limit", second)
	convOf(t, prov, first).EmitTurn(agentapi.TurnCompleted, "")
	waitWorks(t, m, second)
}

// Rule 7: a restart keeps the line and its order, and the turns it cut wait
// in it too.
func TestThreadLimitLineSurvivesARestart(t *testing.T) {
	t.Parallel()
	for name, end := range restartEnds {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, st, project := limited(t, 1)
			_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: ptr(store.ResumeAlways)})
			noErr(t, err)
			cut := launchNamed(t, m, project, "cut", nil)
			waitWorks(t, m, cut)
			convOf(t, prov, cut).EmitTurn(agentapi.TurnWorking, "")
			mustSubmit(t, m, cut.ID, "behind the turn", mustUUID(t), ModeQueue, SubmissionQueued)
			routine := launchNamed(t, m, project, "routine run", func(r *CreateRequest) { r.routineID = "routine" })
			one := launchNamed(t, m, project, "one", nil)
			two := launchNamed(t, m, project, "two", nil)
			mustSubmit(t, m, two.ID, "more", mustUUID(t), ModeSend, SubmissionQueued)
			st = end(t, m, st)

			// As with Copilot, a conversation without a message has no record.
			p := agenttest.NewProvider("fake", allCaps)
			all := []SessionSummary{cut, routine, one, two}
			p.AddConversation(cut.ConversationID, nil)
			next := startManager(t, st, p)
			waitWorks(t, next, one)
			pause()
			wantWaiting(t, next, "limit", two, routine)
			if got := mustSummary(t, next, two.ID); got.Queued != 2 || got.Title != "two" {
				t.Fatalf("two after the restart: %d queued, titled %q", got.Queued, got.Title)
			}
			if name == "forced" {
				if got := mustSummary(t, next, cut.ID); got.State != StateInterrupted || !got.QueuePaused || got.Waiting.Reason != "" {
					t.Fatalf("the cut Thread after a forced restart: %s, %+v", got.State, got.Waiting)
				}
				return
			}
			if got := mustSummary(t, next, cut.ID); got.Waiting.Reason != "limit" || got.State != StateInterrupted {
				t.Fatalf("the cut Thread: %s, %+v", got.State, got.Waiting)
			}
			next.mu.Lock()
			needs := next.needsYouLocked()
			next.mu.Unlock()
			if needs != 0 {
				t.Errorf("%d Threads need the owner while they wait", needs)
			}
			// Another restart finds the continuation again, and cuts "one".
			noErr(t, next.Shutdown(context.Background()))
			p = agenttest.NewProvider("fake", allCaps)
			p.AddConversation(cut.ConversationID, nil)
			p.AddConversation(mustSummary(t, next, one.ID).ConversationID, nil)
			next = startManager(t, st, p)
			// What the owner typed goes first, then the oldest.
			for i, step := range []struct {
				sum   SessionSummary
				sends int
				text  string
			}{{two, 1, "two"}, {two, 2, "more"}, {cut, 1, "UAM restarted during your last turn"}, {cut, 2, "behind the turn"}, {routine, 1, "routine run"}, {one, 1, "UAM restarted during your last turn"}} {
				waitUntil(t, "turn of "+step.sum.Title, func() bool { return len(sentIn(p, step.sum)) == step.sends })
				waitWorks(t, next, step.sum)
				pause()
				sends := 0
				for _, s := range all {
					sends += len(sentIn(p, s))
				}
				if sent := sentIn(p, step.sum); sends != i+1 || !strings.HasPrefix(sent[len(sent)-1], step.text) {
					t.Fatalf("turn %d: %d sends, %q", i+1, sends, sent)
				}
				if rec, _ := loadRecord(t, st, "fake", step.sum.ID); rec.Web.ResumeTurn != "" || rec.Web.RunningWork != nil {
					t.Fatalf("the marker of a continuation that is sent is still saved: %+v", rec.Web)
				}
				convOf(t, p, step.sum).EmitTurn(agentapi.TurnCompleted, "")
			}
		})
	}
}

// The owner's message takes the place of a continuation that waits, and a
// Stop drops it.
func TestWaitingContinuationGivesWay(t *testing.T) {
	t.Parallel()
	for _, act := range []string{"message", "stop", "remove", "start now"} {
		t.Run(act, func(t *testing.T) {
			t.Parallel()
			m, prov, st, project := limited(t, 1)
			_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: ptr(store.ResumeAlways)})
			noErr(t, err)
			cut := launchNamed(t, m, project, "cut", nil)
			waitWorks(t, m, cut)
			waits := launchNamed(t, m, project, "waits", nil)
			_ = prov
			noErr(t, m.Shutdown(context.Background()))
			p := agenttest.NewProvider("fake", allCaps)
			p.AddConversation(cut.ConversationID, nil)
			next := startManager(t, st, p)
			waitWorks(t, next, waits)
			d := detail(t, next, cut.ID)
			if d.Waiting.Reason != "limit" || len(d.Queue) != 1 || !strings.HasPrefix(d.Queue[0].RequestID, resumeRequestPrefix) {
				t.Fatalf("the cut Thread: %+v, %+v", d.Waiting, d.Queue)
			}
			if err := next.EditQueued(cut.ID, d.Queue[0].RequestID, "x"); statusOf(err) != http.StatusConflict {
				t.Fatalf("a continuation was edited: %v", err)
			}
			want := []string{}
			switch act {
			case "message":
				mustSubmit(t, next, cut.ID, "do this instead", mustUUID(t), ModeSend, SubmissionQueued)
				want = []string{"do this instead"}
			case "stop":
				_, err := next.Cancel(cut.ID)
				noErr(t, err)
			case "remove":
				noErr(t, next.CancelQueued(cut.ID, d.Queue[0].RequestID))
			case "start now":
				noErr(t, next.SteerQueued(cut.ID, d.Queue[0].RequestID))
				waitWorks(t, next, cut)
				return
			}
			convOf(t, p, waits).EmitTurn(agentapi.TurnCompleted, "")
			pause()
			waitUntil(t, "the Thread's sends", func() bool { return slices.Equal(append([]string{}, sentIn(p, cut)...), want) })
			waitUntil(t, "the marker to go", func() bool { rec, _ := loadRecord(t, st, "fake", cut.ID); return rec.Web.ResumeTurn == "" })
		})
	}
}

// Another Thread's message and what uam sends by itself wait over a restart
// too.
func TestThreadLimitKeepsUAMsPromptsOverARestart(t *testing.T) {
	t.Parallel()
	m, prov, st, project := limited(t, 1)
	busy := launchNamed(t, m, project, "busy", nil)
	waitWorks(t, m, busy)
	quiet, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "quiet"})
	noErr(t, err)
	pair := store.WebMessagePair{ID: "pair", A: min(busy.ID, quiet.ID), B: max(busy.ID, quiet.ID), EndedThrough: "an earlier one", State: store.PairAllowed, Limit: 6, Used: 2,
		Messages: []store.WebPeerMessage{{ID: mustUUID(t), From: busy.ID, To: quiet.ID, Status: peerQueued, At: m.now(), UpdatedAt: m.now()}}}
	m.mu.Lock()
	m.settings.ThreadMessages = true
	m.setPairLocked(pair)
	m.enqueuePeerLocked(m.sessions[quiet.ID], m.peerFromLocked(pair.ID, pair.Messages[0].ID, m.sessions[busy.ID], false), "a message", "a message")
	m.mu.Unlock()
	waitUntil(t, "the message to wait", func() bool { return mustSummary(t, m, quiet.ID).Waiting.Reason == "limit" })
	noErr(t, st.Update(func(cfg *store.Config) error { cfg.WebSettings.ThreadMessages = true; return nil }))
	noErr(t, m.Shutdown(context.Background()))
	_ = prov
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(busy.ConversationID, nil)
	p.AddConversation(quiet.ConversationID, nil)
	next := startManager(t, st, p)
	waitWorks(t, next, quiet)
	if sent := sentIn(p, quiet); len(sent) != 1 || sent[0] != "a message" {
		t.Fatalf("sent = %q", sent)
	}
	next.mu.Lock()
	status := next.pairs["pair"].Messages[0].Status
	next.mu.Unlock()
	if status == peerInterrupted {
		t.Fatal("the message that waited is recorded as interrupted")
	}
	if rec, _ := loadRecord(t, st, "fake", quiet.ID); len(rec.Web.Queue) != 0 {
		t.Fatalf("the message that is sent is still saved: %s", rec.Web.Queue)
	}
}

// Rule 9: a Thread starts after another one ended its turn with nothing
// queued and nothing left running, limit or not.
func TestStartAfterAnotherThread(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	project := addProject(t, m, t.TempDir())
	first := launchNamed(t, m, project, "first", nil)
	waitWorks(t, m, first)
	conv := convOf(t, prov, first)
	after := launchNamed(t, m, project, "after", func(r *CreateRequest) { r.StartAfter = first.ID })
	want := WaitingToStart{Reason: "thread", Thread: first.ID, Title: "first"}
	if after.Waiting != want {
		t.Fatalf("waiting = %+v, want %+v", after.Waiting, want)
	}
	still := func(what string) {
		t.Helper()
		pause()
		if got := mustSummary(t, m, after.ID).Waiting; got != want {
			t.Fatalf("%s: waiting = %+v, want %+v", what, got, want)
		}
	}
	mustSubmit(t, m, first.ID, "queued", mustUUID(t), ModeQueue, SubmissionQueued)
	conv.EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the queued turn", func() bool { return len(conv.Sends()) == 2 })
	still("a queued turn")
	conv.EmitSubagent(agentapi.Subagent{ID: "sub", Background: true, Status: agentapi.SubagentRunning})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	still("a subagent")
	// A failure keeps it, and says so; work that then ends well starts it.
	conv.EmitSubagent(agentapi.Subagent{ID: "sub", Status: agentapi.SubagentFailed})
	waitWorks(t, m, after)

	for state, ended := range map[agentapi.TurnState]string{agentapi.TurnFailed: "failed", agentapi.TurnCancelled: "stopped"} {
		o := launchNamed(t, m, project, "other", nil)
		waitWorks(t, m, o)
		c := convOf(t, prov, o)
		w := launchNamed(t, m, project, "waits", func(r *CreateRequest) { r.StartAfter = o.ID })
		c.EmitTurn(state, "")
		waitUntil(t, ended, func() bool { return mustSummary(t, m, w.ID).Waiting.Ended == ended })
		mustSubmit(t, m, o.ID, "again", mustUUID(t), ModeSend, SubmissionAccepted)
		if got := mustSummary(t, m, w.ID).Waiting; got.Ended != "" || got.Reason != "thread" {
			t.Fatalf("while it works again: %+v", got)
		}
		c.EmitTurn(agentapi.TurnCompleted, "")
		waitWorks(t, m, w)
	}

	// An archived and then deleted Thread is named by the title it had.
	o := launchNamed(t, m, project, "gone", nil)
	waitWorks(t, m, o)
	w := launchNamed(t, m, project, "waits", func(r *CreateRequest) { r.StartAfter = o.ID })
	convOf(t, prov, o).EmitTurn(agentapi.TurnFailed, "")
	_, err := m.Archive(o.ID)
	noErr(t, err)
	if got := mustSummary(t, m, w.ID).Waiting; got.Ended != "archived" {
		t.Fatalf("after the archive: %+v", got)
	}
	noErr(t, m.Delete(o.ID))
	if got := mustSummary(t, m, w.ID).Waiting; got.Ended != "deleted" || got.Title != "gone" {
		t.Fatalf("after the deletion: %+v", got)
	}
	noErr(t, m.SteerQueued(w.ID, detail(t, m, w.ID).Queue[0].RequestID))
	waitWorks(t, m, w)

	// Done already, it starts at once; the limit holds it after that.
	setLimit(t, m, 1)
	now := launchNamed(t, m, project, "after a finished one", func(r *CreateRequest) { r.StartAfter = first.ID })
	if now.Waiting.Reason != "limit" {
		t.Fatalf("waiting = %+v, want the limit alone", now.Waiting)
	}
	for _, id := range []string{"none", o.ID} {
		_, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Prompt: "x", StartAfter: id})
		if statusOf(err) != http.StatusConflict {
			t.Errorf("start after %q = %v, want 409", id, err)
		}
	}
	elsewhere := addProject(t, m, t.TempDir())
	if _, err := m.Create(CreateRequest{Provider: "fake", ProjectID: elsewhere, Prompt: "x", StartAfter: first.ID}); statusOf(err) != http.StatusConflict {
		t.Errorf("start after a Thread of another Project = %v, want 409", err)
	}
}

// The choice survives a restart, which interrupts the other Thread.
func TestStartAfterSurvivesARestart(t *testing.T) {
	t.Parallel()
	m, _, st := newTestManager(t)
	project := addProject(t, m, t.TempDir())
	first := launchNamed(t, m, project, "first", nil)
	waitWorks(t, m, first)
	after := launchNamed(t, m, project, "after", func(r *CreateRequest) { r.StartAfter = first.ID })
	noErr(t, m.Shutdown(context.Background()))
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(first.ConversationID, nil)
	// A page can show the Thread before its first turn: there is no record.
	m.mu.Lock()
	unused := m.sessions[after.ID].unusedLocked() && !m.sessions[first.ID].unusedLocked()
	m.mu.Unlock()
	if !unused {
		t.Fatal("only the waiting Thread never sent a message")
	}
	next := startManager(t, st, p)
	want := WaitingToStart{Reason: "thread", Thread: first.ID, Title: "first", Ended: "interrupted"}
	if got := mustSummary(t, next, after.ID); got.Waiting != want || got.QueuePaused {
		t.Fatalf("after the restart: %+v, paused %t", got.Waiting, got.QueuePaused)
	}
	waitUntil(t, "its empty transcript", func() bool { return detail(t, next, after.ID).History == HistoryLoaded })
	mustSubmit(t, next, first.ID, "go on", mustUUID(t), ModeSend, SubmissionAccepted)
	convOf(t, p, first).EmitTurn(agentapi.TurnCompleted, "")
	waitWorks(t, next, after)
	if rec, _ := loadRecord(t, st, "fake", after.ID); rec.Web.StartAfter != nil {
		t.Fatal("the choice is still saved")
	}
}

// A Stop of a Thread holds the ones it started that wait.
func TestOwnerStopHoldsWaitingChildren(t *testing.T) {
	t.Parallel()
	m, prov, _, project := limited(t, 1)
	parent := launchNamed(t, m, project, "parent", nil)
	waitWorks(t, m, parent)
	child := launchNamed(t, m, project, "child", func(r *CreateRequest) { r.spawnedBy = parent.ID })
	wantWaiting(t, m, "limit", child)
	_, err := m.Cancel(parent.ID)
	noErr(t, err)
	convOf(t, prov, parent).EmitTurn(agentapi.TurnCancelled, "")
	pause()
	if got := mustSummary(t, m, child.ID); got.State != StateCancelled || !got.QueuePaused || len(sentIn(prov, child)) != 0 {
		t.Fatalf("the waiting child of a stopped Thread: %s, paused %t", got.State, got.QueuePaused)
	}
}

// Rule 11: the tool that starts a Thread says that it waits.
func TestCreateTaskSaysTheThreadWaits(t *testing.T) {
	t.Parallel()
	prov := agenttest.NewProvider("fake", utilityCaps)
	m := startManager(t, openTestStore(t), prov)
	parent, conv := busySession(t, m, prov)
	setLimit(t, m, 1)
	args, err := json.Marshal(map[string]string{"project": parent.ProjectID, "prompt": "do it"})
	noErr(t, err)
	res := spawnCall(t, m, conv, agentapi.HostToolCall{TaskID: parent.ID, CallID: "c1", Arguments: args})
	if res.Failed || !strings.Contains(res.Text, "waits to start") {
		t.Fatalf("result = %+v", res)
	}
}

// A routine's time limit counts from the start of its turn.
func TestRoutineTimeLimitWaitsForTheStart(t *testing.T) {
	t.Parallel()
	m, prov, _, project := limited(t, 1)
	first := launchNamed(t, m, project, "first", nil)
	waitWorks(t, m, first)
	sum := launchNamed(t, m, project, "run", func(r *CreateRequest) { r.routineID = "r" })
	r := &store.WebRoutine{ID: "r", MaxMinutes: 5}
	began := m.now()
	run := &activeRun{taskID: sum.ID, started: began}
	hour := began.Add(time.Hour)
	if outcome, _, cancel := m.runOutcome(r, run, hour); outcome != "" || cancel {
		t.Fatalf("a run that waits: %q, cancel %t", outcome, cancel)
	}
	convOf(t, prov, first).EmitTurn(agentapi.TurnCompleted, "")
	waitWorks(t, m, sum)
	if _, _, cancel := m.runOutcome(r, run, hour.Add(4*time.Minute)); cancel {
		t.Fatal("cancelled before its time")
	}
	if _, _, cancel := m.runOutcome(r, run, hour.Add(6*time.Minute)); !cancel {
		t.Fatal("not cancelled after its time")
	}
}

// A routine's run that waits over a restart keeps the autopilot it chose, and
// one whose autopilot cannot be turned on again does not start as an ordinary
// turn.
func TestWaitingRoutineKeepsItsAutopilotOverARestart(t *testing.T) {
	t.Parallel()
	for _, refused := range []bool{false, true} {
		m, first, project := newCommandRoutineManager(t)
		setLimit(t, m, 1)
		busy := launchNamed(t, m, project, "busy", nil)
		waitWorks(t, m, busy)
		in := hourly("Unattended")
		in.Autopilot = ptr(true)
		run := runNow(t, m, project, mustRoutine(t, m, project, in).ID)
		sum := mustSummary(t, m, run.TaskID)
		wantWaiting(t, m, "limit", sum)
		st := m.store
		noErr(t, m.Shutdown(context.Background()))
		prov := &commandProvider{Provider: agenttest.NewProvider("fake", allCaps)}
		if refused {
			prov.fail = errors.New("no autopilot")
		}
		prov.SetModels(routineModels, nil)
		prov.SetCommands([]agentapi.Command{{Name: "autopilot", AllowDuringTurn: true}}, nil)
		prov.AddConversation(busy.ConversationID, nil)
		next := startManager(t, st, prov)
		if got := first.sentNoAutopilot(); len(got) != 1 {
			t.Fatalf("%d prompts were sent before the restart, want 1", len(got))
		}
		if refused {
			waitUntil(t, "the refusal", func() bool {
				d := detail(t, next, sum.ID)
				return d.LastSubmission != nil && strings.Contains(d.LastSubmission.Error, "autopilot could not be turned on")
			})
			if sent := sentIn(prov.Provider, sum); len(sent) != 0 {
				t.Fatalf("sent %q without its autopilot", sent)
			}
			continue
		}
		waitWorks(t, next, sum)
		if got := prov.ran(); !slices.Equal(got, []string{"autopilot on"}) {
			t.Fatalf("commands = %q", got)
		}
		if got := prov.sentNoAutopilot(); !slices.Equal(got, []bool{false}) {
			t.Fatalf("prompts sent with NoAutopilot = %v", got)
		}
	}
}

// A provider that still runs a turn uam does not know of refuses the start:
// the next Thread gets the place, and the refused one starts once that turn
// ended, with no retry in between.
func TestThreadLimitSkipsAThreadItsProviderRefuses(t *testing.T) {
	t.Parallel()
	m, prov, _, project := limited(t, 1)
	first := launchNamed(t, m, project, "first", nil)
	waitWorks(t, m, first)
	refused := launchNamed(t, m, project, "refused", nil)
	next := launchNamed(t, m, project, "next", nil)
	tries := 0
	conv := convOf(t, prov, refused)
	conv.SetSendHook(func(context.Context, string) error { tries++; return agentapi.ErrBusy })
	convOf(t, prov, first).EmitTurn(agentapi.TurnCompleted, "")
	waitWorks(t, m, next)
	pause()
	if got := mustSummary(t, m, refused.ID); got.QueuePaused || got.Queued != 1 || tries != 1 {
		t.Fatalf("the refused Thread: %d queued, paused %t, after %d tries", got.Queued, got.QueuePaused, tries)
	}
	conv.SetSendHook(nil)
	conv.EmitTurn(agentapi.TurnCompleted, "")
	convOf(t, prov, next).EmitTurn(agentapi.TurnCompleted, "")
	waitWorks(t, m, refused)
}

// A message that compacts first has its place while the conversation compacts.
func TestCompactFirstWaitsToStartAndKeepsItsPlace(t *testing.T) {
	t.Parallel()
	m, sum, conv, wrapped, _ := compactFirstManager(t, 80)
	setLimit(t, m, 1)
	project := addProject(t, m, t.TempDir())
	launch := func(prompt string) SessionSummary {
		return launchNamed(t, m, project, prompt, func(r *CreateRequest) { r.Provider = sum.Provider })
	}
	busy := launch("busy")
	waitWorks(t, m, busy)
	compacts, compacted := make(chan struct{}), make(chan struct{})
	wrapped.execute = func(context.Context, string, agentapi.Prompt) (*agentapi.CommandResult, error) {
		close(compacts)
		<-compacted
		return &agentapi.CommandResult{Kind: "completed"}, nil
	}
	if sub, err := m.Submit(sum.ID, PromptRequest{Text: "after a break", RequestID: mustUUID(t), CompactFirst: true}); err != nil || sub.Status != SubmissionQueued {
		t.Fatalf("submit = %+v, %v", sub, err)
	}
	other := launch("other")
	wantWaiting(t, m, "limit", mustSummary(t, m, sum.ID), other)
	_, err := m.Cancel(busy.ID)
	noErr(t, err)
	sink := func() { // the busy Thread's turn ends
		m.mu.Lock()
		s := m.sessions[busy.ID]
		gen := s.gen
		m.mu.Unlock()
		m.handleEvent(s, gen, agentapi.Event{Kind: agentapi.EventTurn, Turn: &agentapi.Turn{State: agentapi.TurnCancelled}})
	}
	sink()
	<-compacts
	pause()
	wantWaiting(t, m, "limit", other)
	close(compacted)
	waitUntil(t, "the message", func() bool { return len(conv.Sends()) == 1 })
	pause()
	wantWaiting(t, m, "limit", other)
}

// A planned stop while a Thread of the line opens its conversation to start
// keeps its place: nothing was sent.
func TestThreadLimitStopDuringAStartKeepsThePlace(t *testing.T) {
	t.Parallel()
	m, prov, st, project := limited(t, 1)
	first := launchNamed(t, m, project, "first", nil)
	waitWorks(t, m, first)
	starts := launchNamed(t, m, project, "starts", nil)
	// A git action in its folder holds the send after the take.
	m.mu.Lock()
	m.gitWrites = map[string]chan struct{}{realPath(m.sessions[starts.ID].workdir): make(chan struct{})}
	m.mu.Unlock()
	convOf(t, prov, first).EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the start", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.sessions[starts.ID].queueSending != nil
	})
	noErr(t, m.Shutdown(context.Background()))
	p := agenttest.NewProvider("fake", allCaps)
	next := startManager(t, st, p)
	waitWorks(t, next, starts)
	if sent := append(sentIn(prov, starts), sentIn(p, starts)...); !slices.Equal(sent, []string{"starts"}) {
		t.Fatalf("sent = %q", sent)
	}
}

func storeLimit(t *testing.T, st *store.Store, n int) {
	t.Helper()
	noErr(t, st.Update(func(cfg *store.Config) error { cfg.WebSettings.ThreadLimit = n; return nil }))
}

// A continuation that waits still names the background work that stopped
// after another restart, and does not go once the owner turned the setting
// off.
func TestWaitingContinuationKeepsItsWork(t *testing.T) {
	t.Parallel()
	for _, off := range []bool{false, true} {
		m, prov, st := newTestManager(t)
		_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: ptr(store.ResumeAlways)})
		noErr(t, err)
		sum, _ := backgroundSession(t, m, prov)
		setLimit(t, m, 1)
		busy := launchNamed(t, m, sum.ProjectID, "busy", nil)
		waitWorks(t, m, busy)
		waits := launchNamed(t, m, sum.ProjectID, "waits", nil)
		start := func() (*Manager, *agenttest.Provider) {
			p := agenttest.NewProvider("fake", allCaps)
			p.AddConversation(sum.ConversationID, nil)
			p.AddConversation(busy.ConversationID, nil)
			return startManager(t, st, p), p
		}
		noErr(t, m.Shutdown(context.Background()))
		next, _ := start()
		waitWorks(t, next, waits)
		wantWaiting(t, next, "limit", sum)
		noErr(t, next.Shutdown(context.Background()))
		third, p := start()
		if off {
			_, err = third.UpdateSettings(SettingsPatch{ResumeTurns: ptr(store.ResumeNever)})
			noErr(t, err)
			// The oldest one has the place; the others go.
			waitUntil(t, "the continuations to go", func() bool {
				return mustSummary(t, third, busy.ID).Queued == 0 && mustSummary(t, third, waits.ID).Queued == 0
			})
			if got := mustSummary(t, third, busy.ID); got.State != StateInterrupted || got.Waiting.Reason != "" {
				t.Fatalf("the Thread whose continuation went: %s, %+v", got.State, got.Waiting)
			}
			continue
		}
		waitUntil(t, "the continuation", func() bool { return len(sentIn(p, sum)) == 1 })
		if sent := sentIn(p, sum)[0]; !strings.Contains(sent, "writer") || !strings.Contains(sent, "npm run dev") {
			t.Fatalf("continuation = %q", sent)
		}
	}
}

// The setup of a new worktree is part of a start: it takes the Thread's
// place, and the message it held goes before what waits meanwhile. A Thread
// that waits for a place does not start its setup.
func TestWorktreeSetupHasAPlaceAndItsTurnToo(t *testing.T) {
	t.Parallel()
	for _, from := range []string{"direct", "queue"} {
		t.Run(from, func(t *testing.T) {
			t.Parallel()
			gate := filepath.Join(t.TempDir(), "go")
			ran := filepath.Join(t.TempDir(), "ran")
			ts, sum, _ := setupThread(t, setupRepo(t, ""), "echo x >> "+ran+"; until [ -e "+gate+" ]; do sleep 0.05; done")
			m := ts.m
			setLimit(t, m, 1)
			sum.Title = "set up"
			if from == "queue" {
				busy := launchNamed(t, m, sum.ProjectID, "busy", nil)
				waitWorks(t, m, busy)
				submitText(t, m, sum.ID, "first", SubmissionQueued)
				wantWaiting(t, m, "limit", sum)
				pause()
				if readFile(t, ran) != "(none)" {
					t.Fatal("the setup ran before the Thread had a place")
				}
				convOf(t, ts.prov, busy).EmitTurn(agentapi.TurnCompleted, "")
			} else {
				submitText(t, m, sum.ID, "first", SubmissionQueued)
			}
			waitUntil(t, "the setup", func() bool { return readFile(t, ran) == "x\n" })
			other := launchNamed(t, m, sum.ProjectID, "other", nil)
			wantWaiting(t, m, "limit", other)
			if got := mustSummary(t, m, sum.ID); got.State != StateStarting || got.Waiting.Reason != "" {
				t.Fatalf("during its setup: %s, %+v", got.State, got.Waiting)
			}
			noErr(t, os.WriteFile(gate, nil, 0o600))
			waitWorks(t, m, sum)
			pause()
			wantWaiting(t, m, "limit", other)
			convOf(t, ts.prov, sum).EmitTurn(agentapi.TurnCompleted, "")
			waitWorks(t, m, other)
		})
	}
}

// Threads the page starts from several open issues wait in the line in the
// order of their start, and each keeps its issue: no second Thread gets it.
func TestThreadsFromIssuesWaitInTheLine(t *testing.T) {
	t.Parallel()
	ts, project, _ := issuesFixture(t)
	m, prov := ts.m, ts.prov
	setLimit(t, m, 1)
	var sums []SessionSummary
	create := func(number int64) (SessionSummary, error) {
		return m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: fmt.Sprintf("#%d", number), RequestID: mustUUID(t),
			Issue: &store.WebSpecIssue{IID: number, URL: fmt.Sprintf("https://github.com/o/r/issues/%d", number)}})
	}
	for number := range int64(3) {
		sum, err := create(number + 1)
		noErr(t, err)
		want := SubmissionQueued
		if number == 0 {
			want = SubmissionAccepted
		}
		mustSubmit(t, m, sum.ID, "Work on "+sum.Name, mustUUID(t), ModeSend, want)
		sums = append(sums, sum)
	}
	wantWaiting(t, m, "limit", sums[1:]...)
	if _, err := create(3); statusOf(err) != http.StatusConflict {
		t.Fatalf("an issue whose Thread waits got a second one: %v", err)
	}
	inTurn(t, m, prov, step{sums[0], "Work on #1"}, step{sums[1], "Work on #2"}, step{sums[2], "Work on #3"})
}
