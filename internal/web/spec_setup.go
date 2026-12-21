package web

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"sync"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
)

// specProbe is where the owner's login shell finds a CLI; tests replace it.
var specProbe = func(ctx context.Context, name string) string {
	return spectools.LoginShellPath(ctx, name, nil)
}

// specExec runs a setup command; nil runs the process. Tests replace it.
var specExec spectools.ExecFunc

// specTransport downloads org files; nil uses the service's proxy settings.
// Tests replace it.
var specTransport http.RoundTripper

// SpecSetup is a POST to a Project's spec/setup: init sets tool up in the
// Project's folder; add_copilot adds Copilot skills to a Spec Kit set up
// for another agent. OrgFiles changes or skips, by kind, an org file an
// init adds; a kind left out uses its Settings default.
type SpecSetup struct {
	Tool     string                           `json:"tool"`
	Mode     string                           `json:"mode"`
	OrgFiles map[string]spectools.OrgOverride `json:"org_files,omitempty"`
}

// SpecSetupResult is how a setup command ended and the Project's spec
// state after it.
type SpecSetupResult struct {
	spectools.SetupResult
	State SpecState `json:"state"`
}

func (s *Server) handleSpecCheck(w http.ResponseWriter, r *http.Request) {
	respond(w, http.StatusOK)(s.m.CheckThreadSpec(r.Context(), r.PathValue("id")))
}

func (s *Server) handleProjectSpecSetup(w http.ResponseWriter, r *http.Request) {
	var body SpecSetup
	if !decodeBody(w, r, &body) {
		return
	}
	respond(w, http.StatusOK)(s.m.SetupProjectSpec(r.PathValue("id"), body))
}

// SpecCheckResult is a Thread's spec state after a check, and why its
// skills and agents were not reloaded, if they were not.
type SpecCheckResult struct {
	SpecState
	ReloadError string `json:"reload_error,omitempty"`
}

// MarshalJSON is SpecState's JSON with reload_error added when set.
func (r SpecCheckResult) MarshalJSON() ([]byte, error) {
	state, err := json.Marshal(r.SpecState)
	if err != nil || r.ReloadError == "" {
		return state, err
	}
	reloadErr, err := json.Marshal(r.ReloadError)
	if err != nil {
		return nil, err
	}
	out := append(state[:len(state)-1], `,"reload_error":`...)
	return append(append(out, reloadErr...), '}'), nil
}

// CheckThreadSpec reads Thread id's spec state again, for an owner who
// fixed a problem outside UAM. An open, quiet conversation reloads its
// skills and agents first; a reload that fails or cannot run now is
// reported, not returned as an error. A CLI missing from UAM's PATH that
// the owner's login shell finds is reported as ProblemCLIOutsidePath with
// that path.
func (m *Manager) CheckThreadSpec(ctx context.Context, id string) (SpecCheckResult, error) {
	m.mu.Lock()
	s := m.sessions[id]
	on := s != nil && m.settings.threadSpecEnabled(s.spec)
	m.mu.Unlock()
	switch {
	case s == nil:
		return SpecCheckResult{}, newError(http.StatusNotFound, msgSessionNotFound)
	case !on:
		return SpecCheckResult{}, nil
	}
	reloadErr := m.reloadSpecCustomizations(s)
	st, err := m.ThreadSpec(id)
	if err != nil || !st.Enabled {
		return SpecCheckResult{SpecState: st}, err
	}
	for i := range st.Tools {
		t := &st.Tools[i]
		if t.Problem != spectools.ProblemCLIMissing {
			continue
		}
		if path := specProbe(ctx, spectools.CLIName(t.Tool)); path != "" {
			t.Problem, t.CLI.Path = spectools.ProblemCLIOutsidePath, path
		}
	}
	return SpecCheckResult{SpecState: st, ReloadError: reloadErr}, nil
}

