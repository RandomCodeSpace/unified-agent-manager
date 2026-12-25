package web

import (
	"context"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// keepingThread is a Thread that waits for a subagent, with the switch on.
func keepingThread(t *testing.T) (*Manager, SessionSummary, *agenttest.Conversation) {
	t.Helper()
	m, prov, _ := newTestManager(t)
	_, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"keep_cache": true}})
	noErr(t, err)
	sum, conv := createSession(t, m, prov)
	mustSubmit(t, m, sum.ID, "delegate", mustUUID(t), ModeSend, SubmissionAccepted)
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitSubagent(agentapi.Subagent{ID: "helper", Name: "explore", Background: true, Status: agentapi.SubagentRunning})
	conv.EmitItem(agentapi.Item{ID: "a", Kind: agentapi.ItemAssistant, Text: "I wait."})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	return m, sum, conv
}

// The adapter may send its message only while nothing in the Thread, in its
// settings or in the service stands against it.
func TestTheAdapterAsksBeforeItKeepsTheCache(t *testing.T) {
	t.Parallel()
	change := func(f func(m *Manager, s *webSession)) func(*testing.T, *Manager, SessionSummary) {
		return func(_ *testing.T, m *Manager, sum SessionSummary) {
			m.mu.Lock()
			defer m.mu.Unlock()
			f(m, m.sessions[sum.ID])
		}
	}
	for name, stand := range map[string]func(*testing.T, *Manager, SessionSummary){
		"nothing": func(*testing.T, *Manager, SessionSummary) {},
		"the switch": func(t *testing.T, m *Manager, _ SessionSummary) {
			_, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"keep_cache": false}})
			noErr(t, err)
		},
		"a queued message": change(func(m *Manager, s *webSession) {
			s.queue.prompts, s.queue.paused = []QueuedPrompt{{RequestID: "q", Text: "next"}}, true
		}),
		"a message from the queue": change(func(m *Manager, s *webSession) { s.queue.sending = &QueuedPrompt{RequestID: "q"} }),
		"a message that starts":    change(func(m *Manager, s *webSession) { s.limit.starting = true }),
		"the owner's Stop": func(t *testing.T, m *Manager, sum SessionSummary) {
			_, err := m.Cancel(sum.ID)
			noErr(t, err)
		},
		"the budget":            change(func(m *Manager, s *webSession) { s.budget.limit = store.Budget{Credits: 1, Reached: true} }),
		"a retry":               change(func(m *Manager, s *webSession) { s.retry.pending = &FailureRetry{} }),
		"a check":               change(func(m *Manager, s *webSession) { s.loops.gate = &checkGateRun{} }),
		"a backup":              change(func(m *Manager, s *webSession) { m.backups.hold = make(chan struct{}) }),
		"a signed out provider": change(func(m *Manager, s *webSession) { m.infos[s.provider] = ProviderInfo{SignedOut: true} }),
		"a settled thread":      change(func(m *Manager, s *webSession) { s.stage = StageSettled }),
		"an archived thread":    change(func(m *Manager, s *webSession) { s.stage = StageArchived }),
		"a removed thread":      change(func(m *Manager, s *webSession) { s.removed = true }),
		"a running operation":   func(_ *testing.T, m *Manager, sum SessionSummary) { m.sessions[sum.ID].op.Lock() },
		"the end of UAM":        func(t *testing.T, m *Manager, _ SessionSummary) { noErr(t, m.Shutdown(context.Background())) },
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, sum, conv := keepingThread(t)
			may := conv.Request().Hooks.KeepCache
			if !may() {
				t.Fatal("no, for a thread that waits for its subagent")
			}
			stand(t, m, sum)
			if got, want := may(), name == "nothing"; got != want {
				t.Fatalf("may = %v", got)
			}
		})
	}
	// The feature is off until the owner turns it on.
	m, prov, _ := newTestManager(t)
	_, conv := createSession(t, m, prov)
	if m.Settings().KeepCache || conv.Request().Hooks.KeepCache() {
		t.Fatal("on by default")
	}
	conv.Request().Hooks.Count("keep_cache_sent")
	if countOf(m, "keep_cache_sent") != 1 {
		t.Fatal("the adapter's count is lost")
	}
}

