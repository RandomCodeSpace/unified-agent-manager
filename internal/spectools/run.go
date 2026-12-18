package spectools

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"slices"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"
)

// SetupTimeout bounds one setup command.
const SetupTimeout = 60 * time.Second

// setupTimeout is SetupTimeout; tests shorten it.
var setupTimeout = SetupTimeout

// stderrTailMax is how much of a setup command's error output is kept.
const stderrTailMax = 2048

// Setup modes.
const (
	ModeInit       = "init"
	ModeAddCopilot = "add_copilot"
)

// setupCommands are the only commands setup runs, by tool and mode.
var setupCommands = map[string]map[string][]string{
	SpecKit: {
		ModeInit:       strings.Fields(SpecKitInit),
		ModeAddCopilot: strings.Fields(SpecKitAddCopilot),
	},
	OpenSpec: {
		ModeInit: strings.Fields(OpenSpecInit),
	},
}

// ProblemCLIOutsidePath: the CLI is missing from UAM's PATH but the owner's
// login shell finds it, so UAM started with another PATH. Only an explicit
// check sets it, in place of ProblemCLIMissing.
const ProblemCLIOutsidePath = "cli_outside_path"

// CLIName is the command tool's CLI runs as, or "" for an unknown tool.
func CLIName(tool string) string {
	if argv := setupCommands[tool][ModeInit]; len(argv) > 0 {
		return argv[0]
	}
	return ""
}

// SetupCommand is the command setup runs for tool and mode, or false
// when the pair is not supported.
func SetupCommand(tool, mode string) ([]string, bool) {
	argv, ok := setupCommands[tool][mode]
	if !ok {
		return nil, false
	}
	return append([]string(nil), argv...), true
}

// SetupResult is the outcome of one setup command.
type SetupResult struct {
	OK         bool   `json:"ok"`
	ExitCode   int    `json:"exit_code"`
	StderrTail string `json:"stderr_tail"`
	// OrgError is why an org file stopped the setup before it ran.
	OrgError *OrgError `json:"org_error,omitempty"`
}

// ExecFunc runs argv in dir with env and returns its exit code and the end
// of its error output. A command that could not start or did not finish
// returns an error.
type ExecFunc func(ctx context.Context, dir string, env, argv []string) (exitCode int, stderrTail string, err error)

// RunSetup runs the setup command for tool and mode in dir, with no shell,
// within SetupTimeout, in toolEnv; a Spec Kit command other than init also
// gets SPECIFY_INIT_DIR=dir. run nil uses the process runner. Only an
// unsupported tool or mode returns an error; a command failure is reported
// in the result.
func RunSetup(ctx context.Context, dir, tool, mode string, run ExecFunc) (SetupResult, error) {
	argv, ok := SetupCommand(tool, mode)
	if !ok {
		return SetupResult{}, fmt.Errorf("unsupported setup %q for %q", mode, tool)
	}
	env := toolEnv()
	if tool == SpecKit && mode != ModeInit {
		env = SpecKitEnv(env, dir)
	}
	return runTool(ctx, dir, env, argv, run), nil
}

// runTool runs argv in dir with env, with no shell, within setupTimeout.
// run nil uses the process runner. A command failure is reported in the
// result.
func runTool(ctx context.Context, dir string, env, argv []string, run ExecFunc) SetupResult {
	if run == nil {
		run = execSetup
	}
	rctx, cancel := context.WithTimeout(ctx, setupTimeout)
	defer cancel()
	code, tail, err := run(rctx, dir, env, argv)
	if err != nil {
		msg := err.Error()
		if rctx.Err() != nil && ctx.Err() == nil {
			msg = fmt.Sprintf("%s did not finish within %s", argv[0], setupTimeout)
		}
		if tail != "" {
			msg = tail + "\n" + msg
		}
		return SetupResult{ExitCode: -1, StderrTail: lastBytes(msg, stderrTailMax)}
	}
	return SetupResult{OK: code == 0, ExitCode: code, StderrTail: tail}
}

// toolEnv is the environment spec-tool commands and the login-shell probe
// run with: the service's, less UAM's own variables, with OpenSpec's
// telemetry and update check off. Spec Kit has no telemetry. Generic
// settings such as DO_NOT_TRACK stay as the service has them, since other
// programs read them too.
func toolEnv() []string {
	env := slices.DeleteFunc(os.Environ(), func(kv string) bool {
		name, _, _ := strings.Cut(kv, "=")
		return strings.HasPrefix(name, "UAM_")
	})
	return OpenSpecOffline(env)
}

// OpenSpecOffline returns a copy of env with OpenSpec's telemetry and its
// update check off, whatever env set them to. The Copilot CLI gets it too,
// because OpenSpec's skills run the openspec CLI from a Thread's shell.
func OpenSpecOffline(env []string) []string {
	env = slices.DeleteFunc(slices.Clone(env), func(kv string) bool {
		name, _, _ := strings.Cut(kv, "=")
		return name == "OPENSPEC_TELEMETRY" || name == "OPENSPEC_NO_UPDATE_CHECK"
	})
	return append(env, "OPENSPEC_TELEMETRY=0", "OPENSPEC_NO_UPDATE_CHECK=1")
}

// execSetup runs argv as a process group, discarding its output and keeping
// the last stderrTailMax bytes of its error output.
func execSetup(ctx context.Context, dir string, env, argv []string) (int, string, error) {
	var stderr tailBuffer
	code, err := runGroup(ctx, dir, env, argv, nil, &stderr)
	return code, stderr.String(), err
}

// runGroup runs argv in its own process group with stdin closed and kills
// the whole group when it ends or ctx is done, so children that inherit the
// pipes do not outlive it. A non-zero exit is a code, not an error.
func runGroup(ctx context.Context, dir string, env, argv []string, stdout, stderr io.Writer) (int, error) {
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...) // #nosec G204 G702 -- fixed spec-tool commands, or the owner's executable $SHELL or /bin/sh with a validated name; no user text.
	cmd.Dir = dir
	cmd.Env = env
	cmd.Stdout, cmd.Stderr = stdout, stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error { return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL) }
	cmd.WaitDelay = time.Second
	if err := cmd.Start(); err != nil {
		return -1, err
	}
	err := cmd.Wait()
	_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	if ctx.Err() != nil {
		return -1, ctx.Err()
	}
	// A helper left in the background kept the output open past WaitDelay;
	// the command itself exited.
	if errors.Is(err, exec.ErrWaitDelay) && cmd.ProcessState != nil {
		return cmd.ProcessState.ExitCode(), nil
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		return exit.ExitCode(), nil
	}
	if err != nil {
		return -1, err
	}
	return 0, nil
}

// tailBuffer keeps the last stderrTailMax bytes written to it.
type tailBuffer struct{ b []byte }

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.b = append(t.b, p...)
	if len(t.b) > stderrTailMax {
		t.b = append(t.b[:0], t.b[len(t.b)-stderrTailMax:]...)
	}
	return len(p), nil
}

func (t *tailBuffer) String() string { return lastBytes(string(t.b), stderrTailMax) }

// lastBytes is the end of s, at most n bytes, starting on a whole rune.
func lastBytes(s string, n int) string {
	if len(s) > n {
		s = s[len(s)-n:]
	}
	for s != "" && !utf8.RuneStart(s[0]) {
		s = s[1:]
	}
	return s
}
