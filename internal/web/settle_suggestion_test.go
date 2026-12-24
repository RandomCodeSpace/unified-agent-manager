package web

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"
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
		setSession(m, id, func(s *webSession) { v = s.settle.verdict })
		return v != nil
	})
	return v
}

// bare is v without its time.
func bare(v *store.WebSettleVerdict) store.WebSettleVerdict {
	c := *v
	c.At = time.Time{}
	return c
}

// checked runs the settle check and waits for every check it started to
// end; want, when not -1, is how many Threads it must start on.
func checked(t *testing.T, m *Manager, want int) {
	t.Helper()
	_ = checkErr(t, m, want)
}

// checkErr is checked that returns the check's error.
func checkErr(t *testing.T, m *Manager, want int) error {
	t.Helper()
	got, err := m.CheckSettle()
	if want >= 0 && got.Threads != want {
		t.Fatalf("the settle check started on %d threads, want %d (%v)", got.Threads, want, err)
	}
	waitUntil(t, "the settle check", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		for _, s := range m.sessions {
			if s.settle.checking != 0 {
				return false
			}
		}
		return true
	})
	return err
}

// finished plays a completed turn and waits for its end.
func finished(t *testing.T, m *Manager, id string, conv *agenttest.Conversation, user, reply string) {
	t.Helper()
	finishTurn(conv, user, reply)
	waitUntil(t, "the turn's end", func() bool {
		ended := false
		setSession(m, id, func(s *webSession) {
			ended = s.state() == StateCompleted && len(s.items.all) > 0 && s.items.all[len(s.items.all)-1].ID == "a-"+user
		})
		return ended
	})
}

// The settle check asks once per finished turn; the verdict survives a
// restart, a check with no new turn asks nothing, and a new turn clears the
// verdict and is judged with the reply before it.
func TestSettleCheckJudgesEachFinishedTurnOnce(t *testing.T) {
	t.Parallel()
	m, prov, st, sum, conv := settleFixture(t)

	conv.EmitTurn(agentapi.TurnWorking, "")
	waitUntil(t, "the turn", func() bool { return mustSummary(t, m, sum.ID).State == StateWorking })
	checked(t, m, 0)
	finished(t, m, sum.ID, conv, "fix the test", "Fixed and pushed.")
	if got := mustSummary(t, m, sum.ID); got.SettleSuggestion != "" || len(prov.requests()) != 0 {
		t.Fatalf("before the check: %q after %d calls", got.SettleSuggestion, len(prov.requests()))
	}
	checked(t, m, 1)
	if v := judged(t, m, sum.ID); bare(v) != (store.WebSettleVerdict{ItemID: "a-fix the test", Choice: settleDone, Score: 1}) || v.At.IsZero() {
		t.Fatalf("verdict = %+v", v)
	}
	if got := mustSummary(t, m, sum.ID); got.SettleSuggestion != settleReason || got.Stage != StageActive || got.SettleCheck.Choice != settleDone || got.SettleCheck.At.IsZero() {
		t.Fatalf("summary = %q, stage %q, check %+v", got.SettleSuggestion, got.Stage, got.SettleCheck)
	}
	asked := prov.requests()
	if len(asked) != 1 || asked[0].Purpose != purposeSettle || asked[0].Model != "" || len(asked[0].Questions) != 1 ||
		asked[0].Input != "<owner_request>\nfix the test\n</owner_request>\n<agent_reply>\nFixed and pushed.\n</agent_reply>\nTurn ended: completed (Answered)" {
		t.Fatalf("asked = %+v", asked)
	}
	// Counted and logged like any other Utility call.
	log := m.UtilityLog(0, 10)
	if len(log.Calls) != 1 || log.Calls[0].Purpose != "decision-"+purposeSettle || log.Calls[0].TaskID != sum.ID || log.Calls[0].Uncounted || log.Today.Calls != 1 {
		t.Fatalf("utility log = %+v, today %+v", log.Calls, log.Today)
	}

	// With no new turn the next check asks nothing.
	checked(t, m, 0)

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
	checked(t, m2, 0)

	// A new turn clears the verdict; its end is judged with the reply before it.
	noErr(t, m2.View(context.Background(), sum.ID))
	waitUntil(t, "the reopened conversation", func() bool { return mustSummary(t, m2, sum.ID).Open })
	waitHistory(t, m2, sum.ID, HistoryLoaded)
	conv2 := prov.Last()
	conv2.EmitTurn(agentapi.TurnWorking, "")
	waitUntil(t, "the new turn", func() bool { return mustSummary(t, m2, sum.ID).State == StateWorking })
	var held *store.WebSettleVerdict
	setSession(m2, sum.ID, func(s *webSession) { held = s.settle.verdict })
	if got := mustSummary(t, m2, sum.ID); got.SettleSuggestion != "" || held != nil {
		t.Fatalf("in a new turn = %q, verdict %+v", got.SettleSuggestion, held)
	}
	prov.setAnswer(settleAnswer(0))
	finished(t, m2, sum.ID, conv2, "now the docs", "Which page should I start with?")
	checked(t, m2, 1)
	if v := judged(t, m2, sum.ID); v.ItemID != "a-now the docs" || v.Choice != "asks" || len(prov.requests()) != 2 {
		t.Fatalf("second verdict = %+v after %d calls", v, len(prov.requests()))
	}
	if in := prov.requests()[1].Input; !strings.HasPrefix(in, "<previous_agent_reply>\nFixed and pushed.\n</previous_agent_reply>\n<owner_request>\nnow the docs\n</owner_request>\n") {
		t.Fatalf("second input = %q", in)
	}
	if got := mustSummary(t, m2, sum.ID); got.SettleSuggestion != "" {
		t.Fatalf("a reply that asks is suggested: %q", got.SettleSuggestion)
	}
}

