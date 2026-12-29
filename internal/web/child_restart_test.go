package web

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// cutChild is a creator between turns and the child it started with wake, whose
// turn runs, in a service that continues every turn that its end cuts.
func cutChild(t *testing.T) (m *Manager, st *store.Store, creator, child SessionSummary) {
	t.Helper()
	m, prov, st := newTestManager(t)
	_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(store.ResumeAlways)})
	noErr(t, err)
	creator, conv := createSession(t, m, prov)
	child, cc := spawnOK(t, m, prov, conv, "launch", fmt.Sprintf(`{"project":%q,"prompt":"go","name":"One","wake":true}`, namedProject(t, m, "Target")))
	waitSends(t, cc, 1)
	cc.EmitTurn(agentapi.TurnWorking, "")
	return m, st, creator, child
}

// providerOf is a new provider that knows the conversations of sums.
func providerOf(sums ...SessionSummary) *agenttest.Provider {
	p := agenttest.NewProvider("fake", allCaps)
	for _, sum := range sums {
		p.AddConversation(sum.ConversationID, nil)
	}
	return p
}

// wantTold checks that the creator was told of one end of its child, and that
// its card shows the same; an empty want is no end.
func wantTold(t *testing.T, m *Manager, creator SessionSummary, want string) {
	t.Helper()
	ends := 0
	for _, c := range detail(t, m, creator.ID).ChildThreads {
		for _, e := range c.Events {
			if e.Kind == "end" {
				ends++
			}
		}
	}
	got := told(t, m, creator.ID)
	if want == "" && (got != "" || ends != 0) || want != "" && (strings.Count(got, "ended its turn: ") != 1 || !strings.Contains(got, "ended its turn: "+want) || ends != 1) {
		t.Fatalf("the creator was told %q, with %d ends on its card; want %q", got, ends, want)
	}
}

// A turn that a restart cut and uam continues has not ended for the creator: it
// hears of the end of the continued turn, also after one more restart that came
// before the continuation was sent.
func TestAContinuedChildHasNotEnded(t *testing.T) {
	t.Parallel()
	for end, stop := range restartEnds {
		for _, limit := range []int{0, 2} {
			for _, twice := range []bool{false, true} {
				t.Run(fmt.Sprintf("%s/limit=%d/twice=%t", end, limit, twice), func(t *testing.T) {
					t.Parallel()
					m, st, creator, child := cutChild(t)
					st = stop(t, m, st)
					storeLimit(t, st, limit)
					if twice {
						p := providerOf(creator, child)
						opening := hangOpens(p)
						m = startManager(t, st, p)
						within(t, "the start of the child's agent", opening)
						wantTold(t, m, creator, "")
						st = stop(t, m, st)
					}
					p := providerOf(creator, child)
					m = startManager(t, st, p)
					waitWorks(t, m, child)
					pause()
					wantTold(t, m, creator, "")
					if sent := sentIn(p, creator); len(sent) != 0 {
						t.Fatalf("the creator was woken: %q", sent)
					}
					runTurn(convOf(t, p, child), "c", "all done")
					wantTold(t, m, creator, "completed")
					waitUntil(t, "the wake of the creator", func() bool { return slices.Contains(sentIn(p, creator), wakePrompt) })
				})
			}
		}
	}
}

// The creator hears of the cut turn once uam does not continue it after all.
func TestAChildThatIsNotContinuedHasEnded(t *testing.T) {
	t.Parallel()
	sending := func(err error) func(*agenttest.Provider) {
		return func(p *agenttest.Provider) {
			p.SetOpenHook(func(c *agenttest.Conversation) {
				if strings.Contains(c.Request().Title, "One") {
					c.SetSendHook(func(context.Context, string) error { return err })
				}
			})
		}
	}
	for name, tc := range map[string]struct {
		provider func(*agenttest.Provider)
		// after has the continuation dropped once the service runs.
		after func(t *testing.T, m *Manager, child SessionSummary)
		off   bool
		want  string
	}{
		"refused":              {provider: sending(errors.New("not now")), want: "interrupted"},
		"not known if sent":    {provider: sending(agentapi.ErrSubmissionUncertain), want: "interrupted"},
		"no conversation":      {provider: func(p *agenttest.Provider) { p.SetOpenError(errors.New("no network yet")) }, want: "failed"},
		"turned off meanwhile": {off: true, want: "interrupted"},
		"stopped by the owner": {
			provider: func(p *agenttest.Provider) { hangOpens(p) },
			after: func(t *testing.T, m *Manager, child SessionSummary) {
				waitUntil(t, "the start of the child's agent", func() bool { return mustSummary(t, m, child.ID).State == StateStarting })
				wantTold(t, m, mustSummary(t, m, child.SpawnedBy), "")
				_, err := m.Cancel(child.ID)
				noErr(t, err)
			},
			want: "stopped by the owner",
		},
	} {
		for end, stop := range restartEnds {
			t.Run(name+"/"+end, func(t *testing.T) {
				t.Parallel()
				m, st, creator, child := cutChild(t)
				st = stop(t, m, st)
				if tc.off {
					noErr(t, st.Update(func(cfg *store.Config) error { cfg.WebSettings.ResumeTurns = store.ResumeNever; return nil }))
				}
				p := providerOf(creator, child)
				if tc.provider != nil {
					tc.provider(p)
				}
				m = startManager(t, st, p)
				if tc.after != nil {
					tc.after(t, m, child)
				}
				waitUntil(t, "the note", func() bool { return told(t, m, creator.ID) != "" })
				quiet(m, child.ID)
				wantTold(t, m, creator, tc.want)
			})
		}
	}
}

