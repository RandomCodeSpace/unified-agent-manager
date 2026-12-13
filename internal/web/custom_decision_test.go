package web

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestConfiguredDecisionModel(t *testing.T) {
	t.Parallel()
	prov := newChoicesProvider()
	st := openTestStore(t)
	m := startManager(t, st, prov)
	id := "fake/d2"
	_, err := m.UpdateSettings(SettingsPatch{DecisionModel: &id})
	noErr(t, err)
	decides(prov, "explained")
	_, err = m.Decide(t.Context(), decisionFixture())
	noErr(t, err)
	_, err = m.DecideChoices(t.Context(), choicesFixture())
	noErr(t, err)
	if prov.DecisionRequests()[0].Model != "d2" || prov.requests()[0].Model != "d2" {
		t.Fatal("selection did not reach both decision APIs")
	}
	bad := "fake/other"
	if _, err = m.UpdateSettings(SettingsPatch{DecisionModel: &bad}); err == nil {
		t.Fatal("accepted unknown decision model")
	}
	noErr(t, m.Shutdown(context.Background()))
	again := startManager(t, st, newChoicesProvider())
	if again.Settings().DecisionModel != id {
		t.Fatal("lost decision selection on restart")
	}
}

func TestCustomDecisionEndpoint(t *testing.T) {
	const key = "fake-test-key"
	var reply atomic.Value
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/models") {
			_, _ = w.Write([]byte(`{"data":[{"id":"decider"}]}`))
			return
		}
		if r.Method != "POST" || r.Header.Get("Authorization") != "Bearer "+key {
			t.Error("missing provider authentication")
		}
		var body struct {
			Model    string
			Messages []any
			Input    []any
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Model != "decider" {
			t.Error("wrong request")
		}
		switch r.URL.Path {
		case "/v1/chat/completions":
			if len(body.Messages) != 2 {
				t.Error("missing messages")
			}
			_, _ = fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, reply.Load())
		case "/v1/responses":
			if len(body.Input) != 1 {
				t.Error("missing input")
			}
			_, _ = fmt.Fprintf(w, `{"output":[{"content":[{"type":"output_text","text":%q}]}]}`, reply.Load())
		case "/v1/error/chat/completions":
			http.Error(w, key, http.StatusUnauthorized)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	}))
	defer upstream.Close()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	base := upstream.URL + "/v1"
	const path = "/api/settings/custom-models/test-decision"
	const selection = "custom:local/decider"
	patch := fmt.Sprintf(`{"custom_models":[{"name":"local","model_id":"decider","role":"decision","base_url":%q,"api_key":%q}],"decision_model":%q}`, base, key, selection)
	w := ts.want(t, 200, http.MethodPatch, "/api/settings", patch, auth)
	if strings.Contains(w.Body.String(), key) || !strings.Contains(w.Body.String(), selection) {
		t.Fatal("invalid settings response")
	}
	probe := fmt.Sprintf(`{"name":"local","model_id":"decider","base_url":%q}`, base)
	ts.want(t, 401, http.MethodPost, path, probe)
	reply.Store(`{"colour":{"blue":0.9,"red":0.1}}`)
	ts.want(t, 200, http.MethodPost, path, probe, auth)
	draft := fmt.Sprintf(`{"wire_api":"responses","model_id":"decider","base_url":%q,"api_key":%q}`, base, key)
	ts.want(t, 400, http.MethodPost, path, draft, auth)
	ts.want(t, 200, http.MethodPost, "/api/settings/custom-models/discover", draft, auth)
	ts.want(t, 200, http.MethodPost, path, draft, auth)
	bad := fmt.Sprintf(`{"model_id":"decider","base_url":%q,"api_key":%q}`, base+"/error", key)
	ts.want(t, 400, http.MethodPost, path, bad, auth)
	ts.want(t, 400, http.MethodPost, path, strings.Replace(probe, base, base+"/error", 1), auth)
	ts.want(t, 200, http.MethodPost, "/api/settings/custom-models/discover", bad, auth)
	w = ts.want(t, 502, http.MethodPost, path, bad, auth)
	if strings.Contains(w.Body.String(), key) {
		t.Fatal("leaked upstream error")
	}
	for _, invalid := range []string{`{}`, `{"colour":{"blue":0.2,"red":0.8}}`, `{"colour":{"blue":1.4,"red":-0.4}}`, `{"colour":{"unknown":1}}`, `{"colour":{"blue":0.3,"red":0.1}}`, `{"colour":{"blue":1,"red":null}}`, key} {
		reply.Store(invalid)
		w = ts.want(t, 502, http.MethodPost, path, probe, auth)
		if strings.Contains(w.Body.String(), key) {
			t.Fatal("leaked model output")
		}
	}
	reply.Store(`{"choice":{"explained":1,"changed":0}}`)
	result, err := ts.m.Decide(t.Context(), decisionFixture())
	noErr(t, err)
	if result.Choice != "explained" {
		t.Fatal("did not route decision to custom endpoint")
	}
	reply.Store(`{"kind":{"explained":0.7,"changed":0.3}}`)
	choices, err := ts.m.DecideChoices(t.Context(), choicesFixture())
	noErr(t, err)
	if choices.Probabilities["kind"]["explained"] != 0.7 {
		t.Fatal("lost probabilities")
	}
	ts.m.mu.Lock()
	err = ts.m.settleCheckableLocked()
	ts.m.mu.Unlock()
	noErr(t, err)
	ts.want(t, 400, http.MethodPatch, "/api/settings", `{"decision_model":null}`, auth)
	ts.want(t, 200, http.MethodPatch, "/api/settings", `{"decision_model":""}`, auth)
	if ts.m.Settings().DecisionModel != "" {
		t.Fatal("reset did not restore account default")
	}
	ts.want(t, 200, http.MethodPatch, "/api/settings", `{"decision_model":"custom:local/decider"}`, auth)
	ts.want(t, 200, http.MethodPatch, "/api/settings", `{"custom_models":[]}`, auth)
	if ts.m.Settings().DecisionModel != "" {
		t.Fatal("removing a custom decision model left it selected")
	}
}

