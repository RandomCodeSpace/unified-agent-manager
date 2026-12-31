package codehost

import (
	"context"
	"errors"
	"net/url"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// GitLab credential sources, in the order the automatic chain tries them.
const (
	sourcePAT  = "pat"
	sourceEnv  = "env"
	sourceGCM  = "gcm"
	sourceGlab = "glab"
	// SourceNone is a host without a credential.
	SourceNone = "none"
)

var sourceChain = []string{sourcePAT, sourceEnv, sourceGCM, sourceGlab}

// ValidSource reports whether s is a setting's auth_source.
func ValidSource(s string) bool {
	return s == "" || s == "auto" || slices.Contains(sourceChain, s)
}

// tokenTTL refreshes a resolved token before a one-hour OAuth token (Git
// Credential Manager) can expire.
const tokenTTL = 50 * time.Minute

// patPrefixes mark GitLab's own tokens, sent as PRIVATE-TOKEN; any
// other token (OAuth from GCM or glab) is sent as a Bearer token.
var patPrefixes = []string{"glpat-", "glptt-", "gldt-", "glrt-", "glcbt-"}

func privateToken(token string) bool {
	return slices.ContainsFunc(patPrefixes, func(p string) bool { return strings.HasPrefix(token, p) })
}

// ErrNoCredentials is what each noCredentials is.
var ErrNoCredentials = errors.New("no GitLab credentials")

// noCredentials says which sign-in is missing: that of a host, with its
// port when it has one of its own. It never names a token or its source's output.
type noCredentials struct{ host string }

func (e noCredentials) Error() string {
	return "no GitLab credentials for " + e.host + ". " + signInTo(e.host)
}

func (noCredentials) Is(err error) bool { return err == ErrNoCredentials }

func signInTo(host string) string {
	return "Run glab auth login --hostname " + host + ", add a token for " + host + " in Settings → Accounts, or set GITLAB_HOST and GITLAB_TOKEN"
}

// credential is a resolved credential. done is set while a resolve runs, so
// concurrent requests (and concurrent 401s) resolve once.
type credential struct {
	token, source, username string
	private                 bool
	fetchedAt               time.Time
	done                    chan struct{}
}

// hostSetting is the configured entry of host, with its port, or the default
// chain.
func (c *Client) hostSetting(host string) store.WebGitLabHost {
	for _, h := range c.hosts() {
		if h.Host == host {
			return h
		}
	}
	return store.WebGitLabHost{Host: host}
}

// token is the credential for r's host as glab knows it (Repo.SignIn): the
// cached one while fresh, else a new resolve. failed is a token GitLab refused: a
// newer cached token is returned as is, else the cache is resolved again,
// rejecting failed in Git Credential Manager first when it came from there.
func (c *Client) token(ctx context.Context, r Repo, failed *credential) (*credential, error) {
	host := r.SignIn()
	for {
		c.mu.Lock()
		e := c.credentials[host]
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
		if e != nil && c.now().Sub(e.fetchedAt) < c.tokenTTL && (failed == nil || e.token != failed.token) {
			c.mu.Unlock()
			return e, nil
		}
		if c.credentials == nil {
			c.credentials = make(map[string]*credential)
		}
		pending := &credential{done: make(chan struct{})}
		c.credentials[host] = pending
		c.mu.Unlock()

		if failed != nil && failed.source == sourceGCM {
			c.rejectGCM(ctx, r, failed)
		}
		resolved, err := c.resolve(ctx, r)

		c.mu.Lock()
		close(pending.done)
		if c.credentials[host] != pending {
			// Settings changed during resolution. Join the current lookup.
			c.mu.Unlock()
			failed = nil
			continue
		}
		if err != nil {
			// A failure is not cached: the next request resolves again.
			delete(c.credentials, host)
			c.mu.Unlock()
			return nil, err
		}
		resolved.fetchedAt = c.now()
		c.credentials[host] = resolved
		c.mu.Unlock()
		return resolved, nil
	}
}

// resolve walks the credential sources of r's host: its pinned one, else the
// chain.
func (c *Client) resolve(ctx context.Context, r Repo) (*credential, error) {
	host := r.SignIn()
	setting := c.hostSetting(host)
	sources := sourceChain
	if s := setting.AuthSource; s != "" && s != "auto" {
		sources = []string{s}
	}
	for _, source := range sources {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		var tok, user string
		switch source {
		case sourcePAT:
			tok = setting.Token
		case sourceEnv:
			if !c.envHost(host) {
				continue
			}
			tok = strings.TrimSpace(c.getenv("GITLAB_TOKEN"))
			if tok == "" {
				tok = strings.TrimSpace(c.getenv("GL_TOKEN"))
			}
		case sourceGCM:
			tok, user = c.fillGCM(ctx, r)
		case sourceGlab:
			tok = c.glabToken(ctx, host, r.Dir)
		}
		if tok != "" && !strings.ContainsAny(tok, "\r\n\x00") {
			return &credential{token: tok, source: source, username: user, private: privateToken(tok)}, nil
		}
	}
	return nil, noCredentials{host}
}

// envHost reports whether the environment's token may go to host: the
// GITLAB_HOST instance (gitlab.com when unset), as glab reads it, or a host
// configured in Settings, each with its port. Every other source is bound to its
// host already.
func (c *Client) envHost(host string) bool {
	want := "gitlab.com"
	if raw := c.getenv("GITLAB_HOST"); raw != "" {
		want = CleanHost(raw)
	}
	return host == want || slices.ContainsFunc(c.hosts(), func(h store.WebGitLabHost) bool { return h.Host == host })
}

// tokenVars are the token variables of the service's environment:
// glab reads the first three for any host, and resolve reads GL_TOKEN.
var tokenVars = []string{"GITLAB_TOKEN", "GITLAB_ACCESS_TOKEN", "OAUTH_TOKEN", "GL_TOKEN"}

// glabTokenEnv is what a glab call for host adds to the service's
// environment: the token variables emptied, which glab reads as unset,
// unless envHost lets the environment's token go to host.
func (c *Client) glabTokenEnv(host string) []string {
	if c.envHost(host) {
		return nil
	}
	return noTokens()
}

func noTokens() []string {
	env := make([]string, 0, len(tokenVars))
	for _, name := range tokenVars {
		env = append(env, name+"=")
	}
	return env
}

// glabSetting is key of the settings glab, at bin, has for host, or for all
// hosts when it is "". Reading them takes no token, so glab gets none.
func (c *Client) glabSetting(ctx context.Context, bin, dir, key, host string) string {
	args := []string{"config", "get", key}
	if host != "" {
		args = append(args, "--host", host)
	}
	out, err := c.helper(ctx, dir, "", append(glabEnv(), noTokens()...), bin, args...)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(out)
}

// credentialPlace is r's address as git names it to a credential helper: the
// API's, else that of the remote whose API glab puts on another host.
func credentialPlace(r Repo) string {
	scheme, host := "https", r.SignIn()
	if u, err := url.Parse(r.base); err == nil && u.Hostname() == r.Host {
		scheme, host = u.Scheme, u.Host
	}
	return "protocol=" + scheme + "\nhost=" + host + "\n"
}

func (c *Client) fillGCM(ctx context.Context, r Repo) (token, user string) {
	git, err := execpath.Resolve("git")
	if err != nil {
		return "", ""
	}
	out, err := c.helper(ctx, r.Dir, credentialPlace(r)+"\n", feature.GitCredentialEnv, git, "credential", "fill")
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
func (c *Client) rejectGCM(ctx context.Context, r Repo, failed *credential) {
	git, err := execpath.Resolve("git")
	if err != nil {
		return
	}
	helpers, err := c.helper(ctx, r.Dir, "", feature.GitCredentialEnv, git, "config", "--get-all", "credential.helper")
	if err != nil || !strings.Contains(helpers, "manager") {
		return
	}
	_, _ = c.helper(ctx, r.Dir, credentialPlace(r)+"username="+failed.username+"\npassword="+failed.token+"\n\n", feature.GitCredentialEnv, git, "credential", "reject")
}

// glabToken asks glab, when installed, for its token for host.
func (c *Client) glabToken(ctx context.Context, host, dir string) string {
	bin, err := c.lookPath("glab")
	if err != nil {
		return ""
	}
	env := append(glabEnv(), c.glabTokenEnv(host)...)
	if out, err := c.helper(ctx, dir, "", env, bin, "config", "get", "token", "--host", host); err == nil {
		// A sentence is one of glab's notices and no token.
		if out = strings.TrimSpace(out); out != "" && !strings.ContainsAny(out, " \t\r\n") {
			return out
		}
	}
	out, _ := c.helper(ctx, dir, "", env, bin, "auth", "status", "--hostname", host, "--show-token")
	for line := range strings.SplitSeq(out, "\n") {
		if _, tok, ok := strings.Cut(line, "Token: "); ok {
			return strings.TrimSpace(tok)
		}
	}
	return ""
}

// source is the source of the credential that resolves for r's host now, or
// SourceNone.
func (r Repo) source(ctx context.Context) string {
	if r.c == nil {
		return SourceNone
	}
	tok, err := r.c.token(ctx, r, nil)
	if err != nil {
		return SourceNone
	}
	return tok.source
}
