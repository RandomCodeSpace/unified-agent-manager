package web

import (
	"cmp"
	"context"
	"encoding/json"
	"net/http"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// The modes of a Thread's spec workflow (store.WebSpec).
const (
	specOffered  = "offered"
	specAccepted = "accepted"
	specDeclined = "declined"
)

// maxSpecSteps caps a Thread's ran and skipped lists.
const maxSpecSteps = 64

// SpecState is what UAM read of Spec Kit and OpenSpec for a Thread or a
// Project. With the setting off it is {"enabled":false} and nothing else.
// Thread is the Thread's workflow, offered when it has none and a tool is
// configured; Feature is the progress of the Thread's tool. A Project's
// state has neither.
type SpecState struct {
	Enabled        bool               `json:"enabled"`
	Tool           string             `json:"tool"`
	Tools          []spectools.Tool   `json:"tools"`
	SetupDismissed bool               `json:"setup_dismissed"`
	Thread         *store.WebSpec     `json:"thread,omitempty"`
	Feature        *spectools.Feature `json:"feature,omitempty"`
	// Extensions are the Spec Kit extensions installed in the folder.
	Extensions []spectools.InstalledExtension `json:"extensions"`
	// StepAgents are the agents the last step UAM sent named
	// (spec_agents.go); nil when it named none.
	StepAgents *SpecStepAgents `json:"step_agents,omitempty"`
	// Hooks are the hooks the folder's extensions register, and
	// CommandSets the installed extensions' own commands, with the extension
	// steps setting on and a Thread on Spec Kit.
	Hooks       []spectools.Hook       `json:"hooks,omitempty"`
	CommandSets []spectools.CommandSet `json:"command_sets,omitempty"`
	// SpecsRepo is where the Project's new specs go when it has a specs
	// repo (specs_repo.go); nil keeps them in its folder.
	SpecsRepo *SpecsRepoState `json:"specs_repo,omitempty"`
	// LocalOnly is set in a Project's state when its folder has files of the
	// tool that origin's default branch does not (specFilesLocal).
	LocalOnly bool `json:"local_only,omitempty"`
}

// SpecsRepoState is a Project's folder in its specs repo: Label names it,
// such as team-specs/ledger-app; Dir is its path. Missing says the repo is
// gone or is no git checkout: nothing is read or offered until it is back
// or the Project picks again.
type SpecsRepoState struct {
	Label   string `json:"label"`
	Dir     string `json:"dir"`
	Repo    string `json:"repo"`
	Missing bool   `json:"missing,omitempty"`
}

// specsRepoState is specs's state, nil for none. A specs repo that cannot
// be used now (specsViewLocked) is missing.
func specsRepoState(specs *spectools.Specs) *SpecsRepoState {
	if specs == nil {
		return nil
	}
	return &SpecsRepoState{Label: specs.Label, Dir: specs.Dir, Repo: specs.Repo, Missing: specs.Dir == ""}
}

// detectSpecs is spectools.DetectIn; a specs repo that cannot be used now
// reads as an empty folder that offers no set-up.
func detectSpecs(dir string, specs *spectools.Specs) spectools.Status {
	return spectools.DetectIn(dir, specs, specLookPath)
}

type specStateAlias SpecState

func (s SpecState) MarshalJSON() ([]byte, error) {
	if !s.Enabled {
		return []byte(`{"enabled":false}`), nil
	}
	s.Tools, s.Extensions = orEmpty(s.Tools), orEmpty(s.Extensions)
	return json.Marshal(specStateAlias(s))
}

// orEmpty is list, or an empty one for nil, which JSON has as null.
func orEmpty[T any](list []T) []T {
	if list == nil {
		return []T{}
	}
	return list
}

// SpecAction is a POST to a Thread's spec: accept or decline the workflow,
// offer it again after a decline, skip one of its optional steps, record
// the GitLab issue its first step starts from (issue, or with accept), or
// take that issue off before Specify (Propose) ran with it (clear_issue). A
// Project's spec takes dismiss_setup and offer_setup.
type SpecAction struct {
	Action string              `json:"action"`
	Step   string              `json:"step,omitempty"`
	Issue  *store.WebSpecIssue `json:"issue,omitempty"`
	// When and Skill name the hook a "hook" action is about to send, with
	// Step: the next load of Skill counts as that hook.
	When  string `json:"when,omitempty"`
	Skill string `json:"skill,omitempty"`
}

// specLookPath finds the tools' CLIs; tests replace it.
var specLookPath spectools.LookPathFunc = exec.LookPath

func (s *Server) handleSpec(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.ThreadSpec(r.PathValue("id")))
}

