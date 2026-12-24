// Package codehost asks GitLab and GitHub about a repository.
//
// The service has one Client. Client.Repo gives the Repo that a folder's origin
// names, on either host, and a Repo answers questions. The package knows where a
// GitLab is and who may sign in there (repo.go, address.go, auth.go), how often
// uam may ask it (budget.go), which answers still count (request.go) and how the
// programs gh and glab run (cli.go). It reads and merges the merge and pull requests
// (requests.go, reviews.go, state.go). The other questions are about issues
// (issues.go), what happened in a repository (events.go), pipelines and their failed
// jobs (pipelines.go, failure.go), the runs of GitHub Actions (actions.go) and the
// sign-in itself (status.go).
//
// It knows no Thread and no Project, saves nothing and never decides when to ask:
// the monitor, the loops and the routines of internal/web do that. What uam asks
// by itself, and not for a click of the owner, has a context of ByItself.
//
// Client.mu guards all that a Client remembers. It is held for no request, no
// program and no function of Options but Now and Count: these two must be fast and
// must not use the Client.
package codehost

import (
	"cmp"
	"context"
	"net/http"
	"os"
	"os/exec"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// Options are what a Client gets from the service.
type Options struct {
	// Hosts are the saved GitLab hosts with their tokens, read when a credential
	// is resolved.
	Hosts func() []store.WebGitLabHost
	// Count adds one to the number name of the session stats. It must be fast and must
	// not use the Client, whose lock can be held.
	Count func(name string)
	// Git runs a git command in dir that only reads, and gives its output.
	Git func(ctx context.Context, dir string, args ...string) (string, error)

	// The rest is the machine's own when it is nil or 0. Tests give it.

	// Now is under the same rule as Count.
	Now func() time.Time
	// GH and Glab run a command of gh and glab in dir, Glab with env added to the
	// service's environment.
	GH   func(ctx context.Context, dir string, args ...string) (string, error)
	Glab func(ctx context.Context, dir string, env []string, args ...string) (string, error)
	// Helper runs a program that knows a credential or an address: git, glab or
	// ssh, with args in dir, stdin on its standard input and env added to the
	// service's environment.
	Helper    func(ctx context.Context, dir, stdin string, env []string, name string, args ...string) (string, error)
	LookPath  func(name string) (string, error)
	Getenv    func(name string) string
	Transport http.RoundTripper
	// RetryDelay is the wait before a request is made again that a proxy could not
	// pass on.
	RetryDelay time.Duration
}

// Client asks GitLab over HTTP, with a credential for each host (auth.go) and one
// budget for each GitLab (budget.go), and runs gh and glab.
type Client struct {
	hosts      func() []store.WebGitLabHost
	count      func(name string)
	git        func(ctx context.Context, dir string, args ...string) (string, error)
	now        func() time.Time
	gh         func(ctx context.Context, dir string, args ...string) (string, error)
	glab       func(ctx context.Context, dir string, env []string, args ...string) (string, error)
	helper     func(ctx context.Context, dir, stdin string, env []string, name string, args ...string) (string, error)
	lookPath   func(name string) (string, error)
	getenv     func(name string) string
	http       *http.Client
	retryDelay time.Duration
	tokenTTL   time.Duration

	mu sync.Mutex
	// credentials are the resolved ones and signInWaits the ends of the waits after
	// none was found (LacksSignIn), both by the host of the sign-in.
	credentials map[string]*credential
	signInWaits map[string]time.Time
	sites       map[string]glabSite
	// found is the project that each origin was found to be (Find).
	found map[string]lookup
	known map[string]kept
	// refused is what GitLab refused last.
	refused map[string]refusal
	// reading are the questions that are asked now, closed at the answer.
	reading map[string]chan struct{}
	// uses is what uam asked each GitLab, by the host of its API.
	uses map[string]*use
}

// New is a Client with o.
func New(o Options) *Client {
	c := &Client{
		hosts: o.Hosts, count: o.Count, git: o.Git, now: o.Now, gh: o.GH, glab: o.Glab,
		helper: o.Helper, lookPath: o.LookPath, getenv: o.Getenv,
		http:       &http.Client{Transport: o.Transport, CheckRedirect: sameHostRedirect},
		retryDelay: cmp.Or(o.RetryDelay, 250*time.Millisecond), tokenTTL: tokenTTL,
	}
	if c.hosts == nil {
		c.hosts = func() []store.WebGitLabHost { return nil }
	}
	if c.count == nil {
		c.count = func(string) {}
	}
	if c.now == nil {
		c.now = time.Now
	}
	if c.gh == nil {
		c.gh = runGH
	}
	if c.glab == nil {
		c.glab = c.runGlab
	}
	if c.helper == nil {
		c.helper = runHelper
	}
	if c.lookPath == nil {
		c.lookPath = exec.LookPath
	}
	if c.getenv == nil {
		c.getenv = os.Getenv
	}
	if o.Transport == nil {
		transport := http.DefaultTransport.(*http.Transport).Clone()
		transport.ForceAttemptHTTP2 = true
		transport.MaxIdleConnsPerHost = 8
		transport.IdleConnTimeout = 90 * time.Second
		c.http.Transport = transport
	}
	return c
}

// Forget drops all that c read, so changed GitLab settings apply at once: the
// credentials, the addresses, the kept answers and the waits after an error.
func (c *Client) Forget() {
	c.mu.Lock()
	defer c.mu.Unlock()
	clear(c.credentials)
	clear(c.signInWaits)
	clear(c.sites)
	clear(c.found)
	clear(c.known)
	clear(c.refused)
	for _, use := range c.uses {
		use.fails, use.rest = 0, time.Time{}
	}
}

// Recheck is for the owner's look at the sign-in: glab's configuration, which may
// have changed, is read again, each project is looked for again at the address it
// gives, and what waits after a refusal or for a sign-in waits no more.
func (c *Client) Recheck() {
	c.mu.Lock()
	defer c.mu.Unlock()
	clear(c.signInWaits)
	clear(c.sites)
	clear(c.found)
	clear(c.refused)
}

// RetryRefused has all that GitLab refused asked again: the owner looks.
func (c *Client) RetryRefused() {
	c.mu.Lock()
	defer c.mu.Unlock()
	clear(c.refused)
}

// signInWait is how long uam by itself leaves a host alone for which it found no
// credentials, so that no credential helper starts each minute. The owner's
// refresh, check of the access and save of the settings end it.
const signInWait = 10 * time.Minute

// LacksSignIn reports whether the wait of host lasts (NoteNoSignIn).
func (c *Client) LacksSignIn(host string) bool { return c.lacksSignIn(host, c.now()) }

func (c *Client) lacksSignIn(host string, now time.Time) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.signInWaits[host].After(now)
}

// NoteNoSignIn has uam by itself leave host, that of a sign-in (Repo.SignIn),
// alone for signInWait, unless it does already. at is when the search for the sign-in
// began.
func (c *Client) NoteNoSignIn(host string, at time.Time) {
	if host == "" {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.signInWaits[host].After(at) {
		return
	}
	if c.signInWaits == nil {
		c.signInWaits = make(map[string]time.Time)
	}
	c.signInWaits[host] = at.Add(signInWait)
}

// RetrySignIn ends the wait of host, or with "" that of each host.
func (c *Client) RetrySignIn(host string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if host == "" {
		clear(c.signInWaits)
		return
	}
	delete(c.signInWaits, host)
}