// A Thread whose finished turn was never checked, its transcript not in
// memory after a restart, is checked from its record without opening the
// conversation.
func TestSettleCheckReadsTheRecord(t *testing.T) {
	t.Parallel()
	m, prov, st, sum, conv := settleFixture(t)
	finished(t, m, sum.ID, conv, "fix the test", "Fixed and pushed.")
	noErr(t, m.Shutdown(context.Background()))
	prov.SetHistory(conv.ID(), agentapi.History{Items: []agentapi.Item{
		{ID: "u-fix the test", Kind: agentapi.ItemUser, Text: "fix the test"},
		{ID: "a-fix the test", Kind: agentapi.ItemAssistant, Text: "Fixed and pushed."},
	}})
	m2 := startManager(t, st, prov)
	checked(t, m2, 1)
	if v := judged(t, m2, sum.ID); v.ItemID != "a-fix the test" || v.Choice != settleDone {
		t.Fatalf("verdict = %+v", v)
	}
	if got := mustSummary(t, m2, sum.ID); got.SettleSuggestion != settleReason || got.Open || len(prov.requests()) != 1 {
		t.Fatalf("summary = %q, open %v, after %d calls", got.SettleSuggestion, got.Open, len(prov.requests()))
	}
}

// What local state already answers is never put to the model: a turn that
// did not complete, a waiting request, queued prompts, running subagents or
// background tasks, the switch, a missing decision model. Work that outlives
// the turn is checked once it ends.
func TestSettleSuggestionAsksNothingLocalStateAnswers(t *testing.T) {
	t.Parallel()
	running := agentapi.BackgroundTasks{Known: true, Tasks: []agentapi.BackgroundTask{{ID: "server", Status: "running"}}}
	for name, tc := range map[string]struct {
		// end plays the end of a turn that left the Thread held.
		end func(*testing.T, *Manager, SessionSummary, *agenttest.Conversation)
		// lift, when set, ends what held it: the next check asks then.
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
			setSession(m, sum.ID, func(s *webSession) { s.base = StateCompleted })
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
			_ = checkErr(t, m, -1)
			if got := mustSummary(t, m, sum.ID); got.SettleSuggestion != "" || len(prov.requests()) != 0 {
				t.Fatalf("held by %s: %q after %d calls (state %s)", name, got.SettleSuggestion, len(prov.requests()), got.State)
			}
			if tc.lift == nil {
				return
			}
			tc.lift(conv)
			conv.EmitTitle("lifted")
			waitUntil(t, "the title", func() bool { return mustSummary(t, m, sum.ID).Title == "lifted" })
			checked(t, m, 1)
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
		finished(t, m, sum.ID, prov.Last(), "do it", "Done.")
		if err := checkErr(t, m, 0); !errors.Is(err, errDecisionUnavailable) {
			t.Fatalf("check without a decision model = %v", err)
		}
		if got := mustSummary(t, m, sum.ID); got.SettleSuggestion != "" || len(prov.requests())+len(m.UtilityLog(0, 10).Calls) != 0 {
			t.Fatalf("without a decision model: %q, %d calls", got.SettleSuggestion, len(prov.requests()))
		}
	})
}

