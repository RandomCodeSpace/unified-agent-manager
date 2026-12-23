package web

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// A Thread's first Spec Kit or OpenSpec step can start from an issue of the
// Project's GitLab project (Settings → SDD). UAM runs glab for it: one
// `glab auth status` per host to offer it, cached, and one `glab issue view`
// for each issue the owner names. It never lists or searches issues and
// never writes to GitLab.

const (
	// specIssueProbeTTL is how long a host's glab sign-in check is kept.
	specIssueProbeTTL = 5 * time.Minute
	// The caps on what of an issue UAM reads into a turn.
	specIssueTitleLimit = 256
	specIssueBodyLimit  = 8000
	specIssueLabels     = 20
	specIssueLabelLimit = 64
)

// SpecIssueStatus says whether the Project can start a step from a GitLab
// issue: the switch is on, its origin is a GitLab remote, and glab is
// installed and signed in for its host. Project is the GitLab project's
// path when available.
type SpecIssueStatus struct {
	Available bool   `json:"available"`
	Project   string `json:"project,omitempty"`
}

// SpecIssueRead names the issue to read: "#128", "128" or the issue's web
// address in the Project's own GitLab project.
type SpecIssueRead struct {
	Ref string `json:"ref"`
}

// SpecIssue is what UAM read of an issue, capped. Its text is GitLab's,
// untrusted: the UI quotes it into the turn as data.
type SpecIssue struct {
	IID         int64    `json:"iid"`
	Title       string   `json:"title"`
	State       string   `json:"state"`
	Labels      []string `json:"labels"`
	Description string   `json:"description"`
	Truncated   bool     `json:"truncated,omitempty"`
	URL         string   `json:"url"`
	Project     string   `json:"project"`
}

// specIssueProbes caches whether glab is signed in for each host.
type specIssueProbes struct {
	mu sync.Mutex
	at map[string]specIssueProbe
}

type specIssueProbe struct {
	ok bool
	at time.Time
}

func (s *Server) handleSpecIssueStatus(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	respond(w, http.StatusOK)(s.m.SpecIssueStatus(r.Context(), r.PathValue("id")))
}

func (s *Server) handleSpecIssueRead(w http.ResponseWriter, r *http.Request) {
	var body SpecIssueRead
	if !decodeBody(w, r, &body) {
		return
	}
	respond(w, http.StatusOK)(s.m.ReadSpecIssue(r.Context(), r.PathValue("id"), body.Ref))
}

// specIssueGate is Project id's GitLab origin and glab, when the switch is
// on: ok false, with no error, when the Project cannot use issues.
func (m *Manager) specIssueGate(ctx context.Context, id string) (gate glabGate, bin string, ok bool, err error) {
	m.mu.Lock()
	p := m.projects[id]
	if p == nil {
		m.mu.Unlock()
		return glabGate{}, "", false, errProjectNotFound
	}
	on, dir := m.settings.SpecTools && m.settings.SDDGitLabIssues && !p.Scratch, p.Dir
	m.mu.Unlock()
	if !on {
		return glabGate{}, "", false, nil
	}
	gate, ok = m.glab.origin(ctx, dir)
	if !ok {
		return glabGate{}, "", false, nil
	}
	bin, err = gate.client().lookPath("glab")
	if err != nil {
		return gate, "", false, nil
	}
	return gate, bin, m.glabSignedIn(ctx, gate, bin), nil
}

// SpecIssueStatus is whether Project id offers From issue.
func (m *Manager) SpecIssueStatus(ctx context.Context, id string) (SpecIssueStatus, error) {
	gate, _, ok, err := m.specIssueGate(ctx, id)
	if err != nil || !ok {
		return SpecIssueStatus{}, err
	}
	return SpecIssueStatus{Available: true, Project: gate.Path}, nil
}

