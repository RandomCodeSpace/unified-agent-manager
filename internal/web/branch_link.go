package web

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"os"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
)

// maxBranchLink bounds a Project's branch link.
const maxBranchLink = 2048

// branchPlaceholder is where a branch link takes the branch name.
const branchPlaceholder = "{branch}"

// cleanBranchLink checks a Project's branch link: empty, or an https
// address with a host, no user or password, and {branch} exactly once.
func cleanBranchLink(raw string) (string, error) {
	link := strings.TrimSpace(raw)
	if link == "" {
		return "", nil
	}
	if len(link) > maxBranchLink {
		return "", newError(http.StatusBadRequest, "the branch link is longer than %d characters", maxBranchLink)
	}
	u, err := url.Parse(link)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" {
		return "", newError(http.StatusBadRequest, "the branch link must be an https address with a host")
	}
	if u.User != nil {
		return "", newError(http.StatusBadRequest, "the branch link must not hold a user name or password")
	}
	if strings.Count(link, branchPlaceholder) != 1 {
		return "", newError(http.StatusBadRequest, "the branch link must contain {branch} exactly once, where the branch name goes")
	}
	return link, nil
}

// loadedBranchLink keeps a saved branch link that still checks; one that
// does not counts as never set, so it is detected again.
func loadedBranchLink(link *string) *string {
	if link == nil {
		return nil
	}
	if clean, err := cleanBranchLink(*link); err != nil || clean != *link {
		return nil
	}
	return link
}

// branchLinkFromRemote suggests a branch link for a git remote URL: GitHub's
// layout on github.com, GitLab's on every other host.
func branchLinkFromRemote(remote string) (string, bool) {
	host, _, ok := codehost.ParseRemote(remote)
	if !ok {
		return "", false
	}
	tree := "/-/tree/"
	if host == "github.com" {
		tree = "/tree/"
	}
	link, err := cleanBranchLink(codehost.WebURL(remote) + tree + branchPlaceholder)
	return link, err == nil
}

// detectBranchLink suggests a branch link from dir's origin remote. On
// GitLab it is built from the project's web address when GitLab gives one
// (fromGitLab), else from the remote.
func (m *Manager) detectBranchLink(ctx context.Context, dir string) (link string, fromGitLab, ok bool) {
	repo, err := m.host.Repo(ctx, dir)
	if err != nil || len(repo.Remote) >= 4096 { // originRemoteURL reads no longer one
		return "", false, false
	}
	if !repo.GitHub() {
		gate, _ := repo.Find(ctx)
		if clean, err := cleanBranchLink(gate.URL() + "/-/tree/" + branchPlaceholder); err == nil {
			return clean, gate.Web != "", true
		}
	}
	link, ok = branchLinkFromRemote(repo.Remote)
	return link, false, ok
}

// originRemoteURL reads dir's origin remote URL once.
func originRemoteURL(ctx context.Context, dir string) (string, bool) {
	git, err := execpath.Resolve("git")
	if err != nil {
		return "", false
	}
	out, code, _, err := runGit(ctx, git, dir, 4096, "remote", "get-url", "origin")
	if err != nil || code != 0 {
		return "", false
	}
	return string(out), true
}

