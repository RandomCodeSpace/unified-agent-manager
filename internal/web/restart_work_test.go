package web

import (
	"context"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// restartEnds are the ways the service ends: stop leaves the store the next
// start reads. A crash runs no shutdown, so only what was saved is there.
var restartEnds = map[string]func(t *testing.T, m *Manager, st *store.Store) *store.Store{
	"planned": func(t *testing.T, m *Manager, st *store.Store) *store.Store {
		noErr(t, m.Shutdown(context.Background()))
		return st
	},
	"forced": func(t *testing.T, m *Manager, st *store.Store) *store.Store {
		stopped, err := m.shutdownForRestart(context.Background(), true)
		if !stopped {
			t.Fatal("the forced restart did not stop the service")
		}
		noErr(t, err)
		return st
	},
	"crash": func(t *testing.T, m *Manager, st *store.Store) *store.Store {
		noErr(t, m.flush())
		return crashCopy(t, st)
	},
}

// backgroundSession is a Thread whose turn completed while the subagents
// "writer" and "tester" and the command "Dev server" still run; "reader"
// ended before.
func backgroundSession(t *testing.T, m *Manager, prov *agenttest.Provider) (SessionSummary, *agenttest.Conversation) {
	t.Helper()
	sum, conv := busySession(t, m, prov)
	for _, name := range []string{"reader", "writer", "tester"} {
		conv.EmitSubagent(agentapi.Subagent{ID: name + "-id", Name: name, Background: true, Status: agentapi.SubagentRunning})
	}
	conv.EmitSubagent(agentapi.Subagent{ID: "reader-id", Status: agentapi.SubagentCompleted})
	conv.Emit(agentapi.Event{Kind: agentapi.EventBackgroundTasks, BackgroundTasks: &agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{
		{ID: "1", Description: "Dev server", Command: "npm run dev", Status: "running"},
		{ID: "2", Description: "Build", Command: "make", Status: "completed"},
		{ID: "3", Description: "Waited on", Command: "sleep 9", Status: "running", Sync: true},
	}}})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	if got := summaryOf(t, m, sum.ID); got.State != StateCompleted || got.SubagentsRunning != 2 {
		t.Fatalf("before the restart: %s, %d subagents running", got.State, got.SubagentsRunning)
	}
	return sum, conv
}

// A turn can end while its background subagents and commands still run. A
// restart ends those too, so the Thread says which stopped and needs the
// owner, as one whose turn was cut does.
func TestRestartInterruptsBackgroundWork(t *testing.T) {
	t.Parallel()
	for name, end := range restartEnds {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, st := newTestManager(t)
			sum, _ := backgroundSession(t, m, prov)
			st = end(t, m, st)
			p := agenttest.NewProvider("fake", allCaps)
			p.AddConversation(sum.ConversationID, nil)
			next := startManager(t, st, p)
			got := summaryOf(t, next, sum.ID)
			if got.State != StateInterrupted {
				t.Fatalf("state = %s, want interrupted", got.State)
			}
			for _, want := range []string{"writer", "tester", "Dev server"} {
				if !strings.Contains(got.StateDetail, want) {
					t.Errorf("detail %q does not name %s", got.StateDetail, want)
				}
			}
			for _, not := range []string{"reader", "Build", "Waited on"} {
				if strings.Contains(got.StateDetail, not) {
					t.Errorf("detail %q names %s, which did not stop", got.StateDetail, not)
				}
			}
			next.mu.Lock()
			needs := next.needsYouLocked()
			next.mu.Unlock()
			if needs != 1 {
				t.Errorf("%d Threads need the owner, want 1", needs)
			}
			if len(p.Opens()) != 0 {
				t.Error("the Thread was resumed with the setting off")
			}
		})
	}
}

