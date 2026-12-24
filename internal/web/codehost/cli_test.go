package codehost

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/codehost/codehosttest"
)

// glab runs from where the sign-in is read with it: the service's PATH, which
// can be a folder of one user.
func TestRunGlabFromThePath(t *testing.T) {
	t.Parallel()
	c := New(Options{})
	c.lookPath = notInstalled
	if _, err := c.runGlab(t.Context(), t.TempDir(), nil, "mr", "merge"); !errors.Is(err, ErrNoCLI) || err.Error() != "UAM needs glab on its PATH" {
		t.Fatalf("without glab: %v", err)
	}
	bin := filepath.Join(t.TempDir(), "glab")
	writeProgram(t, bin, "#!/bin/sh\n[ \"$2\" = rebase ] && { echo no rights >&2; exit 1; }\necho \"$GLAB_CHECK_UPDATE $GITLAB_TOKEN $*\"\n")
	c.lookPath = func(string) (string, error) { return bin, nil }
	if out, err := c.runGlab(t.Context(), t.TempDir(), []string{"GITLAB_TOKEN=x"}, "mr", "merge", "5"); err != nil || out != "false x mr merge 5\n" {
		t.Fatalf("glab = %q, %v", out, err)
	}
	if _, err := c.runGlab(t.Context(), t.TempDir(), nil, "mr", "rebase", "5"); err == nil || !strings.Contains(err.Error(), "no rights") {
		t.Fatalf("a refused rebase: %v", err)
	}
}

// An answer that is cut is no answer, and what glab says of a failure can name
// the credential it used.
func TestRunGlabLongAnswerAndCredentials(t *testing.T) {
	t.Parallel()
	c := New(Options{})
	bin := filepath.Join(t.TempDir(), "glab")
	writeProgram(t, bin, "#!/bin/sh\n[ \"$1\" = mr ] && { echo 'Get https://oauth2:fake-word@git.corp.example/api/v4: PRIVATE-TOKEN: "+codehosttest.Token+" is refused' >&2; exit 1; }\nhead -c 1048577 /dev/zero\n")
	c.lookPath = func(string) (string, error) { return bin, nil }
	if out, err := c.runGlab(t.Context(), t.TempDir(), nil, "issue", "list"); out != "" || err == nil || err.Error() != "glab's answer was too long" {
		t.Errorf("a long answer = %d bytes, %v", len(out), err)
	}
	_, err := c.runGlab(t.Context(), t.TempDir(), nil, "mr", "merge")
	if err == nil || !strings.Contains(err.Error(), "is refused") || strings.Contains(err.Error(), codehosttest.Token) || strings.Contains(err.Error(), "fake-word") {
		t.Errorf("a refusal = %v", err)
	}
}

// Where no session bus runs, gh is told not to start one.
func TestKeyringEnv(t *testing.T) {
	t.Setenv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/x")
	if got := keyringEnv(); got != nil {
		t.Fatalf("with a bus address: %q", got)
	}
	t.Setenv("DBUS_SESSION_BUS_ADDRESS", "")
	_, bus := os.Stat(fmt.Sprintf("/run/user/%d/bus", os.Getuid()))
	_, session := os.Stat(fmt.Sprintf("/run/user/%d/dbus-session", os.Getuid()))
	if got := keyringEnv(); (bus != nil && session != nil) != slices.Equal(got, []string{"DBUS_SESSION_BUS_ADDRESS=disabled:"}) {
		t.Fatalf("keyringEnv() = %q with bus %v, session %v", got, bus, session)
	}
}

// A command that waits runs with the sign-in that was decided as it was made, also when
// the owner adds its host to the settings in the meantime.
func TestCommandsKeepTheirSignIn(t *testing.T) {
	t.Parallel()
	var hosts []store.WebGitLabHost
	var env []string
	c := New(Options{
		Hosts:  func() []store.WebGitLabHost { return hosts },
		Getenv: func(name string) string { return map[string]string{"GITLAB_HOST": "gitlab.com"}[name] },
		Glab: func(_ context.Context, _ string, with []string, _ ...string) (string, error) {
			env = with
			return "", nil
		},
	})
	r := Repo{Host: "git.corp.example", Path: "team/app", c: c}
	run := r.commands()
	hosts = []store.WebGitLabHost{{Host: r.Host}}
	if _, err := run(t.Context(), "mr", "merge", "5"); err != nil || !slices.Equal(env, noTokens()) {
		t.Fatalf("the waiting command got %q, %v", env, err)
	}
	if _, err := r.cli(t.Context(), "mr", "merge", "5"); err != nil || len(env) != 0 {
		t.Fatalf("a new command got %q, %v", env, err)
	}
}
