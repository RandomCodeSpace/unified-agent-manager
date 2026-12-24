package web

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func TestCancelSubagentRouteIsolatesTargetAndWaitsForProvider(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	sum, conv := createSession(t, ts.m, ts.prov)
	conv.EmitTurn(agentapi.TurnWorking, "")
	for _, id := range []string{"target", "sibling"} {
		conv.EmitSubagent(agentapi.Subagent{ID: id, ParentToolCallID: "call-" + id, Status: agentapi.SubagentRunning})
	}
	for _, id := range []string{"target", "sibling", ""} {
		ix := onceRequest("permission-"+id, id)
		conv.EmitInteraction(ix)
	}
	path := "/api/sessions/" + sum.ID + "/subagents/target/cancel"
	ts.want(t, http.StatusUnauthorized, http.MethodPost, path, "")
	ts.want(t, http.StatusForbidden, http.MethodPost, path, "", auth, withHeader("Sec-Fetch-Site", "cross-site"))
	for i := 0; i < 2; i++ {
		w := ts.do(http.MethodPost, path, "", auth)
		var sa agentapi.Subagent
		if err := json.Unmarshal(w.Body.Bytes(), &sa); err != nil || w.Code != http.StatusOK || sa.ID != "target" || sa.Status != agentapi.SubagentRunning {
			t.Fatalf("cancel = %d %s, %v", w.Code, w.Body, err)
		}
	}
	if ids := conv.SubagentCancels(); len(ids) != 1 || ids[0] != "target" {
		t.Fatalf("provider calls = %v", ids)
	}
	if conv.Cancels() != 0 || len(conv.Sends()) != 0 {
		t.Fatalf("parent touched: cancels %d, sends %v", conv.Cancels(), conv.Sends())
	}
	d := detail(t, ts.m, sum.ID)
	for _, ix := range d.Interactions {
		want := agentapi.InteractionPending
		if ix.AgentID == "target" {
			want = agentapi.InteractionExpired
		}
		if ix.State != want {
			t.Fatalf("interaction = %+v, want %s", ix, want)
		}
	}
	ts.want(t, http.StatusGone, http.MethodPost, "/api/sessions/"+sum.ID+"/interactions/permission-target", `{"decision":"once"}`, auth)
	sub, _, err := ts.m.Subscribe(sum.ID)
	noErr(t, err)
	defer ts.m.Unsubscribe(sub)
	conv.EmitSubagent(agentapi.Subagent{ID: "target", Status: agentapi.SubagentCancelled})
	var event agentapi.Subagent
	decodeField(t, frameOf(t, sub, "subagent"), "subagent", &event)
	if event.ID != "target" || event.Status != agentapi.SubagentCancelled {
		t.Fatalf("SSE = %+v", event)
	}
	if sibling, _ := ts.m.Subagent(sum.ID, "sibling"); sibling.Subagent.Status != agentapi.SubagentRunning {
		t.Fatalf("sibling = %+v", sibling)
	}
	// The parent can continue after the target stops.
	conv.EmitItem(agentapi.Item{ID: "parent-reply", Kind: agentapi.ItemAssistant, Text: "continuing"})
	if d := detail(t, ts.m, sum.ID); len(d.Items) != 1 || d.Items[0].Text != "continuing" {
		t.Fatalf("parent transcript = %+v", d.Items)
	}
	ts.want(t, http.StatusOK, http.MethodPost, path, "", auth)
	if len(conv.SubagentCancels()) != 1 {
		t.Fatal("terminal repeat reached provider")
	}
	if _, err := ts.m.Close(sum.ID); err != nil {
		t.Fatal(err)
	}
	opens := len(ts.prov.Opens())
	ts.want(t, http.StatusOK, http.MethodPost, path, "", auth)
	if len(ts.prov.Opens()) != opens {
		t.Fatal("terminal cancellation reopened conversation")
	}
}

func TestCancelSubagentFailuresAndLifecycle(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	sum, conv := createSession(t, ts.m, ts.prov)
	conv.EmitSubagent(agentapi.Subagent{ID: "target", Status: agentapi.SubagentRunning})
	path := "/api/sessions/" + sum.ID + "/subagents/target/cancel"
	for _, path := range []string{"/api/sessions/missing/subagents/target/cancel", "/api/sessions/" + sum.ID + "/subagents/missing/cancel"} {
		ts.want(t, http.StatusNotFound, http.MethodPost, path, "", auth)
	}
	conv.EmitInteraction(onceRequest("permission", "target"))
	conv.SetCancelSubagentHook(func(context.Context, string) error { return errors.New("provider refused") })
	ts.want(t, http.StatusBadGateway, http.MethodPost, path, "", auth)
	d := detail(t, ts.m, sum.ID)
	if d.Subagents[0].Status != agentapi.SubagentRunning || d.Interactions[0].State != agentapi.InteractionPending {
		t.Fatalf("failed cancel changed state: %+v", d)
	}
	conv.SetCancelSubagentHook(nil)
	ts.want(t, http.StatusOK, http.MethodPost, path, "", auth)
	if len(conv.SubagentCancels()) != 2 {
		t.Fatalf("retry calls = %v", conv.SubagentCancels())
	}
}

