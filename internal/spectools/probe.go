package spectools

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// ProbeTimeout bounds one login-shell lookup.
const ProbeTimeout = 5 * time.Second

// probeTimeout is ProbeTimeout; tests shorten it.
var probeTimeout = ProbeTimeout

// probeName is a command name safe to put in a shell script.
var probeName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)

// ShellFunc runs argv and returns its standard output.
type ShellFunc func(ctx context.Context, argv []string) (stdout string, err error)

// LoginShellPath is where the owner's login shell finds the command name:
// `$SHELL -lc 'command -v name'`, bracketed by a random marker so login
// profile output is not taken for the answer. When SHELL is not an
// executable absolute path, or it does not answer with a path, /bin/sh is
// asked. It returns "" when neither finds an absolute path to name or
// ProbeTimeout passes. Only the found path is read; the shell's error
// output is discarded. run nil uses the process runner.
func LoginShellPath(ctx context.Context, name string, run ShellFunc) string {
	if !probeName.MatchString(name) {
		return ""
	}
	if run == nil {
		run = execShell
	}
	pctx, cancel := context.WithTimeout(ctx, probeTimeout)
	defer cancel()
	marker := "UAM-PROBE-" + rand.Text()
	script := "echo " + marker + "; command -v " + name + "; echo " + marker
	shells := []string{"/bin/sh"}
	if shell := os.Getenv("SHELL"); filepath.IsAbs(shell) && shell != "/bin/sh" {
		if _, err := exec.LookPath(shell); err == nil {
			shells = []string{shell, "/bin/sh"}
		}
	}
	for _, shell := range shells {
		out, err := run(pctx, []string{shell, "-lc", script})
		if err == nil {
			if path := between(out, marker); filepath.IsAbs(path) && filepath.Base(path) == name {
				return path
			}
		}
		if pctx.Err() != nil {
			break
		}
	}
	return ""
}

// between is the trimmed text between the first two markers in out, or "".
func between(out, marker string) string {
	_, rest, ok := strings.Cut(out, marker)
	if !ok {
		return ""
	}
	inner, _, ok := strings.Cut(rest, marker)
	if !ok {
		return ""
	}
	return strings.TrimSpace(inner)
}

// execShell runs argv in toolEnv and returns its output
// when it exits 0.
func execShell(ctx context.Context, argv []string) (string, error) {
	var stdout bytes.Buffer
	code, err := runGroup(ctx, "", toolEnv(), argv, &limitWriter{w: &stdout, n: 64 << 10}, nil)
	if err != nil {
		return "", err
	}
	if code != 0 {
		return "", errNotFound
	}
	return stdout.String(), nil
}

var errNotFound = errors.New("command not found")

// limitWriter keeps at most n bytes and drops the rest.
type limitWriter struct {
	w *bytes.Buffer
	n int
}

func (l *limitWriter) Write(p []byte) (int, error) {
	if room := l.n - l.w.Len(); room > 0 {
		l.w.Write(p[:min(len(p), room)])
	}
	return len(p), nil
}