// glabSignedIn runs `glab auth status --hostname` for gate's host once per
// specIssueProbeTTL; a run cut short by ctx is not kept.
func (m *Manager) glabSignedIn(ctx context.Context, gate glabGate, bin string) bool {
	now := m.now()
	m.specIssues.mu.Lock()
	e, cached := m.specIssues.at[gate.Host]
	m.specIssues.mu.Unlock()
	if cached && now.Sub(e.at) < specIssueProbeTTL {
		return e.ok
	}
	_, err := runSpecGlab(ctx, bin, gate, "auth", "status", "--hostname", gate.Host)
	if ctx.Err() != nil {
		return false
	}
	m.specIssues.mu.Lock()
	defer m.specIssues.mu.Unlock()
	if m.specIssues.at == nil {
		m.specIssues.at = make(map[string]specIssueProbe)
	}
	m.specIssues.at[gate.Host] = specIssueProbe{ok: err == nil, at: now}
	return err == nil
}

// errSpecGlabTimeout is a glab run that outlived glabTimeout.
var errSpecGlabTimeout = errors.New("glab timed out")

// runSpecGlab runs glab with args in gate's folder, without a shell or
// prompts, bounded by glabTimeout and glabOutputLimit. It adds keyringEnv,
// so glab never starts a session bus of its own, and gate's glabTokenEnv,
// so an environment token goes only to its own host.
func runSpecGlab(ctx context.Context, bin string, gate glabGate, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, glabTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...) // #nosec G204 -- glab from the GitLab client's lookup, fixed subcommands, validated iid, no shell.
	env := append(os.Environ(), "NO_COLOR=1", "GLAB_CHECK_UPDATE=false")
	env = append(env, keyringEnv()...)
	cmd.Dir, cmd.Env = gate.Dir, append(env, gate.client().glabTokenEnv(gate.Host)...)
	cmd.WaitDelay = time.Second
	var out, stderr glabOutput
	cmd.Stdout, cmd.Stderr = &out, &stderr
	err := cmd.Run()
	switch {
	case errors.Is(ctx.Err(), context.DeadlineExceeded):
		return "", errSpecGlabTimeout
	case err != nil:
		return "", fmt.Errorf("%w: %s", err, glabReason(stderr.buf.String()))
	case out.exceeded:
		return "", errors.New("glab's answer was too long")
	}
	return out.buf.String(), nil
}

// glabReason is the last non-empty line glab wrote, short.
func glabReason(stderr string) string {
	lines := strings.Split(strings.TrimSpace(stderr), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		if line := strings.TrimSpace(lines[i]); line != "" {
			return clampText(line, 200)
		}
	}
	return "no reason given"
}

// specIssueIID reads ref as an issue of gate's project: "#128", "128", or
// its web address on gate's host.
func specIssueIID(gate glabGate, ref string) (int64, error) {
	ref = strings.TrimSpace(ref)
	digits := strings.TrimPrefix(ref, "#")
	if strings.Contains(ref, "://") {
		u, err := url.Parse(ref)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil {
			return 0, newError(http.StatusBadRequest, "Enter an issue number, such as #128, or the issue's address.")
		}
		path := strings.TrimSuffix(u.Path, "/")
		prefix := "/" + gate.Path + "/-/issues/"
		if !strings.EqualFold(u.Hostname(), gate.Host) || len(path) <= len(prefix) || !strings.EqualFold(path[:len(prefix)], prefix) {
			return 0, newError(http.StatusBadRequest, "That issue is not in %s. Enter an issue of this Project.", gate.Path)
		}
		digits = path[len(prefix):]
	}
	iid, err := strconv.ParseInt(digits, 10, 64)
	if err != nil || iid <= 0 || len(digits) > 12 || strings.TrimLeft(digits, "0123456789") != "" {
		return 0, newError(http.StatusBadRequest, "Enter an issue number, such as #128, or the issue's address.")
	}
	return iid, nil
}

// specIssueURL is issue iid's web address in gate's project.
func specIssueURL(gate glabGate, iid int64) string {
	return gate.address("/" + gate.Path + "/-/issues/" + strconv.FormatInt(iid, 10))
}

