package web

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// bothFolder is a folder with Spec Kit and OpenSpec set up.
func bothFolder(t *testing.T) string {
	t.Helper()
	dir := specFolder(t, "speckit-clarify")
	noErr(t, os.CopyFS(dir, os.DirFS(filepath.Join("..", "spectools", "testdata", "openspec"))))
	return dir
}

// specSwitches are the switch and the two workflow choices.
type specSwitches struct{ on, specKit, openSpec bool }

func switchesOf(s Settings) specSwitches {
	return specSwitches{s.SpecTools, s.SpecKitEnabled, s.OpenSpecEnabled}
}

// storedSwitches reads the switches as st stores them, negated.
func storedSwitches(t *testing.T, st *store.Store) specSwitches {
	t.Helper()
	cfg, err := st.Load()
	noErr(t, err)
	return specSwitches{!cfg.WebSettings.SpecToolsOff, !cfg.WebSettings.SpecKitOff, !cfg.WebSettings.OpenSpecOff}
}

func specToolNames(st SpecState) string {
	var out []string
	for _, tool := range st.Tools {
		out = append(out, tool.Tool)
	}
	return strings.Join(out, ",")
}

// The settings routes take the switch and each workflow's choice, alone or
// together, read them back and store them negated. The switch on with
// neither workflow is refused and changes nothing; off, it keeps the
// choices, which still change.
func TestSpecWorkflowSettings(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	read := func() specSwitches {
		t.Helper()
		var got map[string]any
		noErr(t, json.Unmarshal(ts.want(t, http.StatusOK, http.MethodGet, "/api/settings", "", withCookie(ts)).Body.Bytes(), &got))
		return specSwitches{got["spec_tools"] == true, got["speckit_enabled"] == true, got["openspec_enabled"] == true}
	}
	if got := read(); got != (specSwitches{true, true, true}) || storedSwitches(t, ts.m.store) != got {
		t.Fatalf("defaults = %+v, stored %+v", got, storedSwitches(t, ts.m.store))
	}
	for _, key := range []string{"spec_tools", "speckit_enabled", "openspec_enabled"} {
		for _, value := range []string{"null", `"no"`, "1"} {
			if w := ts.want(t, http.StatusBadRequest, http.MethodPatch, "/api/settings", `{"`+key+`":`+value+`}`, withCookie(ts)); !strings.Contains(w.Body.String(), key+" must be true or false") {
				t.Errorf("%s %s = %s", key, value, w.Body)
			}
		}
	}
	for _, step := range []struct {
		body string
		code int
		want specSwitches
	}{
		{`{"openspec_enabled":false}`, http.StatusOK, specSwitches{true, true, false}},
		// The last workflow cannot go while the switch is on.
		{`{"speckit_enabled":false}`, http.StatusBadRequest, specSwitches{true, true, false}},
		{`{"speckit_enabled":false,"openspec_enabled":false}`, http.StatusBadRequest, specSwitches{true, true, false}},
		{`{"speckit_enabled":false,"openspec_enabled":true}`, http.StatusOK, specSwitches{true, false, true}},
		{`{"speckit_enabled":true}`, http.StatusOK, specSwitches{true, true, true}},
		{`{"openspec_enabled":false}`, http.StatusOK, specSwitches{true, true, false}},
		// The switch alone keeps the choices, off and on again.
		{`{"spec_tools":false}`, http.StatusOK, specSwitches{false, true, false}},
		{`{"spec_tools":true}`, http.StatusOK, specSwitches{true, true, false}},
		{`{"spec_tools":false}`, http.StatusOK, specSwitches{false, true, false}},
		// Off, the choices still change, to neither too.
		{`{"speckit_enabled":false,"openspec_enabled":true}`, http.StatusOK, specSwitches{false, false, true}},
		{`{"openspec_enabled":false}`, http.StatusOK, specSwitches{false, false, false}},
		{`{"spec_tools":true}`, http.StatusBadRequest, specSwitches{false, false, false}},
		{`{"spec_tools":true,"speckit_enabled":true}`, http.StatusOK, specSwitches{true, true, false}},
		// The switch goes off with the last workflow in one change.
		{`{"spec_tools":false,"speckit_enabled":false}`, http.StatusOK, specSwitches{false, false, false}},
		{`{"spec_tools":true,"speckit_enabled":true,"openspec_enabled":true}`, http.StatusOK, specSwitches{true, true, true}},
	} {
		w := ts.want(t, step.code, http.MethodPatch, "/api/settings", step.body, withCookie(ts))
		if step.code == http.StatusBadRequest && !strings.Contains(w.Body.String(), "spec_tools needs speckit_enabled or openspec_enabled on") {
			t.Fatalf("%s refused with %s", step.body, w.Body)
		}
		if got, stored, kept := read(), storedSwitches(t, ts.m.store), switchesOf(ts.m.Settings()); got != step.want || stored != step.want || kept != step.want {
			t.Fatalf("after %s: read %+v, stored %+v, kept %+v, want %+v", step.body, got, stored, kept, step.want)
		}
	}
}

