package web

import (
	"cmp"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Step agents: with Settings → SDD "Send steps to agents" on, a guided
// step's turn names the custom agent Settings or the Thread's Project maps
// the step to. Copilot decides (no agent) sends the step as before.

// stepAgentKeys are the step keys an agent can be mapped to: tool.step,
// and Spec Kit's implement split by task kind.
var stepAgentKeys = []string{
	"speckit.constitution", "speckit.specify", "speckit.clarify", "speckit.plan", "speckit.tasks",
	"speckit.analyze", "speckit.implement", "speckit.implement.test", "speckit.implement.parallel", "speckit.converge",
	"openspec.propose", "openspec.apply", "openspec.archive",
}

// maxStepAgentBytes caps an agent ID in a step mapping.
const maxStepAgentBytes = 200

// startedSlack is how much earlier than the step's send a subagent's start
// may read and still count, for the provider's clock.
const startedSlack = 5 * time.Second

// validStepAgent reports whether id can name an agent in a step's line:
// one line of text with no backtick.
func validStepAgent(id string) bool {
	return id != "" && len(id) <= maxStepAgentBytes && utf8.ValidString(id) && !strings.ContainsRune(id, '`') &&
		!strings.ContainsFunc(id, unicode.IsControl)
}

// cleanStepAgents checks a mapping a patch sets. keepNone keeps a step
// mapped to "" (a Project's Copilot decides over a Settings agent);
// otherwise "" is dropped. Nil when nothing is left.
func cleanStepAgents(field string, in map[string]string, keepNone bool) (map[string]string, error) {
	out := map[string]string{}
	for key, id := range in {
		if !slices.Contains(stepAgentKeys, key) {
			return nil, newError(http.StatusBadRequest, "%s names unknown step %q", field, key)
		}
		id = strings.TrimSpace(id)
		if id == "" && !keepNone {
			continue
		}
		if id != "" && !validStepAgent(id) {
			return nil, newError(http.StatusBadRequest, "%s agent for %s must be one line of at most %d bytes, without backticks", field, key, maxStepAgentBytes)
		}
		out[key] = id
	}
	if len(out) == 0 {
		return nil, nil
	}
	return out, nil
}

// loadedStepAgents keeps the rows of a saved mapping this version can use.
func loadedStepAgents(in map[string]string) map[string]string {
	out := map[string]string{}
	for key, id := range in {
		if slices.Contains(stepAgentKeys, key) && (id == "" || validStepAgent(id)) {
			out[key] = id
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// projectStepAgents drops the Project rows that pick what Settings picks:
// those follow Settings again.
func projectStepAgents(project, settings map[string]string) map[string]string {
	out := map[string]string{}
	for key, id := range project {
		if id != settings[key] {
			out[key] = id
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

// stepKey is the step key of the step whose command starts text, and the
// tool's step ID; "" when text starts with no step command an agent can be
// mapped to. OpenSpec's continue makes the proposal's next artifact, so it
// counts as propose.
func stepKey(text string) (key, step string) {
	fields := strings.Fields(text)
	if len(fields) == 0 || !strings.HasPrefix(fields[0], "/") {
		return "", ""
	}
	name := strings.TrimPrefix(fields[0], "/")
	step, ok := spectools.SkillStep(name)
	if !ok {
		return "", ""
	}
	if strings.HasPrefix(name, "speckit-") {
		key = "speckit." + step
	} else if step == "continue" {
		key = "openspec.propose"
	} else {
		key = "openspec." + step
	}
	if !slices.Contains(stepAgentKeys, key) {
		return "", ""
	}
	return key, step
}

// stepAgentLines are the lines a step's turn carries for agents: one per
// agent named, none for a task kind marked None.
func stepAgentLines(agents []store.WebSpecAgent) []string {
	var lines []string
	for _, a := range agents {
		switch {
		case a.None:
		case a.Kind == "test":
			lines = append(lines, fmt.Sprintf("Give test tasks to the `%s` agent.", a.Name))
		case a.Kind == "parallel":
			lines = append(lines, fmt.Sprintf("Give parallel [P] tasks to the `%s` agent.", a.Name))
		default:
			lines = append(lines, fmt.Sprintf("Use the `%s` agent for this step.", a.Name))
		}
	}
	return lines
}

// SpecStepTurn returns text, the turn of a guided step whose command starts
// it, with the lines that name the step's agents after it: "Use the
// `reviewer` agent for this step." Implement adds "Give test tasks to the
// `tester` agent." and "Give parallel [P] tasks to the `implementer`
// agent.", each left out when the feature's tasks.md has no such task. The
// agents are Settings → SDD's step agents, with the Thread's Project's own
// rows over them; an agent Copilot no longer offers is Copilot decides.
// With the switch off, no agent named or text no step command, text comes
// back unchanged. A step command replaces the Thread's record of the agents
// the last step named (SpecState.StepAgents), for its step row. Every step
// UAM sends goes through it: the Run button's (Submit) and auto-run's.
func (m *Manager) SpecStepTurn(threadID, text string) string {
	key, step := stepKey(text)
	if key == "" {
		return text
	}
	rec := m.specStepAgents(threadID, key, step)
	var lines []string
	if rec != nil {
		lines = stepAgentLines(rec.Agents)
	}
	if len(lines) == 0 {
		rec = nil
	}
	m.recordSpecAgents(threadID, key, rec)
	if rec == nil {
		return text
	}
	return strings.TrimRight(text, " \t\r\n") + "\n\n" + strings.Join(lines, "\n")
}

// specStepAgents are the agents step (key) of Thread threadID names; nil
// with the switch off or no agent Copilot lists.
func (m *Manager) specStepAgents(threadID, key, step string) *store.WebSpecAgents {
	m.mu.Lock()
	s := m.sessions[threadID]
	if s == nil || !m.settings.SpecTools || !m.settings.SDDStepAgents {
		m.mu.Unlock()
		return nil
	}
	var project map[string]string
	if p := m.projects[s.projectID]; p != nil {
		project = p.StepAgents
	}
	pick := func(k string) string {
		if id, ok := project[k]; ok {
			return id
		}
		return m.settings.SDDStepAgentMap[k]
	}
	kinds := []string{"step"}
	if key == "speckit.implement" {
		kinds = append(kinds, "test", "parallel")
	}
	ids := map[string]string{}
	for _, kind := range kinds {
		k := key
		if kind != "step" {
			k += "." + kind
		}
		if id := pick(k); id != "" {
			ids[kind] = id
		}
	}
	provider, dir, spec := s.provider, s.workdir, cloneSpec(s.spec)
	if d, _, _ := m.specFolderLocked(s); d != "" {
		dir = d
	}
	m.mu.Unlock()
	if len(ids) == 0 {
		return nil
	}
	offered, err := m.stepAgentChoices(provider, dir, true)
	if err != nil {
		log.Warn("web step agents not listed", "session", threadID, "error", err)
		return nil
	}
	test, parallel := true, true
	if ids["test"] != "" || ids["parallel"] != "" {
		test, parallel = specKitTaskKinds(dir, spec)
	}
	rec := &store.WebSpecAgents{Step: step, At: m.now()}
	for _, kind := range kinds {
		i := slices.IndexFunc(offered, func(d agentapi.ConfigurationDefinition) bool { return ids[kind] != "" && d.ID == ids[kind] })
		if i < 0 {
			continue
		}
		none := kind == "test" && !test || kind == "parallel" && !parallel
		rec.Agents = append(rec.Agents, store.WebSpecAgent{Kind: kind, Name: cmp.Or(offered[i].Name, offered[i].ID), None: none})
	}
	return rec
}

// recordSpecAgents saves rec as the agents Thread threadID's last step
// (key) named; nil clears the record.
func (m *Manager) recordSpecAgents(threadID, key string, rec *store.WebSpecAgents) {
	m.mu.Lock()
	defer m.mu.Unlock()
	s := m.sessions[threadID]
	if s == nil || rec == nil && (s.spec == nil || s.spec.Agents == nil) {
		return
	}
	if s.spec == nil {
		tool := spectools.OpenSpec
		if strings.HasPrefix(key, "speckit.") {
			tool = spectools.SpecKit
		}
		s.spec = &store.WebSpec{Mode: specAccepted, Tool: tool}
	}
	s.spec.Agents = rec
	m.persistLocked(s)
}

// specKitTaskKinds reports whether the Spec Kit feature the Thread works
// on has test tasks and parallel [P] tasks; both when it cannot tell.
func specKitTaskKinds(dir string, spec *store.WebSpec) (test, parallel bool) {
	var th spectools.Thread
	if spec != nil {
		th = spectools.Thread{Change: spec.Change, Ran: spec.Ran, Skipped: spec.Skipped}
	}
	f := spectools.Progress(dir, spectools.Detect(dir, specLookPath), spectools.SpecKit, th, "")
	if f == nil || f.Dir == "" {
		return true, true
	}
	return spectools.TaskKinds(dir, f.Dir)
}

// SpecStepAgents is the agents the last step UAM sent named, for its step
// row: when Copilot started each (StartedAt, nil before), and whether the
// turn that ran the step ended.
type SpecStepAgents struct {
	Step   string          `json:"step"`
	Agents []SpecStepAgent `json:"agents"`
	Ended  bool            `json:"ended"`
}

// SpecStepAgent is one agent a step's turn named.
type SpecStepAgent struct {
	store.WebSpecAgent
	StartedAt *time.Time `json:"started_at,omitempty"`
}

// stepAgentsStateLocked reads s's step agents record against its
// subagents and turns. The caller holds mu.
func stepAgentsStateLocked(s *webSession) *SpecStepAgents {
	if s.spec == nil || s.spec.Agents == nil {
		return nil
	}
	rec := s.spec.Agents
	out := &SpecStepAgents{Step: rec.Step, Agents: make([]SpecStepAgent, 0, len(rec.Agents))}
	from := rec.At.Add(-startedSlack)
	for _, a := range rec.Agents {
		row := SpecStepAgent{WebSpecAgent: a}
		for _, sa := range s.subagents {
			if (sa.Type == a.Name || sa.Name == a.Name) && !sa.StartedAt.IsZero() && !sa.StartedAt.Before(from) &&
				(row.StartedAt == nil || sa.StartedAt.Before(*row.StartedAt)) {
				at := sa.StartedAt
				row.StartedAt = &at
			}
		}
		out.Agents = append(out.Agents, row)
	}
	if !turnRunning(s.state()) {
		out.Ended = slices.ContainsFunc(s.turnTimings, func(t TurnTiming) bool {
			return !t.StartedAt.Before(rec.At) && !t.EndedAt.IsZero()
		})
	}
	return out
}

// stepAgentChoices lists the agents a step can be sent to for workdir:
// those the model may start, without the provider's built-in agents and
// Spec Kit's own speckit.* agents. An empty workdir lists the agents
// Copilot finds outside a Project (user, plugin, remote); withProject
// also keeps the Project's own (.github/agents, inherited).
func (m *Manager) stepAgentChoices(provider, workdir string, withProject bool) ([]agentapi.ConfigurationDefinition, error) {
	var paths []string
	if workdir != "" {
		paths = []string{workdir}
	}
	all, err := m.discoverAgents(provider, paths)
	if err != nil {
		return nil, err
	}
	out := []agentapi.ConfigurationDefinition{}
	for _, d := range all {
		own := d.Source == "project" || d.Source == "inherited"
		if d.Source == "builtin" || own && !withProject || d.DisableModelInvocation != nil && *d.DisableModelInvocation ||
			strings.HasPrefix(d.ID, "speckit.") || strings.HasPrefix(d.Name, "speckit.") {
			continue
		}
		out = append(out, d)
	}
	return out, nil
}

// StepAgentChoices lists the agents Settings → SDD (projectID "") or a
// Project's settings can map a step to, for provider.
func (m *Manager) StepAgentChoices(projectID, provider string) ([]agentapi.ConfigurationDefinition, error) {
	if projectID == "" {
		return m.stepAgentChoices(provider, "", false)
	}
	m.mu.Lock()
	p := m.projects[projectID]
	var dir string
	if p != nil {
		dir = p.Dir
	}
	m.mu.Unlock()
	if p == nil {
		return nil, errProjectNotFound
	}
	if !dirExists(dir) {
		return m.stepAgentChoices(provider, "", false)
	}
	return m.stepAgentChoices(provider, dir, true)
}

func (s *Server) handleStepAgents(w http.ResponseWriter, r *http.Request) {
	agents, err := s.m.StepAgentChoices(r.PathValue("id"), r.URL.Query().Get("provider"))
	if err != nil {
		writeFailure(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string][]agentapi.ConfigurationDefinition{"agents": agents})
}
