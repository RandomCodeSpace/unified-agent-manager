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

// Owners can still require a launch card. An explicit false survives a restart.
func TestAllowAllSettings(t *testing.T) {
	t.Parallel()
	const key = "allow_all_launch"
	st := openTestStore(t)
	m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	if !m.Settings().AllowAllLaunch {
		t.Fatal("automatic launches should default on")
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
	for _, on := range []bool{true, false} {
		value := fmt.Sprintf(`"%s":%t`, key, on)
		got := patch("{"+value+"}", http.StatusOK)
		if !strings.Contains(got, value) || m.Settings().AllowAllLaunch != on {
			t.Fatalf("PATCH %s = %s", value, got)
		}
	}
	noErr(t, m.Shutdown(context.Background()))
	if startManager(t, st, agenttest.NewProvider("fake", allCaps)).Settings().AllowAllLaunch {
		t.Fatal("lost across a restart")
	}
}

func TestAllowAllDecideNote(t *testing.T) {
	m, prov, _ := newTestManager(t)
	sum, conv := createSession(t, m, prov)
	quiet := func() string { return conv.Request().Hooks.PromptQuiet(t.Context()) }
	for _, tc := range []struct {
		mode           store.Mode
		child, routine string
		unknown        bool
		want           string
	}{
		{store.ModeSafe, "", "", false, ""},
		{store.ModeAssisted, "", "", false, ""},
		{store.ModeYolo, "", "schedule", false, ""},
		{store.ModeYolo, "", "", false, fmt.Sprintf(allowAllDecideOn, allowAllDecideOwner)},
		{store.ModeYolo, "", "", true, allowAllDecideOff},
		{store.ModeYolo, "parent", "", false, fmt.Sprintf(allowAllDecideOn, allowAllDecideChild)},
		{store.ModeSafe, "", "", false, allowAllDecideOff},
	} {
		setSession(m, sum.ID, func(s *webSession) {
			s.mode, s.origin.spawnedBy, s.origin.routineID, s.modeChange.unknown = tc.mode, tc.child, tc.routine, tc.unknown
		})
		if got := quiet(); got != tc.want {
			t.Fatalf("%+v: got %q", tc, got)
		}
		if got := quiet(); got != "" {
			t.Fatalf("repeated note: %q", got)
		}
	}
}