// A verdict that is tied, low, refused, another option's or unusable makes
// no suggestion and shows no error; each still checks the turn with one
// call, so the next check asks nothing.
func TestSettleSuggestionNeedsAClearVerdict(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		answer agentapi.ChoicesAnswer
		want   store.WebSettleVerdict
	}{
		"tied":    {settleAnswer(0.5), store.WebSettleVerdict{ItemID: "a-do it", Score: 0.5}},
		"low":     {settleAnswer(0.6), store.WebSettleVerdict{ItemID: "a-do it", Choice: settleDone, Score: 0.6}},
		"asks":    {settleAnswer(0.1), store.WebSettleVerdict{ItemID: "a-do it", Choice: "asks", Score: 0.9}},
		"refused": {agentapi.ChoicesAnswer{Model: "decider", Probabilities: map[string]map[string]float64{}}, store.WebSettleVerdict{ItemID: "a-do it"}},
		"invalid": {agentapi.ChoicesAnswer{Model: "decider", Probabilities: map[string]map[string]float64{"other": {"x": 1}}}, store.WebSettleVerdict{ItemID: "a-do it"}},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			m, prov, _, sum, conv := settleFixture(t)
			prov.setAnswer(tc.answer)
			finished(t, m, sum.ID, conv, "do it", "Done.")
			_ = checkErr(t, m, 1)
			if got := judged(t, m, sum.ID); bare(got) != tc.want {
				t.Fatalf("verdict = %+v, want %+v", got, tc.want)
			}
			if s := mustSummary(t, m, sum.ID); s.SettleSuggestion != "" || s.State != StateCompleted || s.StateDetail != "" {
				t.Fatalf("summary = %q, state %s %q", s.SettleSuggestion, s.State, s.StateDetail)
			}
			checked(t, m, 0)
			if n := len(prov.requests()); n != 1 {
				t.Fatalf("%d calls for one turn", n)
			}
		})
	}
}

// A check whose call failed, or was never made with Background AI paused,
// leaves the turn unchecked: the next check asks again.
func TestSettleCheckRetriesWhenNoCallWasMade(t *testing.T) {
	t.Parallel()
	m, prov, _, sum, conv := settleFixture(t)
	finished(t, m, sum.ID, conv, "do it", "Done.")
	prov.mu.Lock()
	prov.err = errors.New("the provider is down")
	prov.mu.Unlock()
	checked(t, m, 1)
	var failed *store.WebSettleVerdict
	setSession(m, sum.ID, func(s *webSession) { failed = s.settle.verdict })
	if failed != nil || len(prov.requests()) != 1 {
		t.Fatalf("after a failed call: verdict %+v after %d calls", failed, len(prov.requests()))
	}
	prov.mu.Lock()
	prov.err = nil
	prov.mu.Unlock()
	zero := 0
	paused := &zero
	_, err := m.UpdateSettings(SettingsPatch{UtilityLimit: &paused})
	noErr(t, err)
	checked(t, m, 1)
	var v *store.WebSettleVerdict
	setSession(m, sum.ID, func(s *webSession) { v = s.settle.verdict })
	if v != nil || len(prov.requests()) != 1 {
		t.Fatalf("paused: verdict %+v after %d calls", v, len(prov.requests()))
	}
	var none *int
	_, err = m.UpdateSettings(SettingsPatch{UtilityLimit: &none})
	noErr(t, err)
	checked(t, m, 1)
	if v := judged(t, m, sum.ID); v.Choice != settleDone || len(prov.requests()) != 2 {
		t.Fatalf("once allowed: %+v after %d calls", v, len(prov.requests()))
	}
}

