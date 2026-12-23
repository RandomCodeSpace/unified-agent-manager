package spectools

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestSetupCommand(t *testing.T) {
	cases := []struct {
		tool, mode, want string
	}{
		{"speckit", ModeInit, "specify init --here --force --non-interactive --integration copilot --script sh"},
		{"speckit", ModeAddCopilot, "specify integration install copilot --force"},
		{"openspec", ModeInit, "openspec init --tools github-copilot --scope project --no-copilot-cloud --no-animation"},
	}
	for _, c := range cases {
		argv, ok := SetupCommand(c.tool, c.mode)
		if !ok || strings.Join(argv, " ") != c.want {
			t.Errorf("SetupCommand(%q, %q) = %q, %v; want %q", c.tool, c.mode, argv, ok, c.want)
		}
	}
	for _, bad := range [][2]string{{"openspec", ModeAddCopilot}, {"other", ModeInit}, {"speckit", "git"}} {
		if argv, ok := SetupCommand(bad[0], bad[1]); ok {
			t.Errorf("SetupCommand(%q, %q) = %q; want unsupported", bad[0], bad[1], argv)
		}
	}
	argv, _ := SetupCommand("speckit", ModeInit)
	argv[0] = "changed"
	if again, _ := SetupCommand("speckit", ModeInit); again[0] != "specify" {
		t.Fatal("SetupCommand returned the shared slice")
	}
}

func TestCLIName(t *testing.T) {
	if CLIName(SpecKit) != "specify" || CLIName(OpenSpec) != "openspec" || CLIName("other") != "" {
		t.Fatalf("CLIName = %q %q %q", CLIName(SpecKit), CLIName(OpenSpec), CLIName("other"))
	}
}

func TestRunSetupPassesDirEnvAndDeadline(t *testing.T) {
	var gotDir string
	var gotEnv, gotArgv []string
	var deadline time.Duration
	run := func(ctx context.Context, dir string, env, argv []string) (int, string, error) {
		gotDir, gotEnv, gotArgv = dir, env, argv
		d, _ := ctx.Deadline()
		deadline = time.Until(d)
		return 2, "boom", nil
	}
	res, err := RunSetup(context.Background(), "/work/p", "openspec", ModeInit, run)
	if err != nil {
		t.Fatal(err)
	}
	if res != (SetupResult{ExitCode: 2, StderrTail: "boom"}) {
		t.Fatalf("result = %+v", res)
	}
	if gotDir != "/work/p" || gotArgv[0] != "openspec" {
		t.Fatalf("dir %q argv %q", gotDir, gotArgv)
	}
	if !slices.Contains(gotEnv, "OPENSPEC_TELEMETRY=0") || !slices.Contains(gotEnv, "OPENSPEC_NO_UPDATE_CHECK=1") {
		t.Fatalf("env lacks telemetry opt-outs")
	}
	if deadline <= SetupTimeout-5*time.Second || deadline > SetupTimeout {
		t.Fatalf("deadline in %s; want about %s", deadline, SetupTimeout)
	}

	ok, _ := RunSetup(context.Background(), "/w", "speckit", ModeAddCopilot,
		func(context.Context, string, []string, []string) (int, string, error) { return 0, "", nil })
	if !ok.OK || ok.ExitCode != 0 {
		t.Fatalf("exit 0 result = %+v", ok)
	}
}

func TestRunSetupRejectsUnsupported(t *testing.T) {
	called := false
	_, err := RunSetup(context.Background(), "/w", "openspec", ModeAddCopilot,
		func(context.Context, string, []string, []string) (int, string, error) {
			called = true
			return 0, "", nil
		})
	if err == nil || called {
		t.Fatalf("err %v called %v; want refusal without running", err, called)
	}
}