func TestDecisionProbeFailures(t *testing.T) {
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	const path = "/api/settings/custom-models/test-decision"
	ts.want(t, 400, http.MethodPost, path, "{", auth)
	ts.want(t, 400, http.MethodPost, path, `{"model_id":"invalid id"}`, auth)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/models") {
			_, _ = w.Write([]byte(`{"data":[{"id":"sample"}]}`))
			return
		}
		switch r.URL.Path {
		case "/invalid/chat/completions":
			_, _ = w.Write([]byte("not JSON"))
		case "/empty/chat/completions":
			_, _ = w.Write([]byte(`{"choices":[]}`))
		case "/large/chat/completions":
			_, _ = w.Write(make([]byte, maxDiscoverBytes+1))
		case "/redirect/chat/completions":
			http.Redirect(w, r, "/unexpected", http.StatusTemporaryRedirect)
		default:
			t.Error("unexpected request")
		}
	}))
	defer upstream.Close()
	probe := func(kind string) string {
		return fmt.Sprintf(`{"model_id":"sample","api_key":"fixture","base_url":%q}`, upstream.URL+"/"+kind)
	}
	for _, kind := range []string{"invalid", "empty", "large", "redirect"} {
		ts.want(t, 200, http.MethodPost, "/api/settings/custom-models/discover", probe(kind), auth)
		ts.want(t, 502, http.MethodPost, path, probe(kind), auth)
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	ts.want(t, 504, http.MethodPost, path, probe("empty"), auth, func(r *http.Request) { *r = *r.WithContext(ctx) })
	for range cap(discoverSlots) {
		discoverSlots <- struct{}{}
		defer func() { <-discoverSlots }()
	}
	ts.want(t, 429, http.MethodPost, path, probe("empty"), auth)
}

