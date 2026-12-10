package web

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// settleAnswer is a decision that gives "done" the probability done and
// "asks" the rest.
func settleAnswer(done float64) agentapi.ChoicesAnswer {
	return agentapi.ChoicesAnswer{Model: "decider", Probabilities: map[string]map[string]float64{
		settleQuestion.Name: {settleDone: done, "asks": 1 - done, "unfinished": 0, "failed": 0}}}
}

func (p *choicesProvider) setAnswer(a agentapi.ChoicesAnswer) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.answer = a
}

// settleFixture is a Thread of a provider whose decision model says "done".
func settleFixture(t *testing.T) (*Manager, *choicesProvider, *store.Store, SessionSummary, *agenttest.Conversation) {
	t.Helper()
	caps := assistCaps
	caps.DecisionModel, caps.DecisionModels = "First", &choicesDecisionModels
	prov := &choicesProvider{Pager: agenttest.NewPager("fake", caps)}
	prov.SetModels(selectionModels(), nil)
	prov.setAnswer(settleAnswer(1))
	st := openTestStore(t)
	m := startManager(t, st, prov)
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, m, t.TempDir()), Name: "t"})
	noErr(t, err)
	return m, prov, st, sum, prov.Last()
}

// judged waits for the verdict of the turn the transcript ends with.
func judged(t *testing.T, m *Manager, id string) *store.WebSettleVerdict {
	t.Helper()
	var v *store.WebSettleVerdict
	waitUntil(t, "the settle verdict", func() bool {
		setSession(m, id, func(s *webSession) { v = s.settleVerdict })
		return v != nil
	})
	return v
}

// The decision model is asked once per finished turn, on the least context;
// the verdict survives a restart and a repeated turn end, and a new turn
// clears it.
func TestSettleSuggestionIsAskedOncePerFinishedTurn(t *testing.T) {
	t.Parallel()
	m, prov, st, sum, conv := settleFixture(t)

	conv.EmitTurn(agentapi.TurnWorking, "")
	if got := mustSummary(t, m, sum.ID); got.SettleSuggestion != "" || len(prov.requests()) != 0 {
		t.Fatalf("while working: %q after %d calls", got.SettleSuggestion, len(prov.requests()))
	}
	finishTurn(conv, "fix the test", "Fixed and pushed.")
	if v := judged(t, m, sum.ID); *v != (store.WebSettleVerdict{ItemID: "a-fix the test", Choice: settleDone, Score: 1}) {
		t.Fatalf("verdict = %+v", v)
	}
	if got := mustSummary(t, m, sum.ID); got.SettleSuggestion != settleReason || got.Stage != StageActive {
		t.Fatalf("summary = %q, stage %q", got.SettleSuggestion, got.Stage)
	}
	asked := prov.requests()
	if len(asked) != 1 || asked[0].Purpose != purposeSettle || asked[0].Model != "" || len(asked[0].Questions) != 1 ||
		asked[0].Input != "<owner_request>\nfix the test\n</owner_request>\n<agent_reply_end>\nFixed and pushed.\n</agent_reply_end>\nTurn ended: completed (Answered)" {
		t.Fatalf("asked = %+v", asked)
	}
	// Counted and logged like any other Utility call.
	log := m.UtilityLog(0, 10)
	if len(log.Calls) != 1 || log.Calls[0].Purpose != "decision-"+purposeSettle || log.Calls[0].TaskID != sum.ID || log.Calls[0].Uncounted || log.Today.Calls != 1 {
		t.Fatalf("utility log = %+v, today %+v", log.Calls, log.Today)
	}

	// The same turn ending again asks nothing.
	conv.EmitTurn(agentapi.TurnCompleted, "")
	conv.EmitTitle("synced")
	waitUntil(t, "the title", func() bool { return mustSummary(t, m, sum.ID).Title == "synced" })
	if n := len(prov.requests()); n != 1 {
		t.Fatalf("%d calls after the turn ended twice", n)
	}

	// Nor does a restart, which keeps the suggestion.
	noErr(t, m.Shutdown(context.Background()))
	prov.SetHistory(conv.ID(), agentapi.History{Items: []agentapi.Item{
		{ID: "u-fix the test", Kind: agentapi.ItemUser, Text: "fix the test"},
		{ID: "a-fix the test", Kind: agentapi.ItemAssistant, Text: "Fixed and pushed."},
	}})
	m2 := startManager(t, st, prov)
	if got := mustSummary(t, m2, sum.ID); got.SettleSuggestion != settleReason {
		t.Fatalf("after a restart = %q", got.SettleSuggestion)
	}
	// A viewer reopens the conversation.
	noErr(t, m2.View(context.Background(), sum.ID))
	waitUntil(t, "the reopened conversation", func() bool { return mustSummary(t, m2, sum.ID).Open })
	waitHistory(t, m2, sum.ID, HistoryLoaded)
	conv2 := prov.Last()
	conv2.EmitTurn(agentapi.TurnCompleted, "")
	conv2.EmitTitle("synced again")
	waitUntil(t, "the title", func() bool { return mustSummary(t, m2, sum.ID).Title == "synced again" })
	if got := mustSummary(t, m2, sum.ID); got.SettleSuggestion != settleReason || len(prov.requests()) != 1 {
		t.Fatalf("after a restart and a repeated turn end = %q after %d calls", got.SettleSuggestion, len(prov.requests()))
	}

	// A new turn clears the verdict, and its own end is judged.
	conv2.EmitTurn(agentapi.TurnWorking, "")
	var held *store.WebSettleVerdict
	setSession(m2, sum.ID, func(s *webSession) { held = s.settleVerdict })
	if got := mustSummary(t, m2, sum.ID); got.SettleSuggestion != "" || held != nil {
		t.Fatalf("in a new turn = %q, verdict %+v", got.SettleSuggestion, held)
	}
	prov.setAnswer(settleAnswer(0))
	finishTurn(conv2, "now the docs", "Which page should I start with?")
	if v := judged(t, m2, sum.ID); v.ItemID != "a-now the docs" || v.Choice != "asks" || len(prov.requests()) != 2 {
		t.Fatalf("second verdict = %+v after %d calls", v, len(prov.requests()))
	}
	if got := mustSummary(t, m2, sum.ID); got.SettleSuggestion != "" {
		t.Fatalf("a reply that asks is suggested: %q", got.SettleSuggestion)
	}
}

