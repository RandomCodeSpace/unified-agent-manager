package web

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// specFolder copies a spectools fixture to a new folder.
func specFolder(t *testing.T, fixture string) string {
	t.Helper()
	dir := t.TempDir()
	if fixture != "" {
		noErr(t, os.CopyFS(dir, os.DirFS(filepath.Join("..", "spectools", "testdata", fixture))))
	}
	return dir
}

// specThread starts a Thread in a Project at dir.
func specThread(t *testing.T, ts *testServer, dir string) (SessionSummary, *agenttest.Conversation) {
	t.Helper()
	sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: addProject(t, ts.m, dir), Name: "spec"})
	noErr(t, err)
	return sum, ts.prov.Last()
}

func specGet(t *testing.T, ts *testServer, target string) (SpecState, string) {
	t.Helper()
	w := ts.want(t, http.StatusOK, http.MethodGet, target, "", withCookie(ts))
	var st SpecState
	noErr(t, json.Unmarshal(w.Body.Bytes(), &st))
	return st, w.Body.String()
}

func specPost(t *testing.T, ts *testServer, code int, target, body string) SpecState {
	t.Helper()
	w := ts.want(t, code, http.MethodPost, target, body, withCookie(ts))
	var st SpecState
	if code == http.StatusOK {
		noErr(t, json.Unmarshal(w.Body.Bytes(), &st))
	}
	return st
}

// noSpecCLIs puts PATH and HOME at empty folders, so neither CLI nor the
// user's own skills are found; bin returns a PATH folder to add CLIs to.
func noSpecCLIs(t *testing.T) (bin string) {
	bin = t.TempDir()
	t.Setenv("PATH", bin)
	t.Setenv("HOME", t.TempDir())
	return bin
}

func addCLI(t *testing.T, bin, name string) {
	t.Helper()
	noErr(t, os.WriteFile(filepath.Join(bin, name), []byte("#!/bin/sh\nexit 0\n"), 0o700)) // #nosec G306 -- a test CLI stand-in.
}