// The switch off and on again, alone, keeps the workflow choices across
// restarts.
func TestSpecSwitchKeepsChoicesAcrossRestarts(t *testing.T) {
	t.Parallel()
	m, _, st := newTestManager(t)
	_, err := m.UpdateSettings(SettingsPatch{OpenSpecEnabled: new(false)})
	noErr(t, err)
	_, err = m.UpdateSettings(SettingsPatch{SpecTools: new(false)})
	noErr(t, err)
	noErr(t, m.Shutdown(context.Background()))

	prov := agenttest.NewProvider("fake", allCaps)
	m = startManager(t, st, prov)
	if got := switchesOf(m.Settings()); got != (specSwitches{false, true, false}) {
		t.Fatalf("after a restart with the switch off = %+v", got)
	}
	createSession(t, m, prov)
	if req := prov.Last().Request(); req.SpecKitSkills || req.OpenSpecSkills {
		t.Fatalf("the switch off kept spec skills: %v, %v", req.SpecKitSkills, req.OpenSpecSkills)
	}
	got, err := m.UpdateSettings(SettingsPatch{SpecTools: new(true)})
	noErr(t, err)
	if switchesOf(got) != (specSwitches{true, true, false}) {
		t.Fatalf("the switch on again = %+v", switchesOf(got))
	}
	noErr(t, m.Shutdown(context.Background()))

	prov = agenttest.NewProvider("fake", allCaps)
	m = startManager(t, st, prov)
	if got := switchesOf(m.Settings()); got != (specSwitches{true, true, false}) {
		t.Fatalf("after a restart with the switch on = %+v", got)
	}
	createSession(t, m, prov)
	if req := prov.Last().Request(); !req.SpecKitSkills || req.OpenSpecSkills {
		t.Fatalf("spec skills = %v, %v, want Spec Kit's only", req.SpecKitSkills, req.OpenSpecSkills)
	}
}