// ReadSpecIssue reads one issue of Project id's GitLab project with one
// `glab issue view`.
func (m *Manager) ReadSpecIssue(ctx context.Context, id, ref string) (SpecIssue, error) {
	gate, bin, ok, err := m.specIssueGate(ctx, id)
	switch {
	case err != nil:
		return SpecIssue{}, err
	case !ok:
		return SpecIssue{}, newError(http.StatusConflict, "This Project cannot start from GitLab issues.")
	}
	iid, err := specIssueIID(gate, ref)
	if err != nil {
		return SpecIssue{}, err
	}
	n := strconv.FormatInt(iid, 10)
	out, err := runSpecGlab(ctx, bin, gate, "issue", "view", n, "--output", "json", "--repo", gate.address("/"+gate.Path))
	if err != nil {
		return SpecIssue{}, specIssueError(gate, iid, err)
	}
	return gitLabIssue(gate, iid, out)
}

// gitLabIssue is issue iid of gate's project from `glab issue view`'s JSON.
func gitLabIssue(gate glabGate, iid int64, out string) (SpecIssue, error) {
	var raw struct {
		IID         int64    `json:"iid"`
		Title       string   `json:"title"`
		State       string   `json:"state"`
		Labels      []string `json:"labels"`
		Description string   `json:"description"`
	}
	if err := json.Unmarshal([]byte(out), &raw); err != nil || raw.IID != iid {
		return SpecIssue{}, newError(http.StatusBadGateway, "glab gave an answer UAM cannot read for issue #%d.", iid)
	}
	issue := SpecIssue{IID: iid, State: "opened", URL: specIssueURL(gate, iid), Project: gate.Path, Labels: []string{}}
	if raw.State == "closed" {
		issue.State = "closed"
	}
	issue.setText(raw.Title, raw.Description)
	for _, l := range raw.Labels {
		if l = specIssueText(l, specIssueLabelLimit, false); l != "" && len(issue.Labels) < specIssueLabels {
			issue.Labels = append(issue.Labels, l)
		}
	}
	return issue, nil
}

// setText sets i's title and description, capped. Terminal and direction
// sequences go whole, before specIssueText drops what is left of them
// character by character.
func (i *SpecIssue) setText(title, description string) {
	title, description = displaytext.SanitizeText(title), displaytext.SanitizeText(description)
	i.Title = specIssueText(title, specIssueTitleLimit, false)
	i.Description = specIssueText(description, specIssueBodyLimit, true)
	i.Truncated = utf8.RuneCountInString(strings.TrimSpace(description)) > specIssueBodyLimit
}

// specIssueError words a failed `glab issue view`: GitLab's 404 is no such
// issue, a 401 or 403 an account that cannot see it.
func specIssueError(gate glabGate, iid int64, err error) error {
	reason := err.Error()
	switch {
	case errors.Is(err, errSpecGlabTimeout):
		return newError(http.StatusGatewayTimeout, "glab did not answer within %s.", glabTimeout)
	case strings.Contains(reason, "404"):
		return newError(http.StatusNotFound, "No issue #%d in %s.", iid, gate.Path)
	case strings.Contains(reason, "401") || strings.Contains(reason, "403"):
		return newError(http.StatusForbidden, "The glab account for %s cannot see issue #%d.", gate.Host, iid)
	}
	return newError(http.StatusBadGateway, "glab could not read issue #%d: %s.", iid, reason)
}

// specIssueText drops control characters (keeping line breaks when
// multiline) and trims s, then caps it at limit characters.
func specIssueText(s string, limit int, multiline bool) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.Map(func(r rune) rune {
		switch {
		case r == '\n' && multiline, r == '\t':
			return r
		case r == '\n' || r == '\r':
			return ' '
		case unicode.IsControl(r) || r == utf8.RuneError:
			return -1
		}
		return r
	}, s)
	s = strings.TrimSpace(s)
	if r := []rune(s); len(r) > limit {
		s = strings.TrimSpace(string(r[:limit]))
	}
	return s
}

// checkSpecIssue refuses an issue record that is not one of the issues of
// the GitLab project at dir's origin, as specIssueURL spells it.
func (m *Manager) checkSpecIssue(ctx context.Context, dir string, issue *store.WebSpecIssue) error {
	gate, ok := m.glab.origin(ctx, dir)
	if !ok {
		return newError(http.StatusConflict, "this Project has no GitLab remote")
	}
	if issue.IID <= 0 || issue.URL != specIssueURL(gate, issue.IID) {
		return newError(http.StatusBadRequest, "the issue is not in %s", gate.Path)
	}
	return nil
}