// A Thread in a Spec Kit folder is offered the workflow; accepting,
// skipping an optional step and the tool's skill loads change its saved
// workflow, which a restart keeps.
func TestThreadSpecWorkflow(t *testing.T) {
	noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	sum, conv := specThread(t, ts, specFolder(t, "speckit-clarify"))
	path := "/api/sessions/" + sum.ID + "/spec"

	st, _ := specGet(t, ts, path)
	if !st.Enabled || st.Tool != spectools.SpecKit || len(st.Tools) != 2 || st.Thread == nil || st.Thread.Mode != specOffered || st.Thread.Tool != spectools.SpecKit {
		t.Fatalf("state = %+v", st)
	}
	if f := st.Feature; f == nil || f.ID != "004-csv-export" || f.Current != "clarify" || f.Running || f.Next.Command != "/speckit-clarify" {
		t.Fatalf("feature = %+v", st.Feature)
	}

	specPost(t, ts, http.StatusConflict, path, `{"action":"skip","step":"clarify"}`)
	st = specPost(t, ts, http.StatusOK, path, `{"action":"accept"}`)
	if st.Thread == nil || st.Thread.Mode != specAccepted || st.Thread.Tool != spectools.SpecKit {
		t.Fatalf("accepted = %+v", st.Thread)
	}
	specPost(t, ts, http.StatusBadRequest, path, `{"action":"skip","step":"plan"}`)
	specPost(t, ts, http.StatusBadRequest, path, `{"action":"skip","step":"nope"}`)
	specPost(t, ts, http.StatusBadRequest, path, `{"action":"start"}`)
	specPost(t, ts, http.StatusBadRequest, path, `{"action":`)
	st = specPost(t, ts, http.StatusOK, path, `{"action":"skip","step":"clarify"}`)
	st = specPost(t, ts, http.StatusOK, path, `{"action":"skip","step":"clarify"}`)
	if !slices.Equal(st.Thread.Skipped, []string{"clarify"}) || st.Feature.Current != "plan" {
		t.Fatalf("skipped = %+v, current %q", st.Thread, st.Feature.Current)
	}

	// The tool's skill loads join ran once; another tool's and other skills
	// do not.
	setSession(ts.m, sum.ID, func(s *webSession) { s.base = StateWorking })
	for _, name := range []string{"speckit-plan", "speckit-plan", "openspec-apply-change", "tdd"} {
		conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: name, Name: name}})
	}
	waitUntil(t, "the skill load", func() bool {
		ts.m.mu.Lock()
		defer ts.m.mu.Unlock()
		return ts.m.sessions[sum.ID].specSkill == "openspec-apply-change"
	})
	st, _ = specGet(t, ts, path)
	if !slices.Equal(st.Thread.Ran, []string{"plan"}) {
		t.Fatalf("ran = %v", st.Thread.Ran)
	}
	if st.Feature.Running {
		t.Fatal("another tool's skill runs this one")
	}
	conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: "p2", Name: "speckit-plan"}})
	waitUntil(t, "the plan load", func() bool {
		ts.m.mu.Lock()
		defer ts.m.mu.Unlock()
		return ts.m.sessions[sum.ID].specSkill == "speckit-plan"
	})
	st, _ = specGet(t, ts, path)
	if !st.Feature.Running || st.Feature.Steps[3].State != spectools.StateRunning {
		t.Fatalf("running = %+v", st.Feature)
	}
	// An extension's hook in the step's turn is no step, and the step it
	// runs in stays the running one.
	conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: "g", Name: "speckit-git-commit"}})
	conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: "t", Name: "tdd"}})
	waitUntil(t, "the skill after the hook", func() bool {
		ts.m.mu.Lock()
		defer ts.m.mu.Unlock()
		return slices.ContainsFunc(ts.m.sessions[sum.ID].skills, func(k LoadedSkill) bool { return k.Name == "tdd" })
	})
	st, _ = specGet(t, ts, path)
	if !slices.Equal(st.Thread.Ran, []string{"plan"}) || !st.Feature.Running || st.Feature.Steps[3].State != spectools.StateRunning {
		t.Fatalf("after the hook: ran %v, feature %+v", st.Thread.Ran, st.Feature)
	}
	setSession(ts.m, sum.ID, func(s *webSession) { s.base = StateCompleted })
	if st, _ = specGet(t, ts, path); st.Feature.Running {
		t.Fatal("running after the turn")
	}

	noErr(t, ts.m.flush())
	rec, _ := loadRecord(t, ts.m.store, "fake", sum.ID)
	if rec.Web == nil || rec.Web.Spec == nil || rec.Web.Spec.Mode != specAccepted || !slices.Equal(rec.Web.Spec.Ran, []string{"plan"}) || !slices.Equal(rec.Web.Spec.Skipped, []string{"clarify"}) {
		t.Fatalf("stored = %+v", rec.Web)
	}
	noErr(t, ts.m.Shutdown(context.Background()))
	m := startManager(t, ts.m.store, agenttest.NewProvider("fake", allCaps))
	got, err := m.ThreadSpec(sum.ID)
	if err != nil || got.Thread == nil || got.Thread.Mode != specAccepted || !slices.Equal(got.Thread.Ran, []string{"plan"}) {
		t.Fatalf("after a restart = %+v, %v", got.Thread, err)
	}

	st = specPost(t, ts, http.StatusNotFound, "/api/sessions/missing/spec", `{"action":"accept"}`)
	ts.want(t, http.StatusNotFound, http.MethodGet, "/api/sessions/missing/spec", "", withCookie(ts))
	ts.want(t, http.StatusUnauthorized, http.MethodGet, path, "")
}