func TestCancelledSubagentInteractionsStayExpired(t *testing.T) {
	t.Parallel()
	for _, source := range []string{"response", "event", "history"} {
		t.Run(source, func(t *testing.T) {
			m, prov, _ := newTestManager(t)
			sum, conv := createSession(t, m, prov)
			conv.EmitSubagent(agentapi.Subagent{ID: "target", Status: agentapi.SubagentRunning})
			conv.EmitInteraction(onceRequest("permission", "target"))
			conv.EmitInteraction(agentapi.Interaction{ID: "question", AgentID: "target", Kind: agentapi.InteractionQuestion, State: agentapi.InteractionPending})
			conv.EmitInteraction(onceRequest("sibling", "sibling"))
			switch source {
			case "response":
				if _, err := m.CancelSubagent(sum.ID, "target"); err != nil {
					t.Fatal(err)
				}
			case "event":
				conv.EmitSubagent(agentapi.Subagent{ID: "target", Status: agentapi.SubagentCancelled})
			case "history":
				// A fresh manager reconstructs cancellation from provider history,
				// then receives the permission the provider left pending.
				st := openTestStore(t)
				id := mustUUID(t)
				seedWebRecord(t, st, id, "cancelled-history", StateCompleted)
				prov.AddConversation("cancelled-history", nil, agentapi.Subagent{ID: "target", Status: agentapi.SubagentCancelled})
				m = startManager(t, st, prov)
				noErr(t, m.View(context.Background(), id))
				sum.ID, conv = id, prov.Last()
			}
			conv.EmitInteraction(onceRequest("permission", "target"))
			conv.EmitInteraction(agentapi.Interaction{ID: "question", AgentID: "target", Kind: agentapi.InteractionQuestion, State: agentapi.InteractionPending})
			conv.EmitInteraction(onceRequest("new-permission", "target"))
			conv.EmitInteraction(onceRequest("sibling", "sibling"))
			for _, ix := range detail(t, m, sum.ID).Interactions {
				want := agentapi.InteractionExpired
				if ix.AgentID == "sibling" {
					want = agentapi.InteractionPending
				}
				if ix.State != want {
					t.Fatalf("replayed interaction = %+v, want %s", ix, want)
				}
			}
			if _, err := m.Answer(sum.ID, "permission", agentapi.Answer{Decision: "once"}); statusOf(err) != http.StatusGone {
				t.Fatalf("late Respond = %v", err)
			}
		})
	}
}

func TestCancelSubagentTerminalDoesNotReopenInactiveTask(t *testing.T) {
	t.Parallel()
	for _, terminal := range []agentapi.SubagentStatus{agentapi.SubagentCompleted, agentapi.SubagentFailed, agentapi.SubagentCancelled} {
		t.Run(string(terminal), func(t *testing.T) {
			ts := newTestServer(t, ServerConfig{})
			sum, conv := createSession(t, ts.m, ts.prov)
			conv.EmitSubagent(agentapi.Subagent{ID: "target", Status: terminal})
			if _, err := ts.m.Settle(sum.ID); err != nil {
				t.Fatal(err)
			}
			path := "/api/sessions/" + sum.ID + "/subagents/target/cancel"
			for _, archive := range []bool{false, true} {
				if archive {
					if _, err := ts.m.Archive(sum.ID); err != nil {
						t.Fatal(err)
					}
				}
				ts.want(t, http.StatusOK, http.MethodPost, path, "", withCookie(ts))
				if len(conv.SubagentCancels()) != 0 || len(ts.prov.Opens()) != 1 {
					t.Fatal("terminal inactive cancellation called provider")
				}
			}
		})
	}
}