// A continuation that one restart left to the next and that start drops, and
// one that is dropped as it waits in the line, are ends too.
func TestAChildWhoseWaitingContinuationIsDroppedHasEnded(t *testing.T) {
	t.Parallel()
	for end, stop := range restartEnds {
		t.Run(end, func(t *testing.T) {
			t.Parallel()
			m, st, creator, child := cutChild(t)
			st = stop(t, m, st)
			p := providerOf(creator, child)
			opening := hangOpens(p)
			m = startManager(t, st, p)
			within(t, "the start of the child's agent", opening)
			st = stop(t, m, st)
			noErr(t, st.Update(func(cfg *store.Config) error { cfg.WebSettings.ResumeTurns = store.ResumeNever; return nil }))
			m = startManager(t, st, providerOf(creator, child))
			wantTold(t, m, creator, "interrupted")
			// One more restart says it no second time.
			st = stop(t, m, st)
			m = startManager(t, st, providerOf(creator, child))
			wantTold(t, m, creator, "interrupted")
		})
	}
	t.Run("in the line", func(t *testing.T) {
		t.Parallel()
		m, st, creator, child := cutChild(t)
		mustSubmit(t, m, creator.ID, "mine", mustUUID(t), ModeSend, SubmissionAccepted)
		setSession(m, child.ID, func(s *webSession) { s.turn.timings[0].StartedAt = s.turn.timings[0].StartedAt.Add(1) })
		noErr(t, m.Shutdown(t.Context()))
		storeLimit(t, st, 1)
		m = startManager(t, st, providerOf(creator, child))
		var first, waits SessionSummary
		waitUntil(t, "one of the two to work", func() bool {
			for _, pair := range [][2]SessionSummary{{creator, child}, {child, creator}} {
				if mustSummary(t, m, pair[0].ID).State == StateWorking {
					first, waits = pair[0], pair[1]
				}
			}
			return first.ID != ""
		})
		if waits.ID != child.ID {
			t.Fatal("the child went first")
		}
		wantTold(t, m, creator, "")
		noErr(t, m.ClearQueue(child.ID))
		wantTold(t, m, creator, "interrupted")
	})
}

// A child whose turn ended, and whose command a restart stopped, was told as
// ended already: the command is no second end.
func TestACutCommandIsNoSecondEndOfAChild(t *testing.T) {
	t.Parallel()
	for end, stop := range restartEnds {
		t.Run(end, func(t *testing.T) {
			t.Parallel()
			m, prov, st := newTestManager(t)
			_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(store.ResumeAlways)})
			noErr(t, err)
			creator, conv := createSession(t, m, prov)
			child, cc := spawnOK(t, m, prov, conv, "launch", fmt.Sprintf(`{"project":%q,"prompt":"go","name":"One"}`, namedProject(t, m, "Target")))
			waitSends(t, cc, 1)
			cc.EmitTurn(agentapi.TurnWorking, "")
			cc.Emit(agentapi.Event{Kind: agentapi.EventBackgroundTasks, BackgroundTasks: &agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "sh", Status: "running", Command: "make serve"}}}})
			cc.EmitTurn(agentapi.TurnCompleted, "")
			wantTold(t, m, creator, "completed")
			st = stop(t, m, st)
			noErr(t, st.Update(func(cfg *store.Config) error { cfg.WebSettings.ResumeTurns = store.ResumeNever; return nil }))
			m = startManager(t, st, providerOf(creator, child))
			if got := mustSummary(t, m, child.ID).State; got != StateInterrupted {
				t.Fatalf("the child is %s", got)
			}
			wantTold(t, m, creator, "completed")
		})
	}
}
