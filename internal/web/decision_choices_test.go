package web

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"sync"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// choicesProvider is a fake provider whose decision model answers
// RunChoices with answer.
type choicesProvider struct {
	*agenttest.Pager
	mu     sync.Mutex
	asked  []agentapi.ChoicesRequest
	answer agentapi.ChoicesAnswer
	err    error
}

func (p *choicesProvider) RunChoices(_ context.Context, req agentapi.ChoicesRequest) (agentapi.ChoicesAnswer, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.asked = append(p.asked, req)
	return p.answer, p.err
}

func (p *choicesProvider) requests() []agentapi.ChoicesRequest {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]agentapi.ChoicesRequest(nil), p.asked...)
}

var choicesDecisionModels = []agentapi.DecisionModelChoice{{ID: "d1", Name: "First", Default: true}, {ID: "d2", Name: "Second"}}

func newChoicesProvider() *choicesProvider {
	caps := assistCaps
	caps.DecisionModels = &choicesDecisionModels
	prov := &choicesProvider{Pager: agenttest.NewPager("fake", caps)}
	prov.SetModels(selectionModels(), nil)
	prov.answer = agentapi.ChoicesAnswer{Model: "decider", Probabilities: map[string]map[string]float64{"kind": {"explained": 0.8, "changed": 0.2}}}
	return prov
}

func choicesFixture() ChoicesRequest {
	return ChoicesRequest{Purpose: "mind-map", Input: "The final reply says it explained how the setting works.", Questions: []ChoiceQuestion{
		{Name: "kind", Instructions: "Classify what the final reply reports.", Options: []DecisionOption{{ID: "explained", Description: "Explained something"}, {ID: "changed", Description: "Changed something"}}},
		{Name: "tone", Instructions: "Classify the tone.", Options: []DecisionOption{{ID: "calm", Description: "Calm"}, {ID: "urgent", Description: "Urgent"}}},
	}}
}

func TestDecideChoicesRejectsInvalidInput(t *testing.T) {
	t.Parallel()
	prov := newChoicesProvider()
	m := startManager(t, openTestStore(t), prov)
	for name, change := range map[string]func(*ChoicesRequest){
		"bad purpose":    func(r *ChoicesRequest) { r.Purpose = "Bad purpose" },
		"empty evidence": func(r *ChoicesRequest) { r.Input = " " },
		"long evidence":  func(r *ChoicesRequest) { r.Input = strings.Repeat("x", 16385) },
		"no questions":   func(r *ChoicesRequest) { r.Questions = nil },
		"five questions": func(r *ChoicesRequest) {
			r.Questions = append(r.Questions, r.Questions[0], r.Questions[0], r.Questions[0])
		},
		"duplicate name":   func(r *ChoicesRequest) { r.Questions[1].Name = "kind" },
		"invalid name":     func(r *ChoicesRequest) { r.Questions[0].Name = "with space" },
		"no instructions":  func(r *ChoicesRequest) { r.Questions[0].Instructions = "" },
		"one option":       func(r *ChoicesRequest) { r.Questions[1].Options = r.Questions[1].Options[:1] },
		"duplicate option": func(r *ChoicesRequest) { r.Questions[1].Options[1].ID = "calm" },
	} {
		t.Run(name, func(t *testing.T) {
			req := choicesFixture()
			change(&req)
			_, err := m.DecideChoices(context.Background(), req)
			var inputErr *Error
			if !errors.As(err, &inputErr) || inputErr.Status != http.StatusBadRequest {
				t.Fatalf("invalid request = %v", err)
			}
		})
	}
	if len(prov.requests()) != 0 || len(m.UtilityLog(0, 10).Calls) != 0 {
		t.Fatal("invalid input spent a decision call")
	}
}

// Every question goes in one call on the requested model; an answered
// question must name exactly its options, a refused one is left out.
func TestDecideChoicesAnswers(t *testing.T) {
	t.Parallel()
	prov := newChoicesProvider()
	m := startManager(t, openTestStore(t), prov)
	req := choicesFixture()
	req.Model = "d2"
	got, err := m.DecideChoices(context.Background(), req)
	if err != nil || got.Model != "decider" || len(got.Probabilities) != 1 || got.Probabilities["kind"]["explained"] != 0.8 {
		t.Fatalf("result = %+v, %v", got, err)
	}
	asked := prov.requests()
	if len(asked) != 1 || asked[0].Model != "d2" || asked[0].Purpose != "mind-map" || len(asked[0].Questions) != 2 {
		t.Fatalf("asked = %+v", asked)
	}
	if c := m.UtilityLog(0, 10).Calls[0]; c.Purpose != "decision-mind-map" || c.Model != "decider" || c.Valid == nil || !*c.Valid || c.Outcome != utilityOK || c.Answer != "kind=explained 0.80" {
		t.Fatalf("log = %+v", c)
	}
	for name, probs := range map[string]map[string]map[string]float64{
		"missing option":   {"kind": {"explained": 1}},
		"unknown option":   {"kind": {"explained": 0.5, "invented": 0.5}},
		"unknown question": {"other": {"explained": 0.5, "changed": 0.5}},
	} {
		prov.mu.Lock()
		prov.answer = agentapi.ChoicesAnswer{Model: "decider", Probabilities: probs}
		prov.mu.Unlock()
		if _, err := m.DecideChoices(context.Background(), choicesFixture()); !errors.Is(err, ErrInvalidDecision) {
			t.Fatalf("%s = %v", name, err)
		}
		if c := m.UtilityLog(0, 10).Calls[0]; c.Valid == nil || *c.Valid || c.Reason != "invalid_answer" {
			t.Fatalf("%s log = %+v", name, c)
		}
	}
}