func TestCancelSubagentProviderConflictAndCompletionRace(t *testing.T) {
	t.Parallel()
	for _, providerErr := range []error{agentapi.ErrUnsupported, agentapi.ErrClosed} {
		t.Run(providerErr.Error(), func(t *testing.T) {
			ts := newTestServer(t, ServerConfig{})
			sum, conv := createSession(t, ts.m, ts.prov)
			conv.EmitSubagent(agentapi.Subagent{ID: "target", Status: agentapi.SubagentRunning})
			conv.SetCancelSubagentHook(func(context.Context, string) error { return providerErr })
			path := "/api/sessions/" + sum.ID + "/subagents/target/cancel"
			ts.want(t, http.StatusConflict, http.MethodPost, path, "", withCookie(ts))
		})
	}
	ts := newTestServer(t, ServerConfig{})
	sum, conv := createSession(t, ts.m, ts.prov)
	conv.EmitSubagent(agentapi.Subagent{ID: "target", Status: agentapi.SubagentRunning})
	conv.SetCancelSubagentHook(func(context.Context, string) error {
		conv.EmitSubagent(agentapi.Subagent{ID: "target", Status: agentapi.SubagentCompleted})
		return errors.New("already finished")
	})
	path := "/api/sessions/" + sum.ID + "/subagents/target/cancel"
	w := ts.do(http.MethodPost, path, "", withCookie(ts))
	var sa agentapi.Subagent
	if err := json.Unmarshal(w.Body.Bytes(), &sa); err != nil || w.Code != http.StatusOK || sa.Status != agentapi.SubagentCompleted {
		t.Fatalf("completion race = %d %s, %v", w.Code, w.Body, err)
	}
}

func TestCancelSubagentAcceptedCompletionRaceExpiresInteractions(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	conv.EmitSubagent(agentapi.Subagent{ID: "target", Status: agentapi.SubagentRunning})
	conv.EmitInteraction(onceRequest("pending", "target"))
	conv.SetCancelSubagentHook(func(context.Context, string) error {
		conv.EmitSubagent(agentapi.Subagent{ID: "target", Status: agentapi.SubagentCompleted})
		return nil
	})
	if sa, err := m.CancelSubagent(sum.ID, "target"); err != nil || sa.Status != agentapi.SubagentCompleted {
		t.Fatalf("cancel = %+v, %v", sa, err)
	}
	if ix := detail(t, m, sum.ID).Interactions[0]; ix.State != agentapi.InteractionExpired {
		t.Fatalf("accepted stop left interaction = %+v", ix)
	}
}

// What a stopped subagent used can come after its end: the page gets the higher
// totals, and its status, error and end time stay.
func TestAStoppedSubagentTakesItsLaterTotals(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, conv := createSession(t, ts.m, ts.prov)
	started := time.Now().Add(-time.Minute).UTC()
	ended := started.Add(30 * time.Second)
	conv.EmitSubagent(agentapi.Subagent{ID: "target", Name: "explore", Status: agentapi.SubagentRunning, StartedAt: started, Tokens: 10, ToolCalls: 3})
	conv.EmitSubagent(agentapi.Subagent{ID: "target", Status: agentapi.SubagentCancelled, Error: "stopped by you", EndedAt: ended})
	sub, _, err := ts.m.Subscribe(sum.ID)
	noErr(t, err)
	defer ts.m.Unsubscribe(sub)
	conv.EmitSubagent(agentapi.Subagent{ID: "target", Status: agentapi.SubagentFailed, Error: "aborted", EndedAt: ended.Add(time.Second), Tokens: 900, ToolCalls: 2})
	want := func(what string, sa agentapi.Subagent) {
		t.Helper()
		if sa.Tokens != 900 || sa.ToolCalls != 3 || sa.Status != agentapi.SubagentCancelled || sa.Error != "stopped by you" || !sa.EndedAt.Equal(ended) || sa.Name != "explore" {
			t.Fatalf("%s = %+v", what, sa)
		}
	}
	var event, shown agentapi.Subagent
	decodeField(t, frameOf(t, sub, "subagent"), "subagent", &event)
	want("the event", event)
	// Fewer, or the same, tell nothing new.
	conv.EmitSubagent(agentapi.Subagent{ID: "target", Status: agentapi.SubagentCancelled, Tokens: 900, ToolCalls: 1})
	conv.EmitSubagent(agentapi.Subagent{ID: "other", Status: agentapi.SubagentRunning})
	if decodeField(t, frameOf(t, sub, "subagent"), "subagent", &shown); shown.ID != "other" {
		t.Fatalf("an event with nothing new: %+v", shown)
	}
	page, err := ts.m.Subagent(sum.ID, "target")
	noErr(t, err)
	want("the page", page.Subagent)
}

