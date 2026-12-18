package web

import (
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// With the extension steps setting on, a Spec Kit Thread's state counts
// each step's hooks, offers the optional ones at the current boundary,
// names the hook its running turn runs and lists the extensions' command
// sets; the hook skills it loads are recorded for their step. Off, the
// state and the record are as before.
func TestThreadSpecExtensionSteps(t *testing.T) {
	noSpecCLIs(t)
	ts := newTestServer(t, ServerConfig{})
	dir := specFolder(t, "speckit-clarify")
	writeSpecFile(t, dir, ".specify/extensions.yml", `installed: [git, bug]
hooks:
  after_specify:
    - {extension: git, command: speckit.git.commit, optional: true, prompt: "Commit specification changes?"}
  before_clarify:
    - {extension: git, command: speckit.git.commit, optional: true, prompt: "Commit outstanding changes before clarification?"}
  after_clarify:
    - {extension: git, command: speckit.git.commit, optional: true}
`)
	writeSpecFile(t, dir, ".specify/extensions/git/extension.yml", "extension: {id: git, name: Git}\nhooks: {after_specify: {command: speckit.git.commit}}\n")
	writeSpecFile(t, dir, ".specify/extensions/bug/extension.yml", "extension: {id: bug, name: Bug Triage Workflow}\nprovides:\n  commands:\n    - {name: speckit.bug.assess, description: Assess a bug}\ntags: [workflow]\n")
	sum, conv := specThread(t, ts, dir)
	path := "/api/sessions/" + sum.ID + "/spec"
	specPost(t, ts, http.StatusOK, path, `{"action":"accept"}`)

	_, raw := specGet(t, ts, path)
	if strings.Contains(raw, "command_sets") || strings.Contains(raw, "offered") || strings.Contains(raw, `"hooks"`) {
		t.Fatalf("setting off = %s", raw)
	}
	var settings map[string]any
	noErr(t, json.Unmarshal(ts.want(t, http.StatusOK, http.MethodGet, "/api/settings", "", withCookie(ts)).Body.Bytes(), &settings))
	if _, set := settings["sdd_extension_steps"]; set {
		t.Fatalf("default settings = %v", settings)
	}
	// Off, a hook's load is not recorded.
	setSession(ts.m, sum.ID, func(s *webSession) { s.base = StateWorking })
	conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: "c0", Name: "speckit-clarify"}})
	conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: "g0", Name: "speckit-git-commit"}})
	waitUntil(t, "the hook load", func() bool {
		ts.m.mu.Lock()
		defer ts.m.mu.Unlock()
		return slices.ContainsFunc(ts.m.sessions[sum.ID].skills, func(k LoadedSkill) bool { return k.Name == "speckit-git-commit" })
	})
	if st, _ := specGet(t, ts, path); len(st.Thread.Hooks) != 0 || st.Feature.RunningHook != "" {
		t.Fatalf("recorded with the setting off: %+v", st.Thread)
	}

	ts.want(t, http.StatusBadRequest, http.MethodPatch, "/api/settings", `{"sdd_extension_steps":null}`, withCookie(ts))
	ts.want(t, http.StatusBadRequest, http.MethodPatch, "/api/settings", `{"sdd_extension_steps":"yes"}`, withCookie(ts))
	w := ts.want(t, http.StatusOK, http.MethodPatch, "/api/settings", `{"sdd_extension_steps":true}`, withCookie(ts))
	if !strings.Contains(w.Body.String(), `"sdd_extension_steps":true`) {
		t.Fatalf("PATCH = %s", w.Body)
	}
	cfg, err := ts.m.store.Load()
	noErr(t, err)
	if !cfg.WebSettings.SDDExtensionSteps {
		t.Fatal("the setting was not stored")
	}

	conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: "g1", Name: "speckit-git-commit"}})
	waitUntil(t, "the recorded hook", func() bool {
		ts.m.mu.Lock()
		defer ts.m.mu.Unlock()
		return ts.m.sessions[sum.ID].specHook == "speckit-git-commit"
	})
	st, _ := specGet(t, ts, path)
	f := st.Feature
	if !slices.Equal(st.Thread.Hooks, []string{"clarify:speckit-git-commit"}) || !f.Running || f.RunningHook != "speckit-git-commit" {
		t.Fatalf("running hook: thread %+v, feature running %v hook %q", st.Thread, f.Running, f.RunningHook)
	}
	if f.Steps[1].Hooks != 1 || f.Steps[1].HooksRan != 0 || f.Steps[2].Hooks != 1 || f.Steps[2].HooksRan != 1 {
		t.Fatalf("counts = %+v", f.Steps[:3])
	}
	// The boundary is after Specify, before Clarify: the commit ran for Clarify, so nothing is offered.
	if len(f.Offered) != 0 {
		t.Fatalf("offered = %+v", f.Offered)
	}
	if len(st.CommandSets) != 1 || st.CommandSets[0].ID != "bug" || !st.CommandSets[0].NewThread || st.CommandSets[0].Commands[0].Skill != "speckit-bug-assess" {
		t.Fatalf("sets = %+v", st.CommandSets)
	}

	// After the turn, a hook run on its own counts for the last step the Thread ran.
	setSession(ts.m, sum.ID, func(s *webSession) { s.base = StateCompleted })
	specPost(t, ts, http.StatusOK, path, `{"action":"skip","step":"clarify"}`)
	st, _ = specGet(t, ts, path)
	if st.Feature.RunningHook != "" || len(st.Feature.Offered) != 1 || st.Feature.Offered[0].Step != "specify" || st.Feature.Offered[0].Prompt != "Commit specification changes?" {
		t.Fatalf("after the turn = %+v", st.Feature)
	}
	setSession(ts.m, sum.ID, func(s *webSession) { s.base, s.turnStart = StateWorking, time.Now() })
	conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: "g2", Name: "speckit-agent-context-update"}})
	waitUntil(t, "the second hook", func() bool {
		ts.m.mu.Lock()
		defer ts.m.mu.Unlock()
		return len(ts.m.sessions[sum.ID].spec.Hooks) == 2
	})
	st, _ = specGet(t, ts, path)
	if !slices.Equal(st.Thread.Hooks, []string{"clarify:speckit-git-commit", "clarify:speckit-agent-context-update"}) || st.Feature.Running {
		t.Fatalf("hook on its own: %+v", st.Thread)
	}

	noErr(t, ts.m.flush())
	rec, _ := loadRecord(t, ts.m.store, "fake", sum.ID)
	if rec.Web == nil || rec.Web.Spec == nil || len(rec.Web.Spec.Hooks) != 2 {
		t.Fatalf("stored = %+v", rec.Web)
	}
	if got := loadSpec(rec.Web.Spec); !slices.Equal(got.Hooks, rec.Web.Spec.Hooks) {
		t.Fatalf("loaded = %+v", got)
	}
}