// What a stop cuts is unread unless a visible page shows it, also in a Thread
// the owner already knows to have failed. The page says so once at most.
func TestStoppedWorkIsUnreadWithOneNoticeAtMost(t *testing.T) {
	t.Parallel()
	for name, end := range restartEnds {
		for _, page := range []string{"none", "hidden", "visible"} {
			for _, what := range []string{"turn", "background work", "background work of a failed Thread"} {
				t.Run(name+"/page "+page+"/"+what, func(t *testing.T) {
					t.Parallel()
					m, prov, st := newTestManager(t)
					var sum SessionSummary
					var conv *agenttest.Conversation
					if what == "turn" {
						sum, _ = busySession(t, m, prov)
					} else {
						sum, conv = backgroundSession(t, m, prov)
					}
					if what == "background work of a failed Thread" {
						oneTurn(conv, agentapi.TurnFailed)
						m.MarkRead([]string{sum.ID})
					}
					all, _, err := m.Subscribe("")
					noErr(t, err)
					if page != "none" {
						openPage(t, m, "tab", sum.ID)
					}
					if page == "visible" {
						m.SetViewing("tab", sum.ID)
					}
					st = end(t, m, st)
					told := len(notices(t, all))
					p := agenttest.NewProvider("fake", allCaps)
					p.AddConversation(sum.ConversationID, nil)
					next := startManager(t, st, p)
					all, _, err = next.Subscribe("")
					noErr(t, err)
					got := mustSummary(t, next, sum.ID)
					// After a crash nobody can tell what a page showed.
					want := page != "visible" || name == "crash"
					if told += len(notices(t, all)); got.State != StateInterrupted || got.Unread != want || told > 1 {
						t.Errorf("state %s, unread %t, want %t; %d notices", got.State, got.Unread, want, told)
					}
				})
			}
		}
	}
}

// With Resume interrupted turns on, the agent is told by name what stopped,
// once, also after a forced restart.
func TestResumeTellsTheAgentWhichBackgroundWorkStopped(t *testing.T) {
	t.Parallel()
	for name, end := range restartEnds {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, st := newTestManager(t)
			_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(store.ResumeAlways)})
			noErr(t, err)
			sum, _ := backgroundSession(t, m, prov)
			st = end(t, m, st)
			p := agenttest.NewProvider("fake", allCaps)
			p.AddConversation(sum.ConversationID, nil)
			next := startManager(t, st, p)
			waitUntil(t, "continuation", func() bool { return p.Last() != nil && len(p.Last().Sends()) != 0 })
			sent := p.Last().Sends()
			if len(sent) != 1 {
				t.Fatalf("continuations = %q", sent)
			}
			for _, want := range []string{"writer", "tester", "npm run dev"} {
				if !strings.Contains(sent[0], want) {
					t.Errorf("continuation %q does not name %s", sent[0], want)
				}
			}
			if strings.Contains(sent[0], "during your last turn") || strings.Contains(sent[0], "reader") {
				t.Errorf("continuation = %q", sent[0])
			}
			p.Last().EmitTurn(agentapi.TurnWorking, "")
			if tt := detail(t, next, sum.ID).TurnTimings; tt[len(tt)-1].UAMPrompt != "resume" {
				t.Errorf("the continuation's turn = %+v", tt[len(tt)-1])
			}
			p.Last().EmitTurn(agentapi.TurnCompleted, "")
			noErr(t, next.Shutdown(context.Background()))
			// The work that stopped is told once.
			third := agenttest.NewProvider("fake", allCaps)
			again := startManager(t, st, third)
			if got := summaryOf(t, again, sum.ID); got.State != StateCompleted || len(third.Opens()) != 0 {
				t.Errorf("after the next restart: %s, %d opens", got.State, len(third.Opens()))
			}
		})
	}
}