// The main agent hears once, with its next tool call or prompt, that the
// owner stopped a subagent it waits for; nothing starts for it. A subagent's
// call does not take the note, and it outlives a restart of uam.
func TestTheMainAgentIsToldOfAStoppedSubagent(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	conv.EmitTurn(agentapi.TurnCompleted, "")
	subs := map[string]agentapi.Subagent{}
	start := func(sa agentapi.Subagent) {
		sa.Status = agentapi.SubagentRunning
		subs[sa.ID] = sa
		conv.EmitSubagent(sa)
	}
	end := func(id string, status agentapi.SubagentStatus) {
		sa := subs[id]
		sa.Status = status
		conv.EmitSubagent(sa)
	}
	stop := func(id string) {
		t.Helper()
		if _, err := m.CancelSubagent(sum.ID, id); err != nil {
			t.Fatal(err)
		}
	}
	conv.SetCancelSubagentHook(func(_ context.Context, id string) error {
		if id == "done" {
			end(id, agentapi.SubagentCompleted) // it finished before the stop
		} else {
			end(id, agentapi.SubagentCancelled)
		}
		return nil
	})
	saved := func() []store.WebChildNote {
		t.Helper()
		noErr(t, m.flush())
		cfg, err := st.Load()
		noErr(t, err)
		return cfg.Sessions[store.Key(prov.Name(), sum.ID)].Web.ChildNotes
	}
	call := func(agent string) string {
		return conv.Request().Hooks.Pre(t.Context(), agentapi.ToolUse{Tool: "view", AgentID: agent}).Context
	}
	start(agentapi.Subagent{ID: "a1", Name: "finder", Description: "Find the \"cause\"", Background: true})
	start(agentapi.Subagent{ID: "done", Name: "quick", Background: true})
	start(agentapi.Subagent{ID: "n1", Name: "nested", ParentAgentID: "a1", Background: true}) // its parent's own call says it
	for _, id := range []string{"a1", "a1", "done", "n1"} {
		stop(id)
	}
	const want = `uam subagent: the owner stopped your subagent "finder" (agent_id a1, task "Find the \"cause\""). No result of this work comes. Go on without it, and do not start it again unless the owner asks.`
	if d := detail(t, m, sum.ID); d.State != StateCompleted || len(conv.Prompts()) != 0 {
		t.Fatalf("a stop started work: %s, %d prompts", d.State, len(conv.Prompts()))
	}
	if got := call("other"); got != "" {
		t.Fatalf("a subagent got the note: %q", got)
	}
	if notes := loadChildNotes(saved()); len(notes) != 1 || notes[0].Text != want || notes[0].Wake {
		t.Fatalf("saved notes = %+v", notes)
	}
	if got := call(""); got != want {
		t.Fatalf("the next call = %q\nwant %q", got, want)
	}
	if got := call("") + conv.Request().Hooks.Prompt(t.Context()); got != "" {
		t.Fatalf("told again: %q", got)
	}

	// Stop of the whole Thread is the owner's own end of the work.
	start(agentapi.Subagent{ID: "a3", Name: "last", Background: true})
	if _, err := m.Cancel(sum.ID); err != nil {
		t.Fatal(err)
	}
	if notes := saved(); len(notes) != 0 {
		t.Fatalf("notes after a stop of the Thread = %+v", notes)
	}
}