func (s *Server) handleSpecAction(w http.ResponseWriter, r *http.Request) {
	var body SpecAction
	if !decodeBody(w, r, &body) {
		return
	}
	if body.Issue != nil {
		if err := s.m.checkThreadSpecIssue(r.Context(), r.PathValue("id"), body); err != nil {
			writeFailure(w, err)
			return
		}
	}
	respond(w, http.StatusOK)(s.m.UpdateThreadSpec(r.PathValue("id"), body))
}

func (s *Server) handleProjectSpec(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.ProjectSpec(r.PathValue("id")))
}

func (s *Server) handleProjectSpecAction(w http.ResponseWriter, r *http.Request) {
	var body SpecAction
	if !decodeBody(w, r, &body) {
		return
	}
	if body.Action != "dismiss_setup" && body.Action != "offer_setup" {
		writeError(w, http.StatusBadRequest, "action must be dismiss_setup or offer_setup")
		return
	}
	id, dismiss := r.PathValue("id"), body.Action == "dismiss_setup"
	on, err := s.m.SetSpecSetupDismissed(id, dismiss)
	switch {
	case err == nil && !on:
		writeJSON(w, http.StatusOK, SpecState{})
	case err != nil || dismiss:
		writeNoContent(w, err)
	default:
		respond(w, http.StatusOK)(s.m.ProjectSpec(id))
	}
}

