package spectools

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestLoginShellPathInjected(t *testing.T) {
	t.Setenv("SHELL", "/usr/bin/zsh")
	var got []string
	var deadline time.Duration
	run := func(ctx context.Context, argv []string) (string, error) {
		got = argv
		d, _ := ctx.Deadline()
		deadline = time.Until(d)
		return "welcome back\n/home/u/.local/bin/openspec\n", nil
	}
	if p := LoginShellPath(context.Background(), "openspec", run); p != "/home/u/.local/bin/openspec" {
		t.Fatalf("path = %q", p)
	}
	if len(got) != 3 || got[0] != "/usr/bin/zsh" || got[1] != "-lc" || got[2] != "command -v openspec" {
		t.Fatalf("argv = %q", got)
	}
	if deadline <= 0 || deadline > ProbeTimeout {
		t.Fatalf("deadline in %s", deadline)
	}
}

func TestLoginShellPathFallsBackToSh(t *testing.T) {
	for _, shell := range []string{"", "zsh"} {
		t.Setenv("SHELL", shell)
		var first string
		LoginShellPath(context.Background(), "specify", func(_ context.Context, argv []string) (string, error) {
			first = argv[0]
			return "", nil
		})
		if first != "/bin/sh" {
			t.Errorf("SHELL=%q ran %q; want /bin/sh", shell, first)
		}
	}
}

func TestLoginShellPathRejects(t *testing.T) {
	cases := map[string]struct {
		name string
		out  string
		err  error
	}{
		"unsafe name":   {name: "x; rm -rf ~", out: "/bin/x"},
		"empty name":    {name: "", out: "/bin/x"},
		"shell failed":  {name: "openspec", err: errors.New("exit 1")},
		"no output":     {name: "openspec", out: "\n"},
		"alias":         {name: "openspec", out: "alias openspec='npx openspec'"},
		"shell builtin": {name: "openspec", out: "openspec"},
		"other command": {name: "openspec", out: "/usr/bin/specify"},
	}
	for label, c := range cases {
		called := false
		p := LoginShellPath(context.Background(), c.name, func(context.Context, []string) (string, error) {
			called = true
			return c.out, c.err
		})
		if p != "" {
			t.Errorf("%s: path = %q; want none", label, p)
		}
		if (label == "unsafe name" || label == "empty name") && called {
			t.Errorf("%s: ran the shell", label)
		}
	}
}

func TestLoginShellPathRunsFakeShell(t *testing.T) {
	dir := t.TempDir()
	shell := filepath.Join(dir, "fakesh")
	script := `#!/bin/sh
[ "$1" = "-lc" ] || exit 9
echo "profile says hi"
echo "noise on stderr" >&2
case "$2" in
"command -v openspec") echo /opt/tools/bin/openspec ;;
*) exit 1 ;;
esac
`
	if err := os.WriteFile(shell, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("SHELL", shell)
	if p := LoginShellPath(context.Background(), "openspec", nil); p != "/opt/tools/bin/openspec" {
		t.Fatalf("openspec = %q", p)
	}
	if p := LoginShellPath(context.Background(), "specify", nil); p != "" {
		t.Fatalf("specify = %q; want none", p)
	}
	t.Setenv("SHELL", filepath.Join(dir, "missing"))
	if p := LoginShellPath(context.Background(), "openspec", nil); p != "" {
		t.Fatalf("missing shell = %q", p)
	}
}

func TestLimitWriterDropsPastLimit(t *testing.T) {
	var lw limitWriter
	lw.n = 4
	lw.w = new(bytes.Buffer)
	n, err := lw.Write([]byte("abcdef"))
	if n != 6 || err != nil || lw.w.String() != "abcd" {
		t.Fatalf("n %d err %v kept %q", n, err, lw.w.String())
	}
	_, _ = lw.Write([]byte("gh"))
	if lw.w.String() != "abcd" {
		t.Fatalf("kept %q", lw.w.String())
	}
}
