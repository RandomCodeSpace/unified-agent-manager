package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"time"
)

// Only explicit public metadata crosses the API boundary. Credential helper
// output and GitLab error bodies can contain credentials and are never
// returned. Installed reports glab on the service's PATH; GitLab does not
// need it. AuthSource names the credential source in use, "none" for none.
type glabStatus struct {
	Installed     bool               `json:"installed"`
	AuthSource    string             `json:"auth_source,omitempty"`
	CheckedAt     time.Time          `json:"checked_at"`
	Hostname      string             `json:"hostname,omitempty"`
	Authenticated bool               `json:"authenticated"`
	Username      string             `json:"username,omitempty"`
	Name          string             `json:"name,omitempty"`
	Message       string             `json:"message,omitempty"`
	Token         *glabTokenStatus   `json:"token,omitempty"`
	Project       *glabProjectStatus `json:"project,omitempty"`
}

type glabTokenStatus struct {
	Scopes    []string `json:"scopes,omitempty"`
	ExpiresAt *string  `json:"expires_at"`
}

type glabProjectStatus struct {
	Path        string `json:"path"`
	Readable    bool   `json:"readable"`
	AccessLevel int    `json:"access_level,omitempty"`
}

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
func (m *Manager) checkGlabStatus(ctx context.Context, projectDir string) glabStatus {
	m.glab.forgetSites()
	m.glab.clearNoAuth("")
	return m.glabStatus(ctx, projectDir)
}

// glabStatus is checkGlabStatus for a check the owner did not ask for: the
// background's back-off stays.
func (m *Manager) glabStatus(caller context.Context, projectDir string) glabStatus {
	ctx, cancel := context.WithTimeout(caller, glabTimeout)
	defer cancel()
	out := glabStatus{CheckedAt: time.Now().UTC()}
	api := m.glab.client()
	_, err := api.lookPath("glab")
	out.Installed = err == nil
	var gate glabGate
	if projectDir != "" {
		var ok bool
		if gate, ok = m.glab.origin(ctx, projectDir); !ok {
			out.Message = "This project's origin is not a supported GitLab remote. Choose a GitLab project or the default instance."
			return out
		}
		gate = m.glab.withWeb(ctx, gate)
		out.Project = &glabProjectStatus{Path: gate.Path}
	} else {
		at := m.defaultGitLabHost(ctx)
		if gate.Host, _ = splitGitLabHost(at); gate.Host == "" {
			out.Message = "No GitLab instance is configured. Add a GitLab host in Settings, or set GITLAB_HOST on the UAM server."
			return out
		}
		// Match a configured project on this host so non-standard ports (or a
		// local loopback GitLab) use the remote's API base outside a project.
		if projGate, ok := m.gitLabProjectForHost(ctx, at); ok {
			gate = projGate
		} else {
			gate.remote, gate.base, gate.api = "https://"+at, "https://"+at, api
			gate = gate.placed(ctx)
		}
	}
	out.Hostname = gate.glabHost()
	out.AuthSource = api.source(ctx, gate)
	if out.AuthSource == gitLabAuthNone {
		out.Message = fmt.Sprintf("No GitLab credentials were found for this instance. Add a personal access token for %[1]s below, set GITLAB_HOST and GITLAB_TOKEN, or sign in with Git Credential Manager or with glab auth login --hostname %[1]s on the UAM server.", out.Hostname)
		return out
	}
	var user struct {
		ID       int64  `json:"id"`
		Username string `json:"username"`
		Name     string `json:"name"`
	}
	if _, err := gitLabGetJSON(ctx, gate, "user", &user); err != nil || user.ID <= 0 || user.Username == "" {
		out.Message = "GitLab did not accept the credential. Check the token and connectivity for this instance."
		// A server that is away, slow or behind a sign-in page has said nothing
		// about the credential.
		var refused *gitLabAPIError
		if err != nil && (!errors.As(err, &refused) || refused.StatusCode != http.StatusUnauthorized && refused.StatusCode != http.StatusForbidden) {
			out.Message = strings.TrimSuffix(gitLabSlow(caller, ctx, err).Error(), ".") + "."
		}
		return out
	}
	out.Authenticated, out.Username, out.Name = true, user.Username, user.Name
	var token struct {
		ID int64 `json:"id"`
		glabTokenStatus
	}
	// Personal tokens and OAuth expose different metadata endpoints. Missing
	// metadata stays unknown; the account check remains independently useful.
	if glabStatusRead(ctx, gate, "personal_access_tokens/self", &token) && token.ID > 0 {
		out.Token = &token.glabTokenStatus
	} else {
		var oauth struct {
			OwnerID   int64    `json:"resource_owner_id"`
			Scopes    []string `json:"scope"`
			ExpiresIn *int64   `json:"expires_in"`
		}
		// This address is outside /api/v4 on the same host.
		if glabStatusReadPath(ctx, gate, "oauth/token/info", &oauth) && oauth.OwnerID == user.ID && oauth.Scopes != nil {
			out.Token = &glabTokenStatus{Scopes: oauth.Scopes}
			if oauth.ExpiresIn != nil {
				expires := time.Now().UTC().Add(time.Duration(*oauth.ExpiresIn) * time.Second).Format(time.RFC3339)
				out.Token.ExpiresAt = &expires
			}
		}
	}
	if out.Project != nil {
		var project struct {
			ID          int64 `json:"id"`
			Permissions struct {
				ProjectAccess *struct {
					AccessLevel int `json:"access_level"`
				} `json:"project_access"`
				GroupAccess *struct {
					AccessLevel int `json:"access_level"`
				} `json:"group_access"`
			} `json:"permissions"`
		}
		if glabStatusRead(ctx, gate, "projects/"+url.PathEscape(gate.Path), &project) && project.ID > 0 {
			out.Project.Readable = true
			if p := project.Permissions.ProjectAccess; p != nil {
				out.Project.AccessLevel = p.AccessLevel
			}
			if p := project.Permissions.GroupAccess; p != nil {
				out.Project.AccessLevel = max(out.Project.AccessLevel, p.AccessLevel)
			}
		}
	}
	return out
}