// reloadSpecCustomizations reloads the skills and agents of s's open,
// quiet conversation and returns why it did not, or "". A closed
// conversation loads them at its next open. Unlike ReconnectTaskMCP it
// keeps the conversation and its MCP switches, except that a conversation
// whose custom agent the reload lost is closed: its next open selects the
// agent again or fails.
func (m *Manager) reloadSpecCustomizations(s *webSession) string {
	s.op.Lock()
	defer s.op.Unlock()
	m.mu.Lock()
	conv, gen := s.conv, s.gen
	err := s.settleableLocked()
	m.mu.Unlock()
	reload, ok := conv.(agentapi.CustomizationsReloader)
	switch {
	case !ok:
		return ""
	case err != nil:
		return "skills and agents were not reloaded: " + err.Error()
	}
	ctx, cancel := context.WithTimeout(m.ctx, mcpTimeout)
	err = reload.ReloadCustomizations(ctx)
	cancel()
	switch {
	case err == nil, errors.Is(err, agentapi.ErrUnsupported):
		return ""
	case errors.Is(err, agentapi.ErrAgentUnavailable):
		m.mu.Lock()
		var closing agentapi.Conversation
		if s.gen == gen && s.conv != nil {
			before := m.summaryLocked(s)
			closing = m.disconnectLocked(s)
			m.changedLocked(s, before)
		}
		m.mu.Unlock()
		if closing != nil {
			m.closeConversation(closing)
		}
	}
	return shortError(err)
}

// SetupProjectSpec runs the setup command for in.Tool and in.Mode in
// Project id's folder and returns how it ended. It refuses a tool already
// set up (init), a Spec Kit not set up (add_copilot), a CLI missing from
// PATH, the switch off and an unsafe folder (specSetupDir). One setup runs
// at a time per Project; a second waits, then reads the Project and its
// folder again. An init first adds the org files the Project lacks
// (spectools.AddOrgFiles); one that cannot be fetched, checked or written
// stops the setup before anything runs, reported as the result's OrgError.
// An init that fails takes the org files back, so the folder is not set up
// unless the command itself wrote there.
func (m *Manager) SetupProjectSpec(id string, in SpecSetup) (SpecSetupResult, error) {
	if _, ok := spectools.SetupCommand(in.Tool, in.Mode); !ok {
		return SpecSetupResult{}, newError(http.StatusBadRequest, "tool and mode must be speckit init, speckit add_copilot or openspec init")
	}
	if _, err := spectools.OrgSources(in.Tool, nil, in.OrgFiles); err != nil {
		return SpecSetupResult{}, newError(http.StatusBadRequest, "%s", err.Error())
	}
	if _, err := m.specSetupDir(id, in.Tool); err != nil {
		return SpecSetupResult{}, err
	}
	lock, _ := m.specSetups.LoadOrStore(id, new(sync.Mutex))
	lock.(*sync.Mutex).Lock()
	defer lock.(*sync.Mutex).Unlock()
	// The Project, the switch or the service may have changed while this
	// setup waited for another.
	dir, err := m.specSetupDir(id, in.Tool)
	if err != nil {
		return SpecSetupResult{}, err
	}

	// A Project with a specs repo sets Spec Kit up in its folder there, and
	// OpenSpec in its own folder with that folder as its store.
	var specs *spectools.Specs
	repo, err := m.projectSpecs(id)
	if err != nil {
		return SpecSetupResult{}, err
	}
	if repo != nil {
		specs = specsOf(repo)
	}
	st := spectools.DetectEnabled(dir, specs, specLookPath, func(tool string) bool { return tool == in.Tool })
	t := st.Find(in.Tool)
	switch {
	case in.Mode == spectools.ModeInit && t.Configured:
		return SpecSetupResult{}, newError(http.StatusConflict, "%s is already set up in this Project", t.Label)
	case in.Mode == spectools.ModeAddCopilot && !t.Configured:
		return SpecSetupResult{}, newError(http.StatusConflict, "%s is not set up in this Project", t.Label)
	case in.Mode == spectools.ModeAddCopilot && t.CopilotSkills:
		return SpecSetupResult{}, newError(http.StatusConflict, "%s already has Copilot skills in this Project", t.Label)
	case !t.CLI.Found:
		return SpecSetupResult{}, newError(http.StatusConflict, "%s is not on UAM's PATH", spectools.CLIName(in.Tool))
	}
	inStore := specs != nil && in.Tool == spectools.OpenSpec && in.Mode == spectools.ModeInit
	if specs != nil && (in.Tool == spectools.SpecKit || inStore) {
		if err := makeSpecsFolder(repo); err != nil {
			return SpecSetupResult{}, err
		}
	}
	toolDir := st.ToolDir(in.Tool, dir)
	if inStore {
		res, err := spectools.RunStoreSetup(m.ctx, specs.Dir, specs.StoreID, specExec)
		if err != nil || !res.OK {
			state, stateErr := m.ProjectSpec(id)
			return SpecSetupResult{SetupResult: res, State: state}, errors.Join(err, stateErr)
		}
	}
	// The service's context, not the request's: a setup the owner confirmed
	// finishes even when the page closes, and so does its download.
	var written spectools.OrgWritten
	if inStore {
		var orgErr *spectools.OrgError
		if written, orgErr = spectools.WriteStorePointer(dir, specs.StoreID); orgErr != nil {
			state, err := m.ProjectSpec(id)
			return SpecSetupResult{SetupResult: spectools.SetupResult{OrgError: orgErr}, State: state}, err
		}
	} else if in.Mode == spectools.ModeInit {
		m.mu.Lock()
		defaults := m.settings.orgSources()
		m.mu.Unlock()
		sources, _ := spectools.OrgSources(in.Tool, defaults, in.OrgFiles)
		var orgErr *spectools.OrgError
		if written, orgErr = spectools.AddOrgFiles(m.ctx, toolDir, in.Tool, sources, specTransport, func() error { return sameSpecDir(toolDir) }); orgErr != nil {
			state, err := m.ProjectSpec(id)
			return SpecSetupResult{SetupResult: spectools.SetupResult{OrgError: orgErr}, State: state}, err
		}
	}
	// OpenSpec runs in the Project's folder, whose config points at the
	// store; the pointer and org files are taken back where they were made.
	runDir, madeIn := toolDir, toolDir
	if inStore {
		runDir, madeIn = dir, dir
	}
	res, err := spectools.RunSetup(m.ctx, runDir, in.Tool, in.Mode, specExec)
	if err != nil || !res.OK {
		if moved := sameSpecDir(madeIn); moved != nil {
			log.Warn("org files left after a failed setup", "error", moved)
		} else {
			written.Remove(madeIn)
		}
	}
	if err != nil {
		return SpecSetupResult{}, err
	}
	// A tool set up makes the Project's Not in this Project moot: a later
	// removal of the tool offers its setup again.
	if res.OK && in.Mode == spectools.ModeInit {
		m.mu.Lock()
		dismissed := m.projects[id] != nil && m.projects[id].specSetupDismissed
		m.mu.Unlock()
		if dismissed {
			if _, err := m.SetSpecSetupDismissed(id, false); err != nil {
				log.Warn("could not offer spec tool setup again after a setup", "error", err)
			}
		}
	}
	state, err := m.ProjectSpec(id)
	return SpecSetupResult{SetupResult: res, State: state}, err
}