func TestRunSetupReportsStartFailureAndTimeout(t *testing.T) {
	res, _ := RunSetup(context.Background(), "/w", "speckit", ModeInit,
		func(context.Context, string, []string, []string) (int, string, error) {
			return -1, "", errors.New(`exec: "specify": executable file not found in $PATH`)
		})
	if res.OK || res.ExitCode != -1 || !strings.Contains(res.StderrTail, "not found") {
		t.Fatalf("start failure = %+v", res)
	}

}

func TestRunSetupReportsTimeout(t *testing.T) {
	setupTimeout = 50 * time.Millisecond
	t.Cleanup(func() { setupTimeout = SetupTimeout })
	res, _ := RunSetup(context.Background(), "/w", "speckit", ModeInit,
		func(ctx context.Context, _ string, _, _ []string) (int, string, error) {
			<-ctx.Done()
			return -1, "partial", ctx.Err()
		})
	if res.OK || res.ExitCode != -1 || res.StderrTail != "partial\nspecify did not finish within 50ms" {
		t.Fatalf("timeout = %+v", res)
	}
}

// fakeTool writes an executable shell script named name into a new
// directory put first on PATH.
func fakeTool(t *testing.T, name, body string) string {
	t.Helper()
	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, name), []byte("#!/bin/sh\n"+body), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	return bin
}

func TestRunSetupRunsFakeCLI(t *testing.T) {
	fakeTool(t, "specify", `printf '%s\n' "$@" > args.txt
echo "$OPENSPEC_TELEMETRY $OPENSPEC_NO_UPDATE_CHECK" > env.txt
i=0
while [ $i -lt 300 ]; do echo "line $i of the error output" >&2; i=$((i+1)); done
echo "last line é" >&2
exit 3
`)
	project := t.TempDir()
	res, err := RunSetup(context.Background(), project, "speckit", ModeInit, nil)
	if err != nil {
		t.Fatal(err)
	}
	if res.OK || res.ExitCode != 3 {
		t.Fatalf("result = %+v", res)
	}
	if len(res.StderrTail) > stderrTailMax || !strings.HasSuffix(res.StderrTail, "last line é\n") {
		t.Fatalf("stderr tail %d bytes, ends %q", len(res.StderrTail), res.StderrTail[max(0, len(res.StderrTail)-20):])
	}
	args, _ := os.ReadFile(filepath.Join(project, "args.txt"))
	if got := strings.Fields(string(args)); strings.Join(got, " ") != "init --here --force --non-interactive --integration copilot --script sh" {
		t.Fatalf("args = %q", got)
	}
	env, _ := os.ReadFile(filepath.Join(project, "env.txt"))
	if strings.TrimSpace(string(env)) != "0 1" {
		t.Fatalf("env = %q", env)
	}

	fakeTool(t, "openspec", "exit 0\n")
	res, _ = RunSetup(context.Background(), project, "openspec", ModeInit, nil)
	if !res.OK || res.ExitCode != 0 || res.StderrTail != "" {
		t.Fatalf("openspec result = %+v", res)
	}
}

func TestExecSetupMissingCLI(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	res, _ := RunSetup(context.Background(), t.TempDir(), "openspec", ModeInit, nil)
	if res.OK || res.ExitCode != -1 || res.StderrTail == "" {
		t.Fatalf("result = %+v", res)
	}
}