// A skill load before any choice takes the skill's tool as accepted; a
// settled Thread's workflow cannot change.
func TestThreadSpecFromASkillAndReadOnly(t *testing.T) {
	noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	sum, conv := specThread(t, ts, specFolder(t, "openspec"))
	path := "/api/sessions/" + sum.ID + "/spec"
	conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: "a", Name: "openspec-apply-change"}})
	waitUntil(t, "the skill load", func() bool {
		st, _ := ts.m.ThreadSpec(sum.ID)
		return st.Thread != nil && st.Thread.Mode == specAccepted
	})
	st, _ := specGet(t, ts, path)
	if st.Tool != spectools.OpenSpec || st.Thread.Tool != spectools.OpenSpec || !slices.Equal(st.Thread.Ran, []string{"apply"}) || st.Feature.ID != "add-export" {
		t.Fatalf("state = %+v %+v", st.Thread, st.Feature)
	}
	if p := st.Tools[1]; p.Problem != spectools.ProblemCLIMissing || p.CanSetup || p.Setup != nil {
		t.Fatalf("openspec = %+v", p)
	}
	st = specPost(t, ts, http.StatusOK, path, `{"action":"decline"}`)
	if st.Thread.Mode != specDeclined || st.Feature == nil {
		t.Fatalf("declined = %+v", st)
	}
	setSession(ts.m, sum.ID, func(s *webSession) { s.stage = StageSettled })
	specPost(t, ts, http.StatusConflict, path, `{"action":"accept"}`)
}

// Accepting needs a tool set up in the Thread's folder.
func TestThreadSpecWithoutATool(t *testing.T) {
	noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := specThread(t, ts, specFolder(t, ""))
	path := "/api/sessions/" + sum.ID + "/spec"
	st, _ := specGet(t, ts, path)
	if !st.Enabled || st.Tool != "" || st.Thread != nil || st.Feature != nil {
		t.Fatalf("state = %+v", st)
	}
	specPost(t, ts, http.StatusConflict, path, `{"action":"accept"}`)
}

// The Project route previews a set-up the owner can turn off for the
// Project; the choice is saved and loaded again.
func TestProjectSpecSetupOffer(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	ts := newTestServer(t, ServerConfig{})
	id := addProject(t, ts.m, specFolder(t, ""))
	path := "/api/projects/" + id + "/spec"

	st, body := specGet(t, ts, path)
	sk := st.Tools[0]
	if !st.Enabled || st.Tool != "" || st.SetupDismissed || st.Thread != nil || st.Feature != nil || !sk.CanSetup || sk.Setup == nil ||
		sk.Setup.Kind != "new" || sk.Setup.Command != spectools.SpecKitInit || sk.Setup.FirstStep != "constitution" || sk.CLI.Path != filepath.Join(bin, "specify") {
		t.Fatalf("state = %s", body)
	}
	if st.Tools[1].CanSetup || st.Tools[1].Setup != nil {
		t.Fatalf("openspec without its CLI = %+v", st.Tools[1])
	}

	specPost(t, ts, http.StatusBadRequest, path, `{"action":"setup"}`)
	specPost(t, ts, http.StatusNotFound, "/api/projects/missing/spec", `{"action":"dismiss_setup"}`)
	ts.want(t, http.StatusNotFound, http.MethodGet, "/api/projects/missing/spec", "", withCookie(ts))
	ts.want(t, http.StatusNoContent, http.MethodPost, path, `{"action":"dismiss_setup"}`, withCookie(ts))
	st, _ = specGet(t, ts, path)
	if !st.SetupDismissed || st.Tools[0].CanSetup || st.Tools[0].Setup != nil {
		t.Fatalf("dismissed = %+v", st)
	}

	// A Thread of the Project sees it too, and a restart keeps it.
	sum, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: id, Name: "spec"})
	noErr(t, err)
	if st, _ = specGet(t, ts, "/api/sessions/"+sum.ID+"/spec"); !st.SetupDismissed || st.Tools[0].CanSetup {
		t.Fatalf("thread = %+v", st)
	}
	noErr(t, ts.m.Shutdown(context.Background()))
	m := startManager(t, ts.m.store, agenttest.NewProvider("fake", allCaps))
	if got, err := m.ProjectSpec(id); err != nil || !got.SetupDismissed {
		t.Fatalf("after a restart = %+v, %v", got, err)
	}
}