// The note is no news: the Thread stays as it was, its last reply is still the
// agent's, and the export leaves the note out.
func TestTheNoteOfAKeptCacheChangesNothing(t *testing.T) {
	t.Parallel()
	m, sum, conv := keepingThread(t)
	before := mustSummary(t, m, sum.ID)
	m.mu.Lock()
	m.sessions[sum.ID].eventAt = m.now().Truncate(0) // a new minute alone is no news
	m.mu.Unlock()
	conv.EmitItem(agentapi.Item{ID: "keep", Kind: agentapi.ItemNotice, Text: "UAM kept the cache active", KeptCache: true})
	after := mustSummary(t, m, sum.ID)
	if after.UpdatedAt != before.UpdatedAt || after.State != before.State || after.SubagentsRunning != 1 {
		t.Fatalf("after the note: %+v, before: %+v", after, before)
	}
	m.mu.Lock()
	last := m.sessions[sum.ID].finishedItemLocked()
	unseen := m.sessions[sum.ID].unseenEnd
	m.mu.Unlock()
	if last != "a" || unseen {
		t.Fatalf("the last item = %q, unseen = %v", last, unseen)
	}
	d := detail(t, m, sum.ID)
	if it := d.Items[len(d.Items)-1]; !it.KeptCache || len(d.TurnTimings) != 1 {
		t.Fatalf("the last item = %+v, turns = %+v", it, d.TurnTimings)
	}
	out := string(renderExport(exportTask{items: d.Items}, "", m.now()))
	if !strings.Contains(out, "I wait.") || strings.Contains(out, "kept the cache") {
		t.Fatalf("export = %s", out)
	}
}

// A prompt can join the turn in which the adapter keeps the cache active. One
// that Copilot did not use there is not lost: after a Stop it is back in the
// paused queue, and after a restart too.
func TestAPromptThatJoinedTheKeptCacheIsNotLost(t *testing.T) {
	t.Parallel()
	start := func() (*Manager, *store.Store, SessionSummary, *agenttest.Conversation) {
		m, prov, st := newTestManager(t)
		sum, conv := busySession(t, m, prov)
		conv.EmitTurn(agentapi.TurnCompleted, "")
		conv.SetSendHook(func(_ context.Context, text string) error {
			prompts := conv.Prompts()
			prompts[len(prompts)-1].SteerAccepted("m-" + text)
			conv.EmitItem(agentapi.Item{ID: "m-" + text, Kind: agentapi.ItemUser, Text: text, Delivery: agentapi.DeliverySteer, SteerStatus: agentapi.SteerAccepted})
			conv.EmitTurn(agentapi.TurnWorking, "")
			return nil
		})
		mustSubmit(t, m, sum.ID, "B", mustUUID(t), "", SubmissionAccepted)
		return m, st, sum, conv
	}

	m, _, sum, conv := start()
	conv.EmitItem(agentapi.Item{ID: "m-B", Kind: agentapi.ItemUser, Text: "B", Delivery: agentapi.DeliverySteer, SteerStatus: agentapi.SteerNotDelivered})
	conv.EmitTurn(agentapi.TurnCancelled, "")
	if d := detail(t, m, sum.ID); queueTexts(d) != "B" || !d.QueuePaused {
		t.Errorf("after a stop: queue %q, paused %t", queueTexts(d), d.QueuePaused)
	}

	m, _, sum, conv = start()
	conv.EmitItem(agentapi.Item{ID: "m-B", Kind: agentapi.ItemUser, Text: "B"})
	conv.EmitTurn(agentapi.TurnCancelled, "")
	if d := detail(t, m, sum.ID); queueTexts(d) != "" {
		t.Errorf("Copilot used it: queue %q", queueTexts(d))
	}

	// The turn fails, and Copilot answers the message a moment later.
	for _, edited := range []bool{false, true} {
		m, _, sum, conv = start()
		conv.EmitItem(agentapi.Item{ID: "m-B", Kind: agentapi.ItemUser, Text: "B", Delivery: agentapi.DeliverySteer, SteerStatus: agentapi.SteerNotDelivered})
		conv.EmitTurn(agentapi.TurnFailed, "")
		d := detail(t, m, sum.ID)
		if queueTexts(d) != "B" {
			t.Fatalf("after a failure: queue %q", queueTexts(d))
		}
		if edited {
			noErr(t, m.EditQueued(sum.ID, d.Queue[0].RequestID, "B2"))
		}
		conv.EmitItem(agentapi.Item{ID: "m-B", Kind: agentapi.ItemUser, Text: "B"})
		conv.EmitTurn(agentapi.TurnWorking, "")
		conv.EmitTurn(agentapi.TurnCompleted, "")
		quiet(m, sum.ID)
		if d = detail(t, m, sum.ID); (queueTexts(d) == "B2") != edited || d.QueuePaused != edited || len(conv.Sends()) != 2 {
			t.Errorf("answered after all, edited %t: queue %q, paused %t, sends %q", edited, queueTexts(d), d.QueuePaused, conv.Sends())
		}
	}

	m, st, sum, _ := start()
	noErr(t, m.flush())
	p := agenttest.NewProvider("fake", allCaps)
	p.AddConversation(sum.ConversationID, journal(false))
	next := startManager(t, crashCopy(t, st), p)
	waitUntil(t, "the message after a restart", func() bool { return queueTexts(detail(t, next, sum.ID)) == "B" })
}
