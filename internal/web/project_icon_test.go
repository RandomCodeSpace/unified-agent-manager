package web

import (
	"encoding/json"
	"net/http"
	"testing"
)

func TestProjectIcon(t *testing.T) {
	t.Parallel()
	prov := newAssistProvider()
	m, id := assistManager(t, openTestStore(t), prov)
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	defer srv.Close()
	ts := &testServer{srv: srv, m: m}
	path := "/api/projects/" + id
	ts.want(t, 400, http.MethodPost, path+"/icon", "{", withCookie(ts))
	ts.want(t, 404, http.MethodPost, "/api/projects/missing/icon", "{}", withCookie(ts))
	ts.want(t, 400, http.MethodPatch, path, `{"skills":"invalid"}`, withCookie(ts))
	before, err := m.UpdateProject(id, "SQL storage")
	noErr(t, err)
	decides(prov, "database")
	for range 2 {
		ts.want(t, 200, http.MethodPost, path+"/icon", `{"assign":true}`, withCookie(ts))
	}
	if calls := prov.DecisionRequests(); len(calls) != 1 || calls[0].Input != before.Name {
		t.Fatalf("automatic decisions = %+v", calls)
	}
	decides(prov, "")
	w := ts.want(t, 200, http.MethodPost, path+"/icon", `{"exclude":"database"}`, withCookie(ts))
	var preview struct {
		Icon  string
		Local bool
	}
	noErr(t, json.Unmarshal(w.Body.Bytes(), &preview))
	if !preview.Local || preview.Icon == "database" || !validProjectIcon(preview.Icon) {
		t.Fatalf("preview = %+v", preview)
	}
	get := func() Badge {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.projects[id].Badge
	}
	if got := get(); got.Icon != "database" || got.Text != before.Badge.Text || got.Color != before.Badge.Color {
		t.Fatalf("after preview = %+v", got)
	}
	ts.want(t, 400, http.MethodPatch, path, `{"badge":{"icon":"unknown","color":"red"}}`, withCookie(ts))
	ts.want(t, 400, http.MethodPatch, path, `{"badge":{"icon":"code","color":"unknown"}}`, withCookie(ts))
	ts.want(t, 200, http.MethodPatch, path, `{"badge":{"icon":"🚀","color":"teal"}}`, withCookie(ts))
	saved, err := m.patchProject(id, projectPatch{initial: &before, Badge: &badgePatch{Icon: "code", Color: "red"}})
	noErr(t, err)
	if saved.Badge != (Badge{Icon: "🚀", Color: "teal", Text: before.Badge.Text}) {
		t.Fatalf("late decision overwrote edit: %+v", saved.Badge)
	}
}
