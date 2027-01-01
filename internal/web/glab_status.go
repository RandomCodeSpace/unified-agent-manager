package web

import (
	"context"
	"net/http"
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
)

func (s *Server) handleGlabStatus(w http.ResponseWriter, r *http.Request) {
	var dir string
	if id := r.URL.Query().Get("project_id"); id != "" {
		s.m.mu.Lock()
		if p := s.m.projects[id]; p != nil {
			dir = p.Dir
		}
		s.m.mu.Unlock()
		if dir == "" {
			writeFailure(w, newError(http.StatusNotFound, "project not found"))
			return
		}
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, s.m.checkGlabStatus(r.Context(), dir))
}

// checkGlabStatus reads the sign-in the owner asked about, which lifts the
// background's back-off.
func (m *Manager) checkGlabStatus(ctx context.Context, projectDir string) codehost.Status {
	m.host.Recheck()
	return m.glabStatus(ctx, projectDir)
}

// glabStatus is checkGlabStatus for a check the owner did not ask for: the
// background's back-off stays.
func (m *Manager) glabStatus(ctx context.Context, projectDir string) codehost.Status {
	ctx, cancel := context.WithTimeoutCause(ctx, codehost.Timeout, codehost.ErrSlow)
	defer cancel()
	checkedAt, installed := time.Now().UTC(), m.host.GlabInstalled()
	var out codehost.Status
	if gate, why := m.gitLabToCheck(ctx, projectDir); why != "" {
		out.Message = why
	} else {
		out = gate.Status(ctx, projectDir != "")
	}
	out.CheckedAt, out.Installed = checkedAt, installed
	return out
}

// gitLabToCheck is the GitLab whose sign-in is looked at: that of the project in
// projectDir, or with "" the default one. why says why there is none.
func (m *Manager) gitLabToCheck(ctx context.Context, projectDir string) (gate codehost.Repo, why string) {
	if projectDir != "" {
		gate, ok := m.gitLabRepo(ctx, projectDir)
		if !ok {
			return gate, "This project's origin is not a supported GitLab remote. Choose a GitLab project or the default instance."
		}
		// A project that is not found stays as its origin names it: the reads say why.
		gate, _ = gate.Find(ctx)
		return gate, ""
	}
	at := m.host.DefaultHost(ctx)
	if at == "" {
		return gate, "No GitLab instance is configured. Add a GitLab host in Settings, or set GITLAB_HOST on the UAM server."
	}
	// Match a configured project on this host so non-standard ports (or a
	// local loopback GitLab) use the remote's API base outside a project.
	if gate, ok := m.gitLabProjectForHost(ctx, at); ok {
		return gate, ""
	}
	return m.host.At(ctx, at), ""
}

// gitLabProjectForHost finds a registered project whose GitLab has its sign-in at
// host, with its port, so Settings → Accounts can reuse its API base
// (e.g., custom port or local loopback instance) when no project_id is specified.
func (m *Manager) gitLabProjectForHost(ctx context.Context, host string) (codehost.Repo, bool) {
	m.mu.Lock()
	dirs := make([]string, 0, len(m.projects))
	for _, p := range m.projects {
		if p.Dir != "" && !p.Scratch { // No Project's root is in no repository
			dirs = append(dirs, p.Dir)
		}
	}
	m.mu.Unlock()
	slices.Sort(dirs)
	for _, dir := range dirs {
		if gate, ok := m.gitLabRepo(ctx, dir); ok && gate.SignIn() == host {
			return gate, true
		}
	}
	return codehost.Repo{}, false
}
