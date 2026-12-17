package web

import (
	"context"
	"net/http"
	"sync"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
)

// specProbe is where the owner's login shell finds a CLI; tests replace it.
var specProbe = func(ctx context.Context, name string) string {
	return spectools.LoginShellPath(ctx, name, nil)
}

// specExec runs a setup command; nil runs the process. Tests replace it.
var specExec spectools.ExecFunc

// SpecSetup is a POST to a Project's spec/setup: init sets tool up in the
// Project's folder; add_copilot adds Copilot skills to a Spec Kit set up
// for another agent.
type SpecSetup struct {
	Tool string `json:"tool"`
	Mode string `json:"mode"`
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

// CheckThreadSpec reads Thread id's spec state again after reloading the
// Thread's skills and agents, for an owner who fixed a problem outside
// UAM. A CLI missing from UAM's PATH that the owner's login shell finds is
// reported as ProblemCLIOutsidePath with that path.
func (m *Manager) CheckThreadSpec(ctx context.Context, id string) (SpecState, error) {
	m.mu.Lock()
	s, on := m.sessions[id], m.settings.SpecTools
	m.mu.Unlock()
	switch {
	case s == nil:
		return SpecState{}, newError(http.StatusNotFound, msgSessionNotFound)
	case !on:
		return SpecState{}, nil
	}
	if err := m.ReconnectTaskMCP(id); err != nil {
		return SpecState{}, err
	}
	st, err := m.ThreadSpec(id)
	if err != nil || !st.Enabled {
		return st, err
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
	return st, nil
}

// SetupProjectSpec runs the setup command for in.Tool and in.Mode in
// Project id's folder and returns how it ended. It refuses a tool already
// set up (init), a Spec Kit not set up (add_copilot), a CLI missing from
// PATH and the switch off. One setup runs at a time per Project; a second
// waits, then reads the folder again.
func (m *Manager) SetupProjectSpec(id string, in SpecSetup) (SpecSetupResult, error) {
	if _, ok := spectools.SetupCommand(in.Tool, in.Mode); !ok {
		return SpecSetupResult{}, newError(http.StatusBadRequest, "tool and mode must be speckit init, speckit add_copilot or openspec init")
	}
	m.mu.Lock()
	p, on := m.projects[id], m.settings.SpecTools
	var dir string
	if p != nil {
		dir = p.Dir
	}
	m.mu.Unlock()
	switch {
	case p == nil:
		return SpecSetupResult{}, errProjectNotFound
	case !on:
		return SpecSetupResult{}, newError(http.StatusConflict, "Spec Kit and OpenSpec are off in Settings")
	}
	lock, _ := m.specSetups.LoadOrStore(id, new(sync.Mutex))
	lock.(*sync.Mutex).Lock()
	defer lock.(*sync.Mutex).Unlock()

	st := spectools.Detect(dir, specLookPath)
	t := st.Find(in.Tool)
	switch {
	case in.Mode == spectools.ModeInit && t.Configured:
		return SpecSetupResult{}, newError(http.StatusConflict, "%s is already set up in this Project", t.Label)
	case in.Mode == spectools.ModeAddCopilot && !t.Configured:
		return SpecSetupResult{}, newError(http.StatusConflict, "%s is not set up in this Project", t.Label)
	case !t.CLI.Found:
		return SpecSetupResult{}, newError(http.StatusConflict, "%s is not on UAM's PATH", spectools.CLIName(in.Tool))
	}
	// The service's context, not the request's: a setup the owner confirmed
	// finishes even when the page closes.
	res, err := spectools.RunSetup(m.ctx, dir, in.Tool, in.Mode, specExec)
	if err != nil {
		return SpecSetupResult{}, err
	}
	state, err := m.ProjectSpec(id)
	return SpecSetupResult{SetupResult: res, State: state}, err
}
