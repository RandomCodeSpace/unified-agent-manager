package web

import (
	"context"
	"strings"
	"testing"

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

// With Resume interrupted turns on, the agent is told by name what stopped,
// once. A forced restart resumes nothing, as with an interrupted turn.
func TestResumeTellsTheAgentWhichBackgroundWorkStopped(t *testing.T) {
	t.Parallel()
	for name, end := range restartEnds {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, st := newTestManager(t)
			on := true
			_, err := m.UpdateSettings(SettingsPatch{ResumeInterrupted: &on})
			noErr(t, err)
			sum, _ := backgroundSession(t, m, prov)
			st = end(t, m, st)
			p := agenttest.NewProvider("fake", allCaps)
			p.AddConversation(sum.ConversationID, nil)
			next := startManager(t, st, p)
			if name == "forced" {
				if got := summaryOf(t, next, sum.ID); got.State != StateInterrupted || len(p.Opens()) != 0 {
					t.Fatalf("state %s, %d opens after a forced restart", got.State, len(p.Opens()))
				}
				return
			}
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

// A cut turn names the subagents that stopped with it, to the owner and to
// the agent.
func TestRestartNamesSubagentsOfAnInterruptedTurn(t *testing.T) {
	t.Parallel()
	for name, end := range restartEnds {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, st := newTestManager(t)
			on := true
			_, err := m.UpdateSettings(SettingsPatch{ResumeInterrupted: &on})
			noErr(t, err)
			sum, conv := busySession(t, m, prov)
			conv.EmitSubagent(agentapi.Subagent{ID: "w", Name: "writer", Status: agentapi.SubagentRunning})
			st = end(t, m, st)
			p := agenttest.NewProvider("fake", allCaps)
			p.AddConversation(sum.ConversationID, nil)
			next := startManager(t, st, p)
			if name == "forced" {
				if got := summaryOf(t, next, sum.ID); got.State != StateInterrupted || !strings.Contains(got.StateDetail, "writer") {
					t.Fatalf("after a forced restart: %s, %q", got.State, got.StateDetail)
				}
				return
			}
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
			s.routineID = "r"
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
	s.stoppedSubagents = map[string]bool{"tester-id": true}
	s.subagentLabels = map[string]string{"writer-id": "API writer"}
	if got := s.runningWork(); len(got.Agents) != 1 || got.Agents[0] != (store.WebWorkItem{Name: "API writer", Own: "writer"}) {
		t.Errorf("agents = %+v", got.Agents)
	}
}