func TestSystemOneDecisionEndpoint(t *testing.T) {
	var response atomic.Value
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer fixture" {
			t.Error("missing provider key")
		}
		if r.Method == "GET" && r.URL.Path == "/v1/models" {
			_, _ = w.Write([]byte(`{"models":[{"name":"decider"}]}`))
			return
		}
		calls.Add(1)
		if r.Method != "POST" || r.URL.Path != "/v1/systemone" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(404)
			return
		}
		var body struct {
			Model, State string
			Questions    map[string]struct {
				Type, Instructions string
				Criteria           map[string]string
			}
			Messages, Input json.RawMessage
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Model != "decider" || len(body.Questions) == 0 || body.Messages != nil || body.Input != nil {
			t.Error("expected a native decision request")
		}
		for name, q := range body.Questions {
			if q.Type != "choice" || q.Instructions == "" || len(q.Criteria) != 2 {
				t.Error("invalid question")
			}
			switch name {
			case "colour":
				if body.State != "The car is blue." || q.Criteria["blue"] != "Blue" {
					t.Error("wrong sample")
				}
			case "kind", "choice":
				if body.State != decisionFixture().Input || q.Criteria["explained"] != "Explained something" {
					t.Error("wrong evidence or options")
				}
			case "tone":
				if q.Criteria["calm"] != "Calm" || len(body.Questions) != 2 {
					t.Error("missing second question")
				}
			default:
				t.Error("unexpected question")
			}
		}
		_, _ = fmt.Fprint(w, response.Load())
	}))
	defer upstream.Close()
	ts := newTestServer(t, ServerConfig{})
	auth := withCookie(ts)
	const path = "/api/settings/custom-models/test-decision"
	conn := fmt.Sprintf(`"name":"local","base_url":%q,"wire_api":"responses"`, upstream.URL+"/v1/")
	draft := fmt.Sprintf(`{%s,"api_key":"fixture","model_id":"decider","system_one":true}`, conn)
	ts.want(t, 400, http.MethodPost, path, draft, auth)
	got := ts.want(t, 200, http.MethodPost, "/api/settings/custom-models/discover", `{`+conn+`,"api_key":"fixture"}`, auth)
	if !strings.Contains(got.Body.String(), `"decider"`) {
		t.Fatal("missing System One model")
	}
	response.Store(`{"answers":{"colour":{"type":"choice","choice":"blue","probabilities":{"blue":0.8,"red":0.2}}}}`)
	ts.want(t, 200, http.MethodPost, path, draft, auth)
	patch := `{"custom_models":[{` + conn + `,"api_key":"fixture","model_id":"decider","role":"chat-decision","system_one":true}],"decision_model":"custom:local/decider"}`
	got = ts.want(t, 200, http.MethodPatch, "/api/settings", patch, auth)
	if !strings.Contains(got.Body.String(), `"system_one":true`) {
		t.Fatal("lost decision API")
	}
	// Without a draft override the test uses the saved model's decision API.
	ts.want(t, 200, http.MethodPost, path, `{`+conn+`,"model_id":"decider"}`, auth)
	response.Store(`{"answers":{"choice":{"type":"choice","choice":"explained","probabilities":{"explained":1,"changed":0}}}}`)
	answer, err := ts.m.Decide(t.Context(), decisionFixture())
	noErr(t, err)
	if answer.Choice != "explained" {
		t.Fatal("wrong decision")
	}
	response.Store(`{"answers":{"kind":{"type":"choice","choice":"explained","probabilities":{"explained":0.8,"changed":0.2}},"tone":{"type":"choice","choice":"calm","probabilities":{"calm":1,"urgent":0}}},"usage":{"input_tokens":20,"output_tokens":0}}`)
	choices, err := ts.m.DecideChoices(t.Context(), choicesFixture())
	noErr(t, err)
	if choices.Probabilities["kind"]["explained"] != 0.8 || choices.Probabilities["tone"]["calm"] != 1 {
		t.Fatal("lost probabilities")
	}
	if calls := ts.m.UtilityLog(0, 10).Calls; len(calls) != 2 || calls[0].Estimated || calls[0].InputTokens != 20 {
		t.Fatal("wrong System One accounting")
	}
	for _, bad := range []string{`{"choices":[{"message":{"content":"fixture"}}]}`, `{"answers":{"colour":{"type":"choice","choice":"blue","probabilities":{"blue":1,"red":null}}}}`, `{"answers":{"colour":{"type":"choice","choice":"red","probabilities":{"blue":1,"red":0}}}}`} {
		response.Store(bad)
		before := calls.Load()
		w := ts.want(t, 502, http.MethodPost, path, `{`+conn+`,"model_id":"decider","system_one":true}`, auth)
		if calls.Load() != before+1 || strings.Contains(w.Body.String(), "fixture") {
			t.Fatal("unexpected retry or leaked response")
		}
	}
	changed := strings.Replace(patch, `,"decision_model":"custom:local/decider"`, "", 1)
	ts.want(t, 200, http.MethodPatch, "/api/settings", strings.Replace(changed, `"system_one":true`, `"system_one":false`, 1), auth)
	if ts.m.Settings().DecisionModel != "" {
		t.Fatal("changing the decision endpoint kept it selected")
	}
}
