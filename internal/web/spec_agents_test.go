package web

import (
	"errors"
	"maps"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// stepAgentManager is a Manager whose provider offers custom agents, with
// a Project at a copy of the Spec Kit implement fixture.
func stepAgentManager(t *testing.T) (*Manager, *configurationProvider, string) {
	t.Helper()
	noSpecCLIs(t)
	caps := allCaps
	caps.CustomAgents = true
	yes, no := true, false
	prov := &configurationProvider{Provider: agenttest.NewProvider("fake", caps), agents: agentapi.ConfigurationCatalog{Definitions: []agentapi.ConfigurationDefinition{
		{ID: "implementer", Name: "implementer", Source: "user"},
		{ID: "tester", Name: "tester", Source: "user", UserInvocable: &no},
		{ID: "kit:researcher", Name: "researcher", Source: "plugin"},
		{ID: "reviewer", Name: "reviewer", Source: "project"},
		{ID: "parent", Name: "parent", Source: "inherited"},
		{ID: "manual", Name: "manual", Source: "user", DisableModelInvocation: &yes},
		{ID: "speckit.implement", Name: "speckit.implement", Source: "project"},
		{ID: "explore", Name: "explore", Source: "builtin"},
	}}}
	m := startManager(t, openTestStore(t), prov)
	return m, prov, addProject(t, m, specFolder(t, "speckit-implement"))
}

func ids(defs []agentapi.ConfigurationDefinition) []string {
	out := []string{}
	for _, d := range defs {
		out = append(out, d.ID)
	}
	return out
}

// Settings offer the agents the model may start from outside a Project; a
// Project's settings add the Project's own. Spec Kit's own agents and the
// built-in ones are never offered.
func TestStepAgentChoices(t *testing.T) {
	m, prov, project := stepAgentManager(t)
	got, err := m.StepAgentChoices("", "fake")
	if err != nil || !slices.Equal(ids(got), []string{"implementer", "tester", "kit:researcher"}) || prov.projects[len(prov.projects)-1] != nil {
		t.Fatalf("settings choices = %v, %v; paths %v", ids(got), err, prov.projects)
	}
	got, err = m.StepAgentChoices(project, "fake")
	if err != nil || !slices.Equal(ids(got), []string{"implementer", "tester", "kit:researcher", "reviewer", "parent"}) {
		t.Fatalf("project choices = %v, %v", ids(got), err)
	}
	if _, err := m.StepAgentChoices("missing", "fake"); statusOf(err) != http.StatusNotFound {
		t.Fatalf("unknown project = %v", err)
	}
	gone := t.TempDir()
	goneID := addProject(t, m, gone)
	noErr(t, os.RemoveAll(gone))
	if got, err := m.StepAgentChoices(goneID, "fake"); err != nil || len(got) != 3 {
		t.Fatalf("gone folder = %v, %v", ids(got), err)
	}
	prov.agentsErr = errors.New("discovery broke")
	if _, err := m.StepAgentChoices("", "fake"); statusOf(err) != http.StatusBadGateway {
		t.Fatalf("failed discovery = %v", err)
	}
	if _, err := m.StepAgentChoices("", "nope"); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("unknown provider = %v", err)
	}
	// The routes serve both lists.
	prov.agentsErr = nil
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m}
	ts.want(t, http.StatusOK, http.MethodGet, "/api/step-agents?provider=fake", "", withCookie(ts))
	w := ts.want(t, http.StatusOK, http.MethodGet, "/api/projects/"+project+"/step-agents?provider=fake", "", withCookie(ts))
	if !strings.Contains(w.Body.String(), `"reviewer"`) {
		t.Fatalf("project route = %s", w.Body.String())
	}
	ts.want(t, http.StatusBadRequest, http.MethodGet, "/api/step-agents?provider=nope", "", withCookie(ts))
}

