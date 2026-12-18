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

	// Off, no hook is sent from More steps.
	specPost(t, ts, http.StatusConflict, path, `{"action":"hook","step":"specify","when":"after","skill":"speckit-git-commit"}`)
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

	// In Clarify's turn: its commit, optional before and after it, counts as the one after it. An extension skill no
	// hook of the step registers does not name the running hook.
	emitSkill := func(id, name string, done func(s *webSession) bool) {
		t.Helper()
		conv.Emit(agentapi.Event{Kind: agentapi.EventSkill, Skill: &agentapi.SkillLoad{ID: id, Name: name}})
		waitUntil(t, name, func() bool {
			ts.m.mu.Lock()
			defer ts.m.mu.Unlock()
			return done(ts.m.sessions[sum.ID])
		})
	}
	emitSkill("g1", "speckit-git-commit", func(s *webSession) bool { return len(s.spec.Hooks) == 1 })
	st, _ := specGet(t, ts, path)
	f := st.Feature
	if !slices.Equal(st.Thread.Hooks, []string{"clarify::speckit-git-commit"}) || !f.Running || f.RunningHook != "speckit-git-commit" {
		t.Fatalf("running hook: thread %+v, feature running %v hook %q", st.Thread, f.Running, f.RunningHook)
	}
	if f.Steps[1].Hooks != 1 || f.Steps[1].HooksRan != 0 || f.Steps[2].Hooks != 2 || f.Steps[2].HooksRan != 1 {
		t.Fatalf("counts = %+v", f.Steps[:3])
	}
	if len(st.Hooks) != 3 || len(f.Offered) != 1 || f.Offered[0].Step != "specify" || f.Offered[0].Prompt != "Commit specification changes?" {
		t.Fatalf("hooks %+v, offered = %+v", st.Hooks, f.Offered)
	}
	if len(st.CommandSets) != 1 || st.CommandSets[0].ID != "bug" || !st.CommandSets[0].NewThread || st.CommandSets[0].Commands[0].Skill != "speckit-bug-assess" {
		t.Fatalf("sets = %+v", st.CommandSets)
	}
	emitSkill("b1", "speckit-bug-assess", func(s *webSession) bool { return s.specHook == "speckit-bug-assess" })
	if st, _ = specGet(t, ts, path); st.Feature.RunningHook != "" {
		t.Fatalf("an unregistered skill runs as a hook: %q", st.Feature.RunningHook)
	}

	// After the turn, a hook sent from More steps counts for the step and phase UAM sent it for, on a Thread that ran
	// no step in that turn; an extension skill loaded on its own is a command, not a hook.
	setSession(ts.m, sum.ID, func(s *webSession) { s.base = StateCompleted })
	specPost(t, ts, http.StatusOK, path, `{"action":"skip","step":"clarify"}`)
	specPost(t, ts, http.StatusBadRequest, path, `{"action":"hook","step":"specify","when":"later","skill":"speckit-git-commit"}`)
	specPost(t, ts, http.StatusBadRequest, path, `{"action":"hook","step":"specify","when":"after","skill":"speckit-plan"}`)
	specPost(t, ts, http.StatusBadRequest, path, `{"action":"hook","step":"nope","when":"after","skill":"speckit-git-commit"}`)
	// Only a hook an extension registers for that step and phase is sent.
	specPost(t, ts, http.StatusBadRequest, path, `{"action":"hook","step":"specify","when":"before","skill":"speckit-git-commit"}`)
	specPost(t, ts, http.StatusBadRequest, path, `{"action":"hook","step":"plan","when":"after","skill":"speckit-git-commit"}`)
	specPost(t, ts, http.StatusBadRequest, path, `{"action":"hook","step":"specify","when":"after","skill":"speckit-git-push"}`)
	// A hook sent but never loaded in its turn is dropped when the next turn starts.
	specPost(t, ts, http.StatusOK, path, `{"action":"hook","step":"specify","when":"after","skill":"speckit-git-commit"}`)
	startTurn := func() {
		setSession(ts.m, sum.ID, func(s *webSession) {
			now := time.Now()
			s.base, s.turnStart = StateWorking, now
			s.armPendingHook(now)
		})
	}
	startTurn()
	setSession(ts.m, sum.ID, func(s *webSession) { s.base = StateCompleted })
	startTurn()
	ts.m.mu.Lock()
	dropped := ts.m.sessions[sum.ID].specPending == nil
	ts.m.mu.Unlock()
	if !dropped {
		t.Fatal("the pending hook outlived the turn after its own")
	}
	// A hook sent and its turn ended without the load: inert, and dropped on the next read.
	setSession(ts.m, sum.ID, func(s *webSession) { s.base = StateCompleted })
	specPost(t, ts, http.StatusOK, path, `{"action":"hook","step":"specify","when":"after","skill":"speckit-git-commit"}`)
	startTurn()
	setSession(ts.m, sum.ID, func(s *webSession) { s.base = StateCompleted })
	ts.m.mu.Lock()
	ended := ts.m.sessions[sum.ID].pendingHookLocked() == nil
	ts.m.mu.Unlock()
	if !ended {
		t.Fatal("the pending hook outlived its turn")
	}
	// A core step's load ends a pending hook, and a step's turn wins over it.
	specPost(t, ts, http.StatusOK, path, `{"action":"hook","step":"specify","when":"after","skill":"speckit-git-commit"}`)
	setSession(ts.m, sum.ID, func(s *webSession) {
		ts.m.noteSpecSkillLocked(s, agentapi.SkillLoad{Name: "speckit-plan"})
	})
	ts.m.mu.Lock()
	cleared := ts.m.sessions[sum.ID].specPending == nil
	ts.m.mu.Unlock()
	if !cleared {
		t.Fatal("a step's load kept the pending hook")
	}
	specPost(t, ts, http.StatusOK, path, `{"action":"hook","step":"specify","when":"after","skill":"speckit-git-commit"}`)
	startTurn()
	emitSkill("g2", "speckit-git-commit", func(s *webSession) bool { return len(s.spec.Hooks) == 3 })
	emitSkill("g3", "speckit-github-taskstoissues", func(s *webSession) bool { return len(s.spec.Commands) == 1 })
	st, _ = specGet(t, ts, path)
	if !slices.Equal(st.Thread.Hooks, []string{"clarify::speckit-git-commit", "clarify::speckit-bug-assess", "specify:after:speckit-git-commit"}) ||
		!slices.Equal(st.Thread.Commands, []string{"speckit-github-taskstoissues"}) || st.Feature.Running || len(st.Feature.Offered) != 0 || st.Feature.Steps[1].HooksRan != 1 {
		t.Fatalf("sent from More steps: thread %+v, offered %+v", st.Thread, st.Feature.Offered)
	}

	noErr(t, ts.m.flush())
	rec, _ := loadRecord(t, ts.m.store, "fake", sum.ID)
	if rec.Web == nil || rec.Web.Spec == nil || len(rec.Web.Spec.Hooks) != 3 || len(rec.Web.Spec.Commands) != 1 {
		t.Fatalf("stored = %+v", rec.Web)
	}
	if got := loadSpec(rec.Web.Spec); !slices.Equal(got.Hooks, rec.Web.Spec.Hooks) || !slices.Equal(cloneSpec(got).Commands, rec.Web.Spec.Commands) {
		t.Fatalf("loaded = %+v", got)
	}
}