// An uncounted call runs past the daily limit and adds nothing to today's
// count, live or after a restart reloads the log; a counted call is capped.
func TestDecideChoicesUncounted(t *testing.T) {
	t.Parallel()
	prov := newChoicesProvider()
	st := openTestStore(t)
	m := startManager(t, st, prov)
	setUtilityLimit(t, m, new(1))
	req := choicesFixture()
	req.Uncounted = true
	for range 2 {
		if _, err := m.DecideChoices(context.Background(), req); err != nil {
			t.Fatal(err)
		}
	}
	log := m.UtilityLog(0, 10)
	if log.Today.Calls != 0 || len(log.Calls) != 2 || !log.Calls[0].Uncounted {
		t.Fatalf("uncounted log = %+v", log)
	}
	if _, err := m.DecideChoices(context.Background(), choicesFixture()); err != nil {
		t.Fatal(err)
	}
	var paused *Error
	if _, err := m.DecideChoices(context.Background(), choicesFixture()); !errors.As(err, &paused) || paused.Code != codeUtilityPaused {
		t.Fatalf("counted call past the limit = %v", err)
	}
	if _, err := m.DecideChoices(context.Background(), req); err != nil {
		t.Fatalf("uncounted call past the limit = %v", err)
	}
	if got := m.UtilityLog(0, 10).Today.Calls; got != 1 {
		t.Fatalf("today's calls = %d, want 1", got)
	}
	again := startManager(t, st, prov)
	if log := again.UtilityLog(0, 10); log.Today.Calls != 1 || len(log.Calls) != 5 {
		t.Fatalf("after a restart: today %d calls, %d logged", log.Today.Calls, len(log.Calls))
	}
}

// The setting keeps a listed decision model per provider, refuses an
// unlisted one, unsets on "", and survives a restart.
func TestMindMapDecisionModelSetting(t *testing.T) {
	t.Parallel()
	prov := newChoicesProvider()
	st := openTestStore(t)
	m := startManager(t, st, prov)
	if _, err := m.UpdateSettings(SettingsPatch{MindMapDecisionModel: map[string]string{"fake": "unlisted"}}); err == nil {
		t.Fatal("an unlisted decision model was accepted")
	}
	if _, err := m.UpdateSettings(SettingsPatch{MindMapDecisionModel: map[string]string{"nobody": "d1"}}); err == nil {
		t.Fatal("an unknown provider was accepted")
	}
	s, err := m.UpdateSettings(SettingsPatch{MindMapDecisionModel: map[string]string{"fake": "d2"}})
	if err != nil || s.MindMapDecisionModel["fake"] != "d2" {
		t.Fatalf("settings = %+v, %v", s.MindMapDecisionModel, err)
	}
	m.mu.Lock()
	got := m.mindMapDecisionModelLocked("fake")
	m.mu.Unlock()
	if got != "d2" {
		t.Fatalf("mind map model = %q", got)
	}
	again := startManager(t, st, prov)
	if again.Settings().MindMapDecisionModel["fake"] != "d2" {
		t.Fatalf("after a restart: %+v", again.Settings().MindMapDecisionModel)
	}
	// A model the provider no longer lists falls back to the account default.
	again.mu.Lock()
	info := again.infos["fake"]
	info.Capabilities.DecisionModels = nil
	again.infos["fake"] = info
	got = again.mindMapDecisionModelLocked("fake")
	again.mu.Unlock()
	if got != "" {
		t.Fatalf("unlisted mind map model = %q", got)
	}
	if s, err := m.UpdateSettings(SettingsPatch{MindMapDecisionModel: map[string]string{"fake": ""}}); err != nil || s.MindMapDecisionModel != nil {
		t.Fatalf("unset = %+v, %v", s.MindMapDecisionModel, err)
	}
}