// The switch and the mapping are Settings: checked, saved and loaded again.
// A Project's rows keep only what differs from Settings.
func TestStepAgentSettingsAndProjectRows(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	m := startManager(t, st, agenttest.NewProvider("fake", allCaps))
	project := addProject(t, m, t.TempDir())
	on := true
	for _, bad := range []map[string]string{{"speckit.nope": "a"}, {"speckit.plan": "a`b"}, {"speckit.plan": "a\nb"}, {"speckit.plan": strings.Repeat("a", maxStepAgentBytes+1)}} {
		if _, err := m.UpdateSettings(SettingsPatch{SDDStepAgentMap: &bad}); statusOf(err) != http.StatusBadRequest {
			t.Fatalf("map %v = %v", bad, err)
		}
	}
	agents := map[string]string{"speckit.plan": " planner ", "speckit.tasks": "", "openspec.apply": "implementer"}
	got, err := m.UpdateSettings(SettingsPatch{SDDStepAgents: &on, SDDStepAgentMap: &agents})
	want := map[string]string{"speckit.plan": "planner", "openspec.apply": "implementer"}
	if err != nil || !got.SDDStepAgents || !maps.Equal(got.SDDStepAgentMap, want) {
		t.Fatalf("settings = %v %v, %v", got.SDDStepAgents, got.SDDStepAgentMap, err)
	}

	rows := map[string]string{"speckit.plan": "planner", "speckit.analyze": "reviewer", "openspec.apply": ""}
	p, err := m.patchProject(project, projectPatch{StepAgents: &rows})
	if err != nil || !maps.Equal(p.StepAgents, map[string]string{"speckit.analyze": "reviewer", "openspec.apply": ""}) {
		t.Fatalf("project rows = %v, %v", p.StepAgents, err)
	}
	bad := map[string]string{"nope": "x"}
	if _, err := m.patchProject(project, projectPatch{StepAgents: &bad}); statusOf(err) != http.StatusBadRequest {
		t.Fatalf("bad project row = %v", err)
	}

	cfg, err := st.Load()
	noErr(t, err)
	if !cfg.WebSettings.SDDStepAgents || !maps.Equal(cfg.WebSettings.SDDStepAgentMap, want) || !maps.Equal(cfg.WebProjects[project].StepAgents, p.StepAgents) {
		t.Fatalf("saved = %+v %v", cfg.WebSettings.SDDStepAgentMap, cfg.WebProjects[project].StepAgents)
	}
	if loaded := loadedStepAgents(map[string]string{"speckit.plan": "a", "nope": "b", "speckit.tasks": "a`b", "openspec.apply": ""}); !maps.Equal(loaded, map[string]string{"speckit.plan": "a", "openspec.apply": ""}) {
		t.Fatalf("loaded = %v", loaded)
	}
	if loadedStepAgents(map[string]string{"nope": "b"}) != nil {
		t.Fatal("an empty load is not nil")
	}
	// All rows following Settings again leave nothing.
	same := map[string]string{"speckit.plan": "planner"}
	if p, err := m.patchProject(project, projectPatch{StepAgents: &same}); err != nil || p.StepAgents != nil {
		t.Fatalf("following again = %v, %v", p.StepAgents, err)
	}
}

func TestStepKey(t *testing.T) {
	t.Parallel()
	for text, want := range map[string][2]string{
		"/speckit-analyze":                  {"speckit.analyze", "analyze"},
		"/speckit-implement do it":          {"speckit.implement", "implement"},
		"/openspec-propose":                 {"openspec.propose", "propose"},
		"/openspec-continue-change add-csv": {"openspec.propose", "continue"},
		"/openspec-apply-change add-csv":    {"openspec.apply", "apply"},
		"/openspec-archive-change add-csv":  {"openspec.archive", "archive"},
		"/openspec-explore":                 {"", ""},
		"/speckit-git-commit":               {"", ""},
		"speckit-plan":                      {"", ""},
		"":                                  {"", ""},
	} {
		if key, step := stepKey(text); key != want[0] || step != want[1] {
			t.Errorf("stepKey(%q) = %q, %q", text, key, step)
		}
	}
}

