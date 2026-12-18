package web

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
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

// A decline with no tool set up is refused when no setup can be offered:
// no CLI, No Project, or a Project that turned the offer off.
func TestDeclineNeedsAnOffer(t *testing.T) {
	bin := noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := specThread(t, ts, specFolder(t, ""))
	path := "/api/sessions/" + sum.ID + "/spec"
	specPost(t, ts, http.StatusConflict, path, `{"action":"decline"}`)

	addCLI(t, bin, "specify")
	ts.want(t, http.StatusNoContent, http.MethodPost, "/api/projects/"+sum.ProjectID+"/spec", `{"action":"dismiss_setup"}`, withCookie(ts))
	specPost(t, ts, http.StatusConflict, path, `{"action":"decline"}`)

	scratch := scratchOf(t, ts.m)
	noErr(t, os.MkdirAll(scratch.Dir, 0o700))
	other, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: scratch.ID, Name: "scratch"})
	noErr(t, err)
	specPost(t, ts, http.StatusConflict, "/api/sessions/"+other.ID+"/spec", `{"action":"decline"}`)
	for _, id := range []string{sum.ID, other.ID} {
		ts.m.mu.Lock()
		stored := ts.m.sessions[id].spec
		ts.m.mu.Unlock()
		if stored != nil {
			t.Fatalf("refused decline stored %+v", stored)
		}
	}
}

// A decline is refused while the Thread's saved tool is no longer set up,
// and while its Project's setup runs.
func TestDeclineRefusedForAGoneToolOrDuringSetup(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	ts := newTestServer(t, ServerConfig{})
	dir := specFolder(t, "speckit-clarify")
	sum, _ := specThread(t, ts, dir)
	path := "/api/sessions/" + sum.ID + "/spec"
	specPost(t, ts, http.StatusOK, path, `{"action":"accept"}`)
	noErr(t, os.RemoveAll(filepath.Join(dir, ".specify")))
	specPost(t, ts, http.StatusConflict, path, `{"action":"decline"}`)
	ts.m.mu.Lock()
	stored := cloneSpec(ts.m.sessions[sum.ID].spec)
	ts.m.mu.Unlock()
	if stored.Mode != specAccepted || stored.Tool != spectools.SpecKit {
		t.Fatalf("stored = %+v", stored)
	}

	other, _ := specThread(t, ts, specFolder(t, ""))
	lock, _ := ts.m.specSetups.LoadOrStore(other.ProjectID, new(sync.Mutex))
	lock.(*sync.Mutex).Lock()
	specPost(t, ts, http.StatusConflict, "/api/sessions/"+other.ID+"/spec", `{"action":"decline"}`)
	lock.(*sync.Mutex).Unlock()
	if st := specPost(t, ts, http.StatusOK, "/api/sessions/"+other.ID+"/spec", `{"action":"decline"}`); st.Thread.Mode != specDeclined {
		t.Fatalf("after the setup = %+v", st.Thread)
	}
}

// Reoffer drops a declined record whose tool is no longer set up when it
// has no history, keeps one with history, and is refused on a read-only
// Thread.
func TestReofferGoneToolAndReadOnly(t *testing.T) {
	noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := specThread(t, ts, specFolder(t, ""))
	path := "/api/sessions/" + sum.ID + "/spec"

	setSession(ts.m, sum.ID, func(s *webSession) { s.spec = &store.WebSpec{Mode: specDeclined, Tool: spectools.SpecKit} })
	if st := specPost(t, ts, http.StatusOK, path, `{"action":"reoffer"}`); st.Thread != nil {
		t.Fatalf("no history = %+v", st.Thread)
	}
	setSession(ts.m, sum.ID, func(s *webSession) {
		s.spec = &store.WebSpec{Mode: specDeclined, Tool: spectools.SpecKit, Ran: []string{"plan"}, Change: "c"}
	})
	if st := specPost(t, ts, http.StatusOK, path, `{"action":"reoffer"}`); st.Thread == nil || st.Thread.Mode != specOffered || !slices.Equal(st.Thread.Ran, []string{"plan"}) || st.Thread.Change != "c" {
		t.Fatalf("with history = %+v", st.Thread)
	}

	for _, stage := range []string{StageSettled, StageArchived} {
		setSession(ts.m, sum.ID, func(s *webSession) {
			s.stage, s.spec = stage, &store.WebSpec{Mode: specDeclined, Tool: spectools.SpecKit}
		})
		specPost(t, ts, http.StatusConflict, path, `{"action":"reoffer"}`)
		ts.m.mu.Lock()
		mode := ts.m.sessions[sum.ID].spec.Mode
		ts.m.mu.Unlock()
		if mode != specDeclined {
			t.Fatalf("%s Thread reoffered", stage)
		}
	}
}

// Dismiss, offer again and dismiss again leave memory and the store in
// step; a successful init clears a dismissed offer.
func TestSetupOfferRoundTrip(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	ts := newTestServer(t, ServerConfig{})
	id := addProject(t, ts.m, specFolder(t, ""))
	path := "/api/projects/" + id + "/spec"
	check := func(want bool) {
		t.Helper()
		cfg, err := ts.m.store.Load()
		noErr(t, err)
		st, _ := specGet(t, ts, path)
		if cfg.WebProjects[id].SpecSetupDismissed != want || st.SetupDismissed != want {
			t.Fatalf("dismissed = stored %v, read %v; want %v", cfg.WebProjects[id].SpecSetupDismissed, st.SetupDismissed, want)
		}
	}
	ts.want(t, http.StatusNoContent, http.MethodPost, path, `{"action":"dismiss_setup"}`, withCookie(ts))
	check(true)
	specPost(t, ts, http.StatusOK, path, `{"action":"offer_setup"}`)
	check(false)
	ts.want(t, http.StatusNoContent, http.MethodPost, path, `{"action":"dismiss_setup"}`, withCookie(ts))
	check(true)

	stubSpecExec(t, func(_ context.Context, dir string, _, _ []string) (int, string, error) {
		noErr(t, os.MkdirAll(filepath.Join(dir, ".specify"), 0o750))
		return 0, "", nil
	})
	if res, body := setupPost(t, ts, http.StatusOK, id, `{"tool":"speckit","mode":"init"}`); !res.OK || res.State.SetupDismissed {
		t.Fatalf("init = %s", body)
	}
	check(false)
}
