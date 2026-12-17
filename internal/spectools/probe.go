package spectools

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// ProbeTimeout bounds one login-shell lookup.
const ProbeTimeout = 5 * time.Second

// probeName is a command name safe to put in a shell script.
var probeName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)

// ShellFunc runs argv and returns its standard output.
type ShellFunc func(ctx context.Context, argv []string) (stdout string, err error)

// LoginShellPath is where the owner's login shell finds the command name:
// `$SHELL -lc 'command -v name'`, or /bin/sh when SHELL is not an absolute
// path. It returns "" when the shell does not find an absolute path, fails
// or takes longer than ProbeTimeout. Only the found path is read; the
// shell's environment and error output are discarded. run nil uses the
// process runner.
func LoginShellPath(ctx context.Context, name string, run ShellFunc) string {
	if !probeName.MatchString(name) {
		return ""
	}
	if run == nil {
		run = execShell
	}
	shell := os.Getenv("SHELL")
	if !filepath.IsAbs(shell) {
		shell = "/bin/sh"
	}
	pctx, cancel := context.WithTimeout(ctx, ProbeTimeout)
	defer cancel()
	out, err := run(pctx, []string{shell, "-lc", "command -v " + name})
	if err != nil {
		return ""
	}
	// A login profile may print first; the path is the last line.
	path := strings.TrimSpace(out)
	if i := strings.LastIndexByte(path, '\n'); i >= 0 {
		path = strings.TrimSpace(path[i+1:])
	}
	if !filepath.IsAbs(path) || filepath.Base(path) != name {
		return ""
	}
	return path
}

// execShell runs argv in the service's environment and returns its output
// when it exits 0.
func execShell(ctx context.Context, argv []string) (string, error) {
	var stdout bytes.Buffer
	code, err := runGroup(ctx, "", os.Environ(), argv, &limitWriter{w: &stdout, n: 64 << 10}, nil)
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
