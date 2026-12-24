package web

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// A step names the Thread that works next and how its prompt begins.
type step struct {
	sum  SessionSummary
	text string
}

// inTurn completes the turns of a limit of one, which run in the order of
// steps.
func inTurn(t *testing.T, m *Manager, p *agenttest.Provider, steps ...step) {
	t.Helper()
	sends := map[string]int{}
	for i, want := range steps {
		sends[want.sum.ID]++
		waitUntil(t, "the turn "+want.text, func() bool { return len(sentIn(p, want.sum)) >= sends[want.sum.ID] })
		waitWorks(t, m, want.sum)
		pause()
		all := 0
		for _, c := range p.Conversations() {
			all += len(c.Sends())
		}
		if sent := sentIn(p, want.sum); all != i+1 || !strings.HasPrefix(sent[len(sent)-1], want.text) {
			t.Fatalf("turn %d is not %q: %d sends, %q", i+1, want.text, all, sent)
		}
		convOf(t, p, want.sum).EmitTurn(agentapi.TurnCompleted, "")
	}
}

// A restart with an interrupted turn, two messages queued behind it and a
// limit of one: the turn waits in the line, its messages follow it, and
// another restart meanwhile changes nothing.
func TestARestartKeepsAnInterruptedTurnAndItsQueueInTheLine(t *testing.T) {
	t.Parallel()
	for _, end := range []string{"crash", "planned"} {
		for _, again := range []string{"", "crash", "planned"} {
			t.Run(end+"/then "+again, func(t *testing.T) {
				t.Parallel()
				m, prov, st, project := limited(t, 1)
				_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: ptr(store.ResumeAlways)})
				noErr(t, err)
				cut := launchNamed(t, m, project, "cut", nil)
				waitWorks(t, m, cut)
				convOf(t, prov, cut).EmitTurn(agentapi.TurnWorking, "")
				mustSubmit(t, m, cut.ID, "one", mustUUID(t), ModeQueue, SubmissionQueued)
				mustSubmit(t, m, cut.ID, "two", mustUUID(t), ModeQueue, SubmissionQueued)
				other := launchNamed(t, m, project, "other", nil)
				start := func(how string) (*Manager, *agenttest.Provider) {
					st = restartEnds[how](t, m, st)
					p := agenttest.NewProvider("fake", allCaps)
					p.AddConversation(cut.ConversationID, nil)
					p.AddConversation(other.ConversationID, nil)
					return startManager(t, st, p), p
				}
				next, p := start(end)
				const continued = "UAM restarted during your last turn"
				waitWorks(t, next, other)
				if d := detail(t, next, cut.ID); d.Waiting.Reason != "limit" || d.State != StateInterrupted || len(d.Queue) != 3 {
					t.Fatalf("the cut Thread: %s, %+v, %q", d.State, d.Waiting, queueTexts(d))
				}
				if again == "" {
					inTurn(t, next, p, step{other, "other"}, step{cut, continued}, step{cut, "one"}, step{cut, "two"})
					return
				}
				m = next
				next, p = start(again)
				// The turn of "other" is cut now too; it began later.
				inTurn(t, next, p, step{cut, continued}, step{cut, "one"}, step{cut, "two"}, step{other, continued})
			})
		}
	}
}

// A planned restart does not wait for an interrupted turn that waits in the
// line with its queue: the restart loses nothing of it.
func TestAPlannedRestartKeepsAWaitingContinuation(t *testing.T) {
	t.Parallel()
	_, w, _ := fakeBinary(t, "v1")
	m, prov, ts, auth := restartManager(t, w)
	setLimit(t, m, 1)
	project := addProject(t, m, t.TempDir())
	first := launchNamed(t, m, project, "first", nil)
	waitWorks(t, m, first)
	cut := launchNamed(t, m, project, "cut", nil)
	m.mu.Lock()
	s := m.sessions[cut.ID]
	s.setBase(StateInterrupted, interruptedDetail)
	s.queue.prompts = []QueuedPrompt{{RequestID: mustUUID(t), Text: "one", QueuedAt: m.now()}}
	s.queue.paused = true
	m.settings.ResumeTurns = store.ResumeAlways
	m.queueResumeLocked(&interruptedTurn{s: s, state: StateWorking, seq: s.turn.seq, queueOpen: true})
	m.startWaitingLocked()
	m.mu.Unlock()
	wantWaiting := func(reason string) {
		t.Helper()
		if got := mustSummary(t, m, cut.ID); got.Waiting.Reason != reason {
			t.Fatalf("waiting = %+v, want %q", got.Waiting, reason)
		}
	}
	wantWaiting("limit")
	if code, st, body := serviceCall(t, ts, auth, "POST", "/api/service/restart"); code != 200 || st.BusyTotal != 1 {
		t.Fatalf("restart = %d %+v %s", code, st, body)
	}
	wantWaiting("restart")
	convOf(t, prov, first).EmitTurn(agentapi.TurnCompleted, "")
	waitUntil(t, "the restart", func() bool { return restartBegun(w) })
	if sent := sentIn(prov, cut); len(sent) != 0 {
		t.Fatalf("sent %q before the restart", sent)
	}
}