// What local state already answers is never put to the model: a turn that
// did not complete, a waiting request, queued prompts, running subagents or
// background tasks, the switch, a missing decision model. Work that outlives
// the turn is judged once it ends.
func TestSettleSuggestionAsksNothingLocalStateAnswers(t *testing.T) {
	t.Parallel()
	running := agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "server", Status: "running"}}}
	for name, tc := range map[string]struct {
		// end plays the end of a turn that left the Thread held.
		end func(*testing.T, *Manager, SessionSummary, *agenttest.Conversation)
		// lift, when set, ends what held it: the verdict is asked for then.
		lift func(*agenttest.Conversation)
	}{
		"failed turn": {end: func(_ *testing.T, _ *Manager, _ SessionSummary, conv *agenttest.Conversation) {
			conv.EmitTurn(agentapi.TurnWorking, "")
			conv.EmitItem(agentapi.Item{ID: "a1", Kind: agentapi.ItemAssistant, Text: "Done."})
			conv.EmitTurn(agentapi.TurnFailed, "boom")
		}},
		"stopped turn": {end: func(_ *testing.T, _ *Manager, _ SessionSummary, conv *agenttest.Conversation) {
			conv.EmitTurn(agentapi.TurnWorking, "")
			conv.EmitItem(agentapi.Item{ID: "a1", Kind: agentapi.ItemAssistant, Text: "Done."})
			conv.EmitTurn(agentapi.TurnCancelled, "")
		}},
		"no reply": {end: func(_ *testing.T, _ *Manager, _ SessionSummary, conv *agenttest.Conversation) {
			conv.EmitTurn(agentapi.TurnWorking, "")
			conv.EmitTurn(agentapi.TurnCompleted, "")
		}},
		"question waiting": {end: func(_ *testing.T, _ *Manager, _ SessionSummary, conv *agenttest.Conversation) {
			conv.EmitInteraction(question("q1"))
			finishTurn(conv, "do it", "Done.")
		}},
		"permission waiting": {end: func(_ *testing.T, _ *Manager, _ SessionSummary, conv *agenttest.Conversation) {
			conv.EmitInteraction(permissionRequest("p1"))
			finishTurn(conv, "do it", "Done.")
		}},
		"queued prompt": {end: func(t *testing.T, m *Manager, sum SessionSummary, conv *agenttest.Conversation) {
			// The queue stays paused after a stop, so the prompt waits past the turn's end.
			_, err := m.Submit(sum.ID, PromptRequest{Text: "work", RequestID: mustUUID(t), Mode: ModeSend})
			noErr(t, err)
			_, err = m.Submit(sum.ID, PromptRequest{Text: "later", RequestID: mustUUID(t), Mode: ModeQueue})
			noErr(t, err)
			conv.EmitTurn(agentapi.TurnCancelled, "")
			setSession(m, sum.ID, func(s *webSession) { s.settleDue = true; s.base = StateCompleted })
			conv.EmitItem(agentapi.Item{ID: "a1", Kind: agentapi.ItemAssistant, Text: "Done."})
		}},
		"switch off": {end: func(t *testing.T, m *Manager, _ SessionSummary, conv *agenttest.Conversation) {
			off := false
			_, err := m.UpdateSettings(SettingsPatch{SuggestSettle: &off})
			noErr(t, err)
			finishTurn(conv, "do it", "Done.")
		}},
		"subagent running": {
			end: func(_ *testing.T, _ *Manager, _ SessionSummary, conv *agenttest.Conversation) {
				conv.EmitSubagent(agentapi.Subagent{ID: "s1", Name: "survey", Status: agentapi.SubagentRunning})
				finishTurn(conv, "do it", "Done.")
			},
			lift: func(conv *agenttest.Conversation) {
				conv.EmitSubagent(agentapi.Subagent{ID: "s1", Name: "survey", Status: agentapi.SubagentCompleted})
			},
		},
		"background task running": {
			end: func(_ *testing.T, _ *Manager, _ SessionSummary, conv *agenttest.Conversation) {
				conv.Emit(agentapi.Event{Kind: agentapi.EventBackgroundTasks, BackgroundTasks: &running})
				finishTurn(conv, "do it", "Done.")
			},
			lift: func(conv *agenttest.Conversation) {
				conv.Emit(agentapi.Event{Kind: agentapi.EventBackgroundTasks, BackgroundTasks: &agentapi.BackgroundTasks{Known: true}})
			},
		},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, _, sum, conv := settleFixture(t)
			tc.end(t, m, sum, conv)
			conv.EmitTitle("synced")
			waitUntil(t, "the title", func() bool { return mustSummary(t, m, sum.ID).Title == "synced" })
			judging := ""
			setSession(m, sum.ID, func(s *webSession) { judging = s.settleJudging })
			if got := mustSummary(t, m, sum.ID); got.SettleSuggestion != "" || judging != "" || len(prov.requests()) != 0 {
				t.Fatalf("held by %s: %q, judging %q, after %d calls (state %s)", name, got.SettleSuggestion, judging, len(prov.requests()), got.State)
			}
			if tc.lift == nil {
				return
			}
			tc.lift(conv)
			judged(t, m, sum.ID)
			if got := mustSummary(t, m, sum.ID); got.SettleSuggestion != settleReason || len(prov.requests()) != 1 {
				t.Fatalf("once quiet: %q after %d calls", got.SettleSuggestion, len(prov.requests()))
			}
		})
	}

	t.Run("no decision model", func(t *testing.T) {
		t.Parallel()
		prov := newChoicesProvider()
		m := startManager(t, openTestStore(t), prov)
		sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: addProject(t, m, t.TempDir()), Name: "t"})
		noErr(t, err)
		finishTurn(prov.Last(), "do it", "Done.")
		var due bool
		setSession(m, sum.ID, func(s *webSession) { due = s.settleDue })
		if got := mustSummary(t, m, sum.ID); due || got.SettleSuggestion != "" || len(prov.requests())+len(m.UtilityLog(0, 10).Calls) != 0 {
			t.Fatalf("without a decision model: due %v, %q, %d calls", due, got.SettleSuggestion, len(prov.requests()))
		}
	})
}

