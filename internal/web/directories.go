package web

import (
	"context"
	"net/http"
	"path/filepath"
	"slices"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

type directoryAccess struct {
	Directories        []string `json:"directories"`
	ProjectID          string   `json:"project_id,omitempty"`
	ProjectDirectories []string `json:"project_directories,omitempty"`
	Deferred           int      `json:"deferred,omitempty"`
}

func (s *Server) directoryRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/sessions/{id}/directories", s.handleDirectories(false))
	mux.HandleFunc("POST /api/sessions/{id}/directories", s.handleDirectoryChange(false))
	mux.HandleFunc("GET /api/projects/{id}/directories", s.handleDirectories(true))
	mux.HandleFunc("POST /api/projects/{id}/directories", s.handleDirectoryChange(true))
}

func (s *Server) handleDirectories(project bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		s.m.mu.Lock()
		dirs, thread, err := s.m.directoryScopeLocked(r.PathValue("id"), project)
		out := directoryAccess{Directories: dirs}
		if thread != nil {
			if p := s.m.projects[thread.projectID]; p != nil && !p.Scratch {
				out.ProjectID, out.ProjectDirectories = p.ID, p.directories
			}
		}
		s.m.mu.Unlock()
		if err != nil {
			writeFailure(w, err)
			return
		}
		writeJSON(w, http.StatusOK, out)
	}
}

func (s *Server) handleDirectoryChange(project bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var change struct {
			Action string `json:"action"`
			Dir    string `json:"dir"`
		}
		if !decodeBody(w, r, &change) {
			return
		}
		respond(w, http.StatusOK)(s.m.changeDirectory(r.PathValue("id"), project, change.Action, change.Dir))
	}
}

// Grant lists are replaced, never edited in place. A new Thread receives
// Project grants but never inherits a creator's Thread grants. Its
// Project's folder in a specs repo comes with them (specs_repo.go).
func (m *Manager) directoriesLocked(s *webSession) []string {
	var dirs []string
	if p := m.projects[s.projectID]; p != nil && !p.Scratch {
		dirs = slices.Clone(p.directories)
		if specs := m.specsDirLocked(p); specs != "" && isDir(specs) && !slices.Contains(dirs, specs) {
			dirs = append(dirs, specs)
		}
	}
	for _, dir := range s.directories {
		if !slices.Contains(dirs, dir) {
			dirs = append(dirs, dir)
		}
	}
	return dirs
}

// Never follow a grant whose saved name has since become a symlink.
// A missing directory must not prevent the Thread from reopening.
func validDirectories(dirs []string) []string {
	var out []string
	for _, dir := range dirs {
		if canonical, err := canonicalWorkdir("folder", dir); err == nil && canonical == dir {
			out = append(out, dir)
		}
	}
	return out
}

func (m *Manager) directoryScopeLocked(id string, project bool) ([]string, *webSession, error) {
	if project {
		p := m.projects[id]
		if p == nil {
			return nil, nil, errProjectNotFound
		}
		if p.Scratch {
			return nil, nil, newError(http.StatusBadRequest, "grant folders to individual threads in No Project")
		}
		return p.directories, nil, nil
	}
	s := m.sessions[id]
	if s == nil || s.removed {
		return nil, nil, newError(http.StatusNotFound, msgSessionNotFound)
	}
	return s.directories, s, nil
}

func checkDirectoryChange(action, dir string) error {
	switch action {
	case "grant":
		canonical, err := canonicalWorkdir("folder", dir)
		if err != nil {
			return err
		}
		if canonical != dir {
			return newError(http.StatusBadRequest, "use the resolved folder path %q", canonical)
		}
	case "revoke":
		// Revocation must still work after a rename, deletion or symlink swap.
		if err := checkPathText("folder", dir); err != nil {
			return err
		}
	default:
		return newError(http.StatusBadRequest, "action must be grant or revoke")
	}
	if action == "grant" && dir == string(filepath.Separator) {
		return newError(http.StatusBadRequest, "choose a folder below the filesystem root")
	}
	return nil
}

