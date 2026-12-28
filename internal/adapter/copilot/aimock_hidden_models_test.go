package copilot

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// signInAimock signs the CLI in to an account of its own with these models,
// whose model calls go to mock. The two address variables are those the SDK's
// own tests use.
func signInAimock(t *testing.T, mock *aimockServer, models ...string) {
	t.Helper()
	target, err := url.Parse(mock.url)
	mustOK(t, err)
	proxy := httputil.NewSingleHostReverseProxy(target)
	list := []map[string]any{}
	for _, id := range models {
		list = append(list, map[string]any{"id": id, "name": id, "object": "model", "vendor": "Mock", "version": "1", "model_picker_enabled": true, "capabilities": map[string]any{
			"type": "chat", "family": id, "tokenizer": "o200k_base",
			"limits":   map[string]any{"max_context_window_tokens": 200000, "max_output_tokens": 8192},
			"supports": map[string]any{"streaming": true, "tool_calls": true, "parallel_tool_calls": true},
		}})
	}
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var answer any = map[string]any{}
		switch r.URL.Path {
		case "/chat/completions":
			r.URL.Path = "/v1/chat/completions"
			proxy.ServeHTTP(w, r)
			return
		case "/models":
			answer = map[string]any{"data": list}
		case "/meta":
			answer = map[string]any{"models": map[string]any{"data": list}}
		case "/copilot_internal/user":
			answer = map[string]any{"login": "mock", "id": 1, "copilot_plan": "individual_pro", "endpoints": map[string]any{"api": srv.URL, "telemetry": srv.URL}}
		case "/user":
			answer = map[string]any{"login": "mock", "id": 1}
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(answer)
	}))
	t.Cleanup(srv.Close)
	t.Setenv("COPILOT_API_URL", srv.URL)
	t.Setenv("COPILOT_DEBUG_GITHUB_API_URL", srv.URL)
	t.Setenv("GH_TOKEN", "not-a-token")
}

// taskModels are the models the task tool offers for a subagent in the first
// request.
func taskModels(t *testing.T, mock *aimockServer) []string {
	t.Helper()
	var all []struct {
		Body struct {
			Tools []struct {
				Function struct {
					Name       string `json:"name"`
					Parameters struct {
						Properties struct {
							Model struct {
								Enum []string `json:"enum"`
							} `json:"model"`
						} `json:"properties"`
					} `json:"parameters"`
				} `json:"function"`
			} `json:"tools"`
		} `json:"body"`
	}
	mustOK(t, json.Unmarshal([]byte(mock.rawJournal()), &all))
	for _, r := range all {
		for _, tool := range r.Body.Tools {
			if tool.Function.Name == taskTool {
				return tool.Function.Parameters.Properties.Model.Enum
			}
		}
	}
	return nil
}

// The CLI keeps a hidden model out of the Thread: it is no choice for a
// subagent, and a built-in agent whose own model it is runs on the Thread's
// model. After the model is shown again, that agent takes it. The agent's
// choices stay those of the first message, so a model hidden later can still
// be asked for: the first model of the list then runs. If this test fails, a
// hidden model spends credits again.
func TestAimockHiddenModelRunsNoSubagent(t *testing.T) {
	requireAimockE2E(t)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	const main, own, other = "gpt-6.1-sol", "gpt-6-luna", "claude-sonnet-5" // own is the explore agent's
	explore := func(prompt, id, model string) []mockFixture {
		args := map[string]any{"name": "finder", "description": "Find it", "prompt": "find the needle", "agent_type": "explore"}
		if model != "" {
			args["model"] = model
		}
		return toolRound(prompt, id, "Started.", toolCall(id, taskTool, args))
	}
	mock := startAimock(t, slices.Concat(
		[]mockFixture{reply("<system_notification>", "Noted."), reply("find the needle", "RESULT")},
		explore("look while hidden", "call_hidden", ""), explore("look while shown", "call_shown", ""), explore("look on "+own, "call_named", own)))
	signInAimock(t, mock, main, own, other)
	p := newWebProvider(newSDKClient, webPingInterval)
	p.swept = true
	t.Cleanup(func() {
		sctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := p.Shutdown(sctx); err != nil {
			t.Errorf("Shutdown: %v", err)
		}
	})
	th := aimockThread{p: p, sink: &recSink{}, dir: t.TempDir()}
	conv, err := p.Open(ctx, agentapi.OpenRequest{SessionID: uuid.NewString(), Workdir: th.dir, Model: main, Events: th.sink})
	mustOK(t, err)
	th.conv = conv

	seen := 0
	for _, step := range []struct {
		prompt string
		hidden []string
		runsOn string
	}{
		{"look while hidden", []string{own}, main},
		{"look while shown", nil, own},
		{"look on " + own, []string{own}, other},
	} {
		p.SetHiddenModels(step.hidden)
		if turn := th.send(t, ctx, step.prompt); turn.State != agentapi.TurnCompleted {
			t.Fatalf("%s: turn = %+v", step.prompt, turn)
		}
		subagent := ""
		for ; subagent == ""; time.Sleep(50 * time.Millisecond) {
			if ctx.Err() != nil {
				t.Fatalf("%s: no subagent ran", step.prompt)
			}
			for _, r := range mock.chats(t)[seen:] {
				if all := requestText(r); strings.Contains(all, "find the needle") && !strings.Contains(all, step.prompt) && !strings.Contains(all, "look while") {
					subagent = r.Body.Model
				}
			}
		}
		if subagent != step.runsOn {
			t.Errorf("%s: the subagent ran on %s, want %s", step.prompt, subagent, step.runsOn)
		}
		// The CLI answers the subagent's note in a turn of its own.
		for quiet := 0; quiet < 10; time.Sleep(100 * time.Millisecond) {
			if n := len(mock.chats(t)); n == seen {
				quiet++
			} else {
				seen, quiet = n, 0
			}
		}
	}
	if got, want := taskModels(t, mock), []string{other, main}; !slices.Equal(got, want) {
		t.Errorf("the agent can choose %q for a subagent, want %q", got, want)
	}
}