// A mapped step's turn names its agents; a Project's row wins over
// Settings, an agent Copilot no longer offers is Copilot decides, and
// Implement names only the task kinds tasks.md has.
func TestSpecStepTurn(t *testing.T) {
	m, prov, project := stepAgentManager(t)
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "spec"})
	noErr(t, err)
	conv := prov.Last()

	// Off: nothing changes.
	if got := m.SpecStepTurn(sum.ID, "/speckit-implement"); got != "/speckit-implement" {
		t.Fatalf("off = %q", got)
	}
	on := true
	agents := map[string]string{"speckit.implement": "implementer", "speckit.implement.test": "tester", "speckit.implement.parallel": "implementer", "speckit.analyze": "spec-critic", "speckit.clarify": "kit:researcher"}
	_, err = m.UpdateSettings(SettingsPatch{SDDStepAgents: &on, SDDStepAgentMap: &agents})
	noErr(t, err)

	if got := m.SpecStepTurn(sum.ID, "/speckit-implement go "); got != "/speckit-implement go\n\nUse the `implementer` agent for this step.\nGive parallel [P] tasks to the `implementer` agent." {
		t.Fatalf("implement = %q", got)
	}
	st, err := m.ThreadSpec(sum.ID)
	noErr(t, err)
	if a := st.StepAgents; a == nil || a.Step != "implement" || a.Ended || len(a.Agents) != 3 || !a.Agents[1].None || a.Agents[1].Name != "tester" || a.Agents[0].StartedAt != nil {
		t.Fatalf("record = %+v", st.StepAgents)
	}
	// A plugin agent goes by its name; a missing one is Copilot decides.
	if got := m.SpecStepTurn(sum.ID, "/speckit-clarify"); !strings.HasSuffix(got, "Use the `researcher` agent for this step.") {
		t.Fatalf("clarify = %q", got)
	}
	if got := m.SpecStepTurn(sum.ID, "/speckit-analyze"); got != "/speckit-analyze" {
		t.Fatalf("missing agent = %q", got)
	}
	rows := map[string]string{"speckit.analyze": "reviewer", "speckit.clarify": ""}
	_, err = m.patchProject(project, projectPatch{StepAgents: &rows})
	noErr(t, err)
	if got := m.SpecStepTurn(sum.ID, "/speckit-analyze"); got != "/speckit-analyze\n\nUse the `reviewer` agent for this step." {
		t.Fatalf("project row = %q", got)
	}
	if got := m.SpecStepTurn(sum.ID, "/speckit-clarify"); got != "/speckit-clarify" {
		t.Fatalf("project Copilot decides = %q", got)
	}
	for _, text := range []string{"/speckit-plan", "hello", "/openspec-apply-change x"} {
		if got := m.SpecStepTurn(sum.ID, text); got != text {
			t.Fatalf("%q = %q", text, got)
		}
	}
	if got := m.SpecStepTurn("missing", "/speckit-analyze"); got != "/speckit-analyze" {
		t.Fatalf("missing thread = %q", got)
	}
	prov.agentsErr = errors.New("discovery broke")
	if got := m.SpecStepTurn(sum.ID, "/speckit-analyze"); got != "/speckit-analyze" {
		t.Fatalf("failed discovery = %q", got)
	}
	prov.agentsErr = nil

	// The Run sends the lines with the step; the step row follows the
	// subagent Copilot starts and the turn's end.
	sub, err := m.Submit(sum.ID, PromptRequest{RequestID: mustUUID(t), Text: "/speckit-analyze", SpecStep: true})
	noErr(t, err)
	if p := conv.Prompts(); sub.Status != SubmissionAccepted || len(p) != 1 || p[0].Text != "/speckit-analyze\n\nUse the `reviewer` agent for this step." {
		t.Fatalf("sent = %+v %+v", sub, p)
	}
	var at time.Time
	setSession(m, sum.ID, func(s *webSession) {
		at = s.spec.Agents.At
		s.subagents = append(s.subagents, &agentapi.Subagent{ID: "a1", Type: "reviewer", StartedAt: at.Add(2 * time.Second)},
			&agentapi.Subagent{ID: "a0", Type: "reviewer", StartedAt: at.Add(-time.Hour)})
	})
	st, err = m.ThreadSpec(sum.ID)
	noErr(t, err)
	if a := st.StepAgents; a == nil || a.Step != "analyze" || a.Agents[0].StartedAt == nil || !a.Agents[0].StartedAt.Equal(at.Add(2*time.Second)) {
		t.Fatalf("started = %+v", st.StepAgents)
	}
	setSession(m, sum.ID, func(s *webSession) {
		s.base = StateIdle
		s.subagents = nil
		s.turnTimings = append(s.turnTimings, TurnTiming{StartedAt: at, EndedAt: at.Add(time.Minute)})
	})
	st, err = m.UpdateThreadSpec(sum.ID, SpecAction{Action: "accept"})
	noErr(t, err)
	if a := st.StepAgents; a == nil || !a.Ended || a.Agents[0].StartedAt != nil {
		t.Fatalf("ended = %+v", st.StepAgents)
	}
	if c := cloneSpec(st.Thread); c.Agents == nil || &c.Agents.Agents[0] == &st.Thread.Agents.Agents[0] {
		t.Fatalf("clone = %+v", c)
	}
	rec, _ := loadRecord(t, m.store, "fake", sum.ID)
	if rec.Web == nil || rec.Web.Spec == nil || rec.Web.Spec.Agents == nil || rec.Web.Spec.Agents.Step != "analyze" {
		t.Fatalf("saved = %+v", rec.Web)
	}
	// The next step replaces the record, also with no agent to name.
	if got := m.SpecStepTurn(sum.ID, "/speckit-plan"); got != "/speckit-plan" {
		t.Fatalf("plan = %q", got)
	}
	if st, _ := m.ThreadSpec(sum.ID); st.StepAgents != nil {
		t.Fatalf("cleared = %+v", st.StepAgents)
	}
	// A Thread with no workflow yet takes the step's tool with its record.
	other, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "other"})
	noErr(t, err)
	m.SpecStepTurn(other.ID, "/speckit-analyze")
	setSession(m, other.ID, func(s *webSession) {
		if s.spec == nil || s.spec.Tool != "speckit" || s.spec.Mode != specAccepted || s.spec.Agents == nil {
			t.Errorf("new record = %+v", s.spec)
		}
	})
}

// Lines name each agent once per kind, and none for a kind with no tasks.
func TestStepAgentLines(t *testing.T) {
	t.Parallel()
	got := stepAgentLines([]store.WebSpecAgent{{Kind: "step", Name: "a"}, {Kind: "test", Name: "b"}, {Kind: "parallel", Name: "c", None: true}})
	if !slices.Equal(got, []string{"Use the `a` agent for this step.", "Give test tasks to the `b` agent."}) {
		t.Fatalf("lines = %q", got)
	}
}