// The force check judges a checked turn again; it needs a quiet Thread.
func TestCheckThreadSettleForces(t *testing.T) {
	t.Parallel()
	m, prov, _, sum, conv := settleFixture(t)
	finished(t, m, sum.ID, conv, "do it", "Done.")
	checked(t, m, 1)
	judged(t, m, sum.ID)
	prov.setAnswer(settleAnswer(0))
	// A pass's claim does not stop it: the pass drops its own result.
	setSession(m, sum.ID, func(s *webSession) { s.settle.checking = 999 })
	got, err := m.CheckThreadSettle(sum.ID)
	noErr(t, err)
	if got.SettleSuggestion != "" || len(prov.requests()) != 2 {
		t.Fatalf("forced = %q after %d calls", got.SettleSuggestion, len(prov.requests()))
	}
	conv.EmitTurn(agentapi.TurnWorking, "")
	waitUntil(t, "the turn", func() bool { return mustSummary(t, m, sum.ID).State == StateWorking })
	if _, err := m.CheckThreadSettle(sum.ID); err == nil || len(prov.requests()) != 2 {
		t.Fatalf("a working thread was checked: %v", err)
	}
	if _, err := m.CheckThreadSettle("missing"); err == nil {
		t.Fatal("an unknown thread was checked")
	}
}

// A Thread the owner took out of the settle suggestion is never checked or
// suggested, keeps that over a restart, and is checked again once put back.
func TestSettleSuggestionOffForOneThread(t *testing.T) {
	t.Parallel()
	m, prov, st, sum, conv := settleFixture(t)
	finished(t, m, sum.ID, conv, "do it", "Done.")
	off, err := m.SuggestSettle(sum.ID, false)
	noErr(t, err)
	if !off.NoSettleSuggestion {
		t.Fatalf("after off = %+v", off)
	}
	checked(t, m, 0)
	if _, err := m.CheckThreadSettle(sum.ID); statusOf(err) != http.StatusConflict || len(prov.requests()) != 0 {
		t.Fatalf("forced check while off = %v after %d calls", err, len(prov.requests()))
	}

	noErr(t, m.Shutdown(context.Background()))
	prov.SetHistory(conv.ID(), agentapi.History{Items: []agentapi.Item{
		{ID: "u-do it", Kind: agentapi.ItemUser, Text: "do it"},
		{ID: "a-do it", Kind: agentapi.ItemAssistant, Text: "Done."},
	}})
	m2 := startManager(t, st, prov)
	if got := mustSummary(t, m2, sum.ID); !got.NoSettleSuggestion {
		t.Fatalf("after a restart = %+v", got)
	}
	checked(t, m2, 0)

	on, err := m2.SuggestSettle(sum.ID, true)
	noErr(t, err)
	if on.NoSettleSuggestion {
		t.Fatalf("after on = %+v", on)
	}
	checked(t, m2, 1)
	judged(t, m2, sum.ID)
	if got := mustSummary(t, m2, sum.ID); got.SettleSuggestion != settleReason {
		t.Fatalf("suggestion once on = %q", got.SettleSuggestion)
	}
	// Off again, the verdict it has shows nothing.
	if got, err := m2.SuggestSettle(sum.ID, false); err != nil || got.SettleSuggestion != "" {
		t.Fatalf("suggestion once off again = %q, %v", got.SettleSuggestion, err)
	}
	if _, err := m2.SuggestSettle("missing", false); statusOf(err) != http.StatusNotFound {
		t.Fatalf("unknown thread = %v", err)
	}
}