// linkedBranch names the branch a link should open: branch when origin has
// it, else origin's default branch, main when git cannot tell. It reads
// local refs only, never the network.
func linkedBranch(ctx context.Context, dir, branch string) string {
	git, err := execpath.Resolve("git")
	if err != nil {
		return ""
	}
	if _, code, _, err := runGit(ctx, git, dir, 4096, "show-ref", "--verify", "--quiet", "refs/remotes/origin/"+branch); err == nil && code == 0 {
		return branch
	}
	out, code, _, err := runGit(ctx, git, dir, 4096, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD")
	if def, ok := strings.CutPrefix(strings.TrimSpace(string(out)), "origin/"); err == nil && code == 0 && ok && def != "" {
		return def
	}
	return "main"
}

// fillBranchLink puts branch into link, each path segment escaped.
func fillBranchLink(link, branch string) string {
	segments := strings.Split(branch, "/")
	for i, s := range segments {
		segments[i] = url.PathEscape(s)
	}
	return strings.Replace(link, branchPlaceholder, strings.Join(segments, "/"), 1)
}

// branchLinkLocked is the address of the branch s's link opens, and that
// branch; empty until checkBranchLink read the current branch.
func (m *Manager) branchLinkLocked(s *webSession) (string, string) {
	p := m.projects[s.projectID]
	if p == nil || p.BranchLink == nil || *p.BranchLink == "" || s.folder.branch == "" || s.folder.linkFor != s.folder.branch || s.folder.linkOpens == "" {
		return "", ""
	}
	return fillBranchLink(*p.BranchLink, s.folder.linkOpens), s.folder.linkOpens
}

// checkBranchLink runs when a Thread is opened: it detects its Project's
// branch link once if none was ever set, then reads whether the Thread's
// branch is on origin, so its link opens a branch that exists there.
func (m *Manager) checkBranchLink(ctx context.Context, id string) {
	m.mu.Lock()
	s := m.sessions[id]
	var p *Project
	if s != nil && !s.removed {
		p = m.projects[s.projectID]
	}
	if p == nil {
		m.mu.Unlock()
		return
	}
	projectID, projectDir, detect := p.ID, p.Dir, p.BranchLink == nil && !p.linkTried
	p.linkTried = true
	workdir, branch := s.workdir, s.folder.branch
	m.mu.Unlock()
	if detect {
		m.detectProjectBranchLink(ctx, projectID, projectDir)
	}
	m.mu.Lock()
	linked := p.BranchLink != nil && *p.BranchLink != ""
	m.mu.Unlock()
	if !linked || branch == "" {
		return
	}
	// A removed worktree's refs stay in the Project's repository.
	dir := workdir
	if _, err := os.Stat(workdir); err != nil {
		dir = projectDir
	}
	opens := linkedBranch(ctx, dir, branch)
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.removed {
		return
	}
	before := m.summaryLocked(s)
	s.folder.linkFor, s.folder.linkOpens = branch, opens
	m.changedLocked(s, before)
}

// checkBranchLinkSoon runs checkBranchLink in the background for the event
// stream and its watch, which open a Thread without waiting for git; the
// summary carries the link when it changes.
func (m *Manager) checkBranchLinkSoon(id string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.closed {
		return
	}
	m.wg.Add(1)
	go func() {
		defer log.Recover("branch link check", &m.mu)
		defer m.wg.Done()
		m.checkBranchLink(m.ctx, id)
	}()
}

var errBranchLinkSet = errors.New("branch link already set")

// detectProjectBranchLink saves the branch link detected from the Project's
// origin, unless one was set meanwhile.
func (m *Manager) detectProjectBranchLink(ctx context.Context, id, dir string) {
	link, _, ok := m.detectBranchLink(ctx, dir)
	if !ok {
		return
	}
	m.projectMu.Lock()
	defer m.projectMu.Unlock()
	if err := m.store.Update(func(cfg *store.Config) error {
		stored, ok := cfg.WebProjects[id]
		if !ok || stored.BranchLink != nil {
			return errBranchLinkSet
		}
		stored.BranchLink = &link
		cfg.WebProjects[id] = stored
		return nil
	}); err != nil {
		if !errors.Is(err, errBranchLinkSet) {
			log.Warn("web project: save detected branch link", "project", id, "error", err)
		}
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if p := m.projects[id]; p != nil && p.BranchLink == nil {
		next := *p
		next.BranchLink = &link
		m.setProjectLocked(p, next)
	}
}

// setProjectLocked replaces *p with next and publishes it, and the
// Project's Threads whose branch link it changed.
func (m *Manager) setProjectLocked(p *Project, next Project) {
	before := map[*webSession]SessionSummary{}
	for _, s := range m.sessions {
		if s.projectID == p.ID && !s.removed {
			before[s] = m.summaryLocked(s)
		}
	}
	// A file can change while a settings update is being saved.
	next.image = p.image
	*p = next
	m.publishProjectLocked(*p)
	for s, summary := range before {
		m.changedLocked(s, summary)
	}
}

// handleDetectBranchLink suggests the Project's branch link from its origin
// remote. It never saves.
func (s *Server) handleDetectBranchLink(w http.ResponseWriter, r *http.Request) {
	s.m.mu.Lock()
	p := s.m.projects[r.PathValue("id")]
	var dir string
	if p != nil {
		dir = p.Dir
	}
	s.m.mu.Unlock()
	if p == nil {
		writeFailure(w, errProjectNotFound)
		return
	}
	link, fromGitLab, ok := s.m.detectBranchLink(r.Context(), dir)
	if !ok {
		writeError(w, http.StatusUnprocessableEntity, "git has no origin remote here that uam can read")
		return
	}
	// source says where the link came from; gitlab_url is the project's web
	// address GitLab gave.
	out := map[string]string{"branch_link": link, "source": "remote"}
	if fromGitLab {
		out["source"], out["gitlab_url"] = "gitlab", strings.TrimSuffix(link, "/-/tree/"+branchPlaceholder)
	}
	writeJSON(w, http.StatusOK, out)
}
