package web

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// hangOpens has each Open of p wait until the service gives it up, and
// returns a channel that gets one value for each.
func hangOpens(p *agenttest.Provider) <-chan struct{} {
	opening := make(chan struct{}, 16)
	p.SetOpenWait(func(ctx context.Context, _ agentapi.OpenRequest) error {
		opening <- struct{}{}
		<-ctx.Done()
		return ctx.Err()
	})
	return opening
}

// A service that ends again before it continued every interrupted Thread, by
// a stop or a crash, leaves the rest to the next start: here the agent does
// not start for the first one.
func TestAnotherRestartKeepsTheContinuationsNotSentYet(t *testing.T) {
	t.Parallel()
	for end, stop := range restartEnds {
		for _, limit := range []int{0, 2} {
			t.Run(fmt.Sprintf("%s/limit=%d", end, limit), func(t *testing.T) {
				t.Parallel()
				m, prov, st := newTestManager(t)
				_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(store.ResumeAlways)})
				noErr(t, err)
				var cut []SessionSummary
				for range 3 {
					sum, _ := busySession(t, m, prov)
					mustSubmit(t, m, sum.ID, "later", mustUUID(t), ModeQueue, SubmissionQueued)
					cut = append(cut, sum)
				}
				start := func(m *Manager, stop func(*testing.T, *Manager, *store.Store) *store.Store, hang bool) (*Manager, *agenttest.Provider, <-chan struct{}) {
					st = stop(t, m, st)
					storeLimit(t, st, limit)
					p := agenttest.NewProvider("fake", allCaps)
					for _, sum := range cut {
						p.AddConversation(sum.ConversationID, nil)
					}
					var opening <-chan struct{}
					if hang {
						opening = hangOpens(p)
					}
					return startManager(t, st, p), p, opening
				}
				// "Restart now" ends the turns that run for good.
				m, _, opening := start(m, restartEnds["planned"], true)
				within(t, "the first start of the agent", opening)
				m, _, opening = start(m, stop, true)
				within(t, "the start of the agent after one more restart", opening)
				m, p, _ := start(m, stop, false)
				done := map[string]bool{}
				for len(done) < len(cut) {
					waitUntil(t, fmt.Sprintf("the continuation of Thread %d", len(done)+1), func() bool {
						for _, sum := range cut {
							if sent := sentIn(p, sum); !done[sum.ID] && len(sent) != 0 {
								if len(sent) != 1 || !strings.HasPrefix(sent[0], "UAM restarted during your last turn") {
									t.Fatalf("sent %q", sent)
								}
								done[sum.ID] = true
								waitWorks(t, m, sum)
								if d := detail(t, m, sum.ID); queueTexts(d) != "later" || d.QueuePaused {
									t.Fatalf("queue %q, paused %t", queueTexts(d), d.QueuePaused)
								}
								noErr(t, m.ClearQueue(sum.ID))
								convOf(t, p, sum).EmitTurn(agentapi.TurnCompleted, "")
								return true
							}
						}
						return false
					})
				}
				// Continued once: one more restart opens nothing.
				m, p, _ = start(m, stop, false)
				pause()
				for _, sum := range cut {
					quiet(m, sum.ID)
				}
				if len(p.Opens()) != 0 {
					t.Fatalf("%d finished Threads were continued again", len(p.Opens()))
				}
			})
		}
	}
}

// A message a stop kept from the agent goes by itself after one more stop or
// crash too, while uam still checks whether it arrived and while the agent
// opens for it. The agent is told what the first stop cut.
func TestAnotherRestartKeepsTheMessageNotSentYet(t *testing.T) {
	t.Parallel()
	for end, stop := range restartEnds {
		for _, how := range []string{"direct", "queued", "steer"} {
			for _, during := range []string{"the check", "the open"} {
				t.Run(end+"/"+how+"/"+during, func(t *testing.T) {
					t.Parallel()
					sum, b, st := cutSend(t, how, "crash", true)
					start := func() (*Manager, *agenttest.Provider, chan struct{}, <-chan struct{}) {
						p := agenttest.NewProvider("fake", allCaps)
						p.AddConversation(sum.ConversationID, journal(false))
						if during == "the check" {
							reading, _ := heldRead(p)
							return startManager(t, st, p), p, reading, nil
						}
						opening := hangOpens(p)
						return startManager(t, st, p), p, nil, opening
					}
					for range 2 {
						m, _, reading, opening := start()
						if during == "the check" {
							within(t, during, reading)
						} else {
							within(t, during, opening)
						}
						st = stop(t, m, st)
					}
					p := agenttest.NewProvider("fake", allCaps)
					p.AddConversation(sum.ConversationID, journal(false))
					m := startManager(t, st, p)
					if sent := recovered(t, m, p, sum.ID); len(sent) != 1 || sent[0] != "B" {
						t.Fatalf("sent %q, want the message", sent)
					}
					want := ""
					if how == "queued" {
						want = "C"
					}
					if d := detail(t, m, sum.ID); queueTexts(d) != want || d.QueuePaused || d.LastSubmission == nil || d.LastSubmission.RequestID != b {
						t.Fatalf("queue %q, paused %t, last %+v", queueTexts(d), d.QueuePaused, d.LastSubmission)
					}
					if note := p.Last().Request().Hooks.Prompt(t.Context()); strings.Contains(note, "during your last turn") != (how == "steer") {
						t.Fatalf("note = %q", note)
					}
				})
			}
		}
	}
}

