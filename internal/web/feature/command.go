package feature

import (
	"errors"
	"os"
	"os/exec"
	"slices"
	"strings"
	"syscall"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/execpath"
)

// ShellNames are the shells uam knows to read a script as sh does.
var ShellNames = []string{"sh", "bash", "rbash", "dash", "zsh", "ksh"}

// CommitMark starts the GIT_REFLOG_ACTION that uam puts before an agent's git
// commit in a repository on GitLab: so the reflog names the Thread of the commit.
const CommitMark = "uam-commit:"

// Shell is the shell that runs the owner's commands: $SHELL when it is an
// absolute path to an executable, else FallbackShell.
func Shell() (string, error) {
	if shell := os.Getenv("SHELL"); execpath.ValidateAbsoluteExecutable(shell) == nil {
		return shell, nil
	}
	return FallbackShell()
}

// FallbackShell is bash, else sh, from fixed system directories.
func FallbackShell() (string, error) {
	if bash, err := execpath.Resolve("bash"); err == nil {
		return bash, nil
	}
	return execpath.Resolve("sh")
}

// Environ is the service's environment less uam's own variables, some of
// which are keys, for the commands uam runs.
func Environ() []string {
	return slices.DeleteFunc(os.Environ(), func(kv string) bool { return strings.HasPrefix(kv, "UAM_") })
}

// CommandEnv is Environ for the commands uam runs without a terminal, with
// git and pagers kept from prompting.
func CommandEnv() []string {
	return append(Environ(), "GIT_TERMINAL_PROMPT=0", "GIT_PAGER=cat", "PAGER=cat", "NO_COLOR=1", "TERM=dumb", "GH_PROMPT_DISABLED=1")
}

// GitCredentialEnv never lets a credential helper prompt: no terminal, no
// askpass program, and Git Credential Manager non-interactive.
var GitCredentialEnv = []string{"GIT_TERMINAL_PROMPT=0", "GCM_INTERACTIVE=never", "GIT_ASKPASS="}

// IsDir reports whether a server-known dir is an existing directory.
func IsDir(dir string) bool {
	info, err := os.Stat(dir) // #nosec G703 -- dir is a server-known project/worktree directory or a directory reported by the shell on fd 3.
	return err == nil && info.IsDir()
}

// ExitCode is a command's exit status, or 128 plus the signal that ended it,
// as shells report it.
func ExitCode(state *os.ProcessState) int {
	if state == nil {
		return -1
	}
	if status, ok := state.Sys().(syscall.WaitStatus); ok && status.Signaled() {
		return 128 + int(status.Signal())
	}
	return state.ExitCode()
}

// KeepTail is buf with p added at its end, cut to the last limit bytes. It
// reuses buf's memory.
func KeepTail(buf, p []byte, limit int) []byte {
	if len(p) >= limit {
		return append(buf[:0], p[len(p)-limit:]...)
	}
	if over := len(buf) + len(p) - limit; over > 0 {
		buf = buf[:copy(buf, buf[over:])]
	}
	return append(buf, p...)
}

// Ended is the outcome of a command with a WaitDelay. A command that did its
// work is no failure because something it started in the background, such as
// a helper of a commit hook, still holds its output open. That output can miss
// its end, so git's answers that decide what is kept go by the core's runGit,
// which does not use this.
func Ended(err error) error {
	if errors.Is(err, exec.ErrWaitDelay) {
		return nil // only after a successful exit
	}
	return err
}

// Tail keeps the last Limit bytes written to it.
type Tail struct {
	buf   []byte
	Limit int
}

func (t *Tail) Write(p []byte) (int, error) {
	t.buf = KeepTail(t.buf, p, t.Limit)
	return len(p), nil
}

// Full reports whether it holds Limit bytes, so that there can have been more.
func (t *Tail) Full() bool { return len(t.buf) == t.Limit }

// String is the tail as valid UTF-8: a character cut at the front, and any
// other invalid byte, is dropped.
func (t *Tail) String() string { return strings.ToValidUTF8(string(t.buf), "") }