// With the setting off every route answers {"enabled":false} and changes
// nothing, and skill loads are not recorded; the setting is saved negated.
func TestSpecToolsSettingOff(t *testing.T) {
	noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	sum, conv := specThread(t, ts, specFolder(t, "speckit-clarify"))
	var settings map[string]any
	noErr(t, json.Unmarshal(ts.want(t, http.StatusOK, http.MethodGet, "/api/settings", "", withCookie(ts)).Body.Bytes(), &settings))
	if settings["spec_tools"] != true {
		t.Fatalf("default spec_tools = %v", settings["spec_tools"])
	}
	ts.want(t, http.StatusBadRequest, http.MethodPatch, "/api/settings", `{"spec_tools":null}`, withCookie(ts))
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"spec_tools":false}`, withCookie(ts))
	noErr(t, json.Unmarshal(ts.want(t, http.StatusOK, http.MethodGet, "/api/settings", "", withCookie(ts)).Body.Bytes(), &settings))
	if settings["spec_tools"] != false {
		t.Fatalf("spec_tools = %v", settings["spec_tools"])
	}
	cfg, err := ts.m.store.Load()
	noErr(t, err)
	if !cfg.WebSettings.SpecToolsOff {
		t.Fatal("spec_tools_off not saved")
	}

	path := "/api/sessions/" + sum.ID + "/spec"
	project := "/api/projects/" + sum.ProjectID + "/spec"
	for _, r := range []struct{ method, target, body string }{
		{http.MethodGet, path, ""},
		{http.MethodPost, path, `{"action":"accept"}`},
		{http.MethodGet, project, ""},
		{http.MethodPost, project, `{"action":"dismiss_setup"}`},
	} {
		if w := ts.want(t, http.StatusOK, r.method, r.target, r.body, withCookie(ts)); w.Body.String() != "{\"enabled\":false}\n" {
			t.Errorf("%s %s = %s", r.method, r.target, w.Body)
		}
	}
	ts.want(t, http.StatusNotFound, http.MethodGet, "/api/sessions/missing/spec", "", withCookie(ts))
	ts.want(t, http.StatusNotFound, http.MethodPost, "/api/sessions/missing/spec", `{"action":"accept"}`, withCookie(ts))
	conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: "a", Name: "speckit-plan"}})
	conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: "b", Name: "tdd"}})
	waitUntil(t, "the skill loads", func() bool {
		ts.m.mu.Lock()
		defer ts.m.mu.Unlock()
		return len(ts.m.sessions[sum.ID].skills) == 2
	})
	ts.m.mu.Lock()
	s := ts.m.sessions[sum.ID]
	recorded, dismissed := s.spec != nil || s.specSkill != "", ts.m.projects[sum.ProjectID].specSetupDismissed
	ts.m.mu.Unlock()
	if recorded || dismissed {
		t.Fatalf("recorded %v, dismissed %v with the setting off", recorded, dismissed)
	}

	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"spec_tools":true}`, withCookie(ts))
	if cfg, _ := ts.m.store.Load(); cfg.WebSettings.SpecToolsOff {
		t.Fatal("spec_tools_off kept after turning it on")
	}
}

func TestLoadSpec(t *testing.T) {
	t.Parallel()
	long := make([]string, maxSpecSteps+5)
	for i := range long {
		long[i] = "plan"
	}
	for _, tc := range []struct {
		in   *store.WebSpec
		keep bool
	}{
		{nil, false},
		{&store.WebSpec{Mode: "maybe"}, false},
		{&store.WebSpec{Mode: specAccepted, Tool: "other"}, false},
		{&store.WebSpec{Mode: specOffered}, true},
		{&store.WebSpec{Mode: specDeclined, Tool: spectools.OpenSpec}, true},
		{&store.WebSpec{Mode: specAccepted, Tool: spectools.SpecKit, Ran: long, Skipped: long}, true},
	} {
		got := loadSpec(tc.in)
		if (got != nil) != tc.keep {
			t.Errorf("loadSpec(%+v) = %+v", tc.in, got)
		}
		if got != nil && (len(got.Ran) > maxSpecSteps || len(got.Skipped) > maxSpecSteps) {
			t.Errorf("loadSpec kept %d, %d steps", len(got.Ran), len(got.Skipped))
		}
	}
	if got := appendStep(long[:maxSpecSteps], "analyze"); len(got) != maxSpecSteps {
		t.Errorf("appendStep past the cap = %d", len(got))
	}
}

