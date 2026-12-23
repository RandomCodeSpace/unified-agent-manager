package web

import (
	"bytes"
	"cmp"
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

// gitLabLookups are the waits before uam looks by itself again for a project
// that GitLab does not show; after them it does not. A click looks again after
// gitLabClickAgain, which is for the many questions of one click, and changed
// GitLab settings at once.
var gitLabLookups = []time.Duration{time.Minute, 5 * time.Minute, 30 * time.Minute}

const gitLabClickAgain = 5 * time.Second

// gitLabNoAuthBackoff is how long background monitor polling skips a host
// after credential resolution reports errGitLabNoCredentials, avoiding a
// per-minute credential helper spawn on unauthenticated hosts. Explicit
// refreshes, access checks and settings saves clear it immediately.
const gitLabNoAuthBackoff = 10 * time.Minute

// glabGate is a checkout's GitLab origin. Web is the project's web address
// GitLab returned (withWeb), id its ID and forkOf the project it was forked
// from; empty until read. base is the address its API is under (gitLabAPIBase,
// then placed); glab is the host, with its port, that has the sign-in for it, when
// that is not Host; api reads it, the default client when nil.
type glabGate struct {
	Host, Path, Dir, Web, remote, base, glab string
	id, forkOf                               int64
	api                                      *gitLabClient
}

// glabHost is the host glab knows gate's GitLab by.
func (g glabGate) glabHost() string { return cmp.Or(g.glab, g.Host) }

// repoArg is the project as glab's --repo takes it. It names the host: glab
// reads a path alone as one on its default host.
func (g glabGate) repoArg() string {
	return "https://" + g.glabHost() + "/" + g.Path
}

// place is the host of gate's address with the port it has there (gitLabPlaceOf).
func (g glabGate) place() string {
	if u, err := url.Parse(g.base); err == nil && u.Host != "" {
		return gitLabPlaceOf(u.Scheme, u.Host)
	}
	return g.Host
}

// placed is gate with what glab's configuration says of its GitLab
// (glabSite): the API's own address, which an SSH remote does not name, and the
// folder GitLab is below, which is then no part of the project's path. An
// address in clear is taken for a loopback host only, as gitLabAPIBase does.
func (g glabGate) placed(ctx context.Context) glabGate {
	site := g.client().site(ctx, g.place(), g.Dir)
	if g.glab = site.host; site.host == g.Host {
		g.glab = ""
	}
	if site.api != "" {
		scheme := "https"
		if u, err := url.Parse("http://" + site.api); err == nil && site.protocol == "http" && gitLabLoopback(u.Hostname()) {
			scheme = "http"
		}
		g.base = scheme + "://" + site.api
	}
	if site.folder != "" {
		g.base += "/" + site.folder
		// Only a web address has the folder in it. GitLab does not tell capitals
		// from small letters.
		if n := len(site.folder) + 1; webRemote(g.remote) && len(g.Path) > n && strings.EqualFold(g.Path[:n], site.folder+"/") && strings.Contains(g.Path[n:], "/") {
			g.Path = g.Path[n:]
		}
	}
	return g
}

// webURL is the project's web address: GitLab's when it gave one, else
// https on the API's host.
func (g glabGate) webURL() string {
	if g.Web != "" {
		return g.Web
	}
	return g.address("/" + g.Path)
}

// address is path's https address on the gate's GitLab: below the API's
// address, else on the remote's host.
func (g glabGate) address(path string) string {
	u := url.URL{Scheme: "https", Host: g.Host, Path: path}
	if strings.Contains(g.Host, ":") {
		u.Host = "[" + g.Host + "]"
	}
	if base, err := url.Parse(g.base); err == nil && base.Scheme == "https" {
		u.Host, u.Path = base.Host, base.Path+path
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
	// err is why it was not found at at, after fails times in a row, and until when
	// uam looks for it again by itself. tried is set once the other places than its
	// own address do not have it.
	err       error
	at, until time.Time
	fails     int
	tried     bool
}

// glabGovernor owns GitLab's client, its web address cache, and its
// background unauthenticated monitor backoff independently of the Manager.
type glabGovernor struct {
	mu  sync.Mutex
	api *gitLabClient // guarded by mu
	// webs holds the project each origin remote URL was found to be (withWeb).
	webs map[string]glabWeb
	// noAuthUntil suppresses background monitor polling on hosts that
	// returned errGitLabNoCredentials until the deadline expires or is cleared,
	// by the host of the sign-in (glabHost).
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
	remote, err := glabGit(ctx, dir, "remote", "get-url", "origin")
	if err != nil {
		return glabGate{}, false
	}
	return g.originOf(ctx, dir, remote)
}

// originOf is origin for a remote that is read already.
func (g *glabGovernor) originOf(ctx context.Context, dir, remote string) (glabGate, bool) {
	gate, ok := glabOriginFromRemote(dir, remote)
	gate.api = g.client()
	if !ok {
		return gate, false
	}
	return gate.placed(ctx), true
}

// forgetSites has glab's configuration read again, which may have changed, and
// each project looked for again at the address it gives.
func (g *glabGovernor) forgetSites() {
	g.client().forgetSites()
	g.mu.Lock()
	defer g.mu.Unlock()
	clear(g.webs)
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
// now + gitLabNoAuthBackoff, unless it is backed off already.
func (g *glabGovernor) rememberNoAuth(host string, now time.Time) {
	if host == "" {
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.noAuthUntil[host].After(now) {
		return
	}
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

// known is gate at the address where its project was found, without a question.
func (g *glabGovernor) known(gate glabGate) glabGate {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.webs[gate.remote].found.on(gate)
}

// withWeb is gate with the project's web address, and that of its GitLab when
// the remote does not say it (findGitLabProject). It is read once per origin
// remote URL, so a new remote reads it again. When it is not found, gate stays as
// it is, and the error counts until it is looked for again (gitLabLookups).
func (g *glabGovernor) withWeb(ctx context.Context, gate glabGate) (glabGate, error) {
	c := gate.client()
	now, own := c.now(), isByItself(ctx)
	g.mu.Lock()
	e := g.webs[gate.remote]
	g.mu.Unlock()
	if e.found.host != "" {
		return e.found.on(gate), nil
	}
	recent := now.Sub(e.at) < gitLabClickAgain
	if own && now.Before(e.until) || !own && recent && !errors.Is(e.err, errGitLabNoCredentials) {
		return gate, e.err
	}
	if !own && !recent {
		e = glabWeb{}
	}
	found, lost := findGitLabProject(ctx, gate, !e.tried)
	var waits *gitLabWaits
	if ctx.Err() != nil || errors.As(lost.err, &waits) {
		return gate, cmp.Or(lost.err, ctx.Err())
	}
	e.found, e.err, e.at, e.tried = found, lost.err, now, !lost.passes
	rest := c.waits(gate)
	switch {
	case lost.err == nil || errors.Is(lost.err, errGitLabNoCredentials) && !lost.passes: // which asks nothing (gitLabAt)
	case lost.passes && !rest.IsZero():
		e.until = rest // which gets longer with each error
	case !lost.passes && (lost.other || e.fails >= len(gitLabLookups)):
		e.until = now.AddDate(10, 0, 0)
	default:
		e.until = now.Add(gitLabLookups[min(e.fails, len(gitLabLookups)-1)])
		e.fails++
	}
	e.until = later(e.until, now.Add(lost.after))
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.webs == nil {
		g.webs = make(map[string]glabWeb)
	}
	g.webs[gate.remote] = e
	return found.on(gate), lost.err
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

// webRemote reports whether remote is a web address: what an ssh one says after
// the host is only the project's path.
func webRemote(remote string) bool {
	u, err := url.Parse(remote)
	return err == nil && (u.Scheme == "https" || u.Scheme == "http")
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
