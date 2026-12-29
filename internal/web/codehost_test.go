package web

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

// TestMain keeps every test of the package away from the machine's GitLab
// credentials: no token in the environment and no git credential helper.
func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == BundleCommand {
		os.Exit(testBundler())
	}
	for _, name := range []string{"GITLAB_TOKEN", "GL_TOKEN", "GITLAB_HOST"} {
		_ = os.Unsetenv(name)
	}
	_ = os.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	_ = os.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	// On a Mac the temporary folder is a link, and uam names real paths.
	if dir, err := filepath.EvalSymlinks(os.TempDir()); err == nil {
		_ = os.Setenv("TMPDIR", dir)
	}
	startSaveRetry = 50 * time.Millisecond
	// A test runs the passes itself: one of the loops' own would come in
	// between on a machine that is slow enough.
	gitLabFirstPass, gitHubFirstPass = time.Hour, time.Hour
	_, _ = nullable()
	os.Exit(m.Run())
}

// gitLabClient is a codehost.Client whose machine the test says: it can change each
// field also while a Manager uses the client.
type gitLabClient struct {
	*codehost.Client
	hosts     func() []store.WebGitLabHost
	count     func(name string)
	now       func() time.Time
	getenv    func(name string) string
	lookPath  func(name string) (string, error)
	git       func(ctx context.Context, dir string, args ...string) (string, error)
	run       func(ctx context.Context, dir, stdin string, env []string, name string, args ...string) (string, error)
	transport http.RoundTripper

	mu   sync.Mutex
	gh   func(ctx context.Context, dir string, args ...string) (string, error)
	glab func(ctx context.Context, dir string, env []string, args ...string) (string, error)
}

// newGitLabClient is a client on a machine without a program or a credential.
func newGitLabClient() *gitLabClient {
	a := &gitLabClient{
		hosts:     func() []store.WebGitLabHost { return nil },
		count:     func(string) {},
		now:       time.Now,
		getenv:    func(string) string { return "" },
		lookPath:  func(string) (string, error) { return "", errors.New("not installed") },
		git:       gitText,
		transport: http.DefaultTransport,
	}
	a.run = func(context.Context, string, string, []string, string, ...string) (string, error) {
		return "", errors.New("no credential helper")
	}
	a.Client = codehost.New(codehost.Options{
		Hosts:    func() []store.WebGitLabHost { return a.hosts() },
		Count:    func(name string) { a.count(name) },
		Git:      func(ctx context.Context, dir string, args ...string) (string, error) { return a.git(ctx, dir, args...) },
		Now:      func() time.Time { return a.now() },
		Getenv:   func(name string) string { return a.getenv(name) },
		LookPath: func(name string) (string, error) { return a.lookPath(name) },
		Helper: func(ctx context.Context, dir, stdin string, env []string, name string, args ...string) (string, error) {
			return a.run(ctx, dir, stdin, env, name, args...)
		},
		GH: func(ctx context.Context, dir string, args ...string) (string, error) {
			a.mu.Lock()
			run := a.gh
			a.mu.Unlock()
			if run == nil {
				return "", codehost.ErrNoCLI
			}
			return run(ctx, dir, args...)
		},
		Glab: func(ctx context.Context, dir string, env []string, args ...string) (string, error) {
			a.mu.Lock()
			run := a.glab
			a.mu.Unlock()
			if run == nil {
				return "", codehost.ErrNoCLI
			}
			return run(ctx, dir, env, args...)
		},
		Transport:  codehosttest.RoundTrip(func(r *http.Request) (*http.Response, error) { return a.transport.RoundTrip(r) }),
		RetryDelay: time.Millisecond,
	})
	return a
}

// gitLabTestClient reads srv, whatever host it is asked for, with a token from
// GITLAB_TOKEN.
func gitLabTestClient(srv *httptest.Server) *gitLabClient {
	a := newGitLabClient()
	a.transport = codehosttest.To(srv)
	a.getenv = func(name string) string {
		return map[string]string{"GITLAB_TOKEN": codehosttest.Token, "GITLAB_HOST": codehosttest.Host}[name]
	}
	return a
}