// The setting reaches the provider: a Thread's open keeps the spec tools'
// skills on.
func TestSpecSkillsReachTheOpen(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	createSession(t, m, prov)
	if req := prov.Last().Request(); !req.SpecKitSkills || !req.OpenSpecSkills {
		t.Fatal("open request without both workflows")
	}
}

// Not now on the set-up offer declines it for the Thread only, with no tool
// set up; the decline is saved, and reoffer clears it, more than once.
func TestThreadSpecDeclineSetupAndReoffer(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	ts := newTestServer(t, ServerConfig{})
	sum, _ := specThread(t, ts, specFolder(t, ""))
	path := "/api/sessions/" + sum.ID + "/spec"

	st := specPost(t, ts, http.StatusOK, path, `{"action":"decline"}`)
	if st.Thread == nil || st.Thread.Mode != specDeclined || st.Thread.Tool != "" || !st.Tools[0].CanSetup {
		t.Fatalf("declined = %+v", st)
	}
	// Another Thread of the Project is still offered the set-up.
	other, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: sum.ProjectID, Name: "other"})
	noErr(t, err)
	if st, _ = specGet(t, ts, "/api/sessions/"+other.ID+"/spec"); st.Thread != nil || !st.Tools[0].CanSetup {
		t.Fatalf("other Thread = %+v", st)
	}

	noErr(t, ts.m.flush())
	rec, _ := loadRecord(t, ts.m.store, "fake", sum.ID)
	if rec.Web == nil || rec.Web.Spec == nil || rec.Web.Spec.Mode != specDeclined || rec.Web.Spec.Tool != "" {
		t.Fatalf("stored = %+v", rec.Web)
	}
	noErr(t, ts.m.Shutdown(context.Background()))
	m := startManager(t, ts.m.store, agenttest.NewProvider("fake", allCaps))
	if got, err := m.ThreadSpec(sum.ID); err != nil || got.Thread == nil || got.Thread.Mode != specDeclined {
		t.Fatalf("after a restart = %+v, %v", got.Thread, err)
	}
	for range 2 {
		if st, err = m.UpdateThreadSpec(sum.ID, SpecAction{Action: "reoffer"}); err != nil || st.Thread != nil || !st.Tools[0].CanSetup {
			t.Fatalf("reoffered = %+v, %v", st, err)
		}
	}
	noErr(t, m.flush())
	if rec, _ = loadRecord(t, m.store, "fake", sum.ID); rec.Web == nil || rec.Web.Spec != nil {
		t.Fatalf("stored after reoffer = %+v", rec.Web)
	}
}

// Reoffer brings a declined Thread's tool offer back and keeps its record;
// on a Thread that did not decline it changes nothing.
func TestThreadSpecReofferTool(t *testing.T) {
	noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := specThread(t, ts, specFolder(t, "speckit-clarify"))
	path := "/api/sessions/" + sum.ID + "/spec"

	st := specPost(t, ts, http.StatusOK, path, `{"action":"reoffer"}`)
	if st.Thread == nil || st.Thread.Mode != specOffered {
		t.Fatalf("reoffer before any choice = %+v", st.Thread)
	}
	ts.m.mu.Lock()
	stored := ts.m.sessions[sum.ID].spec
	ts.m.mu.Unlock()
	if stored != nil {
		t.Fatalf("reoffer before any choice stored %+v", stored)
	}
	specPost(t, ts, http.StatusOK, path, `{"action":"decline"}`)
	for range 2 {
		st = specPost(t, ts, http.StatusOK, path, `{"action":"reoffer"}`)
		if st.Thread == nil || st.Thread.Mode != specOffered || st.Thread.Tool != spectools.SpecKit || st.Feature == nil {
			t.Fatalf("reoffered = %+v", st.Thread)
		}
	}
	specPost(t, ts, http.StatusOK, path, `{"action":"accept"}`)
	if st = specPost(t, ts, http.StatusOK, path, `{"action":"reoffer"}`); st.Thread.Mode != specAccepted {
		t.Fatalf("reoffer on an accepted Thread = %+v", st.Thread)
	}
	specPost(t, ts, http.StatusNotFound, "/api/sessions/missing/spec", `{"action":"reoffer"}`)
}