// heldRead has p's reads of a conversation's record wait for release.
func heldRead(p *agenttest.Provider) (reading chan struct{}, release func()) {
	reading, held := make(chan struct{}), make(chan struct{})
	p.SetReadHook(func(ctx context.Context, _ agentapi.ReadRequest) (agentapi.History, error) {
		close(reading)
		select {
		case <-held:
			return agentapi.History{Items: journal(false)}, nil
		case <-ctx.Done():
			return agentapi.History{}, ctx.Err()
		}
	})
	return reading, func() { close(held) }
}

// A message a stop kept from the agent waits in the line in place of the
// continuation, before what the owner did not type. Its place is kept while
// uam looks whether it arrived, so no other Thread takes it, also after one
// more restart, which sends it once with what the first one cut.
func TestAKeptMessageKeepsItsPlaceOverAnotherRestart(t *testing.T) {
	t.Parallel()
	for _, how := range []string{"queued", "steer"} {
		t.Run(how, func(t *testing.T) {
			t.Parallel()
			var project string
			sum, b, st := cutSendOf(t, how, "crash", true, func(_ *Manager, sum SessionSummary, _ *agenttest.Conversation, _ *PromptRequest) {
				project = sum.ProjectID
			})
			storeLimit(t, st, 1)
			p := agenttest.NewProvider("fake", allCaps)
			p.AddConversation(sum.ConversationID, journal(false))
			reading, release := heldRead(p)
			m := startManager(t, st, p)
			<-reading
			busy := launchNamed(t, m, project, "busy", nil)
			pause()
			wantWaiting(t, m, "limit", busy)
			noErr(t, m.SteerQueued(busy.ID, detail(t, m, busy.ID).Queue[0].RequestID))
			waitWorks(t, m, busy)
			release()
			waitUntil(t, "the message in the line", func() bool {
				d := detail(t, m, sum.ID)
				return d.Waiting.Reason == "limit" && slices.ContainsFunc(d.Queue, func(q QueuedPrompt) bool { return q.RequestID == b })
			})
			noErr(t, m.Shutdown(context.Background()))
			p = agenttest.NewProvider("fake", allCaps)
			p.AddConversation(sum.ConversationID, journal(false))
			p.AddConversation(busy.ConversationID, nil)
			reading, release = heldRead(p)
			m = startManager(t, st, p)
			<-reading
			pause()
			if sent := sentIn(p, busy); len(sent) != 0 {
				t.Fatalf("a continuation took the place of the message: %q", sent)
			}
			release()
			waitUntil(t, "the message", func() bool { return len(sentIn(p, sum)) == 1 })
			waitWorks(t, m, sum)
			pause()
			if sent := sentIn(p, sum); len(sent) != 1 || sent[0] != "B" || len(sentIn(p, busy)) != 0 {
				t.Fatalf("sent %q; %q", sent, sentIn(p, busy))
			}
			if note := convOf(t, p, sum).Request().Hooks.Prompt(t.Context()); strings.Contains(note, "during your last turn") != (how == "steer") {
				t.Fatalf("note = %q", note)
			}
		})
	}
}

// The place kept for a message is one place: with room for two, another
// Thread does not wait for the check.
func TestTheCheckOfAMessageHoldsOnePlace(t *testing.T) {
	t.Parallel()
	var project string
	sum, _, st := cutSendOf(t, "direct", "crash", true, func(_ *Manager, sum SessionSummary, _ *agenttest.Conversation, _ *PromptRequest) {
		project = sum.ProjectID
	})
	storeLimit(t, st, 2)
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(sum.ConversationID, journal(false))
	reading, release := heldRead(p)
	m := startManager(t, st, p)
	<-reading
	other := launchNamed(t, m, project, "other", nil)
	waitWorks(t, m, other)
	third := launchNamed(t, m, project, "third", nil)
	pause()
	wantWaiting(t, m, "limit", third)
	release()
	waitWorks(t, m, sum)
	wantWaiting(t, m, "limit", third)
}

// A provider that has not answered since the start of uam is not signed out,
// and gets nothing until it answers.
func TestAWaitingThreadOfASlowProviderIsNotSignedOut(t *testing.T) {
	t.Parallel()
	m, _, st, project := limited(t, 1)
	first := launchNamed(t, m, project, "first", nil)
	waitWorks(t, m, first)
	waits := launchNamed(t, m, project, "waits", nil)
	noErr(t, m.Shutdown(context.Background()))
	p := agenttest.NewProvider("fake", allCaps)
	p.SetCheckError(fmt.Errorf("Fake is slow: %w", agentapi.ErrNoAnswer))
	next := startManager(t, st, p)
	wantWaiting(t, next, "restart", waits)
	drainNow(next, waits.ID) // as each start does for every queue
	wantWaiting(t, next, "restart", waits)
	if sent := sentIn(p, waits); len(sent) != 0 {
		t.Fatalf("a provider that did not answer got %q", sent)
	}
	p.SetCheckError(nil)
	noErr(t, next.checkAvailability(t.Context(), p, time.Second))
	waitWorks(t, next, waits)
}