// A verdict that is tied, low, refused, another option's or unusable makes
// no suggestion and shows no error; each still cost one call only.
func TestSettleSuggestionNeedsAClearVerdict(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		answer agentapi.ChoicesAnswer
		want   *store.WebSettleVerdict
	}{
		"tied":    {settleAnswer(0.5), &store.WebSettleVerdict{ItemID: "a-do it", Score: 0.5}},
		"low":     {settleAnswer(0.6), &store.WebSettleVerdict{ItemID: "a-do it", Choice: settleDone, Score: 0.6}},
		"asks":    {settleAnswer(0.1), &store.WebSettleVerdict{ItemID: "a-do it", Choice: "asks", Score: 0.9}},
		"refused": {agentapi.ChoicesAnswer{Model: "decider", Probabilities: map[string]map[string]float64{}}, &store.WebSettleVerdict{ItemID: "a-do it"}},
		"invalid": {agentapi.ChoicesAnswer{Model: "decider", Probabilities: map[string]map[string]float64{"other": {"x": 1}}}, nil},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, _, sum, conv := settleFixture(t)
			prov.setAnswer(tc.answer)
			finishTurn(conv, "do it", "Done.")
			waitUntil(t, "the call to end", func() bool {
				judging := ""
				setSession(m, sum.ID, func(s *webSession) { judging = s.settleJudging })
				return len(prov.requests()) == 1 && judging == ""
			})
			var got *store.WebSettleVerdict
			setSession(m, sum.ID, func(s *webSession) { got = s.settleVerdict })
			if (got == nil) != (tc.want == nil) || got != nil && *got != *tc.want {
				t.Fatalf("verdict = %+v, want %+v", got, tc.want)
			}
			if s := mustSummary(t, m, sum.ID); s.SettleSuggestion != "" || s.State != StateCompleted || s.StateDetail != "" {
				t.Fatalf("summary = %q, state %s %q", s.SettleSuggestion, s.State, s.StateDetail)
			}
			// Nothing asks again while the turn stays the last.
			conv.EmitTurn(agentapi.TurnCompleted, "")
			conv.EmitTitle("synced")
			waitUntil(t, "the title", func() bool { return mustSummary(t, m, sum.ID).Title == "synced" })
			if tc.want != nil && len(prov.requests()) != 1 {
				t.Fatalf("%d calls for one turn", len(prov.requests()))
			}
		})
	}
}