// What a restart stopped is named to the agent also when the next stop cuts
// the prompt that was to name it.
func TestACrashDuringTheSendKeepsWhatTheRestartStopped(t *testing.T) {
	t.Parallel()
	for _, what := range []string{"the message", "the continuation"} {
		t.Run(what, func(t *testing.T) {
			t.Parallel()
			writer := func(conv *agenttest.Conversation) {
				conv.EmitSubagent(agentapi.Subagent{ID: "w", Name: "writer", Background: true, Status: agentapi.SubagentRunning})
			}
			var sum SessionSummary
			var st *store.Store
			if what == "the message" {
				sum, _, st = cutSendOf(t, "direct", "crash", true, func(_ *Manager, _ SessionSummary, conv *agenttest.Conversation, _ *PromptRequest) { writer(conv) })
			} else {
				m, prov, live := newTestManager(t)
				_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(store.ResumeAlways)})
				noErr(t, err)
				var conv *agenttest.Conversation
				sum, conv = busySession(t, m, prov)
				writer(conv)
				st = restartEnds["crash"](t, m, live)
			}
			p := agenttest.NewProvider("fake", allCaps)
			p.AddConversation(sum.ConversationID, journal(false))
			sending := make(chan struct{})
			p.SetOpenHook(func(c *agenttest.Conversation) {
				c.SetSendHook(func(ctx context.Context, _ string) error {
					close(sending)
					<-ctx.Done()
					return ctx.Err()
				})
			})
			m := startManager(t, st, p)
			within(t, "the send", sending)
			noErr(t, m.flush())
			st = crashCopy(t, st)

			p = agenttest.NewProvider("fake", allCaps)
			p.AddConversation(sum.ConversationID, journal(false))
			m = startManager(t, st, p)
			told := strings.Join(recovered(t, m, p, sum.ID), "\n") + p.Last().Request().Hooks.Prompt(t.Context())
			if !strings.Contains(told, `"writer"`) {
				t.Fatalf("the agent was told %q", told)
			}
			if rec, _ := loadRecord(t, st, "fake", sum.ID); rec.Web.RunningWork != nil {
				t.Fatalf("still saved: %+v", rec.Web.RunningWork)
			}
		})
	}
}

// A cut turn names the subagents that stopped with it: to the owner as the
// page does, and to the agent as it knows them.
func TestRestartNamesSubagentsOfAnInterruptedTurn(t *testing.T) {
	t.Parallel()
	for name, end := range restartEnds {
		start := func(t *testing.T, resume string) (*Manager, *agenttest.Provider, string) {
			t.Parallel()
			m, prov, st := newTestManager(t)
			_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(resume)})
			noErr(t, err)
			sum, conv := busySession(t, m, prov)
			conv.EmitSubagent(agentapi.Subagent{ID: "w", Name: "writer", Description: "write the docs", Status: agentapi.SubagentRunning})
			st = end(t, m, st)
			p := agenttest.NewProvider("fake", allCaps)
			p.AddConversation(sum.ConversationID, nil)
			next := startManager(t, st, p)
			return next, p, sum.ID
		}
		t.Run(name+"/to the owner", func(t *testing.T) {
			next, _, id := start(t, store.ResumeNever)
			if got := summaryOf(t, next, id); got.State != StateInterrupted || !strings.Contains(got.StateDetail, "1 subagent also ran: Write the docs.") {
				t.Fatalf("after the restart: %s, %q", got.State, got.StateDetail)
			}
		})
		t.Run(name+"/to the agent", func(t *testing.T) {
			_, p, _ := start(t, store.ResumeAlways)
			waitUntil(t, "continuation", func() bool { return p.Last() != nil && len(p.Last().Sends()) != 0 })
			if sent := p.Last().Sends(); len(sent) != 1 || !strings.Contains(sent[0], "during your last turn") || !strings.Contains(sent[0], "writer") {
				t.Fatalf("continuation = %q", sent)
			}
		})
	}
}

func TestInterruptedWorkInWords(t *testing.T) {
	t.Parallel()
	items := func(names ...string) (out []store.WebWorkItem) {
		for _, n := range names {
			out = append(out, store.WebWorkItem{Name: n, Own: "own " + n})
		}
		return out
	}
	one := &store.WebWork{Commands: items("Dev server")}
	many := &store.WebWork{Agents: items("a", "b", "c", "d", "e", "f", "g"), Commands: items("h")}
	for _, tc := range []struct {
		cut, routine bool
		work         *store.WebWork
		want         string
	}{
		{true, false, nil, interruptedDetail},
		{false, true, one, interruptedDetail},
		{false, false, one, "UAM stopped while 1 background command was running: Dev server. It was not started again."},
		{false, false, many, "UAM stopped while 7 subagents and 1 background command were running: a, b, c, d, e, f and 2 more. They were not started again."},
		{true, false, one, "UAM stopped while this turn was running; it was not resumed or resent. 1 background command also ran: Dev server."},
	} {
		s := &webSession{}
		if tc.routine {
			s.origin.routineID = "r"
		}
		if got := s.interruptedWhy(tc.cut, tc.work); got != tc.want {
			t.Errorf("detail = %q, want %q", got, tc.want)
		}
	}
	// A question is asked again first; the stopped work waits for its answer.
	for state, want := range map[string]string{
		StateAwaitingAnswer:     "Once I have answered, start again only what is still needed.",
		StateAwaitingPermission: "Start again only what is still needed.",
	} {
		got := interruptedTurn{state: state, work: one}.prompt()
		if !strings.HasPrefix(got, "UAM restarted while you were waiting for") || !strings.Contains(got, `"own Dev server". A detached command can still run`) || !strings.HasSuffix(got, want) {
			t.Errorf("%s: prompt = %q", state, got)
		}
	}
}

