package web

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
)

const glabTimeout = 20 * time.Second
const glabOutputLimit = 1 << 20

// gitLabWebRetry is when a project web address GitLab did not give is asked
// for again, and gitLabBusyRetry when GitLab did not answer or was busy;
// changing GitLab settings asks at once.
const (
	gitLabWebRetry  = time.Minute
	gitLabBusyRetry = 5 * time.Second
)

// gitLabNoAuthBackoff is how long background monitor polling skips a host
// after credential resolution reports errGitLabNoCredentials, avoiding a
// per-minute credential helper spawn on unauthenticated hosts. Explicit
// refreshes, access checks and settings saves clear it immediately.
const gitLabNoAuthBackoff = 10 * time.Minute

// glabGate is a checkout's GitLab origin. Web is the project's web address
// GitLab returned (withWeb), id its ID and forkOf the project it was forked
// from; empty until read. base is the address its API is under
// (gitLabAPIBase); api reads it, the default client when nil.
type glabGate struct {
	Host, Path, Dir, Web, remote, base string
	id, forkOf                         int64
	api                                *gitLabClient
}

// webURL is the project's web address: GitLab's when it gave one, else
// https on the remote's host.
func (g glabGate) webURL() string {
	if g.Web != "" {
		return g.Web
	}
	return (&url.URL{Scheme: "https", Host: g.Host, Path: "/" + g.Path}).String()
}

// address is path's https address on the gate's host, with the port of an
// https remote: an ssh or http port is not the web server's.
func (g glabGate) address(path string) string {
	u := url.URL{Scheme: "https", Host: g.Host, Path: path}
	if strings.Contains(g.Host, ":") {
		u.Host = "[" + g.Host + "]"
	}
	if remote, err := url.Parse(g.remote); err == nil && remote.Scheme == "https" {
		u.Host = strings.ToLower(remote.Host)
	}
	return u.String()
}

var defaultGitLabClient = sync.OnceValue(func() *gitLabClient { return newGitLabClient(nil) })

func (g glabGate) client() *gitLabClient {
	if g.api != nil {
		return g.api
	}
	return defaultGitLabClient()
}

type glabWeb struct {
	found gitLabFound
	// until is when a project that was not found is looked for again.
	until time.Time
}

// glabGovernor owns GitLab's client, its web address cache, and its
// background unauthenticated monitor backoff independently of the Manager.
type glabGovernor struct {
	mu  sync.Mutex
	api *gitLabClient // guarded by mu
	// webs holds the project each origin remote URL was found to be (withWeb).
	webs map[string]glabWeb
	// noAuthUntil suppresses background monitor polling on hosts that
	// returned errGitLabNoCredentials until the deadline expires or is cleared.
	noAuthUntil map[string]time.Time
}

// client is the governor's GitLab client.
func (g *glabGovernor) client() *gitLabClient {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.api
}

// useClient replaces the client (tests) and forgets what the old one read.
func (g *glabGovernor) useClient(api *gitLabClient) {
	g.mu.Lock()
	g.api = api
	g.mu.Unlock()
	g.forget()
}

// origin is dir's GitLab origin, read with this governor's client.
func (g *glabGovernor) origin(ctx context.Context, dir string) (glabGate, bool) {
	gate, ok := glabOrigin(ctx, dir)
	gate.api = g.client()
	return gate, ok
}

// forget drops cached credentials, checks, web addresses and unauthenticated
// monitor backoffs, so changed GitLab settings apply at once.
func (g *glabGovernor) forget() {
	if api := g.client(); api != nil {
		api.forget()
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	clear(g.webs)
	clear(g.noAuthUntil)
}

// noAuthActive reports whether background monitor polling for host is backed
// off at now.
func (g *glabGovernor) noAuthActive(host string, now time.Time) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.noAuthUntil[host].After(now)
}

// rememberNoAuth backs off background monitor polling for host until
// now + gitLabNoAuthBackoff.
func (g *glabGovernor) rememberNoAuth(host string, now time.Time) {
	if host == "" {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.noAuthUntil == nil {
		g.noAuthUntil = make(map[string]time.Time)
	}
	g.noAuthUntil[host] = now.Add(gitLabNoAuthBackoff)
}

// clearNoAuth lifts the background unauthenticated backoff for host, or all
// hosts when host is empty.
func (g *glabGovernor) clearNoAuth(host string) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if host == "" {
		clear(g.noAuthUntil)
		return
	}
	delete(g.noAuthUntil, host)
}