// Unsaved work Settle's guard would stop on hides the suggestion without a
// call of its own; the verdict stays, so saving the work shows it. A Thread
// put away has none.
func TestSettleSuggestionHidesBehindUnsavedWork(t *testing.T) {
	t.Parallel()
	m, prov, _, sum, conv := settleFixture(t)
	finishTurn(conv, "do it", "Done.")
	judged(t, m, sum.ID)
	shown := func() string { return mustSummary(t, m, sum.ID).SettleSuggestion }

	// A shared folder's Thread: its own changed files.
	setSession(m, sum.ID, func(s *webSession) { s.diff = &DiffStat{Files: 2} })
	if got := shown(); got != "" {
		t.Fatalf("with its own unsaved files = %q", got)
	}
	setSession(m, sum.ID, func(s *webSession) { s.diff = nil })
	if got := shown(); got != settleReason {
		t.Fatalf("once saved = %q", got)
	}
	// A Thread in its own worktree: all of the worktree's unsaved work.
	setSession(m, sum.ID, func(s *webSession) {
		s.place = &store.WebPlace{Worktree: s.workdir}
		m.pendingTop, m.gitPending = map[string]string{s.workdir: s.workdir}, map[string]*GitPending{s.workdir: {Unpushed: 1}}
	})
	if got := shown(); got != "" {
		t.Fatalf("with unpushed commits in its worktree = %q", got)
	}
	setSession(m, sum.ID, func(s *webSession) { s.place = nil })
	if got := shown(); got != settleReason || len(prov.requests()) != 1 {
		t.Fatalf("in a shared folder = %q after %d calls", got, len(prov.requests()))
	}

	// Turned off, it hides; settled, the Thread has none.
	off, on := false, true
	_, err := m.UpdateSettings(SettingsPatch{SuggestSettle: &off})
	noErr(t, err)
	if got := shown(); got != "" {
		t.Fatalf("switched off = %q", got)
	}
	_, err = m.UpdateSettings(SettingsPatch{SuggestSettle: &on})
	noErr(t, err)
	if got, err := m.Settle(sum.ID); err != nil || got.SettleSuggestion != "" || got.Stage != StageSettled {
		t.Fatalf("settled = %+v, %v", got.SettleSuggestion, err)
	}
	if n := len(prov.requests()); n != 1 {
		t.Fatalf("%d calls", n)
	}
}

