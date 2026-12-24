package codehost

import (
	"bytes"
	"cmp"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// Timeout is the limit of one request and of one run of a program.
const Timeout = 20 * time.Second

const outputLimit = 1 << 20

// ErrNoCLI is a gh or glab that is not where uam looks for it.
var ErrNoCLI = errors.New("the program of the host is not installed")

type noCLI string

func (e noCLI) Error() string { return string(e) }

func (noCLI) Is(err error) bool { return err == ErrNoCLI }

// GH runs gh in dir, without a shell or prompts. Of a long output it gives the
// end.
func (c *Client) GH(ctx context.Context, dir string, args ...string) (string, error) {
	return c.gh(ctx, dir, args...)
}

// cli runs the program of r's host, gh or glab, in r's folder. glab gets the
// token of the service's environment only for the host it is for.
func (r Repo) cli(ctx context.Context, args ...string) (string, error) {
	return r.commands()(ctx, args...)
}

// commands gives cli for later. Whether glab gets the token is decided now: a change of
// the settings before the run does not give it another one.
func (r Repo) commands() func(ctx context.Context, args ...string) (string, error) {
	if r.c == nil {
		return func(context.Context, ...string) (string, error) { return "", ErrNoHost }
	}
	if r.GitHub() {
		return func(ctx context.Context, args ...string) (string, error) { return r.c.gh(ctx, r.Dir, args...) }
	}
	env := r.c.glabTokenEnv(r.SignIn())
	return func(ctx context.Context, args ...string) (string, error) { return r.c.glab(ctx, r.Dir, env, args...) }
}

func runGH(ctx context.Context, dir string, args ...string) (string, error) {
	bin, err := execpath.Resolve("gh")
	if err != nil {
		return "", fmt.Errorf("%w: %w", noCLI("gh is not installed"), err)
	}
	ctx, cancel := context.WithTimeout(ctx, Timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...) // #nosec G204 G702 -- resolved gh, fixed subcommands, no shell.
	cmd.Dir, cmd.Env = dir, append(append(os.Environ(), "NO_COLOR=1", "GH_PROMPT_DISABLED=1", "GH_NO_UPDATE_NOTIFIER=1"), keyringEnv()...)
	cmd.WaitDelay = time.Second
	out := &feature.Tail{Limit: outputLimit}
	var stderr output
	cmd.Stdout, cmd.Stderr = out, &stderr
	if err := feature.Ended(cmd.Run()); err != nil {
		return "", fmt.Errorf("gh %s: %w: %s", args[0], err, strings.TrimSpace(feature.Clamp(stderr.buf.String(), 200)))
	}
	return out.String(), nil
}

// runGlab runs the glab that the reads take a sign-in from, and not only one in
// the system's folders: glab is often installed for one user.
func (c *Client) runGlab(ctx context.Context, dir string, env []string, args ...string) (string, error) {
	bin, err := c.lookPath("glab")
	if err != nil {
		return "", noCLI("UAM needs glab on its PATH")
	}
	ctx, cancel := context.WithTimeout(ctx, Timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, args...) // #nosec G204 -- glab from the client's lookup, fixed subcommands, no shell.
	cmd.Dir, cmd.Env = dir, append(append(os.Environ(), glabEnv()...), env...)
	cmd.WaitDelay = time.Second
	var out, stderr output
	cmd.Stdout, cmd.Stderr = &out, &stderr
	if err := feature.Ended(cmd.Run()); err != nil {
		return "", fmt.Errorf("glab %s: %w: %s", args[0], err, feature.Clamp(feature.RedactLog(glabWords(stderr.buf.String())), 300))
	}
	if out.exceeded {
		return "", errors.New("glab's answer was too long")
	}
	return out.buf.String(), nil
}

// glabWords is the reason of a failed run in what glab wrote. glab sets it below
// a line ERROR and cuts it into lines as wide as a terminal; without that line,
// as of an older glab, it is the last one.
func glabWords(stderr string) string {
	var words []string
	boxed := false
	for line := range strings.Lines(stderr) {
		switch line = strings.TrimSpace(line); {
		case line == "ERROR":
			boxed, words = true, nil
		case line != "" && boxed:
			words = append(words, line)
		case line != "":
			words = []string{line}
		}
	}
	return cmp.Or(strings.Join(words, " "), "no reason given")
}

// glabEnv keeps a run of glab to what it is asked: glab otherwise also reports
// the run and looks for a newer version of itself, at every start.
func glabEnv() []string {
	return append([]string{"NO_COLOR=1", "GLAB_SEND_TELEMETRY=false", "GLAB_CHECK_UPDATE=false"}, keyringEnv()...)
}

// runHelper runs a credential helper without a shell, its output
// bounded. Its output can hold a token: callers never log or return it. What it
// says on stderr counts only when there is nothing else: glab auth status
// answers there, and each glab command can add a notice, as of its new version.
func runHelper(ctx context.Context, dir, stdin string, env []string, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, Timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...) // #nosec G204 -- resolved git or glab, fixed argv, no shell.
	cmd.Dir, cmd.Env = dir, append(os.Environ(), env...)
	cmd.WaitDelay = time.Second
	cmd.Stdin = strings.NewReader(stdin)
	var out, stderr output
	cmd.Stdout, cmd.Stderr = &out, &stderr
	err := feature.Ended(cmd.Run())
	if out.buf.Len() == 0 {
		out = stderr
	}
	if out.exceeded {
		err = errors.New("credential helper output limit exceeded")
	}
	return out.buf.String(), err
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

// output is what a program says, up to outputLimit bytes.
type output struct {
	buf      bytes.Buffer
	exceeded bool
}

func (b *output) Write(p []byte) (int, error) {
	n := len(p)
	remaining := outputLimit - b.buf.Len()
	if n > remaining {
		b.exceeded = true
		p = p[:remaining]
	}
	_, _ = b.buf.Write(p)
	return n, nil
}