// A store from before the workflow choices holds spec_tools_off alone:
// the switch is off and both workflows stay chosen. The switch never
// loads on with neither workflow.
func TestLoadSpecToolsStores(t *testing.T) {
	t.Parallel()
	for stored, want := range map[string]specSwitches{
		`{}`:                      {true, true, true},
		`{"spec_tools_off":true}`: {false, true, true},
		`{"speckit_off":true}`:    {true, false, true},
		`{"openspec_off":true}`:   {true, true, false},
		`{"spec_tools_off":true,"speckit_off":true}`:                     {false, false, true},
		`{"speckit_off":true,"openspec_off":true}`:                       {false, false, false},
		`{"spec_tools_off":true,"speckit_off":true,"openspec_off":true}`: {false, false, false},
	} {
		var cfg store.WebSettings
		noErr(t, json.Unmarshal([]byte(stored), &cfg))
		var s Settings
		s.loadSpecTools(cfg)
		if got := switchesOf(s); got != want {
			t.Errorf("%s loads as %+v, want %+v", stored, got, want)
		}
		if s.specEnabled(spectools.SpecKit) != (want.on && want.specKit) || s.specEnabled(spectools.OpenSpec) != (want.on && want.openSpec) || s.specEnabled("other") {
			t.Errorf("%s: enabled %v, %v", stored, s.specEnabled(spectools.SpecKit), s.specEnabled(spectools.OpenSpec))
		}
	}

	// An old store's opt-out starts with everything off, and the switch on
	// brings both workflows back.
	st := openTestStore(t)
	noErr(t, st.Update(func(cfg *store.Config) error {
		cfg.WebSettings.SpecToolsOff = true
		return nil
	}))
	prov := agenttest.NewProvider("fake", allCaps)
	m := startManager(t, st, prov)
	if got := switchesOf(m.Settings()); got != (specSwitches{false, true, true}) {
		t.Fatalf("an old opt-out loads as %+v", got)
	}
	id := addProject(t, m, bothFolder(t))
	if got, err := m.ProjectSpec(id); err != nil || got.Enabled {
		t.Fatalf("an old opt-out reads the folder: %+v, %v", got, err)
	}
	// Another setting's change keeps the opt-out as it is stored.
	_, err := m.UpdateSettings(SettingsPatch{SpecAutoRun: new(true)})
	noErr(t, err)
	if got := storedSwitches(t, st); got != (specSwitches{false, true, true}) {
		t.Fatalf("stored after another change = %+v", got)
	}
	_, err = m.UpdateSettings(SettingsPatch{SpecTools: new(true)})
	noErr(t, err)
	if got, err := m.ProjectSpec(id); err != nil || specToolNames(got) != "speckit,openspec" || storedSwitches(t, st) != (specSwitches{true, true, true}) {
		t.Fatalf("the switch on = %q, %v, stored %+v", specToolNames(got), err, storedSwitches(t, st))
	}
}

