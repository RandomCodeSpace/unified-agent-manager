package copilot

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

type decisionFake struct {
	*fakeClient
	asked []*rpc.DecisionsAskRequest
	res   *rpc.DecisionsAskResult
	err   error
}

func (f *decisionFake) AskDecision(_ context.Context, req *rpc.DecisionsAskRequest) (*rpc.DecisionsAskResult, error) {
	f.asked = append(f.asked, req)
	return f.res, f.err
}

func decisionProvider(t *testing.T, client sdkClient) *webProvider {
	t.Helper()
	p := newWebProvider(func() (sdkClient, error) { return client, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	return p
}

func decisionRequest() agentapi.DecisionRequest {
	return agentapi.DecisionRequest{Purpose: "reply-kind", Instructions: "Classify the reply.", Input: "It explained the setting.",
		Options: []agentapi.DecisionOption{{ID: "explained", Description: "Explained something"}, {ID: "changed", Description: "Changed something"}}}
}

// The pick stands only when one option leads and the model finds it likelier
// than not that an option fits; every other answer abstains.
func TestRunDecisionAbstainsUnlessAnOptionFits(t *testing.T) {
	t.Parallel()
	choice := func(value string, tied bool) rpc.DecisionAnswer {
		return &rpc.DecisionAnswerChoice{Name: "choice", Value: value, Tied: tied}
	}
	fits := func(p float64) rpc.DecisionAnswer { return &rpc.DecisionAnswerBoolean{Name: "fits", Probability: p} }
	for name, tc := range map[string]struct {
		answers []rpc.DecisionAnswer
		want    string
	}{
		"fits":              {[]rpc.DecisionAnswer{choice("changed", false), fits(0.9)}, "changed"},
		"at the floor":      {[]rpc.DecisionAnswer{choice("changed", false), fits(decisionFitsFloor)}, "changed"},
		"does not fit":      {[]rpc.DecisionAnswer{choice("changed", false), fits(0.49)}, ""},
		"tied":              {[]rpc.DecisionAnswer{choice("explained", true), fits(1)}, ""},
		"choice refused":    {[]rpc.DecisionAnswer{&rpc.DecisionAnswerRefused{Name: "choice"}, fits(1)}, ""},
		"fits refused":      {[]rpc.DecisionAnswer{choice("changed", false), &rpc.DecisionAnswerRefused{Name: "fits"}}, ""},
		"fits not answered": {[]rpc.DecisionAnswer{choice("changed", false)}, ""},
		"no answers":        {nil, ""},
	} {
		t.Run(name, func(t *testing.T) {
			f := &decisionFake{fakeClient: &fakeClient{}, res: &rpc.DecisionsAskResult{Model: "decider", Answers: tc.answers}}
			got, err := decisionProvider(t, f).RunDecision(context.Background(), decisionRequest())
			if want := (agentapi.DecisionAnswer{Choice: tc.want, Abstained: tc.want == "", Model: "decider"}); err != nil || got != want {
				t.Fatalf("answer = %+v, %v; want %+v", got, err, want)
			}
		})
	}
}

// One request carries the evidence as context, the choice question and the
// question whether any option fits; the usage it reports is passed on.
func TestRunDecisionRequestAndUsage(t *testing.T) {
	t.Parallel()
	cached := int64(12)
	f := &decisionFake{fakeClient: &fakeClient{}, res: &rpc.DecisionsAskResult{Model: "decider", LatencyMs: 640,
		Usage:   &rpc.DecisionUsage{InputTokens: 420, CachedInputTokens: &cached},
		Answers: []rpc.DecisionAnswer{&rpc.DecisionAnswerChoice{Name: "choice", Value: "explained"}, &rpc.DecisionAnswerBoolean{Name: "fits", Probability: 1}}}}
	var usage agentapi.UtilityUsage
	req := decisionRequest()
	req.OnUsage = func(u agentapi.UtilityUsage) { usage = u }
	if got, err := decisionProvider(t, f).RunDecision(context.Background(), req); err != nil || got.Choice != "explained" {
		t.Fatalf("answer = %+v, %v", got, err)
	}
	if len(f.asked) != 1 || len(f.asked[0].Questions) != 2 {
		t.Fatalf("asked = %+v", f.asked)
	}
	asked := f.asked[0]
	text, _ := asked.Context.(*rpc.DecisionContextText)
	pick, _ := asked.Questions[0].(*rpc.DecisionQuestionChoice)
	fit, _ := asked.Questions[1].(*rpc.DecisionQuestionBoolean)
	if text == nil || text.Text != req.Input || asked.Model != nil || deref(asked.Purpose) != "uam.reply-kind" || asked.TimeoutMs == nil || *asked.TimeoutMs != decisionTimeoutMS {
		t.Fatalf("request = %+v", asked)
	}
	if pick == nil || pick.Instructions != req.Instructions || len(pick.Options) != 2 || pick.Options[1].Value != "changed" || deref(pick.Options[1].Description) != "Changed something" {
		t.Fatalf("choice question = %+v", pick)
	}
	if fit == nil || !strings.Contains(fit.Instructions, req.Instructions) || !strings.Contains(fit.Instructions, "- changed: Changed something") || strings.Contains(fit.Instructions, req.Input) {
		t.Fatalf("fits question = %+v", fit)
	}
	want := agentapi.TokenUsage{Model: "decider", Input: 420, CacheRead: 12, DurationMS: 640}
	if usage.InputTokens != 420 || usage.OutputTokens != 0 || len(usage.Tokens) != 1 || usage.Tokens[0] != want {
		t.Fatalf("usage = %+v", usage)
	}
}

func TestRunDecisionFailures(t *testing.T) {
	t.Parallel()
	// A client with no decisions API, and a CLI that does not know the method.
	if _, err := decisionProvider(t, &fakeClient{}).RunDecision(context.Background(), decisionRequest()); !errors.Is(err, agentapi.ErrUnsupported) {
		t.Fatalf("no decision client = %v", err)
	}
	f := &decisionFake{fakeClient: &fakeClient{decisionModels: []rpc.DecisionModelInfo{{ID: "d1", Name: "Decisions", IsDefault: true}}}, err: &copilot.RPCError{Code: -32601, Message: "method not found"}}
	old := decisionProvider(t, f)
	if _, err := old.Models(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := old.RunDecision(context.Background(), decisionRequest()); !errors.Is(err, agentapi.ErrUnsupported) {
		t.Fatalf("old CLI = %v", err)
	}
	// A listed decision model does not outrank the CLI's refusal, until a new CLI starts.
	if caps := old.Capabilities(); caps.DecisionModel != "" || !strings.Contains(caps.DecisionUnavailable, "no decisions API") {
		t.Fatalf("after a refusal: model %q, reason %q", caps.DecisionModel, caps.DecisionUnavailable)
	}
	old.mu.Lock()
	running := old.client
	old.mu.Unlock()
	old.fail(running, "restart")
	if _, err := old.ensureStarted(context.Background()); err != nil {
		t.Fatal(err)
	}
	if caps := old.Capabilities(); caps.DecisionModel != "Decisions" || caps.DecisionUnavailable != "" {
		t.Fatalf("after a restart: model %q, reason %q", caps.DecisionModel, caps.DecisionUnavailable)
	}
	f.err = &copilot.RPCError{Code: -32603, Message: "decisions are not enabled"}
	if got, err := decisionProvider(t, f).RunDecision(context.Background(), decisionRequest()); err == nil || errors.Is(err, agentapi.ErrUnsupported) || !strings.Contains(err.Error(), "decisions are not enabled") || got != (agentapi.DecisionAnswer{}) {
		t.Fatalf("provider error = %+v, %v", got, err)
	}
	f.err = nil
	if _, err := decisionProvider(t, f).RunDecision(context.Background(), decisionRequest()); err == nil {
		t.Fatal("a missing result was accepted")
	}
}

// models.list names the default decision model, else the first; none listed,
// or signed out, says why there is none. Nothing is known before a list.
func TestModelsReportTheDecisionModel(t *testing.T) {
	for name, tc := range map[string]struct {
		list       []rpc.DecisionModelInfo
		model, why string
	}{
		"default": {[]rpc.DecisionModelInfo{{ID: "d1", Name: "First"}, {ID: "d2", Name: "Second", IsDefault: true}}, "Second", ""},
		"first":   {[]rpc.DecisionModelInfo{{ID: ""}, {ID: "d1"}, {ID: "d2", Name: "Second"}}, "d1", ""},
		"none":    {nil, "", "this account offers no decision model"},
	} {
		t.Run(name, func(t *testing.T) {
			fc := &fakeClient{decisionModels: tc.list}
			p := decisionProvider(t, fc)
			if caps := p.Capabilities(); caps.DecisionModel != "" || caps.DecisionUnavailable != "" {
				t.Fatalf("before a list: %q, %q", caps.DecisionModel, caps.DecisionUnavailable)
			}
			if _, err := p.Models(context.Background()); err != nil {
				t.Fatal(err)
			}
			if caps := p.Capabilities(); caps.DecisionModel != tc.model || caps.DecisionUnavailable != tc.why {
				t.Fatalf("decision model %q, reason %q; want %q, %q", caps.DecisionModel, caps.DecisionUnavailable, tc.model, tc.why)
			}
		})
	}
	p, fc := accountProvider(t, nil)
	fc.modelsErr = errors.New("Not authenticated. Please authenticate first.")
	if _, err := p.Models(context.Background()); err != nil {
		t.Fatal(err)
	}
	if caps := p.Capabilities(); caps.DecisionModel != "" || caps.DecisionUnavailable != "Copilot is signed out" {
		t.Fatalf("signed out: %q, %q", caps.DecisionModel, caps.DecisionUnavailable)
	}
}

func choicesRequest() agentapi.ChoicesRequest {
	return agentapi.ChoicesRequest{Purpose: "mind-map", Model: "d2", Input: "It explained the setting.", Questions: []agentapi.ChoiceQuestion{
		{Name: "kind", Instructions: "Classify the reply.", Options: []agentapi.DecisionOption{{ID: "explained", Description: "Explained something"}, {ID: "changed", Description: "Changed something"}}},
		{Name: "tone", Instructions: "Classify the tone.", Options: []agentapi.DecisionOption{{ID: "calm", Description: "Calm"}, {ID: "urgent", Description: "Urgent"}}},
	}}
}

// Every question goes in one request on the chosen model; each answered
// question returns every option's probability, a refused one is left out.
func TestRunChoices(t *testing.T) {
	t.Parallel()
	f := &decisionFake{fakeClient: &fakeClient{}, res: &rpc.DecisionsAskResult{Model: "d2", Usage: &rpc.DecisionUsage{InputTokens: 300, OutputTokens: 2},
		Answers: []rpc.DecisionAnswer{
			&rpc.DecisionAnswerChoice{Name: "kind", Value: "explained", Probabilities: []rpc.DecisionOptionProbability{{Value: "explained", Probability: 0.7}, {Value: "changed", Probability: 0.3}}},
			&rpc.DecisionAnswerRefused{Name: "tone"},
		}}}
	var usage agentapi.UtilityUsage
	req := choicesRequest()
	req.OnUsage = func(u agentapi.UtilityUsage) { usage = u }
	got, err := decisionProvider(t, f).RunChoices(context.Background(), req)
	if err != nil || got.Model != "d2" || len(got.Probabilities) != 1 || got.Probabilities["kind"]["explained"] != 0.7 || got.Probabilities["kind"]["changed"] != 0.3 {
		t.Fatalf("answer = %+v, %v", got, err)
	}
	if len(f.asked) != 1 || deref(f.asked[0].Model) != "d2" || deref(f.asked[0].Purpose) != "uam.mind-map" || len(f.asked[0].Questions) != 2 {
		t.Fatalf("asked = %+v", f.asked)
	}
	if q, _ := f.asked[0].Questions[1].(*rpc.DecisionQuestionChoice); q == nil || q.Name != "tone" || q.Instructions != "Classify the tone." || len(q.Options) != 2 || q.Options[1].Value != "urgent" || deref(q.Options[1].Description) != "Urgent" {
		t.Fatalf("second question = %+v", f.asked[0].Questions[1])
	}
	if usage.InputTokens != 300 || usage.OutputTokens != 2 || len(usage.Tokens) != 1 || usage.Tokens[0].Model != "d2" {
		t.Fatalf("usage = %+v", usage)
	}
	req.Model = ""
	if _, err := decisionProvider(t, f).RunChoices(context.Background(), req); err != nil || f.asked[1].Model != nil {
		t.Fatalf("default model request = %+v, %v", f.asked[1], err)
	}
	f.err = &copilot.RPCError{Code: -32601, Message: "method not found"}
	p := decisionProvider(t, f)
	if _, err := p.RunChoices(context.Background(), req); !errors.Is(err, agentapi.ErrUnsupported) {
		t.Fatalf("old CLI = %v", err)
	}
	if caps := p.Capabilities(); !strings.Contains(caps.DecisionUnavailable, "no decisions API") || caps.DecisionModels != nil {
		t.Fatalf("after a refusal: %+v", caps)
	}
}

// models.list's decision models reach Capabilities, the default marked.
func TestModelsListTheDecisionModels(t *testing.T) {
	t.Parallel()
	p := decisionProvider(t, &fakeClient{decisionModels: []rpc.DecisionModelInfo{{ID: ""}, {ID: "d1", Name: "First"}, {ID: "d2", Name: "Second", IsDefault: true}}})
	if _, err := p.Models(context.Background()); err != nil {
		t.Fatal(err)
	}
	caps := p.Capabilities()
	want := []agentapi.DecisionModelChoice{{ID: "d1", Name: "First"}, {ID: "d2", Name: "Second", Default: true}}
	if caps.DecisionModels == nil || !slices.Equal(*caps.DecisionModels, want) {
		t.Fatalf("decision models = %+v", caps.DecisionModels)
	}
}