// sameSpecDir refuses dir when it is gone or now resolves elsewhere, such
// as through a link put in its place while a setup downloaded or ran.
func sameSpecDir(dir string) error {
	if resolved, err := canonicalWorkdir("project directory", dir); err != nil || resolved != dir {
		return errors.New("the Project folder is gone or now points elsewhere")
	}
	return nil
}

// specSetupDir is the folder setup runs in for Project id. It refuses a
// missing Project, No Project (its folder holds every scratch Thread's),
// the switch off, the service closing, and a folder that is gone or now
// resolves elsewhere, such as through a link put in its place.
func (m *Manager) specSetupDir(id, tool string) (string, error) {
	m.mu.Lock()
	p, settings, closed := m.projects[id], m.settings, m.closed
	var dir string
	if p != nil {
		dir = p.Dir
	}
	m.mu.Unlock()
	switch {
	case closed:
		return "", errShuttingDown
	case p == nil:
		// A Project removed while this setup waited leaves no lock behind.
		m.specSetups.Delete(id)
		return "", errProjectNotFound
	case p.Scratch:
		return "", newError(http.StatusConflict, "Spec Kit and OpenSpec cannot be set up in No Project")
	case !settings.SpecTools:
		return "", newError(http.StatusConflict, "Spec Kit and OpenSpec are off in Settings")
	case !settings.specEnabled(tool):
		return "", newError(http.StatusConflict, "%s is off in Settings", specLabel(tool))
	case dir == "":
		return "", newError(http.StatusConflict, "this Project has no folder")
	}
	if resolved, err := canonicalWorkdir("project directory", dir); err != nil || resolved != dir {
		return "", newError(http.StatusConflict, "the project directory %s no longer exists or now points elsewhere", dir)
	}
	return dir, nil
}