func TestRunGroupKillsGroupWhenItsContextEnds(t *testing.T) {
	dir := t.TempDir()
	pidFile := filepath.Join(dir, "child.pid")
	fakeTool(t, "specify", `sleep 30 &
echo started >&2
echo $! > `+pidFile+`
wait
`)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() { // the time is up once the command and its child run
		for ; ctx.Err() == nil; time.Sleep(5 * time.Millisecond) {
			if raw, _ := os.ReadFile(pidFile); strings.HasSuffix(string(raw), "\n") {
				cancel()
			}
		}
	}()
	start := time.Now()
	code, tail, err := execSetup(ctx, dir, os.Environ(), []string{"specify"})
	if !errors.Is(err, context.Canceled) || code != -1 {
		t.Fatalf("code %d err %v; want the end of the context", code, err)
	}
	if time.Since(start) > 20*time.Second { // the child sleeps for 30 s
		t.Fatalf("took %s", time.Since(start))
	}
	if !strings.Contains(tail, "started") {
		t.Fatalf("tail = %q", tail)
	}
	raw, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatal(err)
	}
	pid, _ := strconv.Atoi(strings.TrimSpace(string(raw)))
	for looks := 0; syscall.Kill(pid, 0) == nil; looks++ {
		// The killed child may linger briefly as a zombie of init.
		if looks == 250 {
			if b, _ := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/stat"); strings.Contains(string(b), ") Z ") {
				break
			}
			t.Fatalf("child %d still running", pid)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestLastBytesStartsOnRune(t *testing.T) {
	if got := lastBytes("aé", 1); got != "" {
		t.Fatalf("got %q", got)
	}
	if got := lastBytes("abc", 2); got != "bc" {
		t.Fatalf("got %q", got)
	}
	var tb tailBuffer
	_, _ = tb.Write([]byte(strings.Repeat("x", stderrTailMax)))
	_, _ = tb.Write([]byte("end"))
	if s := tb.String(); len(s) != stderrTailMax || !strings.HasSuffix(s, "end") {
		t.Fatalf("tail len %d", len(s))
	}
}

// Setup commands do not see UAM's own variables, an inherited OpenSpec
// setting cannot turn its opt-outs back off, and DO_NOT_TRACK stays as the
// service has it.
func TestRunSetupEnvDropsUAMAndTelemetry(t *testing.T) {
	t.Setenv("UAM_BYOM_API_KEY", "secret")
	t.Setenv("DO_NOT_TRACK", "0")
	t.Setenv("OPENSPEC_TELEMETRY", "1")
	t.Setenv("OPENSPEC_NO_UPDATE_CHECK", "")
	var env []string
	_, err := RunSetup(context.Background(), "/w", OpenSpec, ModeInit, func(_ context.Context, _ string, e, _ []string) (int, string, error) {
		env = e
		return 0, "", nil
	})
	if err != nil {
		t.Fatal(err)
	}
	var telemetry []string
	for _, kv := range env {
		if name, _, _ := strings.Cut(kv, "="); strings.HasPrefix(name, "UAM_") {
			t.Errorf("env keeps %s", name)
		}
		if strings.HasPrefix(kv, "DO_NOT_TRACK=") || strings.HasPrefix(kv, "OPENSPEC_") {
			telemetry = append(telemetry, kv)
		}
	}
	if !slices.Equal(telemetry, []string{"DO_NOT_TRACK=0", "OPENSPEC_TELEMETRY=0", "OPENSPEC_NO_UPDATE_CHECK=1"}) {
		t.Fatalf("telemetry env = %q", telemetry)
	}
}

// OpenSpecOffline overrides inherited settings and leaves its input alone.
func TestOpenSpecOffline(t *testing.T) {
	in := []string{"A=1", "OPENSPEC_TELEMETRY=1", "OPENSPEC_NO_UPDATE_CHECK=", "B=2"}
	got := OpenSpecOffline(in)
	if want := []string{"A=1", "B=2", "OPENSPEC_TELEMETRY=0", "OPENSPEC_NO_UPDATE_CHECK=1"}; !slices.Equal(got, want) {
		t.Fatalf("OpenSpecOffline = %q, want %q", got, want)
	}
	if in[1] != "OPENSPEC_TELEMETRY=1" {
		t.Fatalf("input changed: %q", in)
	}
}

// A command that exits 0 while a background helper keeps its error output
// open succeeded.
func TestExecSetupExitZeroWithHelperHoldingOutput(t *testing.T) {
	fakeTool(t, "specify", "sleep 30 &\nexit 0\n")
	code, _, err := execSetup(context.Background(), t.TempDir(), os.Environ(), []string{"specify"})
	if code != 0 || err != nil {
		t.Fatalf("code %d err %v; want 0", code, err)
	}
}
