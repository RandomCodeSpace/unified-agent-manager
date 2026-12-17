package web

import (
	"errors"
	"net/http"
	"os"
	"sync"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
)

// onSpecLookup runs f once, at the first CLI lookup, while the routes read
// the folder without the lock. Both CLIs are missing.
func onSpecLookup(t *testing.T, f func()) {
	var once sync.Once
	old := specLookPath
	specLookPath = func(string) (string, error) {
		once.Do(f)
		return "", errors.New("not found")
	}
	t.Cleanup(func() { specLookPath = old })
}

// No Project and a folder that is gone offer no set-up.
func TestSpecSetupNeedsAProjectFolder(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	addCLI(t, bin, "openspec")
	ts := newTestServer(t, ServerConfig{})
	scratch := newScratchThread(t, ts.m, ts.prov)
	noErr(t, os.MkdirAll(scratchOf(t, ts.m).Dir, 0o700))

	dir := specFolder(t, "")
	gone, _ := specThread(t, ts, dir)
	noErr(t, os.RemoveAll(dir))

	for _, target := range []string{
		"/api/sessions/" + scratch.ID + "/spec",
		"/api/projects/" + scratch.ProjectID + "/spec",
		"/api/sessions/" + gone.ID + "/spec",
	} {
		st, body := specGet(t, ts, target)
		for _, tl := range st.Tools {
			if !tl.CLI.Found || tl.CanSetup || tl.Setup != nil {
				t.Errorf("%s = %s", target, body)
			}
		}
	}
}

// A POST re-checks the setting and the Thread's stage after reading the
// folder, and marks the step a running turn runs.
func TestUpdateThreadSpecRechecks(t *testing.T) {
	noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	sum, conv := specThread(t, ts, specFolder(t, "speckit-clarify"))
	path := "/api/sessions/" + sum.ID + "/spec"
	stored := func() bool {
		ts.m.mu.Lock()
		defer ts.m.mu.Unlock()
		return ts.m.sessions[sum.ID].spec != nil
	}

	onSpecLookup(t, func() { setSession(ts.m, sum.ID, func(s *webSession) { s.stage = StageSettled }) })
	specPost(t, ts, http.StatusConflict, path, `{"action":"accept"}`)
	if stored() {
		t.Fatal("a settled Thread's workflow changed")
	}
	setSession(ts.m, sum.ID, func(s *webSession) { s.stage = StageActive })

	onSpecLookup(t, func() {
		ts.m.mu.Lock()
		ts.m.settings.SpecTools = false
		ts.m.mu.Unlock()
	})
	if w := ts.want(t, http.StatusOK, http.MethodPost, path, `{"action":"accept"}`, withCookie(ts)); w.Body.String() != "{\"enabled\":false}\n" || stored() {
		t.Fatalf("switched off = %s, stored %v", w.Body, stored())
	}
	ts.m.mu.Lock()
	ts.m.settings.SpecTools = true
	ts.m.mu.Unlock()

	setSession(ts.m, sum.ID, func(s *webSession) { s.base = StateWorking })
	conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: "c", Name: "speckit-clarify"}})
	waitUntil(t, "the clarify load", func() bool {
		ts.m.mu.Lock()
		defer ts.m.mu.Unlock()
		return ts.m.sessions[sum.ID].specSkill == "speckit-clarify"
	})
	st := specPost(t, ts, http.StatusOK, path, `{"action":"accept"}`)
	if !st.Feature.Running || st.Feature.Steps[2].State != spectools.StateRunning {
		t.Fatalf("running = %+v", st.Feature)
	}
}

// Dismissing the set-up of a Project that does not exist is a 404 with the
// setting off too.
func TestDismissSetupMissingProjectSettingOff(t *testing.T) {
	noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"spec_tools":false}`, withCookie(ts))
	ts.want(t, http.StatusNotFound, http.MethodPost, "/api/projects/missing/spec", `{"action":"dismiss_setup"}`, withCookie(ts))
}