// gitLabClients are the clients that the tests gave to a Manager, until each test ends.
var gitLabClients sync.Map // *Manager -> *gitLabClient

// useGitLab has m ask GitLab and GitHub through a. It keeps the programs that a test
// gave m before.
func (m *Manager) useGitLab(t testing.TB, a *gitLabClient) {
	if old, ok := gitLabClients.Load(m); ok {
		old := old.(*gitLabClient)
		old.mu.Lock()
		gh, glab := old.gh, old.glab
		old.mu.Unlock()
		a.mu.Lock()
		if a.gh == nil {
			a.gh = gh
		}
		if a.glab == nil {
			a.glab = glab
		}
		a.mu.Unlock()
	}
	gitLabClients.Store(m, a)
	t.Cleanup(func() { gitLabClients.Delete(m) })
	m.host = a.Client
}

// testClient is m's client that a test can change, made when m has its own.
func (m *Manager) testClient(t testing.TB) *gitLabClient {
	if a, ok := gitLabClients.Load(m); ok {
		return a.(*gitLabClient)
	}
	a := newGitLabClient()
	a.hosts, a.count, a.now = m.gitLabHostSettings, m.count, m.now
	m.useGitLab(t, a)
	return a
}

// useGH replaces the gh that m runs.
func (m *Manager) useGH(t testing.TB, run func(ctx context.Context, dir string, args ...string) (string, error)) {
	a := m.testClient(t)
	a.mu.Lock()
	defer a.mu.Unlock()
	a.gh = run
}

// useGlab replaces the glab that m runs.
func (m *Manager) useGlab(t testing.TB, run func(ctx context.Context, dir string, env []string, args ...string) (string, error)) {
	a := m.testClient(t)
	a.mu.Lock()
	defer a.mu.Unlock()
	a.glab = run
}

// glabGate is the project of a fake GitLab, with the client that asks it.
type glabGate struct {
	codehost.Repo
	api *gitLabClient
	git *codehosttest.GitLab
}

// gitLabClientFake is the project of a GitLab with answers.
func gitLabClientFake(t *testing.T, answers map[string]codehosttest.Answer) glabGate {
	t.Helper()
	git := codehosttest.New(t, answers)
	api := gitLabTestClient(git.Server)
	repo := api.At(t.Context(), codehosttest.Host)
	repo.Path, repo.Dir = codehosttest.Path, t.TempDir()
	return glabGate{Repo: repo, api: api, git: git}
}

// gitLabCalls lists the API endpoints gate's fake GitLab served, one a line.
func gitLabCalls(gate glabGate) string { return gate.git.Calls() }

func glabTestGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	c := exec.Command("git", args...)
	c.Dir = dir
	b, err := c.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v: %s: %v", args, b, err)
	}
	return strings.TrimSpace(string(b))
}

func glabTestRepo(t *testing.T, remote string) string {
	t.Helper()
	dir := t.TempDir()
	glabTestGit(t, dir, "init", "-b", "main")
	glabTestGit(t, dir, "config", "user.email", "fixture@example.com")
	glabTestGit(t, dir, "config", "user.name", "Fixture")
	glabTestGit(t, dir, "remote", "add", "origin", remote)
	return dir
}

// countGlab gives m's machine a glab whose configuration has every GitLab below the
// folder subfolder, and counts its runs.
func countGlab(t *testing.T, m *Manager, subfolder string) *atomic.Int32 {
	t.Helper()
	var runs atomic.Int32
	api := newGitLabClient()
	api.lookPath = func(name string) (string, error) { return name, nil }
	api.run = func(_ context.Context, _, _ string, _ []string, name string, args ...string) (string, error) {
		if name != "glab" {
			return "", errors.New("no credential helper")
		}
		runs.Add(1)
		if len(args) > 2 && args[2] == "subfolder" {
			return subfolder, nil
		}
		return "", nil
	}
	m.useGitLab(t, api)
	return &runs
}
