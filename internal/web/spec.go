package web

import (
	"cmp"
	"encoding/json"
	"net/http"
	"os/exec"
	"slices"
	"strings"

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
}

type specStateAlias SpecState

func (s SpecState) MarshalJSON() ([]byte, error) {
	if !s.Enabled {
		return []byte(`{"enabled":false}`), nil
	}
	return json.Marshal(specStateAlias(s))
}

// SpecAction is a POST to a Thread's spec: accept or decline the workflow,
// or skip one of its optional steps.
type SpecAction struct {
	Action string `json:"action"`
	Step   string `json:"step,omitempty"`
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
	if body.Action != "dismiss_setup" {
		writeError(w, http.StatusBadRequest, "action must be dismiss_setup")
		return
	}
	if !s.m.specOn() {
		writeJSON(w, http.StatusOK, SpecState{})
		return
	}
	writeNoContent(w, s.m.DismissSpecSetup(r.PathValue("id")))
}

func (m *Manager) specOn() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.settings.SpecTools
}

// ThreadSpec reads the spec state for Thread id's folder.
func (m *Manager) ThreadSpec(id string) (SpecState, error) {
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil {
		m.mu.Unlock()
		return SpecState{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	if !m.settings.SpecTools {
		m.mu.Unlock()
		return SpecState{}, nil
	}
	dir, dismissed := s.workdir, false
	if p := m.projects[s.projectID]; p != nil {
		dir, dismissed = cmp.Or(dir, p.Dir), p.specSetupDismissed
	}
	thread := cloneSpec(s.spec)
	skill := ""
	if turnRunning(s.state()) && s.specSkill != "" && !s.specSkillAt.Before(s.turnStart) {
		skill = s.specSkill
	}
	m.mu.Unlock()
	return specState(dir, dismissed, thread, skill), nil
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
	on, dir, dismissed := m.settings.SpecTools, p.Dir, p.specSetupDismissed
	m.mu.Unlock()
	if !on {
		return SpecState{}, nil
	}
	st := spectools.Detect(dir, specLookPath)
	st.Offer(dismissed)
	return SpecState{Enabled: true, Tool: st.Tool, Tools: st.Tools, SetupDismissed: dismissed}, nil
}

// specState reads dir for a Thread whose workflow is thread (nil before
// any) and whose running turn last loaded skill.
func specState(dir string, dismissed bool, thread *store.WebSpec, skill string) SpecState {
	st := spectools.Detect(dir, specLookPath)
	st.Offer(dismissed)
	out := SpecState{Enabled: true, Tool: st.Tool, Tools: st.Tools, SetupDismissed: dismissed, Thread: thread}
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
		th = spectools.Thread{Change: thread.Change, Ran: thread.Ran, Skipped: thread.Skipped}
	}
	if tool != "" {
		out.Feature = spectools.Progress(dir, st, tool, th, skill)
	}
	return out
}

// UpdateThreadSpec applies a to Thread id's workflow and returns the new
// state. Accept and decline name the tool the Thread uses; skip records an
// optional Spec Kit step the owner skipped, in an accepted workflow.
func (m *Manager) UpdateThreadSpec(id string, a SpecAction) (SpecState, error) {
	switch a.Action {
	case "accept", "decline", "skip":
	default:
		return SpecState{}, newError(http.StatusBadRequest, "action must be accept, decline or skip")
	}
	m.mu.Lock()
	s := m.sessions[id]
	if s == nil {
		m.mu.Unlock()
		return SpecState{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	if !m.settings.SpecTools {
		m.mu.Unlock()
		return SpecState{}, nil
	}
	if err := s.readOnlyLocked(); err != nil {
		m.mu.Unlock()
		return SpecState{}, err
	}
	dir, dismissed := s.workdir, false
	if p := m.projects[s.projectID]; p != nil {
		dir, dismissed = cmp.Or(dir, p.Dir), p.specSetupDismissed
	}
	m.mu.Unlock()

	// The folder is read without the lock; the Thread's record is changed
	// with it, from its value then.
	detected := spectools.Detect(dir, specLookPath)
	m.mu.Lock()
	if m.sessions[id] != s {
		m.mu.Unlock()
		return SpecState{}, newError(http.StatusNotFound, msgSessionNotFound)
	}
	next := cloneSpec(s.spec)
	if next == nil {
		next = &store.WebSpec{}
	}
	switch a.Action {
	case "accept", "decline":
		if next.Tool == "" || detected.Find(next.Tool) == nil || !detected.Find(next.Tool).Configured {
			next.Tool = detected.Tool
		}
		if next.Tool == "" {
			m.mu.Unlock()
			return SpecState{}, newError(http.StatusConflict, "neither Spec Kit nor OpenSpec is set up in this folder")
		}
		next.Mode = specAccepted
		if a.Action == "decline" {
			next.Mode = specDeclined
		}
	case "skip":
		optional, known := spectools.SpecKitSteps()[a.Step]
		switch {
		case next.Mode != specAccepted:
			m.mu.Unlock()
			return SpecState{}, newError(http.StatusConflict, "the Thread does not use a spec workflow")
		case next.Tool != spectools.SpecKit || !known || !optional:
			m.mu.Unlock()
			return SpecState{}, newError(http.StatusBadRequest, "only Spec Kit's clarify and analyze steps can be skipped")
		}
		next.Skipped = appendStep(next.Skipped, a.Step)
	}
	s.spec = next
	m.persistLocked(s)
	thread := cloneSpec(s.spec)
	m.mu.Unlock()
	return specState(dir, dismissed, thread, ""), nil
}

// DismissSpecSetup turns the offer to set up a spec tool off for Project
// id.
func (m *Manager) DismissSpecSetup(id string) error {
	m.mu.Lock()
	p := m.projects[id]
	m.mu.Unlock()
	if p == nil {
		return errProjectNotFound
	}
	if err := m.store.Update(func(cfg *store.Config) error {
		stored, ok := cfg.WebProjects[id]
		if !ok {
			return errProjectNotFound
		}
		stored.SpecSetupDismissed = true
		cfg.WebProjects[id] = stored
		return nil
	}); err != nil {
		return err
	}
	m.mu.Lock()
	p.specSetupDismissed = true
	m.mu.Unlock()
	return nil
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
		return
	}
	tool := spectools.OpenSpec
	if strings.HasPrefix(name, "speckit-") {
		tool = spectools.SpecKit
	}
	s.specSkill, s.specSkillAt = name, load.At
	if s.specSkillAt.IsZero() {
		s.specSkillAt = m.now()
	}
	if s.spec == nil {
		s.spec = &store.WebSpec{Mode: specAccepted, Tool: tool}
	}
	if s.spec.Tool != tool || slices.Contains(s.spec.Ran, step) {
		return
	}
	s.spec.Ran = appendStep(s.spec.Ran, step)
	m.persistLocked(s)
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
	c.Ran, c.Skipped = slices.Clone(s.Ran), slices.Clone(s.Skipped)
	return &c
}

// loadSpec keeps a saved workflow that a version of UAM could have written.
func loadSpec(s *store.WebSpec) *store.WebSpec {
	if s == nil || (s.Mode != specOffered && s.Mode != specAccepted && s.Mode != specDeclined) ||
		(s.Tool != "" && s.Tool != spectools.SpecKit && s.Tool != spectools.OpenSpec) {
		return nil
	}
	c := cloneSpec(s)
	c.Ran, c.Skipped = c.Ran[:min(len(c.Ran), maxSpecSteps)], c.Skipped[:min(len(c.Skipped), maxSpecSteps)]
	return c
}