// offer_setup turns the Project's set-up offer back on and answers the
// Project's state; it is saved, and a missing Project is a 404.
func TestProjectSpecOfferSetupAgain(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	ts := newTestServer(t, ServerConfig{})
	id := addProject(t, ts.m, specFolder(t, ""))
	path := "/api/projects/" + id + "/spec"

	ts.want(t, http.StatusNoContent, http.MethodPost, path, `{"action":"dismiss_setup"}`, withCookie(ts))
	for range 2 {
		st := specPost(t, ts, http.StatusOK, path, `{"action":"offer_setup"}`)
		if !st.Enabled || st.SetupDismissed || !st.Tools[0].CanSetup || st.Tools[0].Setup == nil || st.Thread != nil {
			t.Fatalf("offered again = %+v", st)
		}
	}
	specPost(t, ts, http.StatusNotFound, "/api/projects/missing/spec", `{"action":"offer_setup"}`)
	cfg, err := ts.m.store.Load()
	noErr(t, err)
	if cfg.WebProjects[id].SpecSetupDismissed {
		t.Fatal("dismissed still saved")
	}
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"spec_tools":false}`, withCookie(ts))
	if w := ts.want(t, http.StatusOK, http.MethodPost, path, `{"action":"offer_setup"}`, withCookie(ts)); w.Body.String() != "{\"enabled\":false}\n" {
		t.Fatalf("switched off = %s", w.Body)
	}
}

// A Project says when its folder has spec files that a new worktree from
// origin would not have.
func TestProjectSpecFilesOnlyHere(t *testing.T) {
	noSpecCLIs(t)
	repo := worktreeRepo(t)
	bare := filepath.Join(t.TempDir(), "remote.git")
	gitIn(t, repo, "clone", "-q", "--bare", repo, bare)
	gitIn(t, repo, "remote", "add", "origin", bare)
	push := func() {
		t.Helper()
		gitIn(t, repo, "push", "-q", "origin", "HEAD:main")
		gitIn(t, repo, "fetch", "-q", "origin")
		gitIn(t, repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
	}
	push()
	ts := newTestServer(t, ServerConfig{})
	id := addProject(t, ts.m, repo)
	check := func(what string, want bool) {
		t.Helper()
		if st, body := specGet(t, ts, "/api/projects/"+id+"/spec"); st.LocalOnly != want {
			t.Fatalf("%s = %s", what, body)
		}
	}
	check("no spec tool", false)
	noErr(t, os.CopyFS(repo, os.DirFS(filepath.Join("..", "spectools", "testdata", "openspec"))))
	check("not committed", true)
	gitIn(t, repo, "add", ".")
	gitIn(t, repo, "commit", "-q", "-m", "openspec")
	check("not pushed", true)
	push()
	check("on origin", false)
	writeRepoFile(t, repo, ".github/workflows/ci.yml", "on: push\n")
	writeRepoFile(t, repo, "openspec/config.yaml", "changed: true\n")
	check("other files, and a change of one that origin has", false)
	noErr(t, os.WriteFile(filepath.Join(repo, ".git", "info", "exclude"), []byte("speckit-*\n"), 0o600))
	writeRepoFile(t, repo, ".github/skills/speckit-plan/SKILL.md", "plan\n")
	check("a skill that git ignores", true)
}
