package web

import (
	"cmp"
	"fmt"
	"net/http"
	"regexp"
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

// stepAgentName is a name a step's line may put between backticks: an
// agent whose name is anything else is never offered.
var stepAgentName = regexp.MustCompile(`^[A-Za-z0-9._-]{1,100}$`)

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

// specStep is a guided step's turn as Submit or auto-run sends it: Key
// names the step (stepKey) and Agents the agents its lines named, nil for
// none. The send records it on the Thread once the turn goes
// (recordSpecAgentsLocked).
type specStep struct {
	key    string
	agents *store.WebSpecAgents
}

// SpecStepTurn returns text, the turn of a guided step whose command starts
// it, with the lines that name the step's agents after it: "Use the
// `reviewer` agent for this step." Implement adds "Give test tasks to the
// `tester` agent." and "Give parallel [P] tasks to the `implementer`
// agent.", each left out when the feature's tasks.md has no such task. The
// agents are Settings → SDD's step agents (Copilot's user, plugin and
// remote agents), with the Thread's Project's own rows over them (which
// may also name the Project's agents); an agent Copilot no longer offers
// is Copilot decides. With the switch off, no agent named or text no step
// command, text comes back unchanged. The agents come back for the send to
// record; nil for none. It records nothing itself: a send marked specStep
// (turnInput) calls it under the Thread's op lock and records the agents
// when the turn goes.
func (m *Manager) SpecStepTurn(threadID, text string) (string, *store.WebSpecAgents) {
	key, step := stepKey(text)
	if key == "" {
		return text, nil
	}
	rec := m.specStepAgents(threadID, key, step)
	var lines []string
	if rec != nil {
		lines = stepAgentLines(rec.Agents)
	}
	if len(lines) == 0 {
		return text, nil
	}
	return strings.TrimRight(text, " \t\r\n") + "\n\n" + strings.Join(lines, "\n"), rec
}

// ownAgent reports whether d is a Project's own agent (.github/agents, or
// a parent folder's), which only a Project's own rows may name.
func ownAgent(d agentapi.ConfigurationDefinition) bool {
	return d.Source == "project" || d.Source == "inherited"
}

// specStepAgents are the agents step (key) of Thread threadID names; nil
// with the switch off or no agent Copilot lists.
func (m *Manager) specStepAgents(threadID, key, step string) *store.WebSpecAgents {
	m.mu.Lock()
	s := m.sessions[threadID]
	tool, _, _ := strings.Cut(key, ".")
	if s == nil || !m.settings.specEnabled(tool) || !m.settings.SDDStepAgents {
		m.mu.Unlock()
		return nil
	}
	var project map[string]string
	if p := m.projects[s.projectID]; p != nil {
		project = p.StepAgents
	}
	kinds := []string{"step"}
	if key == "speckit.implement" {
		kinds = append(kinds, "test", "parallel")
	}
	// The agent of each kind, and whether the Project's own row named it.
	type pick struct {
		id      string
		project bool
	}
	picks := map[string]pick{}
	for _, kind := range kinds {
		k := key
		if kind != "step" {
			k += "." + kind
		}
		p := pick{id: m.settings.SDDStepAgentMap[k]}
		if id, ok := project[k]; ok {
			p = pick{id: id, project: true}
		}
		if p.id != "" {
			picks[kind] = p
		}
	}
	provider, dir, spec := s.provider, s.workdir, cloneSpec(s.spec)
	d, _, _, specs := m.specFolderLocked(s)
	if d != "" {
		dir = d
	}
	// Spec Kit's tasks are where Spec Kit is.
	tasksDir := dir
	if specs != nil {
		tasksDir = specs.Dir
	}
	m.mu.Unlock()
	if len(picks) == 0 {
		return nil
	}
	offered, err := m.stepAgentChoices(provider, dir, true)
	if err != nil {
		log.Warn("web step agents not listed", "session", threadID, "error", err)
		return nil
	}
	test, parallel := true, true
	if picks["test"].id != "" || picks["parallel"].id != "" {
		test, parallel = specKitTaskKinds(tasksDir, spec)
	}
	rec := &store.WebSpecAgents{Step: step}
	for _, kind := range kinds {
		p := picks[kind]
		// A Settings row names only an agent Copilot finds outside the
		// Project: a repository's agent of the same name is not it.
		i := slices.IndexFunc(offered, func(d agentapi.ConfigurationDefinition) bool {
			return p.id != "" && d.ID == p.id && (p.project || !ownAgent(d))
		})
		if i < 0 {
			continue
		}
		none := kind == "test" && !test || kind == "parallel" && !parallel
		rec.Agents = append(rec.Agents, store.WebSpecAgent{Kind: kind, Name: agentName(offered[i]), None: none})
	}
	return rec
}

// agentName is the name a step's line gives d.
func agentName(d agentapi.ConfigurationDefinition) string { return cmp.Or(d.Name, d.ID) }

// recordSpecAgentsLocked records the agents the step a send is about to
// send named, replacing the last step's; no agents clears the record. At
// is now, before the step's turn starts. The caller holds mu.
func (m *Manager) recordSpecAgentsLocked(s *webSession, step *specStep) {
	if step == nil || step.agents == nil && (s.spec == nil || s.spec.Agents == nil) {
		return
	}
	var rec *store.WebSpecAgents
	if step.agents != nil {
		c := *step.agents
		c.Agents = slices.Clone(step.agents.Agents)
		c.At = m.now()
		rec = &c
	}
	if s.spec == nil {
		tool := spectools.OpenSpec
		if strings.HasPrefix(step.key, "speckit.") {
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

// stepAgentsStateLocked reads s's step agents record against the turn
// that ran the step: the first turn that started after the step was sent.
// Only a subagent that started within that turn counts as started; Ended
// says the turn ended. Nil with the switch off. The caller holds mu.
func (m *Manager) stepAgentsStateLocked(s *webSession) *SpecStepAgents {
	if !m.settings.SDDStepAgents || s.spec == nil || s.spec.Agents == nil {
		return nil
	}
	rec := s.spec.Agents
	out := &SpecStepAgents{Step: rec.Step, Agents: make([]SpecStepAgent, 0, len(rec.Agents))}
	turn := slices.IndexFunc(s.turnTimings, func(t TurnTiming) bool { return !t.StartedAt.Before(rec.At) })
	var from, to time.Time
	if turn >= 0 {
		from, to = s.turnTimings[turn].StartedAt, s.turnTimings[turn].EndedAt
		out.Ended = !to.IsZero()
	}
	within := func(at time.Time) bool {
		return turn >= 0 && !at.IsZero() && !at.Before(from) && (to.IsZero() || !at.After(to))
	}
	for _, a := range rec.Agents {
		row := SpecStepAgent{WebSpecAgent: a}
		for _, sa := range s.subagents {
			if (sa.Type == a.Name || sa.Name == a.Name) && within(sa.StartedAt) &&
				(row.StartedAt == nil || sa.StartedAt.Before(*row.StartedAt)) {
				at := sa.StartedAt
				row.StartedAt = &at
			}
		}
		out.Agents = append(out.Agents, row)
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
		own := ownAgent(d)
		if d.Source == "builtin" || own && !withProject || d.DisableModelInvocation != nil && *d.DisableModelInvocation ||
			strings.HasPrefix(d.ID, "speckit.") || strings.HasPrefix(d.Name, "speckit.") ||
			!validStepAgent(d.ID) || !stepAgentName.MatchString(agentName(d)) {
			continue
		}
		out = append(out, d)
	}
	return out, nil
}

// StepAgentChoices lists the agents Settings → SDD (projectID "") or a
// Project's settings can map a step to, for provider. It asks Copilot only
// while Spec Kit and OpenSpec and Send steps to agents are both on.
func (m *Manager) StepAgentChoices(projectID, provider string) ([]agentapi.ConfigurationDefinition, error) {
	m.mu.Lock()
	on := m.settings.SpecTools && m.settings.SDDStepAgents
	m.mu.Unlock()
	if !on {
		return nil, newError(http.StatusConflict, "Send steps to agents is off")
	}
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
