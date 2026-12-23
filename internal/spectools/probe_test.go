package spectools

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

// executable writes an executable file to a new folder.
func executable(t *testing.T, name, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), name)
	if err := os.WriteFile(path, []byte(body), 0o755); err != nil { // #nosec G306 -- a test shell stand-in.
		t.Fatal(err)
	}
	return path
}

// sentinel is the marker the probe script brackets its answer with.
func sentinel(argv []string) string {
	return argv[2][strings.LastIndexByte(argv[2], ' ')+1:]
}

// answer prints out between the script's markers, after and before noise.
func answer(argv []string, out string) string {
	s := sentinel(argv)
	return "welcome back\n" + s + "\n" + out + "\n" + s + "\nbye\n"
}

func TestLoginShellPathInjected(t *testing.T) {
	zsh := executable(t, "zsh", "#!/bin/sh\n")
	t.Setenv("SHELL", zsh)
	var got []string
	var deadline time.Duration
	run := func(ctx context.Context, argv []string) (string, error) {
		got = argv
		d, _ := ctx.Deadline()
		deadline = time.Until(d)
		return answer(argv, "/home/u/.local/bin/openspec"), nil
	}
	if p := LoginShellPath(context.Background(), "openspec", run); p != "/home/u/.local/bin/openspec" {
		t.Fatalf("path = %q", p)
	}
	s := sentinel(got)
	if len(got) != 3 || got[0] != zsh || got[1] != "-lc" || got[2] != "echo "+s+"; command -v openspec; echo "+s || len(s) < 16 {
		t.Fatalf("argv = %q", got)
	}
	if deadline <= 0 || deadline > ProbeTimeout {
		t.Fatalf("deadline in %s", deadline)
	}
}

func TestLoginShellPathFallsBackToSh(t *testing.T) {
	notExec := filepath.Join(t.TempDir(), "tcsh")
	if err := os.WriteFile(notExec, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, shell := range []string{"", "zsh", "/no/such/shell", notExec, t.TempDir()} {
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

// A login shell that cannot run the probe, such as nologin or a shell
// with another syntax, is followed by /bin/sh.
func TestLoginShellPathRetriesShWhenShellFails(t *testing.T) {
	nologin := executable(t, "nologin", "#!/bin/sh\nexit 1\n")
	t.Setenv("SHELL", nologin)
	for label, fail := range map[string]func([]string) (string, error){
		"error":     func([]string) (string, error) { return "", errors.New("exit 1") },
		"no answer": func([]string) (string, error) { return "Unknown command: command\n", nil },
	} {
		var ran []string
		p := LoginShellPath(context.Background(), "openspec", func(_ context.Context, argv []string) (string, error) {
			ran = append(ran, argv[0])
			if argv[0] == nologin {
				return fail(argv)
			}
			return answer(argv, "/usr/local/bin/openspec"), nil
		})
		if p != "/usr/local/bin/openspec" || !slices.Equal(ran, []string{nologin, "/bin/sh"}) {
			t.Errorf("%s: path %q ran %q", label, p, ran)
		}
	}
}

// Profile output around the answer, even a line that looks like a path,
// is not taken for it.
func TestLoginShellPathReadsBetweenMarkers(t *testing.T) {
	t.Setenv("SHELL", "")
	p := LoginShellPath(context.Background(), "openspec", func(_ context.Context, argv []string) (string, error) {
		s := sentinel(argv)
		return "/opt/old/openspec\n" + s + "\n/usr/bin/openspec\n" + s + "\n/tmp/evil/openspec\n", nil
	})
	if p != "/usr/bin/openspec" {
		t.Fatalf("path = %q", p)
	}
	p = LoginShellPath(context.Background(), "openspec", func(_ context.Context, argv []string) (string, error) {
		return sentinel(argv) + "\n/usr/bin/openspec\n", nil
	})
	if p != "" {
		t.Fatalf("one marker: path = %q", p)
	}
}

// A login shell that hangs is given up on after the probe's time limit.
func TestLoginShellPathTimesOut(t *testing.T) {
	t.Setenv("SHELL", "")
	synctest.Test(t, func(t *testing.T) {
		start := time.Now()
		p := LoginShellPath(context.Background(), "openspec", func(ctx context.Context, _ []string) (string, error) {
			<-ctx.Done()
			return "", ctx.Err()
		})
		if took := time.Since(start); p != "" || took != ProbeTimeout {
			t.Fatalf("path %q after %s, want none after %s", p, took, ProbeTimeout)
		}
	})
}

// A shell that exits non-zero or cannot start gives no output.
func TestExecShellFailures(t *testing.T) {
	if out, err := execShell(context.Background(), []string{"/bin/sh", "-c", "echo /bin/x; exit 3"}); !errors.Is(err, errNotFound) || out != "" {
		t.Fatalf("exit 3: %q %v", out, err)
	}
	if _, err := execShell(context.Background(), []string{filepath.Join(t.TempDir(), "missing")}); err == nil {
		t.Fatal("missing shell started")
	}
}

// The login shell does not see UAM's own variables, gets OpenSpec's
// opt-outs, and keeps generic settings such as DO_NOT_TRACK as they were.
func TestExecShellDropsUAMEnv(t *testing.T) {
	t.Setenv("UAM_BYOM_API_KEY", "secret")
	t.Setenv("DO_NOT_TRACK", "0")
	out, err := execShell(context.Background(), []string{"/bin/sh", "-c", "env"})
	if err != nil {
		t.Fatal(err)
	}
	// Names only: the environment's values stay out of the test log.
	var names []string
	for line := range strings.Lines(out) {
		name, _, _ := strings.Cut(line, "=")
		switch {
		case strings.HasPrefix(name, "UAM_"):
			names = append(names, name)
		case name == "DO_NOT_TRACK", strings.HasPrefix(name, "OPENSPEC_"):
			names = append(names, strings.TrimSpace(line))
		}
	}
	slices.Sort(names)
	if want := []string{"DO_NOT_TRACK=0", "OPENSPEC_NO_UPDATE_CHECK=1", "OPENSPEC_TELEMETRY=0"}; !slices.Equal(names, want) {
		t.Fatalf("env has %q; want %q", names, want)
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
		p := LoginShellPath(context.Background(), c.name, func(_ context.Context, argv []string) (string, error) {
			called = true
			return answer(argv, c.out), c.err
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
exec /bin/sh -c "$2"
`
	if err := os.WriteFile(shell, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	tools := filepath.Join(dir, "tools")
	if err := os.Mkdir(tools, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tools, "openspec"), []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("HOME", t.TempDir())
	t.Setenv("PATH", tools+string(os.PathListSeparator)+os.Getenv("PATH"))
	t.Setenv("SHELL", shell)
	if p := LoginShellPath(context.Background(), "openspec", nil); p != filepath.Join(tools, "openspec") {
		t.Fatalf("openspec = %q", p)
	}
	if p := LoginShellPath(context.Background(), "uam-no-such-cli", nil); p != "" {
		t.Fatalf("missing CLI = %q; want none", p)
	}
	// A missing login shell falls back to /bin/sh, which finds sh itself.
	t.Setenv("SHELL", filepath.Join(dir, "missing"))
	if p := LoginShellPath(context.Background(), "sh", nil); filepath.Base(p) != "sh" || !filepath.IsAbs(p) {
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