// The tick runs the check once its interval passed.
func TestSettleCheckTick(t *testing.T) {
	t.Parallel()
	m, prov, _, sum, conv := settleFixture(t)
	finished(t, m, sum.ID, conv, "do it", "Done.")
	at := time.Now()
	m.mu.Lock()
	m.now = func() time.Time { return at }
	m.settleCheckedAt = at.Add(-14 * time.Minute)
	m.mu.Unlock()
	m.settleCheckTick()
	if n := len(prov.requests()); n != 0 {
		t.Fatalf("%d calls before the interval passed", n)
	}
	m.mu.Lock()
	m.settleCheckedAt = at.Add(-15 * time.Minute)
	m.mu.Unlock()
	m.settleCheckTick()
	judged(t, m, sum.ID)
}

// The unsaved work that would hide the suggestion is looked for before the
// model is asked, by the check and by a forced one.
func TestSettleCheckAsksNothingWhileWorkIsUnsaved(t *testing.T) {
	t.Parallel()
	m, prov, _, sum, conv := settleFixture(t)
	finished(t, m, sum.ID, conv, "do it", "Done.")
	unsaved := func(what string) {
		t.Helper()
		checked(t, m, 0)
		if _, err := m.CheckThreadSettle(sum.ID); err == nil || !strings.Contains(err.Error(), "unsaved work") {
			t.Fatalf("%s: forced = %v", what, err)
		}
		if n := len(prov.requests()); n != 0 {
			t.Fatalf("%s: %d calls", what, n)
		}
	}
	setSession(m, sum.ID, func(s *webSession) { s.files.diff, s.files.diffUnsaved = &DiffStat{Files: 2}, 1 })
	unsaved("its own files")
	setSession(m, sum.ID, func(s *webSession) {
		s.files.diff, s.folder.place = nil, &store.WebPlace{Worktree: s.workdir}
		m.pendingTop, m.gitPending = map[string]string{s.workdir: s.workdir}, map[string]*GitPending{s.workdir: {Unpushed: 1}}
	})
	unsaved("its worktree")
	// Saved, the turn is checked as usual.
	setSession(m, sum.ID, func(s *webSession) { s.folder.place = nil })
	checked(t, m, 1)
	if v := judged(t, m, sum.ID); v.Choice != settleDone || len(prov.requests()) != 1 {
		t.Fatalf("once saved = %+v after %d calls", v, len(prov.requests()))
	}
}

