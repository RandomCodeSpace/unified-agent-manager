package web

import (
	"cmp"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// GitLab credential sources, in the order the automatic chain tries them.
const (
	gitLabAuthPAT  = "pat"
	gitLabAuthEnv  = "env"
	gitLabAuthGCM  = "gcm"
	gitLabAuthGlab = "glab"
	gitLabAuthNone = "none"
)

var gitLabAuthChain = []string{gitLabAuthPAT, gitLabAuthEnv, gitLabAuthGCM, gitLabAuthGlab}

// validGitLabAuthSource reports whether s is a setting's auth_source.
func validGitLabAuthSource(s string) bool {
	return s == "" || s == "auto" || slices.Contains(gitLabAuthChain, s)
}

const (
	// gitLabTokenTTL refreshes a resolved token before a one-hour OAuth
	// token (Git Credential Manager) can expire.
	gitLabTokenTTL      = 50 * time.Minute
	gitLabResponseLimit = 4 << 20
	gitLabTransient     = 2
)

// gitLabPATPrefixes mark GitLab's own tokens, sent as PRIVATE-TOKEN; any
// other token (OAuth from GCM or glab) is sent as a Bearer token.
var gitLabPATPrefixes = []string{"glpat-", "glptt-", "gldt-", "glrt-", "glcbt-"}

func gitLabPrivateToken(token string) bool {
	return slices.ContainsFunc(gitLabPATPrefixes, func(p string) bool { return strings.HasPrefix(token, p) })
}

// errGitLabNoCredentials is what each noGitLabCredentials is.
var errGitLabNoCredentials = errors.New("no GitLab credentials")

// noGitLabCredentials says which sign-in is missing: that of a host, with its
// port when it has one of its own. It never names a token or its source's output.
type noGitLabCredentials struct{ host string }

func (e noGitLabCredentials) Error() string {
	return "no GitLab credentials for " + e.host + ". " + signInTo(e.host)
}

func (noGitLabCredentials) Is(err error) bool { return err == errGitLabNoCredentials }

func signInTo(host string) string {
	return "Run glab auth login --hostname " + host + ", add a token for " + host + " in Settings → GitLab, or set GITLAB_HOST and GITLAB_TOKEN"
}

// gitLabRunner runs a credential helper: name with args in dir, stdin on
// its standard input, env added to the service's environment.
type gitLabRunner func(ctx context.Context, dir, stdin string, env []string, name string, args ...string) (string, error)

// gitLabToken is a resolved credential. done is set while a resolve runs, so
// concurrent requests (and concurrent 401s) resolve once.
type gitLabToken struct {
	token, source, username string
	private                 bool
	fetchedAt               time.Time
	done                    chan struct{}
}

// gitLabClient reads the GitLab REST API over HTTP with a per-host
// credential chain. Every field but mu and cache may be replaced by tests.
type gitLabClient struct {
	http *http.Client
	// baseURL, when set, is every host's web address (tests).
	baseURL    string
	run        gitLabRunner
	now        func() time.Time
	getenv     func(string) string
	lookPath   func(string) (string, error)
	hosts      func() []store.WebGitLabHost
	ttl        time.Duration
	retryDelay time.Duration

	mu    sync.Mutex
	cache map[string]*gitLabToken
	sites map[string]glabSite
	known map[string]gitLabKnown
	// refused is what GitLab refused last.
	refused map[string]gitLabRefused
	// reading are the ones that are asked for now, closed at the answer.
	reading map[string]chan struct{}
	// uses is what uam asked each GitLab, by the host of its API, and count
	// counts it for Session stats.
	uses  map[string]*gitLabUse
	count func(name string)
}

// glabSite is what glab's configuration says of the GitLab behind a remote:
// the host it signs in to for it, and where its API is when that is not at the
// root of https on that host.
type glabSite struct {
	host, api, protocol, folder string
	at                          time.Time
}

// site reads glab's configuration for the GitLab at the address at, a host with
// the port it has when that is not the usual one, once per gitLabNoAuthBackoff.
// A sign-in is for one host and port. That of the host alone counts for another
// port only when glab's own setting puts the API there. Without glab, or before
// a sign-in, only the host is known.
func (c *gitLabClient) site(ctx context.Context, at, dir string) glabSite {
	site := glabSite{host: at, at: c.now()}
	bin, err := c.lookPath("glab")
	if err != nil {
		return site
	}
	c.mu.Lock()
	known, ok := c.sites[at]
	c.mu.Unlock()
	if ok && site.at.Sub(known.at) < gitLabNoAuthBackoff {
		return known
	}
	get := func(key, host string) string {
		out := c.glabSetting(ctx, bin, dir, key, host)
		if strings.ContainsAny(out, " \t\r\n@?#\\") || strings.Contains(out, "..") {
			return ""
		}
		return out
	}
	if host, port := splitGitLabHost(at); port != "" && get("user", at) == "" {
		if strings.EqualFold(gitLabPlaceOf(get("api_protocol", host), cmp.Or(get("api_host", host), host)), at) {
			site.host = host
		}
	}
	site.api, site.protocol, site.folder = strings.ToLower(get("api_host", site.host)), get("api_protocol", site.host), strings.Trim(get("subfolder", site.host), "/")
	if strings.Contains(site.api, "/") {
		site.api = ""
	}
	if ctx.Err() != nil {
		return site
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.sites == nil {
		c.sites = make(map[string]glabSite)
	}
	c.sites[at] = site
	return site
}

// gitLabPlaceOf is host with the port that scheme gives it: none for the usual
// one of https.
func gitLabPlaceOf(scheme, host string) string {
	switch u := (&url.URL{Host: host}); {
	case scheme == "http" && u.Port() == "":
		return host + ":80"
	case scheme != "http" && u.Port() == "443":
		return strings.TrimSuffix(host, ":443")
	}
	return host
}

func newGitLabClient(hosts func() []store.WebGitLabHost) *gitLabClient {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ForceAttemptHTTP2 = true
	transport.MaxIdleConnsPerHost = 8
	transport.IdleConnTimeout = 90 * time.Second
	return &gitLabClient{
		http: &http.Client{Transport: transport, CheckRedirect: gitLabRedirect},
		run:  runGitLabHelper, now: time.Now, getenv: os.Getenv, lookPath: exec.LookPath, hosts: hosts,
		ttl: gitLabTokenTTL, retryDelay: 250 * time.Millisecond,
	}
}

// gitLabRedirect follows a redirect only on the same host and scheme:
// PRIVATE-TOKEN is not a header net/http strips when a redirect leaves it.
func gitLabRedirect(req *http.Request, via []*http.Request) error {
	if len(via) >= 5 || req.URL.Host != via[0].URL.Host || req.URL.Scheme != via[0].URL.Scheme {
		return http.ErrUseLastResponse
	}
	return nil
}

// forget drops every resolved token, site and kept answer, so changed settings
// apply at once.
func (c *gitLabClient) forget() {
	c.mu.Lock()
	defer c.mu.Unlock()
	clear(c.cache)
	clear(c.sites)
	clear(c.known)
	clear(c.refused)
	for _, use := range c.uses {
		use.fails, use.rest = 0, time.Time{}
	}
}

// forgetSites has glab's configuration read again, which may have changed.
func (c *gitLabClient) forgetSites() {
	c.mu.Lock()
	defer c.mu.Unlock()
	clear(c.sites)
}

func (c *gitLabClient) hostList() []store.WebGitLabHost {
	if c.hosts == nil {
		return nil
	}
	return c.hosts()
}

// hostSetting is the configured entry of host, with its port, or the default
// chain.
func (c *gitLabClient) hostSetting(host string) store.WebGitLabHost {
	for _, h := range c.hostList() {
		if h.Host == host {
			return h
		}
	}
	return store.WebGitLabHost{Host: host}
}

// token is the credential for gate's host as glab knows it (glabHost): the
// cached one while fresh, else a new resolve. failed is a token GitLab refused: a
// newer cached token is returned as is, else the cache is resolved again,
// rejecting failed in Git Credential Manager first when it came from there.
func (c *gitLabClient) token(ctx context.Context, gate glabGate, failed *gitLabToken) (*gitLabToken, error) {
	host := gate.glabHost()
	for {
		c.mu.Lock()
		e := c.cache[host]
		if e != nil && e.done != nil {
			done := e.done
			c.mu.Unlock()
			select {
			case <-done:
				continue
			case <-ctx.Done():
				return nil, ctx.Err()
			}
		}
		if e != nil && c.now().Sub(e.fetchedAt) < c.ttl && (failed == nil || e.token != failed.token) {
			c.mu.Unlock()
			return e, nil
		}
		if c.cache == nil {
			c.cache = make(map[string]*gitLabToken)
		}
		pending := &gitLabToken{done: make(chan struct{})}
		c.cache[host] = pending
		c.mu.Unlock()

		if failed != nil && failed.source == gitLabAuthGCM {
			c.rejectGCM(ctx, gate, failed)
		}
		resolved, err := c.resolve(ctx, gate)

		c.mu.Lock()
		close(pending.done)
		if c.cache[host] != pending {
			// Settings changed during resolution. Join the current lookup.
			c.mu.Unlock()
			failed = nil
			continue
		}
		if err != nil {
			// A failure is not cached: the next request resolves again.
			delete(c.cache, host)
			c.mu.Unlock()
			return nil, err
		}
		resolved.fetchedAt = c.now()
		c.cache[host] = resolved
		c.mu.Unlock()
		return resolved, nil
	}
}

// resolve walks the credential sources of gate's host: its pinned one, else the
// chain.
func (c *gitLabClient) resolve(ctx context.Context, gate glabGate) (*gitLabToken, error) {
	host := gate.glabHost()
	setting := c.hostSetting(host)
	sources := gitLabAuthChain
	if s := setting.AuthSource; s != "" && s != "auto" {
		sources = []string{s}
	}
	for _, source := range sources {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		var tok, user string
		switch source {
		case gitLabAuthPAT:
			tok = setting.Token
		case gitLabAuthEnv:
			if !c.envHost(host) {
				continue
			}
			tok = strings.TrimSpace(c.getenv("GITLAB_TOKEN"))
			if tok == "" {
				tok = strings.TrimSpace(c.getenv("GL_TOKEN"))
			}
		case gitLabAuthGCM:
			tok, user = c.fillGCM(ctx, gate)
		case gitLabAuthGlab:
			tok = c.glabToken(ctx, host, gate.Dir)
		}
		if tok != "" && !strings.ContainsAny(tok, "\r\n\x00") {
			return &gitLabToken{token: tok, source: source, username: user, private: gitLabPrivateToken(tok)}, nil
		}
	}
	return nil, noGitLabCredentials{host}
}

// envHost reports whether the environment's token may go to host: the
// GITLAB_HOST instance (gitlab.com when unset), as glab reads it, or a host
// configured in Settings, each with its port. Every other source is bound to its
// host already.
func (c *gitLabClient) envHost(host string) bool {
	want := "gitlab.com"
	if raw := c.getenv("GITLAB_HOST"); raw != "" {
		want = gitLabHostPort(raw)
	}
	return host == want || slices.ContainsFunc(c.hostList(), func(h store.WebGitLabHost) bool { return h.Host == host })
}

// splitGitLabHost splits the port, with its colon, off a host.
func splitGitLabHost(host string) (name, port string) {
	if i := strings.LastIndexByte(host, ':'); i > 0 && strings.Count(host, ":") == 1 {
		return host[:i], host[i:]
	}
	return host, ""
}

// gitLabTokenVars are the token variables of the service's environment:
// glab reads the first three for any host, and resolve reads GL_TOKEN.
var gitLabTokenVars = []string{"GITLAB_TOKEN", "GITLAB_ACCESS_TOKEN", "OAUTH_TOKEN", "GL_TOKEN"}

// glabTokenEnv is what a glab call for host adds to the service's
// environment: the token variables emptied, which glab reads as unset,
// unless envHost lets the environment's token go to host.
func (c *gitLabClient) glabTokenEnv(host string) []string {
	if c.envHost(host) {
		return nil
	}
	return noGitLabTokens()
}

func noGitLabTokens() []string {
	env := make([]string, 0, len(gitLabTokenVars))
	for _, name := range gitLabTokenVars {
		env = append(env, name+"=")
	}
	return env
}

// glabEnv keeps a run of glab to what it is asked: glab otherwise also reports
// the run and looks for a newer version of itself, at every start.
func glabEnv() []string {
	return append([]string{"NO_COLOR=1", "GLAB_SEND_TELEMETRY=false", "GLAB_CHECK_UPDATE=false"}, keyringEnv()...)
}

// glabSetting is key of the settings glab, at bin, has for host, or for all
// hosts when it is "". Reading them takes no token, so glab gets none.
func (c *gitLabClient) glabSetting(ctx context.Context, bin, dir, key, host string) string {
	args := []string{"config", "get", key}
	if host != "" {
		args = append(args, "--host", host)
	}
	out, err := c.run(ctx, dir, "", append(glabEnv(), noGitLabTokens()...), bin, args...)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}

// gitCredentialEnv never lets a credential helper prompt: no terminal, no
// askpass program, and Git Credential Manager non-interactive.
var gitCredentialEnv = []string{"GIT_TERMINAL_PROMPT=0", "GCM_INTERACTIVE=never", "GIT_ASKPASS="}

// credentialPlace is gate's address as git names it to a credential helper: the
// API's, else that of the remote whose API glab puts on another host.
func credentialPlace(gate glabGate) string {
	scheme, host := "https", gate.glabHost()
	if u, err := url.Parse(gate.base); err == nil && u.Hostname() == gate.Host {
		scheme, host = u.Scheme, u.Host
	}
	return "protocol=" + scheme + "\nhost=" + host + "\n"
}

func (c *gitLabClient) fillGCM(ctx context.Context, gate glabGate) (token, user string) {
	git, err := execpath.Resolve("git")
	if err != nil {
		return "", ""
	}
	out, err := c.run(ctx, gate.Dir, credentialPlace(gate)+"\n", gitCredentialEnv, git, "credential", "fill")
	if err != nil {
		return "", ""
	}
	for line := range strings.SplitSeq(out, "\n") {
		if v, ok := strings.CutPrefix(line, "password="); ok {
			token = strings.TrimSpace(v)
		} else if v, ok := strings.CutPrefix(line, "username="); ok {
			user = strings.TrimSpace(v)
		}
	}
	return token, user
}

// rejectGCM evicts a refused token from Git Credential Manager, so its next
// fill fetches a fresh OAuth token. Only GCM is asked: with another helper,
// such as store, a reject would delete the owner's saved git password.
func (c *gitLabClient) rejectGCM(ctx context.Context, gate glabGate, failed *gitLabToken) {
	git, err := execpath.Resolve("git")
	if err != nil {
		return
	}
	helpers, err := c.run(ctx, gate.Dir, "", gitCredentialEnv, git, "config", "--get-all", "credential.helper")
	if err != nil || !strings.Contains(helpers, "manager") {
		return
	}
	_, _ = c.run(ctx, gate.Dir, credentialPlace(gate)+"username="+failed.username+"\npassword="+failed.token+"\n\n", gitCredentialEnv, git, "credential", "reject")
}

// glabToken asks glab, when installed, for its token for host.
func (c *gitLabClient) glabToken(ctx context.Context, host, dir string) string {
	bin, err := c.lookPath("glab")
	if err != nil {
		return ""
	}
	env := append(glabEnv(), c.glabTokenEnv(host)...)
	if out, err := c.run(ctx, dir, "", env, bin, "config", "get", "token", "--host", host); err == nil {
		// A sentence is one of glab's notices and no token.
		if out = strings.TrimSpace(out); out != "" && !strings.ContainsAny(out, " \t\r\n") {
			return out
		}
	}
	out, _ := c.run(ctx, dir, "", env, bin, "auth", "status", "--hostname", host, "--show-token")
	for line := range strings.SplitSeq(out, "\n") {
		if _, tok, ok := strings.Cut(line, "Token: "); ok {
			return strings.TrimSpace(tok)
		}
	}
	return ""
}

// runGitLabHelper runs a credential helper without a shell, its output
// bounded. Its output can hold a token: callers never log or return it. What it
// says on stderr counts only when there is nothing else: glab auth status
// answers there, and each glab command can add a notice, as of its new version.
func runGitLabHelper(ctx context.Context, dir, stdin string, env []string, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, glabTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...) // #nosec G204 -- resolved git or glab, fixed argv, no shell.
	cmd.Dir, cmd.Env = dir, append(os.Environ(), env...)
	cmd.WaitDelay = time.Second
	cmd.Stdin = strings.NewReader(stdin)
	var out, stderr glabOutput
	cmd.Stdout, cmd.Stderr = &out, &stderr
	err := ended(cmd.Run())
	if out.buf.Len() == 0 {
		out = stderr
	}
	if out.exceeded {
		err = errors.New("credential helper output limit exceeded")
	}
	return out.buf.String(), err
}

// gitLabBase is the web address gate's API is under.
func (c *gitLabClient) gitLabBase(gate glabGate) string {
	if c.baseURL != "" {
		return strings.TrimSuffix(c.baseURL, "/")
	}
	if gate.base != "" {
		return gate.base
	}
	return "https://" + gate.Host
}

// get reads path (under the host's web address, such as api/v4/user) with
// host's credential. A 401 tries the other header style once, then one
// fresh credential; 502, 503 and 504 are retried twice for the owner's own
// clicks (gitLabUse has the wait of the others). The caller closes
// the body of a 2xx response; any other status is a *gitLabAPIError.
func (c *gitLabClient) get(ctx context.Context, gate glabGate, path string) (*http.Response, error) {
	tok, err := c.token(ctx, gate, nil)
	if err != nil {
		return nil, err
	}
	private, altTried, refreshed, transient := tok.private, false, false, 0
	for {
		resp, err := c.ask(ctx, c.gitLabBase(gate), path, tok.token, private)
		if err != nil {
			return nil, err
		}
		if resp.StatusCode >= 200 && resp.StatusCode < 300 {
			return resp, nil
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
		_ = resp.Body.Close()
		switch resp.StatusCode {
		case http.StatusUnauthorized:
			if !altTried {
				altTried, private = true, !private
				continue
			}
			if !refreshed {
				refreshed = true
				fresh, err := c.token(ctx, gate, tok)
				if err == nil && fresh.token != tok.token {
					tok, private = fresh, fresh.private
					continue
				}
			}
		case http.StatusBadGateway, http.StatusServiceUnavailable, http.StatusGatewayTimeout:
			if transient < gitLabTransient && !isByItself(ctx) {
				transient++
				select {
				case <-ctx.Done():
					return nil, ctx.Err()
				case <-time.After(min(c.retryDelay*time.Duration(transient), 2*time.Second)):
				}
				continue
			}
		}
		return nil, gitLabResponseError(resp.StatusCode, resp.Header)
	}
}

// send makes one GET. A transport error never carries its text: it can name
// the request, and the caller only needs to know GitLab was not reached.
func (c *gitLabClient) send(ctx context.Context, address, token string, private bool) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil) // #nosec G704 -- the origin's own GitLab host; a project that the owner names is checked and escaped.
	if err != nil {
		return nil, errors.New("invalid GitLab address")
	}
	req.Header.Set("Accept", "application/json")
	if private {
		req.Header.Set("PRIVATE-TOKEN", token)
	} else {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := c.http.Do(req) // #nosec G107 G704 -- the origin's own GitLab host, an escaped fixed endpoint.
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, &gitLabAPIError{}
	}
	return resp, nil
}