// ThreadSpec reads the spec state for Thread id's folder.
func (m *Manager) ThreadSpec(id string) (SpecState, error) {
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil {
		m.mu.Unlock()
		return SpecState{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	if !m.settings.threadSpecEnabled(s.spec) {
		m.mu.Unlock()
		return SpecState{}, nil
	}
	settings := m.settings
	dir, dismissed, scratch, specs := m.specFolderLocked(s)
	thread, skill, sources, agents, ext := cloneSpec(s.spec), s.specSkillLocked(), m.settings.orgSources(), m.stepAgentsStateLocked(s), m.specExtrasLocked(s)
	m.mu.Unlock()
	detected := spectools.DetectEnabled(dir, specs, specLookPath, settings.specEnabled)
	detected.PreviewOrgFiles(dir, sources)
	out := specState(dir, detected, dismissed, scratch, thread, skill, ext)
	out.StepAgents = agents
	out.SpecsRepo = specsRepoState(specs)
	return out, nil
}

// specFolderLocked returns the folder s reads spec tools in, whether its
// Project turned the set-up offer off, whether it is No Project, which
// never offers set-up, and its Project's folder in a specs repo, nil for
// none. The caller holds mu.
func (m *Manager) specFolderLocked(s *webSession) (dir string, dismissed, scratch bool, specs *spectools.Specs) {
	dir = s.workdir
	if p := m.projects[s.projectID]; p != nil {
		dir, dismissed, scratch, specs = cmp.Or(dir, p.Dir), p.specSetupDismissed, p.Scratch, m.specsViewLocked(p)
	}
	return dir, dismissed, scratch, specs
}

// specSkillLocked is the tool skill s's running turn loaded last; "" when
// none. The caller holds mu.
func (s *webSession) specSkillLocked() string {
	if turnRunning(s.state()) && s.specSkill != "" && !s.specSkillAt.Before(s.turnStart) {
		return s.specSkill
	}
	return ""
}

// specExtras is what a Thread's spec state adds with the extension steps
// setting on: hook is the hook skill the running turn loaded after its
// step's skill, "" when none.
type specExtras struct {
	hook string
}

// specExtrasLocked is s's specExtras, nil with the setting off. The caller
// holds mu.
func (m *Manager) specExtrasLocked(s *webSession) *specExtras {
	if !m.settings.SDDExtensionSteps {
		return nil
	}
	ext := &specExtras{}
	if step := s.specSkillLocked(); step != "" && s.specHook != "" && !s.specHookAt.Before(s.specSkillAt) {
		ext.hook = s.specHook
	}
	return ext
}

// ProjectSpec reads the spec state for Project id's folder, for a new
// Thread's composer before the Thread exists.
func (m *Manager) ProjectSpec(id string) (SpecState, error) {
	m.mu.Lock()
	p := m.projects[id]
	if p == nil {
		m.mu.Unlock()
		return SpecState{}, errProjectNotFound
	}
	settings, dir, dismissed, scratch, sources, specs := m.settings, p.Dir, p.specSetupDismissed, p.Scratch, m.settings.orgSources(), m.specsViewLocked(p)
	m.mu.Unlock()
	if !settings.SpecTools {
		return SpecState{}, nil
	}
	st := spectools.DetectEnabled(dir, specs, specLookPath, settings.specEnabled)
	state := specsRepoState(specs)
	st.Offer(dismissed || scratch || state != nil && state.Missing)
	st.PreviewOrgFiles(dir, sources)
	var extensions []spectools.InstalledExtension
	if settings.specEnabled(spectools.SpecKit) {
		_, extensions = spectools.InstalledExtensions(st.ToolDir(spectools.SpecKit, dir))
	}
	return SpecState{Enabled: true, Tool: st.Tool, Tools: st.Tools, SetupDismissed: dismissed, Extensions: extensions, SpecsRepo: state,
		LocalOnly: st.Tool != "" && !scratch && state == nil && specFilesLocal(m.ctx, dir)}, nil
}

// specFilesLocal reports whether dir has files of a spec tool that origin's
// default branch does not have: a new worktree starts without them.
func specFilesLocal(ctx context.Context, dir string) bool {
	ctx, cancel := context.WithTimeout(ctx, branchTimeout)
	defer cancel()
	repo, _, err := openRepo(ctx, dir)
	def := readDefaultBranch(ctx, dir)
	if err != nil || repo == nil || def == "" {
		return false
	}
	folders := []string{"--", ".specify", "specs", "openspec", ".github", ".claude/skills", ".agents/skills"}
	for _, args := range [][]string{
		{"ls-files", "-z", "--others"},
		{"diff", "-z", "--no-ext-diff", "--name-only", "--relative", "--diff-filter=A", "refs/remotes/origin/" + def},
	} {
		out, code, _, err := runGit(ctx, repo.git, dir, maxStatusBytes, append(args, folders...)...)
		if err != nil || code != 0 {
			continue
		}
		for name := range strings.SplitSeq(string(out), "\x00") {
			// The skill folders and .github hold other files too.
			if name != "" && (!strings.HasPrefix(name, ".") || strings.HasPrefix(name, ".specify/") || strings.Contains(name, "/speckit") || strings.Contains(name, "/openspec")) {
				return true
			}
		}
	}
	return false
}

// specState reads dir, whose tools Detect found as st, for a Thread whose
// workflow is thread (nil before any) and whose running turn last loaded
// skill. No Project (scratch) offers no set-up. ext adds a Spec Kit
// Thread's extension hooks and command sets; nil leaves them out.
func specState(dir string, st spectools.Status, dismissed, scratch bool, thread *store.WebSpec, skill string, ext *specExtras) SpecState {
	st.Offer(dismissed || scratch || st.ToolDir(spectools.SpecKit, dir) == "")
	// Spec Kit's extensions are where Spec Kit is: the specs repo folder
	// when the Project has one.
	extDir := st.ToolDir(spectools.SpecKit, dir)
	out := SpecState{Enabled: true, Tool: st.Tool, Tools: st.Tools, SetupDismissed: dismissed, Thread: thread}
	if st.Find(spectools.SpecKit) != nil {
		_, out.Extensions = spectools.InstalledExtensions(extDir)
	}
	tool := st.Tool
	if thread != nil && thread.Tool != "" {
		if t := st.Find(thread.Tool); t != nil && t.Configured {
			tool = thread.Tool
		}
	}
	if thread == nil && tool != "" {
		out.Thread = &store.WebSpec{Mode: specOffered, Tool: tool}
	}
	var th spectools.Thread
	if thread != nil {
		th = spectools.Thread{Change: thread.Change, Ran: thread.Ran, Skipped: thread.Skipped, Converged: thread.Converged}
	}
	if tool != "" {
		// Progress is read where the Thread's own tool keeps it.
		out.Feature = spectools.Progress(st.ToolDir(tool, dir), st, tool, th, skill)
	}
	if ext != nil && tool == spectools.SpecKit {
		if f := out.Feature; f != nil {
			var ran []string
			if thread != nil {
				ran = thread.Hooks
			}
			out.Hooks = spectools.ExtensionHooks(extDir)
			f.AddHooks(out.Hooks, ran)
			// Only a hook registered on the running step names it.
			running := slices.IndexFunc(f.Steps, func(s spectools.Step) bool { return s.State == spectools.StateRunning })
			if f.Running && running >= 0 && slices.ContainsFunc(out.Hooks, func(h spectools.Hook) bool {
				return h.Step == f.Steps[running].ID && h.Skill == ext.hook
			}) {
				f.RunningHook = ext.hook
			}
		}
		out.CommandSets = spectools.CommandSets(extDir)
	}
	if f := out.Feature; f != nil && !f.Complete && thread != nil && thread.Critical != 0 {
		f.Blockers = append(f.Blockers, criticalBlocker(thread.Critical))
	}
	return out
}

// UpdateThreadSpec applies a to Thread id's workflow and returns the new
// state. Accept and decline name the tool the Thread uses; a decline with
// no tool set up declines the offer to set one up. Reoffer undoes a
// decline. Skip records an optional Spec Kit step the owner skipped, in an
// accepted workflow.
func (m *Manager) UpdateThreadSpec(id string, a SpecAction) (SpecState, error) {
	switch {
	case a.Action == "issue" && a.Issue == nil:
		return SpecState{}, newError(http.StatusBadRequest, "issue needs the issue")
	case a.Issue != nil && a.Action != "accept" && a.Action != "issue":
		return SpecState{}, newError(http.StatusBadRequest, "only accept and issue take an issue")
	case a.Action == "accept", a.Action == "decline", a.Action == "reoffer", a.Action == "skip", a.Action == "issue", a.Action == "clear_issue", a.Action == "hook", a.Action == "hold", a.Action == "resume":
	default:
		return SpecState{}, newError(http.StatusBadRequest, "action must be accept, decline, reoffer, skip, issue, clear_issue, hook, hold or resume")
	}
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil {
		m.mu.Unlock()
		return SpecState{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	if !m.settings.threadSpecEnabled(s.spec) {
		m.mu.Unlock()
		return SpecState{}, nil
	}
	if err := s.readOnlyLocked(); err != nil {
		m.mu.Unlock()
		return SpecState{}, err
	}
	settings := m.settings
	dir, dismissed, scratch, specs := m.specFolderLocked(s)
	m.mu.Unlock()

	// The folder is read without the lock; the Thread's record is changed
	// with it, from its value then, after the checks above pass again.
	detected := spectools.DetectEnabled(dir, specs, specLookPath, settings.specEnabled)
	var registered []spectools.Hook
	if a.Action == "hook" && settings.specEnabled(spectools.SpecKit) {
		registered = spectools.ExtensionHooks(detected.ToolDir(spectools.SpecKit, dir))
	}
	m.mu.Lock()
	if m.sessions[id] != s {
		m.mu.Unlock()
		return SpecState{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	if !m.settings.threadSpecEnabled(s.spec) {
		m.mu.Unlock()
		return SpecState{}, nil
	}
	if err := s.readOnlyLocked(); err != nil {
		m.mu.Unlock()
		return SpecState{}, err
	}
	// The folder was read for the workflows that were on then.
	if settings.specEnabled(spectools.SpecKit) != m.settings.specEnabled(spectools.SpecKit) || settings.specEnabled(spectools.OpenSpec) != m.settings.specEnabled(spectools.OpenSpec) {
		m.mu.Unlock()
		return SpecState{}, newError(http.StatusConflict, "the Spec Kit and OpenSpec settings changed; try again")
	}
	sources := m.settings.orgSources()
	next := cloneSpec(s.spec)
	if next == nil {
		next = &store.WebSpec{}
	}
	unchanged := false
	switch a.Action {
	case "accept", "decline":
		if a.Action == "decline" {
			if err := m.declinableLocked(s, next, detected, dismissed || scratch); err != nil {
				m.mu.Unlock()
				return SpecState{}, err
			}
		}
		if next.Tool == "" || !configured(detected, next.Tool) {
			next.Tool = detected.Tool
		}
		if next.Tool == "" && a.Action == "accept" {
			m.mu.Unlock()
			return SpecState{}, newError(http.StatusConflict, "neither Spec Kit nor OpenSpec is set up in this folder")
		}
		next.Mode = specAccepted
		if a.Action == "decline" {
			next.Mode, next.Pending = specDeclined, nil
		}
	case "reoffer":
		// A record with no tool set up and no history has nothing to keep.
		switch {
		case next.Mode != specDeclined:
			next = s.spec
		case !configured(detected, next.Tool) && next.Change == "" && len(next.Ran) == 0 && len(next.Skipped) == 0:
			next = nil
		default:
			next.Mode = specOffered
		}
	case "skip":
		optional, known := spectools.SpecKitSteps()[a.Step]
		switch {
		case next.Mode != specAccepted:
			m.mu.Unlock()
			return SpecState{}, newError(http.StatusConflict, "the thread does not use a spec workflow")
		case next.Tool != spectools.SpecKit || !known || !optional:
			m.mu.Unlock()
			return SpecState{}, newError(http.StatusBadRequest, "only Spec Kit's clarify and analyze steps can be skipped")
		}
		next.Skipped = appendStep(next.Skipped, a.Step)
	case "hook":
		_, known := spectools.SpecKitSteps()[a.Step]
		switch {
		case !m.settings.SDDExtensionSteps || next.Mode != specAccepted || next.Tool != spectools.SpecKit:
			m.mu.Unlock()
			return SpecState{}, newError(http.StatusConflict, "the thread shows no Spec Kit extension steps")
		case !known || (a.When != "before" && a.When != "after") || !spectools.ExtensionSkill(a.Skill):
			m.mu.Unlock()
			return SpecState{}, newError(http.StatusBadRequest, "a hook needs a Spec Kit step, before or after, and an extension's skill")
		case !slices.ContainsFunc(registered, func(h spectools.Hook) bool {
			return h.Step == a.Step && h.When == a.When && h.Skill == a.Skill
		}):
			m.mu.Unlock()
			return SpecState{}, newError(http.StatusBadRequest, "no extension registers %s %s %s", a.Skill, a.When, a.Step)
		}
		// UAM knows the step and the phase as it sends the hook: its load counts for them.
		s.specPending = &pendingHook{step: a.Step, when: a.When, skill: a.Skill, at: m.now()}
	case "issue":
		if next.Mode != specAccepted {
			m.mu.Unlock()
			return SpecState{}, newError(http.StatusConflict, "the thread does not use a spec workflow")
		}
	case "clear_issue":
		// Once Specify (Propose) ran, the issue is what the feature started from: the record stays.
		if slices.Contains(next.Ran, "specify") || slices.Contains(next.Ran, "propose") {
			m.mu.Unlock()
			return SpecState{}, newError(http.StatusConflict, "the issue went with the first step already")
		}
		next.Issue = nil
	case "hold", "resume":
		// Hold keeps the next step for the owner until Resume (spec_auto.go).
		if next.Mode != specAccepted {
			m.mu.Unlock()
			return SpecState{}, newError(http.StatusConflict, "the thread does not use a spec workflow")
		}
		// Resume lifts only the owner's Hold, or a due step's hold (after a
		// restart, or a guard): on a Thread not held it changes nothing,
		// so a second tab's Resume sends nothing again.
		pendingHeld := next.Pending != nil && next.Pending.Held != ""
		if a.Action == "resume" && !next.Hold && !pendingHeld {
			unchanged = true
		}
		if a.Action == "resume" && pendingHeld {
			p := next.Pending
			if s.state() == StateInterrupted && p.Held != specHeldSent {
				// A step due as UAM stopped during another turn does not go
				// into that turn: the owner continues it or starts the step.
				p.Held, p.Reason = specHeldGuard, "UAM stopped during a turn; continue it or start the step yourself"
			} else {
				p.Resumed = p.Held == specHeldSent
				p.Held, p.Reason = "", ""
			}
		}
		next.Hold = a.Action == "hold"
	}
	if a.Issue != nil {
		if !m.settings.SDDGitLabIssues {
			m.mu.Unlock()
			return SpecState{}, newError(http.StatusConflict, "starting from GitLab issues is off in Settings")
		}
		issue := *a.Issue
		next.Issue = &issue
	}
	if !unchanged {
		before := m.summaryLocked(s)
		s.spec = next
		if a.Action == "hold" || a.Action == "resume" {
			s.specRev++
		}
		m.persistLocked(s)
		// Resume: the step Hold kept goes at once, under the mode's rules,
		// as the change is published (specAutoEvaluateLocked).
		m.changedLocked(s, before)
	}
	thread, skill, agents, ext := cloneSpec(s.spec), s.specSkillLocked(), m.stepAgentsStateLocked(s), m.specExtrasLocked(s)
	m.mu.Unlock()
	detected.PreviewOrgFiles(dir, sources)
	out := specState(dir, detected, dismissed, scratch, thread, skill, ext)
	out.StepAgents = agents
	out.SpecsRepo = specsRepoState(specs)
	return out, nil
}

// configured reports whether tool is set up in the folder st read.
func configured(st spectools.Status, tool string) bool {
	t := st.Find(tool)
	return t != nil && t.Configured
}

// declinableLocked refuses a decline of s's workflow, saved as spec, that
// would record no real choice: its saved tool is no longer set up in the
// folder st read, or no tool is set up and none can be offered (noOffer is
// the Project's Not in this Project or No Project). It also refuses one
// while s's Project runs a setup, which may set a tool up or take it back.
// The caller holds mu.
func (m *Manager) declinableLocked(s *webSession, spec *store.WebSpec, st spectools.Status, noOffer bool) error {
	if lock, ok := m.specSetups.Load(s.projectID); ok {
		if !lock.(*sync.Mutex).TryLock() {
			return newError(http.StatusConflict, "a Spec Kit or OpenSpec setup is running in this Project")
		}
		lock.(*sync.Mutex).Unlock()
	}
	if spec.Tool != "" && !configured(st, spec.Tool) {
		return newError(http.StatusConflict, "%s is no longer set up in this folder", spec.Tool)
	}
	if st.Tool != "" {
		return nil
	}
	offer := st
	offer.Tools = slices.Clone(st.Tools)
	offer.Offer(noOffer)
	if !slices.ContainsFunc(offer.Tools, func(t spectools.Tool) bool { return t.CanSetup }) {
		return newError(http.StatusConflict, "neither Spec Kit nor OpenSpec is set up or can be set up in this folder")
	}
	return nil
}

// SetSpecSetupDismissed turns the offer to set up a spec tool off for
// Project id, or back on. False, with nothing changed, when the setting is
// off.
func (m *Manager) SetSpecSetupDismissed(id string, dismissed bool) (bool, error) {
	m.projectMu.Lock()
	defer m.projectMu.Unlock()
	m.mu.Lock()
	p, on := m.projects[id], m.settings.SpecTools
	m.mu.Unlock()
	if p == nil {
		return false, errProjectNotFound
	}
	if !on {
		return false, nil
	}
	if err := m.store.Update(func(cfg *store.Config) error {
		stored, ok := cfg.WebProjects[id]
		if !ok {
			return errProjectNotFound
		}
		stored.SpecSetupDismissed = dismissed
		cfg.WebProjects[id] = stored
		return nil
	}); err != nil {
		return false, err
	}
	m.mu.Lock()
	p.specSetupDismissed = dismissed
	m.mu.Unlock()
	return true, nil
}

// noteSpecSkillLocked records a skill load of Spec Kit or OpenSpec in s:
// the step joins the Thread's ran list, and the load marks the running
// turn's step. A Thread without a workflow takes the skill's tool as
// accepted, since it runs it. The caller holds mu.
func (m *Manager) noteSpecSkillLocked(s *webSession, load agentapi.SkillLoad) {
	if !m.settings.SpecTools {
		return
	}
	name := strings.TrimSpace(load.Name)
	step, ok := spectools.SkillStep(name)
	if !ok {
		m.noteSpecHookLocked(s, name, load.At)
		return
	}
	tool := specSkillTool(name)
	if !m.settings.specEnabled(tool) {
		return
	}
	// A core step's load ends any hook sent from More steps.
	s.specPending = nil
	s.specSkill, s.specSkillAt = name, load.At
	if s.specSkillAt.IsZero() {
		s.specSkillAt = m.now()
	}
	if s.spec == nil {
		s.spec = &store.WebSpec{Mode: specAccepted, Tool: tool}
	}
	if s.spec.Tool == tool && (s.spec.Critical != 0 || s.spec.Wait != nil) {
		// A step starts: what the last one left for the owner is answered
		// or passed over, and an Analyze counts its issues again.
		s.spec.Critical, s.spec.Wait = 0, nil
		s.specRev++
		m.persistLocked(s)
	}
	if s.spec.Tool == tool && s.turnOrigin == turnOwner {
		// An Implement (Apply) the owner starts begins its own chain of
		// runs again.
		if (step == "implement" || step == "apply") && (s.spec.Reruns != 0 || s.spec.RerunLimit != 0) {
			s.spec.Reruns, s.spec.RerunLimit = 0, 0
			m.persistLocked(s)
		}
	}
	if s.spec.Tool != tool || slices.Contains(s.spec.Ran, step) {
		return
	}
	s.spec.Ran = appendStep(s.spec.Ran, step)
	m.persistLocked(s)
}

// pendingHook is a hook UAM is sending from More steps: a load of its
// skill in the next turn counts for its step and phase. turn is when that
// turn started, zero until it does.
type pendingHook struct {
	step, when, skill string
	at, turn          time.Time
}

// armPendingHook scopes s's pending hook to the first turn that starts at
// or after it was sent; the start of any later turn drops it. The caller
// holds mu.
func (s *webSession) armPendingHook(start time.Time) {
	p := s.specPending
	switch {
	case p == nil:
	case p.turn.IsZero() && !start.Before(p.at):
		p.turn = start
	default:
		s.specPending = nil
	}
}

// pendingHookLocked is s's pending hook while its turn runs; nil, and
// dropped, once that turn ended. The caller holds mu.
func (s *webSession) pendingHookLocked() *pendingHook {
	p := s.specPending
	if p != nil && !p.turn.IsZero() && (!turnRunning(s.state()) || !p.turn.Equal(s.turnStart)) {
		s.specPending, p = nil, nil
	}
	return p
}

// noteSpecHookLocked records a Spec Kit extension's skill load in a Thread
// on Spec Kit, with the extension steps setting on: the hook UAM sent for
// its step and phase; else, in a step's turn, a hook of that step with its
// phase left for spectools to place; else a command of its own. The
// caller holds mu.
func (m *Manager) noteSpecHookLocked(s *webSession, name string, at time.Time) {
	if !m.settings.specEnabled(spectools.SpecKit) || !m.settings.SDDExtensionSteps || s.spec == nil || s.spec.Mode != specAccepted || s.spec.Tool != spectools.SpecKit || !spectools.ExtensionSkill(name) {
		return
	}
	if at.IsZero() {
		at = m.now()
	}
	s.specHook, s.specHookAt = name, at
	// A step's turn wins: a hook loaded there is the step's. Else the hook
	// UAM sent, in its own turn.
	entry := ""
	if step, ok := spectools.SkillStep(s.specSkillLocked()); ok && strings.HasPrefix(s.specSkillLocked(), "speckit-") {
		entry = spectools.HookKey(step, "", name)
	} else if p := s.pendingHookLocked(); p != nil && !p.turn.IsZero() && p.skill == name {
		entry, s.specPending = spectools.HookKey(p.step, p.when, name), nil
	}
	list := &s.spec.Hooks
	if entry == "" {
		list, entry = &s.spec.Commands, name
	}
	if !slices.Contains(*list, entry) {
		*list = appendStep(*list, entry)
		m.persistLocked(s)
	}
}

// appendStep adds step to list once, keeping at most maxSpecSteps.
func appendStep(list []string, step string) []string {
	if slices.Contains(list, step) || len(list) >= maxSpecSteps {
		return list
	}
	return append(list, step)
}

func cloneSpec(s *store.WebSpec) *store.WebSpec {
	if s == nil {
		return nil
	}
	c := *s
	c.Ran, c.Skipped, c.Hooks, c.Commands = slices.Clone(s.Ran), slices.Clone(s.Skipped), slices.Clone(s.Hooks), slices.Clone(s.Commands)
	c.AutoSent = slices.Clone(s.AutoSent)
	if s.Wait != nil {
		w := *s.Wait
		c.Wait = &w
	}
	if s.TasksDone != nil {
		n := *s.TasksDone
		c.TasksDone = &n
	}
	if s.ConvTotal != nil {
		n := *s.ConvTotal
		c.ConvTotal = &n
	}
	if s.Agents != nil {
		a := *s.Agents
		a.Agents = slices.Clone(s.Agents.Agents)
		c.Agents = &a
	}
	if s.Issue != nil {
		issue := *s.Issue
		c.Issue = &issue
	}
	if s.Pending != nil {
		p := *s.Pending
		p.TasksDone, p.ConvTotal = cloneInt(p.TasksDone), cloneInt(p.ConvTotal)
		c.Pending = &p
	}
	return &c
}

// loadSpec keeps a saved workflow that a version of UAM could have written.
func loadSpec(s *store.WebSpec) *store.WebSpec {
	if s == nil || (s.Mode != specOffered && s.Mode != specAccepted && s.Mode != specDeclined) ||
		(s.Tool != "" && s.Tool != spectools.SpecKit && s.Tool != spectools.OpenSpec) {
		return nil
	}
	c := cloneSpec(s)
	c.Ran, c.Skipped, c.Hooks = c.Ran[:min(len(c.Ran), maxSpecSteps)], c.Skipped[:min(len(c.Skipped), maxSpecSteps)], c.Hooks[:min(len(c.Hooks), maxSpecSteps)]
	if c.Issue != nil && loadIssue(*c.Issue) != *c.Issue {
		c.Issue = nil
	}
	c.Commands = c.Commands[:min(len(c.Commands), maxSpecSteps)]
	c.AutoSent, c.Critical = c.AutoSent[:min(len(c.AutoSent), maxSpecSteps)], max(c.Critical, criticalUnclear)
	c.Reruns, c.RerunLimit, c.ConvergeRounds = max(c.Reruns, 0), max(c.RerunLimit, 0), max(c.ConvergeRounds, 0)
	if p := c.Pending; p != nil && p.Held == "" {
		// A step due as UAM stopped never goes by itself after the start:
		// the owner Resumes it. One UAM was sending may have gone.
		p.Held = specHeldRestart
		if p.State == specSending {
			p.Held = specHeldSent
		}
		p.State = ""
	}
	return c
}

// checkThreadSpecIssue refuses a's issue unless it is one of the issues of
// the GitLab project at Thread id's folder's origin.
func (m *Manager) checkThreadSpecIssue(ctx context.Context, id string, a SpecAction) error {
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil {
		m.mu.Unlock()
		return newError(http.StatusNotFound, msgSessionNotFound)
	}
	dir, _, _, _ := m.specFolderLocked(s)
	m.mu.Unlock()
	return m.checkSpecIssue(ctx, dir, a.Issue)
}