// What the owner already told to stop did not stop with the service, and a
// subagent is named as the owner sees it.
func TestRunningWorkSkipsStoppedSubagentsAndUsesTheirLabels(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, _ := backgroundSession(t, m, prov)
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[sum.ID]
	before := s.runningWork()
	if s.runningWork() != before {
		t.Error("unchanged work got a new pointer, which saves the Thread again")
	}
	s.subagents.stopped = map[string]bool{"tester-id": true}
	s.subagents.labels = map[string]string{"writer-id": "API writer"}
	if got := s.runningWork(); len(got.Agents) != 1 || got.Agents[0] != (store.WebWorkItem{Name: "API writer", Own: "writer"}) {
		t.Errorf("agents = %+v", got.Agents)
	}
}

// An older version keeps what it does not know of a Thread and goes on with
// it. What this version saved before is then of the past: it is ignored.
func TestWorkAndMessageSavedBeforeAnOlderVersionRanAreIgnored(t *testing.T) {
	t.Parallel()
	for _, older := range []bool{false, true} {
		for _, what := range []string{"message", "work", "work a stop ended"} {
			t.Run(fmt.Sprintf("%s/older=%t", what, older), func(t *testing.T) {
				t.Parallel()
				var id, conv string
				var st *store.Store
				if what == "message" {
					sum, _, saved := cutSend(t, "direct", "crash", true)
					id, conv, st = sum.ID, sum.ConversationID, saved
				} else {
					m, prov, saved := newTestManager(t)
					_, err := m.UpdateSettings(SettingsPatch{ResumeTurns: new(store.ResumeAlways)})
					noErr(t, err)
					sum, _ := backgroundSession(t, m, prov)
					end := restartEnds["crash"]
					if what == "work a stop ended" {
						end = restartEnds["planned"]
					}
					id, conv, st = sum.ID, sum.ConversationID, end(t, m, saved)
				}
				if older {
					// Another turn ran and ended.
					noErr(t, st.Update(func(cfg *store.Config) error {
						for i, rec := range cfg.Sessions {
							if rec.ID == id {
								web := *rec.Web
								web.Turn, web.Detail, web.ResumeTurn, web.UpdatedAt = StateCompleted, "", "", web.UpdatedAt.Add(time.Minute)
								rec.Web = &web
								cfg.Sessions[i] = rec
							}
						}
						return nil
					}))
				}
				p := agenttest.NewProvider("fake", allCaps)
				p.AddConversation(conv, journal(false))
				m := startManager(t, st, p)
				if !older {
					waitUntil(t, "what was saved", func() bool {
						return queueTexts(detail(t, m, id)) == "B" || p.Last() != nil && len(p.Last().Sends()) != 0
					})
					return
				}
				quiet(m, id)
				if d := detail(t, m, id); d.State != StateCompleted || len(d.Queue) != 0 || len(p.Opens()) != 0 {
					t.Fatalf("state %s, queue %q, %d opens", d.State, queueTexts(d), len(p.Opens()))
				}
				noErr(t, m.Shutdown(context.Background()))
				cfg, err := st.Load()
				noErr(t, err)
				for _, rec := range cfg.Sessions {
					if rec.ID == id && (rec.Web.RunningWork != nil || rec.Web.SentPrompt != nil) {
						t.Errorf("still saved: %+v, %s", rec.Web.RunningWork, rec.Web.SentPrompt)
					}
				}
			})
		}
	}
}
