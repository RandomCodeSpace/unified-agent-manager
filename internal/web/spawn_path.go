package web

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

const addProjectToolName = "uam_add_project"

var addProjectTool = agentapi.HostTool{
	Name:        addProjectToolName,
	Description: "Add a UAM project without starting a thread. Use this when the owner wants a project created or registered. UAM creates the folder if missing and reuses an existing project at the same path. In Allow all the folder can be outside home. Otherwise UAM asks for approval and the folder must be under home. Do not ask separately.",
	Parameters: toolSchema([]string{"path"}, map[string]any{
		"path": stringProp("Folder to register, absolute, ~/... or relative to this thread's folder."),
		"name": stringProp("Optional project name. Defaults to the folder name."),
	}),
	MainAgentOnly: true,
}

func (m *Manager) addProjectCall(ctx context.Context, taskID string, call agentapi.HostToolCall) agentapi.HostToolResult {
	id, err := m.addAgentProject(ctx, taskID, call)
	if err != nil {
		return agentapi.HostToolResult{Text: err.Error(), Failed: true}
	}
	return agentapi.HostToolResult{Text: fmt.Sprintf("Project %s is registered. No thread started.", id)}
}

func (m *Manager) addAgentProject(ctx context.Context, taskID string, call agentapi.HostToolCall) (string, error) {
	if call.TaskID != taskID {
		return "", errors.New("the call does not belong to this thread")
	}
	var in struct {
		Path string `json:"path"`
		Name string `json:"name"`
	}
	if err := decodeToolArgs(call.Arguments, &in); err != nil {
		return "", err
	}
	ctx, end, err := m.startCall(ctx, taskID)
	if err != nil {
		return "", err
	}
	defer end()
	dest, err := m.agentProjectPath(ctx, call, in.Path, in.Name, false)
	return dest.id, err
}

// An Allow all launch registers a new Project only after validation and
// any required launch confirmation. Safe and Assisted ask separately.
type agentDestination struct {
	id, folder string
	asked      bool
	pending    *Project
	leftYolo   int
}

// A launch uses the deepest existing Project containing the path. An
// explicit Add project registers the exact folder, even for a nested Project.
// asked means the owner approved only the addition, so a launch still asks.
func (m *Manager) agentProjectPath(ctx context.Context, call agentapi.HostToolCall, raw, name string, launch bool) (dest agentDestination, err error) {
	m.mu.Lock()
	caller, _, err := m.projectToolCallerLocked(ctx, call, launch)
	if err != nil {
		m.mu.Unlock()
		return dest, err
	}
	workdir := caller.workdir
	across := caller.allowAllOwnerAgent(call.AgentID)
	dest.leftYolo = caller.leftYolo
	repos := m.specsReposLocked()
	m.mu.Unlock()
	home, err := os.UserHomeDir()
	if err != nil {
		return dest, errors.New("the service home folder is unavailable")
	}
	home = resolvedPath(home)
	path, err := spawnFolder(raw, home, workdir)
	if err != nil {
		return dest, err
	}
	if launch {
		if id, dir := m.projectOf(path); id != "" {
			if path != dir {
				dest.folder = path
			}
			dest.id = id
			return dest, nil
		}
	}
	if err := checkPathText("path", path); err != nil {
		return dest, err
	}
	if name, err = cleanName(name, filepath.Base(path)); err != nil {
		return dest, err
	}
	if !across && (!withinDir(home, path) || path == home) {
		return dest, fmt.Errorf("uam adds new projects only inside the home folder %s unless this thread is in Allow all", home)
	}
	if root, err := m.scratchRoot(); err != nil || withinDir(resolvedPath(root), path) {
		return dest, errors.New("this folder belongs to No Project")
	}
	if inSpecsRepo(path, repos) {
		return dest, errors.New("this folder belongs to a shared specs repository")
	}
	info, err := os.Stat(path)
	missing := errors.Is(err, fs.ErrNotExist)
	switch {
	case err != nil && !missing:
		return dest, fmt.Errorf("cannot read %s: %w", path, err)
	case err == nil && !info.IsDir():
		return dest, fmt.Errorf("%s is a file, not a folder", path)
	}
	if launch && across {
		dest.pending = &Project{Name: name, Dir: path}
		return dest, nil
	}
	if !across {
		dest.asked = true
		question := fmt.Sprintf("Add %s as project %q?", path, name)
		if launch {
			question = fmt.Sprintf("Add %s as a new project? This adds the project only; uam asks next whether to start the new thread there.", path)
		}
		if missing {
			question += " The folder does not exist yet; uam makes it."
		}
		ok, err := m.askOwner(ctx, call.TaskID, call.CallID, "Add a project", question, "Add project")
		if err != nil {
			return dest, err
		}
		if !ok {
			return dest, fmt.Errorf("the owner declined adding %s as a project. Do not retry or ask again", path)
		}
	}
	m.mu.Lock()
	caller, _, err = m.projectToolCallerLocked(ctx, call, launch)
	if err == nil && across && (!caller.allowAllOwnerAgent(call.AgentID) || caller.leftYolo != dest.leftYolo) {
		err = errors.New("the thread left Allow all before the project was added")
	}
	m.mu.Unlock()
	if err != nil {
		return dest, err
	}
	dest.id, err = m.registerAgentProject(path, name)
	return dest, err
}

func (m *Manager) registerAgentProject(path, name string) (string, error) {
	// A link could have changed while the card was open.
	if current, ok := resolveEditPath(path); !ok || current != path {
		return "", errors.New("the approved project path changed")
	}
	if err := os.MkdirAll(path, 0o750); err != nil {
		return "", fmt.Errorf("make %s: %w", path, err)
	}
	p, err := m.AddProject(path, name)
	var exists *Error
	if errors.As(err, &exists) && exists.ProjectID != "" {
		return exists.ProjectID, nil
	}
	return p.ID, err
}

// spawnFolder is raw as an absolute, clean path with its links resolved:
// "~" and "~/..." are in home, a relative path is in workdir.
func spawnFolder(raw, home, workdir string) (string, error) {
	path := strings.TrimSpace(raw)
	switch {
	case path == "":
		return "", errors.New("path is empty")
	case strings.ContainsFunc(path, func(r rune) bool { return r < 0x20 || r == 0x7f }):
		return "", errors.New("path has a control character")
	case path == "~":
		path = home
	case strings.HasPrefix(path, "~/"):
		path = home + path[1:]
	case !filepath.IsAbs(path):
		if workdir == "" {
			return "", errors.New("path must be absolute")
		}
		path = rawJoin(workdir, path)
	}
	resolved, ok := resolveEditPath(path)
	if !ok {
		return "", fmt.Errorf("cannot resolve folder %s", path)
	}
	return resolved, nil
}

// projectOf is the Project whose folder holds path, the deepest one
// when folders nest; "" when none does.
func (m *Manager) projectOf(path string) (id, dir string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, p := range m.projects {
		if withinOwnDir(p.Dir, path) && len(p.Dir) > len(dir) {
			id, dir = p.ID, p.Dir
		}
	}
	return id, dir
}