// Lock only affected Threads, without waiting for an operation that may
// itself need projectMu. The caller releases all returned locks on error too.
func (m *Manager) lockDirectoryThreadsLocked(id string, thread *webSession, dir string, grant bool) ([]*webSession, error) {
	var locked []*webSession
	for _, s := range m.sessions {
		if s.removed || thread == nil && s.projectID != id || thread != nil && s != thread {
			continue
		}
		// Removing one of two identical grants leaves access unchanged.
		p := m.projects[s.projectID]
		if thread == nil && slices.Contains(s.directories, dir) || thread != nil && p != nil && slices.Contains(p.directories, dir) {
			continue
		}
		if !s.op.TryLock() {
			return locked, newError(http.StatusConflict, "a thread is changing, try again")
		}
		locked = append(locked, s)
		if !grant && s.conv != nil && s.runsOrWaitsLocked() {
			return locked, errFolderBusy
		}
	}
	return locked, nil
}

var errFolderBusy = newError(http.StatusConflict, "wait for affected threads to become idle before revoking folder access")

// There is no single-directory removal. Make each idle conversation
// resumable, then detach it. The next open rebuilds access and the catalog.
func (m *Manager) detachForRevocation(ctx context.Context, locked []*webSession, live []agentapi.Conversation) error {
	for _, conv := range live {
		if saver, ok := conv.(interface{ SaveForReopen(context.Context) error }); ok {
			if err := saver.SaveForReopen(ctx); err != nil {
				return newError(http.StatusBadGateway, "Copilot could not save the thread for reopening. Folder access is unchanged.")
			}
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for _, s := range locked {
		if s.conv != nil && s.runsOrWaitsLocked() {
			return errFolderBusy
		}
	}
	for _, s := range locked {
		if s.conv != nil {
			before := m.summaryLocked(s)
			m.suspendLocked(s, false)
			m.changedLocked(s, before)
		}
	}
	return nil
}

func (m *Manager) changeDirectory(id string, project bool, action, dir string) (directoryAccess, error) {
	var out directoryAccess
	if err := checkDirectoryChange(action, dir); err != nil {
		return out, err
	}
	grant := action == "grant"
	// Serialize with registration and deletion until the grant is durable.
	m.projectMu.Lock()
	m.mu.Lock()
	dirs, thread, err := m.directoryScopeLocked(id, project)
	out.Directories = dirs
	if m.closed {
		err = errShuttingDown
	}
	if err != nil || slices.Contains(dirs, dir) == grant {
		m.mu.Unlock()
		m.projectMu.Unlock()
		return out, err
	}
	locked, err := m.lockDirectoryThreadsLocked(id, thread, dir, grant)
	defer func() {
		for _, s := range locked {
			s.op.Unlock()
		}
	}()
	var live []agentapi.Conversation
	for _, s := range locked {
		if s.conv != nil {
			live = append(live, s.conv)
		}
	}
	m.mu.Unlock()
	ctx, cancel := context.WithTimeout(m.ctx, controlTimeout)
	defer cancel()
	if err == nil && !grant {
		err = m.detachForRevocation(ctx, locked, live)
		if err == nil {
			defer func() {
				for _, conv := range live {
					m.closeConversation(conv)
				}
			}()
		}
	}
	if err == nil {
		next := slices.Clone(dirs)
		if grant {
			next = append(next, dir)
		} else {
			next = slices.DeleteFunc(next, func(path string) bool { return path == dir })
		}
		err = m.saveDirectories(id, thread, next)
		out.Directories = next
	}
	m.projectMu.Unlock()
	if err != nil || !grant {
		return out, err
	}
	for _, conv := range live {
		g, ok := conv.(agentapi.DirectoryGranter)
		if !ok || g.GrantDirectory(ctx, dir) != nil {
			out.Deferred++
		}
	}
	return out, nil
}

func (m *Manager) saveDirectories(id string, thread *webSession, next []string) error {
	err := m.store.Update(func(cfg *store.Config) error {
		if thread == nil {
			p, ok := cfg.WebProjects[id]
			if !ok {
				return errProjectNotFound
			}
			p.Directories = next
			cfg.WebProjects[id] = p
		} else {
			key := store.Key(thread.provider, id)
			rec := cfg.Sessions[key]
			if rec.Web == nil || rec.ID != id || rec.Surface != store.SurfaceWeb {
				return newError(http.StatusNotFound, msgSessionNotFound)
			}
			rec.Web.Directories = next
			cfg.Sessions[key] = rec
		}
		return nil
	})
	if err != nil {
		return err
	}
	m.mu.Lock()
	if thread == nil {
		m.projects[id].directories = next
	} else {
		thread.directories = next
	}
	m.mu.Unlock()
	return nil
}
