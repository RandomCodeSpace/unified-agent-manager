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
		return "", err
	}
	ctx, cancel := context.WithTimeout(ctx, glabTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...) // #nosec G204 -- resolved gh, fixed subcommands, no shell.
	cmd.Dir, cmd.Env = dir, append(os.Environ(), "NO_COLOR=1", "GH_PROMPT_DISABLED=1", "GH_NO_UPDATE_NOTIFIER=1")
	cmd.WaitDelay = time.Second
	out := &tailBuffer{limit: glabOutputLimit}
	var stderr glabOutput
	cmd.Stdout, cmd.Stderr = out, &stderr
	if err := cmd.Run(); err != nil {
		return "", fmt.Errorf("gh %s: %w: %s", args[0], err, strings.TrimSpace(clampText(stderr.buf.String(), 200)))
	}
	return out.String(), nil
}