func glabOrigin(ctx context.Context, dir string) (glabGate, bool) {
	remote, err := glabGit(ctx, dir, "remote", "get-url", "origin")
	if err != nil {
		return glabGate{}, false
	}
	return glabOriginFromRemote(dir, remote)
}

// glabOriginFromRemote reads every remote but github.com's as GitLab.
func glabOriginFromRemote(dir, remote string) (glabGate, bool) {
	host, path, ok := parseRemote(remote)
	if !ok || host == "github.com" {
		return glabGate{}, false
	}
	return glabGate{Host: host, Path: path, Dir: dir, remote: strings.TrimSpace(remote), base: gitLabAPIBase(remote)}, true
}

// withWeb sets gate.Web to the project's web address, and the address of its
// GitLab when the remote does not say it (findGitLabProject), read once per
// origin remote URL, so a new remote reads it again. A failed read leaves both
// as they are and is tried again after gitLabWebRetry or gitLabBusyRetry.
func (g *glabGovernor) withWeb(ctx context.Context, gate glabGate) glabGate {
	g.mu.Lock()
	e, cached := g.webs[gate.remote]
	g.mu.Unlock()
	if cached && (e.found.web != "" || time.Now().Before(e.until)) {
		return e.found.on(gate)
	}
	found, passing := findGitLabProject(ctx, gate)
	if ctx.Err() != nil {
		return gate
	}
	retry := gitLabWebRetry
	if passing {
		retry = gitLabBusyRetry
	}
	g.mu.Lock()
	if g.webs == nil {
		g.webs = make(map[string]glabWeb)
	}
	g.webs[gate.remote] = glabWeb{found: found, until: time.Now().Add(retry)}
	g.mu.Unlock()
	return found.on(gate)
}

// glabWebURL checks a project's web_url: http(s) with a host, no user,
// query or fragment, ending with the origin's project path, so links built
// from it name the same project; else "".
func glabWebURL(gate glabGate, raw string) string {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Hostname() == "" || u.User != nil || u.Opaque != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return ""
	}
	path := strings.TrimSuffix(u.Path, "/")
	suffix := "/" + gate.Path
	if len(path) < len(suffix) || !strings.EqualFold(path[len(path)-len(suffix):], suffix) {
		return ""
	}
	return (&url.URL{Scheme: u.Scheme, Host: strings.ToLower(u.Host), Path: path[:len(path)-len(suffix)] + suffix}).String()
}

// parseRemote reads a git remote URL (https, http, ssh or git's scp
// spelling) as its lower-case host and owner/repository path, without any
// user, password or port.
func parseRemote(remote string) (host, path string, ok bool) {
	raw := strings.TrimSpace(remote)
	if !strings.Contains(raw, "://") {
		// Git's scp spelling requires an explicit user and host.
		_, hostPath, ok := strings.Cut(raw, "@")
		host, path, colon := strings.Cut(hostPath, ":")
		if !ok || !colon {
			return "", "", false
		}
		raw = "ssh://" + host + "/" + path
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http" && u.Scheme != "ssh") || u.Hostname() == "" {
		return "", "", false
	}
	host = strings.ToLower(u.Hostname())
	path = strings.TrimSuffix(strings.Trim(u.Path, "/"), ".git")
	if !strings.Contains(path, "/") || strings.ContainsAny(path, "\x00\r\n") {
		return "", "", false
	}
	return host, path, true
}

type glabOutput struct {
	buf      bytes.Buffer
	exceeded bool
}

func (b *glabOutput) Write(p []byte) (int, error) {
	n := len(p)
	remaining := glabOutputLimit - b.buf.Len()
	if n > remaining {
		b.exceeded = true
		p = p[:remaining]
	}
	_, _ = b.buf.Write(p)
	return n, nil
}

// glabGit runs a read-only git command through runGit, so it gets the same
// resolved binary and read-only flags as every other git call. A non-zero
// exit is an error.
func glabGit(ctx context.Context, dir string, args ...string) (string, error) {
	git, err := execpath.Resolve("git")
	if err != nil {
		return "", err
	}
	out, code, stderr, err := runGit(ctx, git, dir, glabOutputLimit+1, args...)
	switch {
	case err != nil:
		return "", err
	case len(out) > glabOutputLimit:
		return "", errors.New("git output limit exceeded")
	case code != 0:
		return string(out), fmt.Errorf("git %s exited %d: %s", args[0], code, gitMessage(stderr))
	}
	return string(out), nil
}