// Endpoints are fixed by the caller; the only variable suffix is an escaped
// project path from its existing origin. No mutation or pagination is requested.
func glabStatusRead(ctx context.Context, gate glabGate, endpoint string, dst any) bool {
	_, err := gitLabGetJSON(ctx, gate, endpoint, dst)
	return err == nil
}

func glabStatusReadPath(ctx context.Context, gate glabGate, path string, dst any) bool {
	resp, err := gate.client().get(ctx, gate, path)
	if err != nil {
		return false
	}
	defer func() { _ = resp.Body.Close() }()
	return json.NewDecoder(io.LimitReader(resp.Body, gitLabResponseLimit)).Decode(dst) == nil
}

// defaultGitLabHost is the instance to check outside a project, with its port:
// the first configured host, else GITLAB_HOST, else glab's default when
// installed.
func (m *Manager) defaultGitLabHost(ctx context.Context) string {
	api := m.glab.client()
	home, err := os.UserHomeDir()
	if err != nil {
		home = "/"
	}
	if hosts := api.knownHosts(ctx, home); len(hosts) > 0 {
		return hosts[0]
	}
	return ""
}

// gitLabProjectForHost finds a registered project whose GitLab origin matches
// host, first one with the same port, so Settings → GitLab can reuse its API base
// (e.g., custom port or local loopback instance) when no project_id is specified.
func (m *Manager) gitLabProjectForHost(ctx context.Context, host string) (glabGate, bool) {
	m.mu.Lock()
	dirs := make([]string, 0, len(m.projects))
	for _, p := range m.projects {
		if p.Dir != "" && !p.Scratch { // No Project's root is in no repository
			dirs = append(dirs, p.Dir)
		}
	}
	m.mu.Unlock()
	slices.Sort(dirs)
	var other glabGate
	for _, dir := range dirs {
		gate, ok := m.glab.origin(ctx, dir)
		if ok && gate.glabHost() == host {
			return gate, true
		}
		if ok && gate.Host == host && other.Host == "" {
			other = gate
		}
	}
	return other, other.Host != ""
}

// cleanGitLabHost is raw as a bare lower-case host name (an https:// prefix
// dropped), or "" when it is not one.
func cleanGitLabHost(raw string) string {
	host := gitLabHostPort(raw)
	if _, port := splitGitLabHost(host); port != "" {
		return ""
	}
	return host
}

// gitLabHostPort is cleanGitLabHost for a host that may name its port, which goes
// when it is the usual one.
func gitLabHostPort(raw string) string {
	host := strings.ToLower(strings.TrimSpace(raw))
	host = strings.TrimSuffix(strings.TrimPrefix(host, "https://"), "/")
	u, err := url.Parse("https://" + host)
	if host == "" || err != nil || u.Host != host || u.Hostname() == "" || strings.HasSuffix(host, ":") || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return ""
	}
	return gitLabPlaceOf("https", host)
}
