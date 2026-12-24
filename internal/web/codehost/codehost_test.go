package codehost

import (
	"context"
	"errors"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

// TestMain keeps every test of the package away from the machine's GitLab
// credentials: no token in the environment and no git credential helper.
func TestMain(m *testing.M) {
	for _, name := range []string{"GITLAB_TOKEN", "GL_TOKEN", "GITLAB_HOST"} {
		_ = os.Unsetenv(name)
	}
	_ = os.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	_ = os.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	os.Exit(m.Run())
}

func noErr(tb testing.TB, err error) {
	tb.Helper()
	if err != nil {
		tb.Fatal(err)
	}
}

// writeProgram writes an executable file that the test can run at once. A process
// that another test starts holds each open file until its own exec, and Linux does
// not run a file that is open for writing. Go holds ForkLock while it starts one.
func writeProgram(tb testing.TB, path, text string) {
	tb.Helper()
	syscall.ForkLock.RLock()
	err := os.WriteFile(path, []byte(text), 0o700) // #nosec G306 -- the test runs it.
	syscall.ForkLock.RUnlock()
	noErr(tb, err)
}

func notInstalled(string) (string, error) { return "", errors.New("not installed") }

func runGit(ctx context.Context, dir string, args ...string) (string, error) {
	c := exec.CommandContext(ctx, "git", args...)
	c.Dir = dir
	out, err := c.Output()
	return string(out), err
}

func newClock() *codehosttest.Clock {
	return codehosttest.NewClock(time.Date(2026, 3, 2, 9, 0, 0, 0, time.UTC))
}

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

// tools has c find glab and ssh, which answer as said says.
func tools(said map[string]string) func(c *Client) {
	return func(c *Client) {
		c.lookPath = func(name string) (string, error) { return name, nil }
		c.helper = func(_ context.Context, _, _ string, _ []string, name string, args ...string) (string, error) {
			if out, ok := said[name+" "+strings.Join(args, " ")]; ok {
				return out, nil
			}
			return "", errors.New("not said")
		}
	}
}

// gitLabTestClient reads srv, whatever host it is asked for, with a token from
// GITLAB_TOKEN and no credential helpers.
func gitLabTestClient(srv *httptest.Server) *Client {
	return New(Options{
		Transport: codehosttest.To(srv), RetryDelay: time.Millisecond, Git: runGit,
		Getenv: func(name string) string {
			return map[string]string{"GITLAB_TOKEN": codehosttest.Token, "GITLAB_HOST": "gitlab.example.com"}[name]
		},
		LookPath: notInstalled,
		Helper: func(context.Context, string, string, []string, string, ...string) (string, error) {
			return "", errors.New("no credential helper")
		},
	})
}

// gitLabFakes are the fakes that gitLabClientFake made, by client.
var gitLabFakes sync.Map // *Client -> *codehosttest.GitLab

// gitLabClientFake is the project of a GitLab with answers.
func gitLabClientFake(t *testing.T, answers map[string]codehosttest.Answer) Repo {
	t.Helper()
	git := codehosttest.New(t, answers)
	api := gitLabTestClient(git.Server)
	gitLabFakes.Store(api, git)
	t.Cleanup(func() { gitLabFakes.Delete(api) })
	return Repo{Host: codehosttest.Host, Path: codehosttest.Path, Dir: t.TempDir(), c: api}
}

// gitLabCalls lists the API endpoints gate's fake GitLab served, one a line.
func gitLabCalls(gate Repo) string {
	git, ok := gitLabFakes.Load(gate.c)
	if !ok {
		return ""
	}
	return git.(*codehosttest.GitLab).Calls()
}