// A question whose new request the next stop cut before the agent had it is
// asked again by the start after that.
func TestAnotherRestartAsksTheQuestionAgain(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(store.ResumeAlways)})
	noErr(t, err)
	sum, conv := busySession(t, m, prov)
	conv.EmitInteraction(agentapi.Interaction{ID: "question", Kind: agentapi.InteractionQuestion, Questions: []agentapi.Question{{Text: "Color?", Custom: true}}})
	noErr(t, m.Shutdown(context.Background()))

	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(sum.ConversationID, nil)
	sending := make(chan struct{}, 1)
	p.SetOpenHook(func(c *agenttest.Conversation) {
		c.SetSendHook(func(ctx context.Context, _ string) error {
			sending <- struct{}{}
			<-ctx.Done()
			return ctx.Err() // not written
		})
	})
	m = startManager(t, st, p)
	within(t, "the question's send", sending)
	noErr(t, m.Shutdown(context.Background()))

	p = agenttest.NewProvider("fake", allCaps)
	p.AddConversation(sum.ConversationID, nil)
	m = startManager(t, st, p)
	if sent := recovered(t, m, p, sum.ID); len(sent) != 1 || !strings.Contains(sent[0], "unanswered question") {
		t.Fatalf("sent %q", sent)
	}
}

// A continuation is tried once: one that failed, or that the owner's message
// took over from, does not come back with a later restart.
func TestAnotherRestartLeavesWhatIsNoLongerDue(t *testing.T) {
	t.Parallel()
	for name, fail := range map[string]bool{"the continuation failed": true, "the owner went on": false} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, st := newTestManager(t)
			_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(store.ResumeAlways)})
			noErr(t, err)
			sum, _ := busySession(t, m, prov)
			noErr(t, m.Shutdown(context.Background()))
			p := agenttest.NewProvider("fake", allCaps)
			p.AddConversation(sum.ConversationID, nil)
			if fail {
				p.SetOpenHook(func(c *agenttest.Conversation) {
					c.SetSendHook(func(context.Context, string) error { return errors.New("not now") })
				})
			}
			m = startManager(t, st, p)
			recovered(t, m, p, sum.ID)
			if !fail {
				p.Last().EmitTurn(agentapi.TurnWorking, "")
				p.Last().EmitTurn(agentapi.TurnFailed, "broken")
				mustSubmit(t, m, sum.ID, "go on", mustUUID(t), ModeSend, SubmissionAccepted)
				p.Last().EmitTurn(agentapi.TurnWorking, "")
				p.Last().EmitTurn(agentapi.TurnCompleted, "")
			}
			noErr(t, m.Shutdown(context.Background()))
			p = agenttest.NewProvider("fake", allCaps)
			p.AddConversation(sum.ConversationID, nil)
			m = startManager(t, st, p)
			pause()
			quiet(m, sum.ID)
			if n := len(p.Opens()); n != 0 {
				t.Fatalf("opened %d conversations", n)
			}
		})
	}
}

// What a save during the wait says of a message the owner took back from the
// queue: only the work that stopped with it is left to continue.
func TestASavedContinuationForgetsAMessageTheOwnerTookBack(t *testing.T) {
	t.Parallel()
	b := QueuedPrompt{RequestID: mustUUID(t), Text: "B"}
	for _, c := range []struct {
		name  string
		queue []QueuedPrompt
		work  *store.WebWork
		want  string
		kept  bool
	}{
		{"in the queue", []QueuedPrompt{b}, nil, StateWorking, true},
		{"taken back", nil, nil, "", false},
		{"taken back, with work", nil, &store.WebWork{Commands: []store.WebWorkItem{{Name: "make"}}}, resumeBackground, false},
	} {
		s := &webSession{resume: threadResume{state: StateWorking}, queue: threadQueue{prompts: c.queue}}
		s.resume.interrupted = &interruptedTurn{s: s, state: StateWorking, work: c.work, sent: &sentPrompt{QueuedPrompt: b, back: true}}
		if got, kept := s.savedResumeTurn(), s.savedSentPrompt() != nil; got != c.want || kept != c.kept || len(s.savedQueue()) != 0 {
			t.Errorf("%s: marker %q, message kept %t, queue %d; want %q, %t, 0", c.name, got, kept, len(s.savedQueue()), c.want, c.kept)
		}
	}
}