// source is the credential source that resolves for gate now, or "none".
func (c *gitLabClient) source(ctx context.Context, gate glabGate) string {
	tok, err := c.token(ctx, gate, nil)
	if err != nil {
		return gitLabAuthNone
	}
	return tok.source
}

// gitLabAPIBase is the web address of the GitLab behind remote: https on
// its host, or the remote's own scheme and port for https and for plain
// http on a loopback host (a local GitLab), so a token never crosses the
// network in clear.
func gitLabAPIBase(remote string) string {
	host, _, ok := parseRemote(remote)
	if !ok {
		return ""
	}
	if strings.Contains(host, ":") {
		host = "[" + host + "]" // an IPv6 address
	}
	u, err := url.Parse(strings.TrimSpace(remote))
	if err != nil || u.Host == "" {
		return "https://" + host
	}
	switch {
	case u.Scheme == "https":
		return "https://" + strings.ToLower(u.Host)
	case u.Scheme == "http" && gitLabLoopback(u.Hostname()):
		return "http://" + strings.ToLower(u.Host)
	}
	return "https://" + host
}

func gitLabLoopback(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// gitLabHostSettings are the saved GitLab hosts with their tokens, read
// when a credential is resolved.
func (m *Manager) gitLabHostSettings() []store.WebGitLabHost {
	cfg, err := m.store.Load()
	if err != nil {
		return nil
	}
	return cfg.WebSettings.GitLabHosts
}

const (
	maxGitLabHosts      = 32
	maxGitLabTokenBytes = 4096
)

// checkGitLabHosts refuses a settings change naming an invalid or repeated
// host, an unknown credential source or a token that cannot be one.
func checkGitLabHosts(list []GitLabHostPatch) error {
	if len(list) > maxGitLabHosts {
		return newError(http.StatusBadRequest, "at most %d GitLab hosts can be configured", maxGitLabHosts)
	}
	seen := make(map[string]bool, len(list))
	for _, h := range list {
		host := gitLabHostPort(h.Host)
		switch {
		case host == "":
			return newError(http.StatusBadRequest, "a GitLab host must be a host name such as gitlab.example.com, or gitlab.example.com:8443 when it has a port")
		case seen[host]:
			return newError(http.StatusBadRequest, "GitLab host %s is listed twice", host)
		case !validGitLabAuthSource(strings.ToLower(strings.TrimSpace(h.AuthSource))):
			return newError(http.StatusBadRequest, "auth_source must be auto, pat, env, gcm or glab")
		case len(h.Token) > maxGitLabTokenBytes || strings.ContainsFunc(strings.TrimSpace(h.Token), func(r rune) bool { return r <= ' ' || r == 0x7f }):
			return newError(http.StatusBadRequest, "a GitLab token must be one word of at most %d bytes", maxGitLabTokenBytes)
		}
		seen[host] = true
	}
	return nil
}

// mergeGitLabHosts is the stored list a checked change makes: a host keeps
// its saved token, even one this process cannot decrypt, unless the change
// brings a new one or clears it.
func mergeGitLabHosts(list []GitLabHostPatch, saved []store.WebGitLabHost) []store.WebGitLabHost {
	out := make([]store.WebGitLabHost, 0, len(list))
	for _, h := range list {
		next := store.WebGitLabHost{Host: gitLabHostPort(h.Host), AuthSource: strings.ToLower(strings.TrimSpace(h.AuthSource))}
		if next.AuthSource == "auto" {
			next.AuthSource = ""
		}
		switch tok := strings.TrimSpace(h.Token); {
		case tok != "":
			next.Token = tok
		case !h.ClearToken:
			for _, old := range saved {
				if old.Host == next.Host {
					next.Token, next.SealedToken, next.TokenError = old.Token, old.SealedToken, old.TokenError
				}
			}
		}
		out = append(out, next)
	}
	return out
}

// gitLabHostsView is the settings view of stored GitLab hosts: no tokens.
func gitLabHostsView(list []store.WebGitLabHost) []GitLabHostSetting {
	var out []GitLabHostSetting
	for _, h := range list {
		out = append(out, GitLabHostSetting{Host: h.Host, AuthSource: h.AuthSource, TokenPresent: h.Token != "", TokenError: h.TokenError})
	}
	return out
}
