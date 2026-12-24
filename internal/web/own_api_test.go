package web

import (
	"fmt"
	"slices"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// A command or an address uses UAM when its text names uam's own commands, or
// the port or a public host of the service.
func TestTextsThatNameUAM(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	m.setOwnAPI("127.0.0.1:8443", []string{"https://uam.example.dev"})
	for text, want := range map[string]bool{
		"uam thread start --mode allow-all 'go'":                  true,
		"env -u UAM_CLI_OWNER ~/.local/bin/uam thread list":       true,
		"cd /tmp && nohup uam web stop &":                         true,
		"bash -c 'uam web status'":                                true,
		"echo go | xargs -I{} uam thread send t1 {}":              true,
		"find . -name go.mod -exec uam web stop ;":                true,
		"curl http://localhost:8443/api/sessions":                 true,
		"curl -s 127.0.0.1:8443/api/meta":                         true,
		"curl -H 'Authorization: Bearer x' http://[::1]:8443/api": true,
		"curl localhost:3000; curl localhost:8443":                true,
		"curl http://localhost:84430/x; curl localhost:8443/api":  true,
		"curl 127.0.0.1:08443/api":                                true,
		`P=8443; curl "http://127.0.0.1:$P/api"`:                  true,
		`node -e "fetch('http://localhost:8443/api/meta')"`:       true,
		"nc localhost 8443":                                       true,
		"exec 3<>/dev/tcp/localhost/8443":                         true,
		"wget -qO- https://UAM.example.dev/api/meta":              true,
		"http://127.0.0.1:8443/":                                  true,
		"https://uam.example.dev/":                                true,
		"uam -- thread list":                                      true,
		"uam -v=false -h=false web stop":                          true,
		`'uam' "thread" list`:                                     true,
		`bash -c "\"$HOME/bin/uam\" '--' 'web' stop"`:             true,
		"uam \\\n  thread list":                                   true,
		"uam version":                                             false,
		"uam -v":                                                  false,
		"uam -h | grep web":                                       false,
		`grep "uam" 'thread.go'`:                                  true, // nor do quotes
		"uam --help":                                              false,
		"rg uam web/packages":                                     true, // text alone does not tell a command
		"rg uam internal":                                         false,
		"make install-uam website":                                false,
		"ls my-uam web":                                           false,
		"curl http://localhost:3000/health":                       false,
		"curl http://localhost:84430/x":                           false,
		"curl https://uam-example.dev/":                           false,
		"git status && go test ./...":                             false,
		"https://example.com/docs/localhost":                      false,
		"":                                                        false,
	} {
		m.mu.Lock()
		got := m.usesUAMLocked(text)
		m.mu.Unlock()
		if want != (got == ownAPIReason) || !want && got != "" {
			t.Errorf("%q: %q, want it to use UAM = %v", text, got, want)
		}
	}
}

// Safe and Assisted ask for what uses UAM, also after an approving review, and
// leave all else to the review. Allow all does not ask.
func TestEachModeDecidesAboutUsingUAM(t *testing.T) {
	t.Parallel()
	for mode, tc := range map[string]struct {
		asks, reviews bool
		hold          string
	}{
		"safe":     {asks: true},
		"assisted": {asks: true, reviews: true, hold: ownAPIReason},
		"yolo":     {reviews: true},
	} {
		t.Run(mode, func(t *testing.T) {
			t.Parallel()
			m, prov, _ := assistedManager(t)
			m.setOwnAPI("127.0.0.1:8443", nil)
			sum, conv := createTask(t, m, prov, mode)
			s := budgetSession(t, m, sum.ID)
			mustSubmit(t, m, s.id, "work", mustUUID(t), ModeSend, SubmissionAccepted)
			conv.EmitTurn(agentapi.TurnWorking, "")
			for command, asks := range map[string]bool{"uam thread start x": tc.asks, "curl localhost:8443/api": tc.asks, "ls -la": false} {
				got := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": command}, ToolCallID: "call_" + command[:2]})
				if got.Ask != asks || got.Deny != "" || asks != (got.AskReason == ownAPIReason) {
					t.Errorf("%q: %+v, want ask = %v", command, got, asks)
				}
			}
			own := map[string]func(*agentapi.Interaction){
				"command": func(ix *agentapi.Interaction) { ix.Command = "uam thread start x" },
				"fetch":   func(ix *agentapi.Interaction) { ix.URLs = []string{"http://localhost:8443/api/settings"} },
				"tool":    func(ix *agentapi.Interaction) { ix.ToolArgs = "map[command:uam web stop]" },
			}
			for id, edit := range own {
				ix := reviewed(id, "approve", assistedApprovalModel)
				edit(&ix)
				conv.EmitInteraction(ix)
			}
			// The last request says that those before it were looked at.
			other := reviewed("other", "approve", assistedApprovalModel)
			other.Command, other.ToolArgs = "go test ./...", "map[query:uam]"
			conv.EmitInteraction(other)
			waitUntil(t, "the last request", func() bool {
				return (interactionOf(t, m, s.id, "other").State == agentapi.InteractionAnswered) == tc.reviews
			})
			for id := range own {
				if !tc.asks {
					waitUntil(t, id+" allowed", func() bool { return interactionOf(t, m, s.id, id).State == agentapi.InteractionAnswered })
					continue
				}
				if ix := interactionOf(t, m, s.id, id); ix.State != agentapi.InteractionPending || ix.Auto || ix.Hold != tc.hold {
					t.Errorf("%s = %+v, want it to wait for the owner with hold %q", id, ix, tc.hold)
				}
			}
			if mode != "assisted" {
				return
			}
			// Safe has no review to explain: an open page learns each hold is gone.
			sub, _, err := m.Subscribe(s.id)
			noErr(t, err)
			defer m.Unsubscribe(sub)
			attachModeSetter(m, s.id, conv)
			_, err = m.SetMode(s.id, "safe")
			noErr(t, err)
			for cleared := map[string]bool{}; len(cleared) < len(own); {
				var ix agentapi.Interaction
				decodeField(t, frameOf(t, sub, "interaction"), "interaction", &ix)
				if own[ix.ID] != nil && ix.Hold == "" && ix.State == agentapi.InteractionPending {
					cleared[ix.ID] = true
				}
			}
		})
	}
}

// A public address counts without the port that belongs to its scheme, and a
// service without a port to name finds only its commands.
func TestOwnAddressWithoutItsPort(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	for _, tc := range []struct {
		listen string
		origin []string
		text   string
		want   bool
	}{
		{"127.0.0.1:8443", []string{"https://uam.example.dev:443"}, "curl https://uam.example.dev/api/meta", true},
		{"127.0.0.1:8443", []string{"https://uam.example.dev:443"}, "curl https://uam.example.dev:443/api/meta", true},
		{"127.0.0.1:8443", []string{"http://uam.example.dev:80"}, "curl http://uam.example.dev/api/meta", true},
		{"127.0.0.1:8443", []string{"http://uam.example.dev:443"}, "curl http://uam.example.dev/api/meta", false},
		{"", nil, "curl http://localhost:3000/0", false},
		{"", nil, "uam web stop", true},
		{"", []string{"https://uam.example.dev"}, "curl http://localhost:3000/0", false},
		{"", []string{"https://uam.example.dev"}, "curl https://uam.example.dev/api/meta", true},
	} {
		m.setOwnAPI(tc.listen, tc.origin)
		m.mu.Lock()
		got := m.usesUAMLocked(tc.text) != ""
		m.mu.Unlock()
		if got != tc.want {
			t.Errorf("listening on %q as %q, %q uses UAM = %v, want %v", tc.listen, tc.origin, tc.text, got, tc.want)
		}
	}
}

// Every open tells the provider how its reviewer finds this service, also a
// Thread that is not in Assisted now.
func TestTheReviewerIsToldAboutUAM(t *testing.T) {
	t.Parallel()
	m, prov, _ := assistedManager(t)
	for _, tc := range []struct {
		listen   string
		origins  []string
		requests string
	}{
		{"127.0.0.1:8443", nil, "; any request to port 8443 of this computer"},
		{"127.0.0.1:8443", []string{"https://uam.example.dev:443", "http://box.example:81"}, "; any request to port 8443 of this computer or to uam.example.dev or to box.example:81"},
		{"", nil, ""},
	} {
		m.setOwnAPI(tc.listen, tc.origins)
		createTask(t, m, prov, "safe")
		opens := prov.Opens()
		want := `Require approval for: the commands "uam thread" and "uam web"` + tc.requests + ". That is UAM, the program that runs this session with the rights of its owner."
		if got := opens[len(opens)-1].AssistedInstructions; got != want {
			t.Errorf("the reviewer reads %q, want %q", got, want)
		}
	}
}

// The request the CLI raises for a call preToolUse made ask waits for the
// owner, even where judging it again would let it run.
func TestAskedShellCallsWaitForTheOwner(t *testing.T) {
	t.Parallel()
	m, prov, _ := assistedManager(t)
	sum, conv := createTask(t, m, prov, "assisted")
	s := budgetSession(t, m, sum.ID)
	mustSubmit(t, m, s.id, "work", mustUUID(t), ModeSend, SubmissionAccepted)
	conv.EmitTurn(agentapi.TurnWorking, "")
	if got := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": "uam thread list"}, ToolCallID: "call_uam"}); !got.Ask {
		t.Fatalf("uam thread list did not ask: %+v", got)
	}
	// Refused calls raise no request, so they must not push the asked
	// one out of the record.
	for i := range maxAskedCalls {
		got := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": "git reset --hard HEAD~1; uam thread list"}, ToolCallID: fmt.Sprint("denied", i)})
		if got.Deny == "" {
			t.Fatalf("a hard reset was not refused: %+v", got)
		}
	}
	// "other" comes last, so once it is allowed "asked" was looked at too.
	for _, call := range [][2]string{{"asked", "call_uam"}, {"other", "call_ls"}} {
		ix := reviewed(call[0], "approve", assistedApprovalModel)
		ix.Command, ix.ToolCallID = "cat README.md", call[1]
		conv.EmitInteraction(ix)
	}
	// A call whose request cannot be matched, or one past the bound,
	// is refused rather than judged again later.
	for _, id := range []string{"", "bad id"} {
		if got := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": "uam thread list"}, ToolCallID: id}); got.Ask && got.Deny == "" {
			t.Errorf("unmatched call %q asked: %+v", id, got)
		}
	}
	for i := range maxAskedCalls - 1 {
		if got := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": "uam thread list"}, ToolCallID: fmt.Sprint("fill", i)}); !got.Ask || got.Deny != "" {
			t.Fatalf("call %d within the bound: %+v", i, got)
		}
	}
	if got := m.preToolUse(t.Context(), s, agentapi.ToolUse{Tool: "bash", Args: map[string]any{"command": "uam thread list"}, ToolCallID: "past"}); got.Deny == "" {
		t.Errorf("a call past the bound was not refused: %+v", got)
	}
	waitUntil(t, "other allowed", func() bool { return interactionOf(t, m, s.id, "other").State == agentapi.InteractionAnswered })
	if ix := interactionOf(t, m, s.id, "asked"); ix.State != agentapi.InteractionPending || ix.Auto {
		t.Errorf("asked = %+v, want waiting for the owner", ix)
	}
	// When the turn ends, only calls whose request still waits stay.
	conv.EmitTurn(agentapi.TurnCancelled, "")
	waitUntil(t, "abandoned calls dropped", func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return slices.Equal(s.asks.calls, []string{"call_uam"})
	})
}