// A workflow that is off is not detected, offered, set up or recorded,
// and its skills are not kept for a Thread; the other one works as
// before. Which CLIs are installed is reported either way.
func TestSpecWorkflowOff(t *testing.T) {
	bin := noSpecCLIs(t)
	addCLI(t, bin, "specify")
	addCLI(t, bin, "openspec")
	ts := newTestServer(t, ServerConfig{})
	dir := bothFolder(t)
	sum, conv := specThread(t, ts, dir)
	path, project := "/api/sessions/"+sum.ID+"/spec", "/api/projects/"+sum.ProjectID+"/spec"
	empty := addProject(t, ts.m, specFolder(t, ""))
	if st, _ := specGet(t, ts, project); specToolNames(st) != "speckit,openspec" {
		t.Fatalf("both on = %q", specToolNames(st))
	}
	if st, _ := specGet(t, ts, "/api/projects/"+empty+"/spec"); specToolNames(st) != "speckit,openspec" || !st.Tools[0].CanSetup || !st.Tools[1].CanSetup {
		t.Fatalf("an empty folder with both on = %+v", st.Tools)
	}
	loads := 0
	load := func(name string) {
		t.Helper()
		loads++
		conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: fmt.Sprint(loads), Name: name}})
		waitUntil(t, "the skill load "+name, func() bool {
			ts.m.mu.Lock()
			defer ts.m.mu.Unlock()
			return len(ts.m.sessions[sum.ID].skillLoads) == loads
		})
	}
	for _, tc := range []struct {
		patch, on, off, offLabel, offSkill, offSetup string
	}{
		{`{"speckit_enabled":false,"openspec_enabled":true}`, spectools.OpenSpec, spectools.SpecKit, "Spec Kit", "speckit-plan", `{"tool":"speckit","mode":"init"}`},
		{`{"speckit_enabled":true,"openspec_enabled":false}`, spectools.SpecKit, spectools.OpenSpec, "OpenSpec", "openspec-propose", `{"tool":"openspec","mode":"init"}`},
	} {
		ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", tc.patch, withCookie(ts))
		for _, target := range []string{project, path} {
			st, raw := specGet(t, ts, target)
			if !st.Enabled || st.Tool != tc.on || specToolNames(st) != tc.on || strings.Contains(raw, `"tool":"`+tc.off+`"`) {
				t.Fatalf("%s with %s off = %s", target, tc.off, raw)
			}
		}
		if st, _ := specGet(t, ts, path); st.Thread == nil || st.Thread.Mode != specOffered || st.Thread.Tool != tc.on || st.Feature == nil {
			t.Fatalf("offer with %s off = %+v", tc.off, st.Thread)
		}
		// Only the workflow that is on is offered for set-up.
		if st, _ := specGet(t, ts, "/api/projects/"+empty+"/spec"); specToolNames(st) != tc.on || !st.Tools[0].CanSetup {
			t.Fatalf("an empty folder with %s off = %+v", tc.off, st.Tools)
		}
		if _, body := setupPost(t, ts, http.StatusConflict, empty, tc.offSetup); !strings.Contains(body, tc.offLabel+" is off in Settings") {
			t.Fatalf("set-up of %s = %s", tc.off, body)
		}
		// Its skill load is the Thread's own business: no workflow starts.
		load(tc.offSkill)
		ts.m.mu.Lock()
		s := ts.m.sessions[sum.ID]
		recorded := s.spec != nil || s.specSkill != ""
		ts.m.mu.Unlock()
		if recorded {
			t.Fatalf("a %s skill load was recorded with it off", tc.off)
		}
		other, err := ts.m.Create(CreateRequest{Provider: ts.prov.Name(), ProjectID: sum.ProjectID, Name: "skills"})
		noErr(t, err)
		if req := ts.prov.Last().Request(); req.SpecKitSkills != (tc.on == spectools.SpecKit) || req.OpenSpecSkills != (tc.on == spectools.OpenSpec) {
			t.Fatalf("open of %s with %s off kept skills %v, %v", other.ID, tc.off, req.SpecKitSkills, req.OpenSpecSkills)
		}
		var settings struct {
			Found SDDFound `json:"sdd_found"`
		}
		noErr(t, json.Unmarshal(ts.want(t, http.StatusOK, http.MethodGet, "/api/settings", "", withCookie(ts)).Body.Bytes(), &settings))
		if !settings.Found.SpecKit || !settings.Found.OpenSpec {
			t.Fatalf("sdd_found with %s off = %+v", tc.off, settings.Found)
		}
	}

	// Spec Kit's extensions and suggestions follow Spec Kit, not the switch alone.
	ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"speckit_enabled":false,"openspec_enabled":true,"sdd_suggest_extensions":true}`, withCookie(ts))
	if list, err := ts.m.SpecExtensions(t.Context(), "", false); err != nil || list.Note != "Spec Kit is off in Settings" || list.Found || len(list.Projects) != 0 {
		t.Fatalf("extensions with Spec Kit off = %+v, %v", list, err)
	}
	if _, err := ts.m.ChangeSpecExtension(sum.ProjectID, SpecExtensionAction{Action: "remove", ID: "bug"}); statusOf(err) != http.StatusConflict || !strings.Contains(err.Error(), "Spec Kit is off in Settings") {
		t.Fatalf("an extension change with Spec Kit off = %v", err)
	}
	if got, err := ts.m.SpecSuggestions(t.Context(), sum.ProjectID, false); err != nil || got.On {
		t.Fatalf("suggestions with Spec Kit off = %+v, %v", got, err)
	}
	if err := ts.m.ChangeSpecSuggestion(sum.ProjectID, SpecSuggestionAction{Action: "dismiss", ID: "bug", Source: "builtin", Catalog: "x"}); statusOf(err) != http.StatusConflict {
		t.Fatalf("a suggestion change with Spec Kit off = %v", err)
	}
	if got := ts.m.specStepAgents(sum.ID, "speckit.plan", "plan"); got != nil {
		t.Fatalf("step agents with Spec Kit off = %+v", got)
	}

	// The accepted workflow names the tool that is on.
	if st := specPost(t, ts, http.StatusOK, path, `{"action":"accept"}`); st.Thread.Tool != spectools.OpenSpec || st.Thread.Mode != specAccepted {
		t.Fatalf("accept with Spec Kit off = %+v", st.Thread)
	}
}

// A Thread on a workflow that goes off reads nothing and records nothing,
// by the workflow's own choice or by the switch; its record stays, it does
// not move to the other tool in the folder, and it continues once the
// workflow is on again, after a restart too.
func TestSpecWorkflowOffKeepsThreadRecord(t *testing.T) {
	noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	sum, conv := specThread(t, ts, bothFolder(t))
	path, project := "/api/sessions/"+sum.ID+"/spec", "/api/projects/"+sum.ProjectID+"/spec"
	patch := func(body string) {
		t.Helper()
		ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", body, withCookie(ts))
	}
	loads := 0
	load := func(name string) {
		t.Helper()
		loads++
		conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: fmt.Sprint(loads), Name: name}})
		waitUntil(t, "the skill load "+name, func() bool {
			ts.m.mu.Lock()
			defer ts.m.mu.Unlock()
			return len(ts.m.sessions[sum.ID].skillLoads) == loads
		})
	}
	// The Thread takes Spec Kit while it is the only workflow on.
	patch(`{"openspec_enabled":false}`)
	if st := specPost(t, ts, http.StatusOK, path, `{"action":"accept"}`); st.Thread.Tool != spectools.SpecKit {
		t.Fatalf("accept = %+v", st.Thread)
	}
	load("speckit-plan")
	want := threadSpec(ts.m, sum.ID)
	if want.Mode != specAccepted || !slices.Equal(want.Ran, []string{"plan"}) {
		t.Fatalf("record = %+v", want)
	}
	same := func(when string) {
		t.Helper()
		if got := threadSpec(ts.m, sum.ID); got == nil || got.Mode != want.Mode || got.Tool != want.Tool || !slices.Equal(got.Ran, want.Ran) || !slices.Equal(got.Skipped, want.Skipped) || got.Hold != want.Hold {
			t.Fatalf("%s: record = %+v, want %+v", when, got, want)
		}
	}
	off := func(when string) {
		t.Helper()
		for _, r := range []struct{ method, body string }{
			{http.MethodGet, ""},
			{http.MethodPost, `{"action":"decline"}`},
			{http.MethodPost, `{"action":"skip","step":"clarify"}`},
			{http.MethodPost, `{"action":"hold"}`},
		} {
			if w := ts.want(t, http.StatusOK, r.method, path, r.body, withCookie(ts)); w.Body.String() != "{\"enabled\":false}\n" {
				t.Fatalf("%s: %s %s = %s", when, r.method, r.body, w.Body)
			}
		}
		if res, err := ts.m.CheckThreadSpec(t.Context(), sum.ID); err != nil || res.Enabled {
			t.Fatalf("%s: check = %+v, %v", when, res.SpecState, err)
		}
		load("speckit-tasks")
		load("openspec-propose")
		same(when)
	}

	patch(`{"speckit_enabled":false,"openspec_enabled":true}`)
	off("Spec Kit off")
	// A new Thread in the folder is offered the workflow that is on.
	if st, _ := specGet(t, ts, project); st.Tool != spectools.OpenSpec || specToolNames(st) != spectools.OpenSpec {
		t.Fatalf("the Project with Spec Kit off = %q, %q", st.Tool, specToolNames(st))
	}
	patch(`{"spec_tools":false}`)
	off("the switch off")
	patch(`{"spec_tools":true}`)
	off("the switch on, Spec Kit still off")

	noErr(t, ts.m.flush())
	noErr(t, ts.m.Shutdown(context.Background()))
	m := startManager(t, ts.m.store, agenttest.NewProvider("fake", allCaps))
	if got, err := m.ThreadSpec(sum.ID); err != nil || got.Enabled {
		t.Fatalf("after a restart with Spec Kit off = %+v, %v", got, err)
	}
	_, err := m.UpdateSettings(SettingsPatch{SpecKitEnabled: new(true)})
	noErr(t, err)
	got, err := m.ThreadSpec(sum.ID)
	if err != nil || !got.Enabled || got.Thread == nil || got.Thread.Mode != specAccepted || got.Thread.Tool != spectools.SpecKit || !slices.Equal(got.Thread.Ran, []string{"plan"}) || got.Feature == nil {
		t.Fatalf("Spec Kit on again = %+v, %v", got.Thread, err)
	}
	if specToolNames(got) != "speckit,openspec" {
		t.Fatalf("tools with both on = %q", specToolNames(got))
	}
}

// uam starts no step by itself in a Thread whose workflow is off: a step
// that ends is not followed, and one already due is dropped. With the
// workflow on again the next step's end is followed as before.
func TestSpecAutoRunWorkflowOff(t *testing.T) {
	m, _, sum, conv, _ := autoThread(t, store.ModeYolo)
	if _, err := m.UpdateThreadSpec(sum.ID, SpecAction{Action: "hold"}); err != nil {
		t.Fatal(err)
	}
	ownerStep(t, m, sum, conv, "/speckit-specify", "speckit-specify", "Spec written.")
	waitSpec(t, m, sum.ID, "the held step", func(s *store.WebSpec) bool { return s.Pending != nil })
	settle(t, m, sum.ID)

	_, err := m.UpdateSettings(SettingsPatch{SpecKitEnabled: new(false)})
	noErr(t, err)
	spec := waitSpec(t, m, sum.ID, "the due step dropped", func(s *store.WebSpec) bool { return s.Pending == nil })
	if spec.Mode != specAccepted || spec.Tool != spectools.SpecKit || !spec.Hold || !slices.Equal(spec.Ran, []string{"specify"}) {
		t.Fatalf("record with Spec Kit off = %+v", spec)
	}
	ownerStep(t, m, sum, conv, "/speckit-clarify", "speckit-clarify", "Nothing is open.")
	settle(t, m, sum.ID)
	if spec = threadSpec(m, sum.ID); spec.Pending != nil || spec.Last != "specify" || !slices.Equal(spec.Ran, []string{"specify"}) {
		t.Fatalf("a step's end with Spec Kit off = %+v", spec)
	}
	m.mu.Lock()
	mode := m.specAutoModeHeldLocked(m.sessions[sum.ID])
	m.mu.Unlock()
	if mode != "" {
		t.Fatalf("auto mode with Spec Kit off = %q", mode)
	}

	_, err = m.UpdateSettings(SettingsPatch{SpecKitEnabled: new(true)})
	noErr(t, err)
	if _, err := m.UpdateThreadSpec(sum.ID, SpecAction{Action: "resume"}); err != nil {
		t.Fatal(err)
	}
	settle(t, m, sum.ID)
	if n := len(conv.Sends()); n != 2 {
		t.Fatalf("%d sends: the dropped step went", n)
	}
	ownerStep(t, m, sum, conv, "/speckit-specify again", "speckit-specify", "Spec written.")
	if sends := waitLongSends(t, conv, 4); sends[3] != "/speckit-clarify" {
		t.Fatalf("sent = %q", sends)
	}
}
