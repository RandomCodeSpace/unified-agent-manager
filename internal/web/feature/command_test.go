package feature

import (
	"os/exec"
	"path/filepath"
	"slices"
	"testing"
)

func TestShell(t *testing.T) {
	fallback, err := FallbackShell()
	if err != nil || !filepath.IsAbs(fallback) {
		t.Fatalf("fallback shell = %q, %v", fallback, err)
	}
	for value, want := range map[string]string{"": fallback, "sh": fallback, "/no/such/shell": fallback, "/bin/sh": "/bin/sh"} {
		t.Setenv("SHELL", value)
		if got, err := Shell(); err != nil || got != want {
			t.Errorf("SHELL=%q: %q, %v; want %q", value, got, err, want)
		}
	}
}

func TestCommandEnv(t *testing.T) {
	t.Setenv("UAM_TOKEN_FILE", "x")
	t.Setenv("KEPT", "y")
	env := CommandEnv()
	if slices.Contains(env, "UAM_TOKEN_FILE=x") || !slices.Contains(env, "KEPT=y") || !slices.Contains(env, "GIT_TERMINAL_PROMPT=0") {
		t.Fatalf("a command gets uam's own variables, or lacks others: %d variables", len(env))
	}
}

func TestExitCode(t *testing.T) {
	t.Parallel()
	for script, want := range map[string]int{"exit 0": 0, "exit 3": 3, "kill -9 $$": 137} {
		c := exec.Command("/bin/sh", "-c", script)
		_ = c.Run()
		if got := ExitCode(c.ProcessState); got != want {
			t.Errorf("%q = %d, want %d", script, got, want)
		}
	}
	if got := ExitCode(nil); got != -1 {
		t.Errorf("a command that never ran = %d", got)
	}
}

func TestKeepTail(t *testing.T) {
	t.Parallel()
	var buf []byte
	for _, step := range []struct{ add, want string }{{"ab", "ab"}, {"cd", "abcd"}, {"ef", "cdef"}, {"", "cdef"}, {"123456", "3456"}, {"7", "4567"}} {
		if buf = KeepTail(buf, []byte(step.add), 4); string(buf) != step.want {
			t.Fatalf("after %q: %q, want %q", step.add, buf, step.want)
		}
	}
}

func TestTailSaysWhetherItIsFull(t *testing.T) {
	tail := &Tail{Limit: 4}
	_, _ = tail.Write([]byte("abc"))
	if tail.Full() || tail.String() != "abc" {
		t.Fatalf("tail = %q, full %v", tail, tail.Full())
	}
	_, _ = tail.Write([]byte("dé"))
	if !tail.Full() || tail.String() != "cdé" {
		t.Fatalf("tail = %q, full %v", tail, tail.Full())
	}
}