// A subagent uam stopped because its model did not answer: the main agent that
// ended its turn to wait for it gets one turn with the note, as for a Thread it
// started. One that works gets the note alone, with its next tool call, or the
// turn after when it makes none, and at its budget none starts until the owner
// raises it.
func TestAStalledSubagentWakesTheWaitingMainAgent(t *testing.T) {
	t.Parallel()
	const note = `uam subagent: uam stopped your subagent "slow" (agent_id a1), because the model did not answer it. No result of this work comes. Go on without it, or start it again at most once if you still need the work.`
	stall := func(conv *agenttest.Conversation) {
		sa := agentapi.Subagent{ID: "a1", Name: "slow", Background: true, Status: agentapi.SubagentRunning}
		conv.EmitSubagent(sa)
		sa.Status = agentapi.SubagentCancelled
		conv.EmitSubagent(sa)
		conv.Request().Hooks.SubagentStalled("a1")
	}
	none := func(t *testing.T, m *Manager, id string, conv *agenttest.Conversation, want int) {
		t.Helper()
		if d := detail(t, m, id); len(d.Queue) != 0 || len(conv.Sends()) != want {
			t.Fatalf("a turn was started: queue %q, sends %q", queueTexts(d), conv.Sends())
		}
	}
	t.Run("idle", func(t *testing.T) {
		t.Parallel()
		m, prov, _ := newTestManager(t)
		sum, conv := createSession(t, m, prov)
		given := make(chan string, 2)
		conv.SetSendHook(func(ctx context.Context, _ string) error {
			conv.EmitTurn(agentapi.TurnWorking, "")
			given <- conv.Request().Hooks.Prompt(ctx)
			return nil
		})
		stall(conv)
		if got := <-given; got != note {
			t.Fatalf("the turn's note = %q", got)
		}
		if sends := waitSends(t, conv, 1); !slices.Equal(sends, []string{wakePrompt}) {
			t.Fatalf("sends %q", sends)
		}
		tt := detail(t, m, sum.ID).TurnTimings
		if got, want := tt[len(tt)-1].Woke, []store.TurnWoke{{Name: "slow", End: endNoAnswer}}; !slices.Equal(got, want) {
			t.Fatalf("woke = %+v, want %+v", got, want)
		}
		conv.EmitTurn(agentapi.TurnCompleted, "")
		none(t, m, sum.ID, conv, 1)
	})
	t.Run("working", func(t *testing.T) {
		t.Parallel()
		m, prov, _ := newTestManager(t)
		sum, conv := busySession(t, m, prov)
		stall(conv)
		if got := conv.Request().Hooks.Pre(t.Context(), agentapi.ToolUse{Tool: "view"}).Context; got != note {
			t.Fatalf("the next call = %q", got)
		}
		conv.EmitTurn(agentapi.TurnCompleted, "")
		none(t, m, sum.ID, conv, 1)
	})
	t.Run("working, with no further call", func(t *testing.T) {
		t.Parallel()
		m, prov, _ := newTestManager(t)
		sum, conv := busySession(t, m, prov)
		stall(conv)
		none(t, m, sum.ID, conv, 1)
		conv.EmitTurn(agentapi.TurnCompleted, "")
		waitSends(t, conv, 2)
		if last := conv.Sends()[1]; last != wakePrompt {
			t.Fatalf("the turn after = %q", last)
		}
	})
	t.Run("after the owner's stop of it", func(t *testing.T) {
		t.Parallel()
		m, prov, _ := newTestManager(t)
		sum, conv := createSession(t, m, prov)
		conv.EmitSubagent(agentapi.Subagent{ID: "a1", Name: "slow", Background: true, Status: agentapi.SubagentRunning})
		if _, err := m.CancelSubagent(sum.ID, "a1"); err != nil {
			t.Fatal(err)
		}
		conv.Request().Hooks.SubagentStalled("a1")
		none(t, m, sum.ID, conv, 0)
		if got := conv.Request().Hooks.Prompt(t.Context()); !strings.HasPrefix(got, "uam subagent: the owner stopped ") {
			t.Fatalf("the note = %q", got)
		}
	})
	t.Run("in a closed Thread", func(t *testing.T) {
		t.Parallel()
		m, prov, _ := newTestManager(t)
		sum, conv := createSession(t, m, prov)
		conv.EmitSubagent(agentapi.Subagent{ID: "a1", Name: "slow", Background: true, Status: agentapi.SubagentRunning})
		setSession(m, sum.ID, func(s *webSession) { s.base = StateClosed })
		conv.Request().Hooks.SubagentStalled("a1")
		none(t, m, sum.ID, conv, 0)
		setSession(m, sum.ID, func(s *webSession) {
			if len(s.family.childNotes) != 0 {
				t.Errorf("notes = %+v", s.family.childNotes)
			}
		})
	})
	t.Run("before a rewind", func(t *testing.T) {
		t.Parallel()
		m, prov, _ := newTestManager(t)
		sum, conv := busySession(t, m, prov)
		stall(conv)
		setSession(m, sum.ID, func(s *webSession) {
			s.family.childNotes = append(s.family.childNotes, store.WebChildNote{Key: "child/end", Text: "uam thread: done"})
			m.resetRewoundLocked(s)
			if len(s.family.childNotes) != 1 || s.family.childNotes[0].Key != "child/end" {
				t.Errorf("notes after the rewind = %+v", s.family.childNotes)
			}
		})
	})
	t.Run("at the budget", func(t *testing.T) {
		t.Parallel()
		m, prov, _ := newTestManager(t)
		sum, conv := createSession(t, m, prov)
		setSession(m, sum.ID, func(s *webSession) { s.budget.limit = store.Budget{Credits: 1, Reached: true} })
		stall(conv)
		none(t, m, sum.ID, conv, 0)
		_, err := m.SetBudget(sum.ID, 0, 0)
		noErr(t, err)
		waitSends(t, conv, 1)
	})
}
