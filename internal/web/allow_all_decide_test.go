package web

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// The launch switch defaults on, the decision switch off. Both choices
// survive a restart and reject non-bool PATCH values.
func TestAllowAllSettings(t *testing.T) {
	t.Parallel()
	for _, key := range []string{"allow_all_launch", "allow_all_decide"} {
		t.Run(key, func(t *testing.T) {
			t.Parallel()
			st := openTestStore(t)
			m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
			get := func(s Settings) bool {
				if key == "allow_all_launch" {
					return s.AllowAllLaunch
				}
				return s.AllowAllDecide
			}
			defaultOn := key == "allow_all_launch"
			if get(m.Settings()) != defaultOn {
				t.Fatalf("default should be %t", defaultOn)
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
				return strings.TrimSpace(w.Body.String())
			}
			for _, body := range []string{`{"` + key + `":null}`, `{"` + key + `":"true"}`} {
				if got := patch(body, http.StatusBadRequest); !strings.Contains(got, key+" must be true or false") {
					t.Fatalf("PATCH %s = %s", body, got)
				}
			}
			for _, on := range []bool{defaultOn, !defaultOn} {
				value := fmt.Sprintf(`"%s":%t`, key, on)
				got := patch("{"+value+"}", http.StatusOK)
				if (on || defaultOn) && !strings.Contains(got, value) || get(m.Settings()) != on {
					t.Fatalf("PATCH %s = %s", value, got)
				}
			}
			noErr(t, m.Shutdown(context.Background()))
			if get(startManager(t, st, agenttest.NewProvider("fake", allCaps)).Settings()) == defaultOn {
				t.Fatal("lost across a restart")
			}
		})
	}
}

// The agent hears, as a turn starts, to take its recommended choice only
// while its Thread is in Allow all with the switch on, once per change, and
// to ask again once either ends.
func TestAllowAllDecideNote(t *testing.T) {
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	quiet := func() string { return conv.Request().Hooks.PromptQuiet(t.Context()) }
	setOn := func(on bool) {
		m.mu.Lock()
		m.settings.AllowAllDecide = on
		m.mu.Unlock()
	}
	setSession(m, sum.ID, func(s *webSession) { s.mode = store.ModeYolo })
	if got := quiet(); got != "" {
		t.Fatalf("switch off: %q", got)
	}
	setOn(true)
	setSession(m, sum.ID, func(s *webSession) { s.mode = store.ModeSafe })
	if got := quiet(); got != "" {
		t.Fatalf("Safe: %q", got)
	}
	setSession(m, sum.ID, func(s *webSession) { s.mode = store.ModeYolo })
	if got := quiet(); got != allowAllDecideOn {
		t.Fatalf("Allow all with the switch on: %q", got)
	}
	if got := quiet(); got != "" {
		t.Fatalf("said twice: %q", got)
	}
	setOn(false)
	if got := quiet(); got != allowAllDecideOff {
		t.Fatalf("switch turned off: %q", got)
	}
	setOn(true)
	quiet()
	setSession(m, sum.ID, func(s *webSession) { s.modeUnknown = true })
	if got := quiet(); got != allowAllDecideOff {
		t.Fatalf("mode unknown: %q", got)
	}
	if got := quiet(); got != "" {
		t.Fatalf("off said twice: %q", got)
	}
}
