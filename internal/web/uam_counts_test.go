package web

import (
	"context"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// What the owner does in the web UI counts by its route, without the Thread. A
// refused request, one that only reads and one that a page sends by itself do not.
func TestTheOwnersActionsAreCounted(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	sum, _ := createSession(t, ts.m, ts.prov)
	thread := "/api/sessions/" + sum.ID
	for _, r := range []struct {
		method, path, body string
		status             int
	}{
		{http.MethodPost, thread + "/pin", "", http.StatusOK},
		{http.MethodPost, thread + "/pin", "", http.StatusOK},
		{http.MethodPost, "/api/sessions/missing/pin", "", http.StatusNotFound},
		{http.MethodPatch, thread, `{"name":"Hidden words"}`, http.StatusOK},
		{http.MethodGet, thread, "", http.StatusOK},
		{http.MethodGet, "/api/search?q=hidden", "", http.StatusOK},
		{http.MethodPost, "/api/read", `{"tasks":["` + sum.ID + `"]}`, http.StatusNoContent},
	} {
		if w := ts.do(r.method, r.path, r.body, withCookie(ts)); w.Code != r.status {
			t.Fatalf("%s %s = %d %s", r.method, r.path, w.Code, w.Body)
		}
	}
	got := map[string]string{}
	for _, s := range ts.m.uamStats() {
		if strings.HasPrefix(s.Key, "actions.") {
			got[s.Key] = s.Value
		}
	}
	if want := map[string]string{"actions.sessions_pin": "2", "actions.sessions_patch": "1", "actions.open_search": "1"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("actions = %v, want %v", got, want)
	}
}

// Each route has a name of its own, and the two lists name routes that exist.
func TestEachActionHasItsOwnName(t *testing.T) {
	t.Parallel()
	routes, names := registeredRoutes(t), map[string]string{}
	for _, route := range routes {
		name := actionName(route)
		if name == "" {
			continue
		}
		if other, ok := names[name]; ok {
			t.Errorf("%q and %q both count as %s", other, route, name)
		}
		names[name] = route
	}
	if names["sessions_pin"] != "POST /api/sessions/{id}/pin" || names["sessions_delete"] != "DELETE /api/sessions/{id}" || names["open_search"] == "" {
		t.Errorf("names = %v", names)
	}
	for _, list := range []map[string]bool{automaticRoutes, openedViews} {
		for route := range list {
			if !slices.Contains(routes, route) {
				t.Errorf("%s is no route any more", route)
			}
		}
	}
}

// The stats show every switch, also one that is added later.
func TestTheStatsShowEverySwitch(t *testing.T) {
	t.Parallel()
	m, _ := newStatsManager(t)
	_, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"check_gate": true}})
	noErr(t, err)
	got, err := m.SessionStats(context.Background())
	noErr(t, err)
	stats := statsMap(got.Stats)
	if stats["config.thread_messages"] != "on" {
		t.Errorf("config.thread_messages = %q, want on", stats["config.thread_messages"])
	}
	for key := range (store.WebSwitches{}).All() {
		want := "off"
		switch key {
		case "check_gate":
			want = "on"
		}
		if stats["config."+key] != want {
			t.Errorf("config.%s = %q, want %q", key, stats["config."+key], want)
		}
	}
}