func TestSettleInputIsBounded(t *testing.T) {
	t.Parallel()
	s := &webSession{outcome: "2 files changed; tests pass", items: []agentapi.Item{
		{ID: "u0", Kind: agentapi.ItemUser, Text: "an older request"},
		{ID: "u1", Kind: agentapi.ItemUser, Text: "START " + strings.Repeat("r", 2*maxSettleRequestRunes)},
		{ID: "auto", Kind: agentapi.ItemUser, Text: "continue", Delivery: agentapi.DeliveryAutopilot},
		{ID: "a1", Kind: agentapi.ItemAssistant, Text: strings.Repeat("x", 2*maxSettleReplyRunes) + " THE END"},
	}}
	s.turnActivity.Todos = TodoView{Known: true, Counts: TodoCounts{Done: 2, InProgress: 1, Pending: 3, Total: 6}}
	got := s.settleInput(3)
	for _, want := range []string{"<owner_request>\nSTART rrr", "THE END\n</agent_reply_end>", "Todo list: 2 done, 1 in progress, 3 pending, 0 blocked\n", "Turn ended: completed (2 files changed; tests pass)"} {
		if !strings.Contains(got, want) {
			t.Errorf("input lacks %q:\n%s", want, got)
		}
	}
	if n := utf8.RuneCountInString(got); strings.Contains(got, "an older request") || strings.Contains(got, "continue") || n > maxSettleRequestRunes+maxSettleReplyRunes+200 {
		t.Errorf("input of %d runes holds more than the last request and the reply's end", n)
	}
	// An unknown list says nothing.
	s.turnActivity.Todos.Known = false
	if strings.Contains(s.settleInput(3), "Todo list") {
		t.Error("an unknown todo list is reported")
	}
}

func TestTopChoice(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		probs  map[string]float64
		choice string
		score  float64
	}{
		"clear":       {map[string]float64{settleDone: 0.8, "asks": 0.2, "unfinished": 0, "failed": 0}, settleDone, 0.8},
		"tied":        {map[string]float64{settleDone: 0.4, "asks": 0.4, "unfinished": 0.2, "failed": 0}, "", 0.4},
		"lower tie":   {map[string]float64{settleDone: 0.6, "asks": 0.2, "unfinished": 0.2, "failed": 0}, settleDone, 0.6},
		"later leads": {map[string]float64{settleDone: 0.1, "asks": 0.1, "unfinished": 0.1, "failed": 0.7}, "failed", 0.7},
		"refused":     {nil, "", 0},
	} {
		if choice, score := topChoice(tc.probs, settleQuestion.Options); choice != tc.choice || score != tc.score {
			t.Errorf("%s: %q %v, want %q %v", name, choice, score, tc.choice, tc.score)
		}
	}
}

func TestSuggestSettleSetting(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	if !m.Settings().suggestSettle() {
		t.Fatal("off by default")
	}
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m}
	patch := func(body string, want int) string {
		t.Helper()
		w := ts.do(http.MethodPatch, "/api/settings", body, withCookie(ts))
		if w.Code != want {
			t.Fatalf("PATCH %s = %d %s, want %d", body, w.Code, w.Body, want)
		}
		return w.Body.String()
	}
	for _, body := range []string{`{"suggest_settle":null}`, `{"suggest_settle":"true"}`} {
		if got := patch(body, http.StatusBadRequest); !strings.Contains(got, "suggest_settle must be true or false") {
			t.Fatalf("PATCH %s = %s", body, got)
		}
	}
	if got := patch(`{"suggest_settle":false}`, http.StatusOK); !strings.Contains(got, `"suggest_settle":false`) {
		t.Fatalf("PATCH suggest_settle false = %s", got)
	}
	if cfg, err := st.Load(); err != nil || cfg.WebSettings.SuggestSettle == nil || *cfg.WebSettings.SuggestSettle {
		t.Fatalf("stored = %v, %v", cfg.WebSettings.SuggestSettle, err)
	}
	// On is the default and stores nothing.
	if got := patch(`{"suggest_settle":true}`, http.StatusOK); strings.Contains(got, "suggest_settle") {
		t.Fatalf("PATCH suggest_settle true = %s", got)
	}
	if cfg, err := st.Load(); err != nil || cfg.WebSettings.SuggestSettle != nil {
		t.Fatalf("stored back on = %v, %v", cfg.WebSettings.SuggestSettle, err)
	}
}