// Unsaved work Settle's guard would stop on hides the suggestion without a
// call of its own; the verdict stays, so saving the work shows it. A Thread
// put away has none.
func TestSettleSuggestionHidesBehindUnsavedWork(t *testing.T) {
	t.Parallel()
	m, prov, _, sum, conv := settleFixture(t)
	finished(t, m, sum.ID, conv, "do it", "Done.")
	checked(t, m, 1)
	judged(t, m, sum.ID)
	shown := func() string { return mustSummary(t, m, sum.ID).SettleSuggestion }

	// A shared folder's Thread: its own files not committed yet.
	setSession(m, sum.ID, func(s *webSession) { s.files.diff, s.files.diffUnsaved = &DiffStat{Files: 2}, 1 })
	if got := shown(); got != "" {
		t.Fatalf("with its own unsaved files = %q", got)
	}
	// Files it changed and committed are saved.
	setSession(m, sum.ID, func(s *webSession) { s.files.diff, s.files.diffUnsaved = &DiffStat{Files: 2}, 0 })
	if got := shown(); got != settleReason {
		t.Fatalf("with its files committed = %q", got)
	}
	setSession(m, sum.ID, func(s *webSession) { s.files.diff = nil })
	if got := shown(); got != settleReason {
		t.Fatalf("once saved = %q", got)
	}
	// A Thread in its own worktree: all of the worktree's unsaved work.
	setSession(m, sum.ID, func(s *webSession) {
		s.folder.place = &store.WebPlace{Worktree: s.workdir}
		m.pendingTop, m.gitPending = map[string]string{s.workdir: s.workdir}, map[string]*GitPending{s.workdir: {Unpushed: 1}}
	})
	if got := shown(); got != "" {
		t.Fatalf("with unpushed commits in its worktree = %q", got)
	}
	setSession(m, sum.ID, func(s *webSession) { s.folder.place = nil })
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

// The task total counts as unsaved each file whose change is not all
// committed.
func TestDiffStatCountsUncommittedFiles(t *testing.T) {
	t.Parallel()
	l := taskListing{repo: &gitRepo{}, task: []ChangedFile{{Committed: "committed"}, {Committed: "partly"}, {}}}
	if d := l.stat(); d.Files != 3 || l.unsaved() != 2 {
		t.Fatalf("stat = %+v, unsaved %d", d, l.unsaved())
	}
}

func TestSettleInput(t *testing.T) {
	t.Parallel()
	items := []agentapi.Item{
		{ID: "u0", Kind: agentapi.ItemUser, Text: "an older request"},
		{ID: "a0", Kind: agentapi.ItemAssistant, Text: "BEFORE " + strings.Repeat("p", 2*maxSettleMessageRunes) + " PREVIOUS END"},
		{ID: "u1", Kind: agentapi.ItemUser, Text: "START " + strings.Repeat("r", 2*maxSettleMessageRunes)},
		{ID: "auto", Kind: agentapi.ItemUser, Text: "continue", Delivery: agentapi.DeliveryAutopilot},
		{ID: "a1", Kind: agentapi.ItemAssistant, Text: strings.Repeat("x", 2*maxSettleMessageRunes) + " THE END"},
	}
	todos := TodoView{Known: true, Counts: TodoCounts{Done: 2, InProgress: 1, Pending: 3, Total: 6}}
	key, got := settleInput(items, todos, "2 files changed; tests pass")
	if key != "a1" {
		t.Errorf("key = %q", key)
	}
	for _, want := range []string{"PREVIOUS END\n</previous_agent_reply>\n<owner_request>\nSTART rrr", "THE END\n</agent_reply>", "Todo list: 2 done, 1 in progress, 3 pending, 0 blocked\n", "Turn ended: completed (2 files changed; tests pass)"} {
		if !strings.Contains(got, want) {
			t.Errorf("input lacks %q", want)
		}
	}
	if n := utf8.RuneCountInString(got); strings.Contains(got, "an older request") || strings.Contains(got, "BEFORE") || strings.Contains(got, "continue") || n > 3*maxSettleMessageRunes+300 {
		t.Errorf("input of %d runes holds more than the three messages' bounded parts", n)
	}
	// An unknown list says nothing.
	if _, got := settleInput(items, TodoView{}, ""); strings.Contains(got, "Todo list") {
		t.Error("an unknown todo list is reported")
	}
	// A first turn has no previous reply; a turn that ended on no reply has no input.
	if _, got := settleInput(items[:1:1], todos, ""); got != "" {
		t.Errorf("a transcript ending on a request = %q", got)
	}
	if key, got := settleInput(append(items[2:3:3], agentapi.Item{ID: "a2", Kind: agentapi.ItemAssistant, Text: "Done."}), TodoView{}, ""); key != "a2" || strings.Contains(got, "previous_agent_reply") {
		t.Errorf("a first turn = %q %q", key, got)
	}
	if key, got := settleInput(nil, todos, ""); key != "" || got != "" {
		t.Errorf("no transcript = %q %q", key, got)
	}
}

func TestSettleInputFitsDecisionBytes(t *testing.T) {
	t.Parallel()
	for _, char := range []string{"界", "🌍"} {
		long := strings.Repeat(char, maxSettleMessageRunes)
		items := []agentapi.Item{
			{Kind: agentapi.ItemAssistant, Text: long + " previous end"},
			{Kind: agentapi.ItemUser, Text: "request start " + long},
			{ID: "last", Kind: agentapi.ItemAssistant, Text: long + " final end"},
		}
		_, input := settleInput(items, TodoView{Known: true, Counts: TodoCounts{Total: 1, Pending: 1}}, strings.Repeat(char, maxOutcomeRunes))
		if err := validateChoicesRequest(ChoicesRequest{Purpose: purposeSettle, Input: input, Questions: []ChoiceQuestion{settleQuestion}}); err != nil {
			t.Errorf("%s: %d bytes: %v", char, len(input), err)
		}
		for _, want := range []string{"previous end", "request start", "final end", "Todo list:", "Turn ended:"} {
			if !strings.Contains(input, want) {
				t.Errorf("missing %q", want)
			}
		}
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

// The switch reaches open pages at once: each Thread with a verdict is
// published again without or with its suggestion.
func TestSuggestSettleSettingRepublishesThreads(t *testing.T) {
	t.Parallel()
	m, _, _, sum, conv := settleFixture(t)
	finished(t, m, sum.ID, conv, "do it", "Done.")
	checked(t, m, 1)
	judged(t, m, sum.ID)
	if got := mustSummary(t, m, sum.ID); got.SettleSuggestion != settleReason {
		t.Fatalf("suggestion before the switch = %q", got.SettleSuggestion)
	}
	sub, _, err := m.Subscribe("")
	noErr(t, err)
	t.Cleanup(func() { m.Unsubscribe(sub) })
	published := func(want string) {
		t.Helper()
		for {
			if got := nextSession(t, sub); got.ID == sum.ID {
				if got.SettleSuggestion != want {
					t.Fatalf("published suggestion = %q, want %q", got.SettleSuggestion, want)
				}
				return
			}
		}
	}
	off, on := false, true
	_, err = m.UpdateSettings(SettingsPatch{SuggestSettle: &off})
	noErr(t, err)
	published("")
	_, err = m.UpdateSettings(SettingsPatch{SuggestSettle: &on})
	noErr(t, err)
	published(settleReason)
}

func TestSettleCheckMinutesSetting(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	if got := m.Settings().settleCheckMinutes(); got != store.DefaultSettleCheckMinutes {
		t.Fatalf("default = %d", got)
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
	if got := patch(`{"settle_check_minutes":7}`, http.StatusBadRequest); !strings.Contains(got, "settle_check_minutes must be one of") {
		t.Fatalf("PATCH 7 = %s", got)
	}
	if got := patch(`{"settle_check_minutes":"5"}`, http.StatusBadRequest); !strings.Contains(got, "whole number or null") {
		t.Fatalf("PATCH \"5\" = %s", got)
	}
	if got := patch(`{"settle_check_minutes":30}`, http.StatusOK); !strings.Contains(got, `"settle_check_minutes":30`) {
		t.Fatalf("PATCH 30 = %s", got)
	}
	if cfg, err := st.Load(); err != nil || cfg.WebSettings.SettleCheckMinutes == nil || *cfg.WebSettings.SettleCheckMinutes != 30 {
		t.Fatalf("stored = %v, %v", cfg.WebSettings.SettleCheckMinutes, err)
	}
	// The default stores nothing.
	if got := patch(`{"settle_check_minutes":15}`, http.StatusOK); strings.Contains(got, "settle_check_minutes") {
		t.Fatalf("PATCH 15 = %s", got)
	}
	if cfg, err := st.Load(); err != nil || cfg.WebSettings.SettleCheckMinutes != nil {
		t.Fatalf("stored default = %v, %v", cfg.WebSettings.SettleCheckMinutes, err)
	}
	// The check's routes: nothing to check here, and no decision model.
	if w := ts.do(http.MethodPost, "/api/settle-check", "", withCookie(ts)); w.Code != http.StatusConflict {
		t.Fatalf("POST /api/settle-check = %d %s", w.Code, w.Body)
	}
	if w := ts.do(http.MethodPost, "/api/sessions/missing/settle-check", "", withCookie(ts)); w.Code != http.StatusNotFound {
		t.Fatalf("POST /api/sessions/missing/settle-check = %d %s", w.Code, w.Body)
	}
}
