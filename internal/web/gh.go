package web

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
)

// ghCLI runs the GitHub CLI for the features that poll GitHub; tests
// replace it with useGH.
type ghCLI struct {
	mu  sync.Mutex
	run func(ctx context.Context, dir string, args ...string) (string, error)
}

// useGH replaces the gh runner (tests).
func (m *Manager) useGH(run func(ctx context.Context, dir string, args ...string) (string, error)) {
	m.gh.mu.Lock()
	defer m.gh.mu.Unlock()
	m.gh.run = run
}

// runGH runs gh in dir with args through the runner in use.
func (m *Manager) runGH(ctx context.Context, dir string, args ...string) (string, error) {
	m.gh.mu.Lock()
	run := m.gh.run
	m.gh.mu.Unlock()
	if run == nil {
		run = runGH
	}
	return run(ctx, dir, args...)
}

// runGH runs gh without a shell or prompts, with glab's timeout; its output
// keeps the last glabOutputLimit bytes, the end of a long log.
func runGH(ctx context.Context, dir string, args ...string) (string, error) {
	bin, err := execpath.Resolve("gh")
	if err != nil {
		return "", fmt.Errorf("%w: %w", errGHMissing, err)
	}
	ctx, cancel := context.WithTimeout(ctx, glabTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...) // #nosec G204 G702 -- resolved gh, fixed subcommands, no shell.
	cmd.Dir, cmd.Env = dir, append(append(os.Environ(), "NO_COLOR=1", "GH_PROMPT_DISABLED=1", "GH_NO_UPDATE_NOTIFIER=1"), keyringEnv()...)
	cmd.WaitDelay = time.Second
	out := &tailBuffer{limit: glabOutputLimit}
	var stderr glabOutput
	cmd.Stdout, cmd.Stderr = out, &stderr
	if err := ended(cmd.Run()); err != nil {
		return "", fmt.Errorf("gh %s: %w: %s", args[0], err, strings.TrimSpace(clampText(stderr.buf.String(), 200)))
	}
	return out.String(), nil
}

// keyringEnv keeps a CLI that reads its token from the keyring (gh, glab)
// from starting a session bus of its own where none runs: godbus would run
// dbus-launch, whose daemon outlives the call, once for every run. Without
// a bus there is no keyring to read either, so nothing is lost.
func keyringEnv() []string {
	if os.Getenv("DBUS_SESSION_BUS_ADDRESS") != "" {
		return nil
	}
	for _, name := range []string{"bus", "dbus-session"} {
		if _, err := os.Stat(fmt.Sprintf("/run/user/%d/%s", os.Getuid(), name)); err == nil {
			return nil
		}
	}
	return []string{"DBUS_SESSION_BUS_ADDRESS=disabled:"}
}
