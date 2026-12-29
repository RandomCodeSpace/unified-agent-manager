package browser

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func TestTheToolOffersTheBrowsersThatAreOn(t *testing.T) {
	t.Parallel()
	for _, c := range []struct {
		offer      Offer
		has, hasNo string
		argument   bool
	}{
		{Offer{Owner: true}, "owner's own computer", "on this server", false},
		{Offer{Server: true}, "on this server", "owner's own computer", false},
		{Offer{Owner: true, Server: true}, "`browser` = owner", "steps", true},
	} {
		tool := c.offer.Tool()
		_, argument := tool.Parameters["properties"].(map[string]any)["browser"]
		if !tool.MainAgentOnly || !strings.Contains(tool.Description, c.has) || strings.Contains(tool.Description, c.hasNo) || argument != c.argument {
			t.Errorf("%+v: argument %v, %s", c.offer, argument, tool.Description)
		}
	}
	for _, c := range []struct {
		offer Offer
		name  string
		owner bool
		fails bool
	}{
		{Offer{Owner: true, Server: true}, "", false, false}, {Offer{Owner: true, Server: true}, onOwner, true, false},
		{Offer{Owner: true}, "", true, false}, {Offer{Owner: true}, onServer, false, true}, {Offer{Server: true}, onOwner, false, true},
	} {
		if owner, err := c.offer.choose(c.name); owner != c.owner || (err != nil) != c.fails {
			t.Errorf("%+v %q = %v, %v", c.offer, c.name, owner, err)
		}
	}
	f := newFixture(t, 1)
	res := f.Call(t.Context(), Offer{Server: true}, threadA, agentapi.HostToolCall{TaskID: threadA, AgentID: "sub", CallID: "call"})
	f.must(res, true, "only the main agent")
}

// The owner's main way: a browser that was started with a port does not ask.
func TestABrowserThatDoesNotAsk(t *testing.T) {
	t.Parallel()
	f := newFixture(t, quiet(t))
	res := f.use(threadA, onOwner)
	f.must(res, false, "\nplaywright-cli -s=uam-aaaaaaaa-owner <command>", "the owner's: use one only if the owner asked", "use the program "+filepath.Join(f.bin, cliName)+" in "+f.core.workdir, "then detach")
	out := filepath.Join(f.dir, "uam-aaaaaaaa-owner")
	want := fmt.Sprintf("-s=uam-aaaaaaaa-owner --config=%s/config.json attach --cdp=ws://127.0.0.1:%d/devtools/browser/12-ab --idle-timeout=3600000\n-s=uam-aaaaaaaa-owner tab-new about:blank\n", out, f.core.port)
	if log := f.read("log"); log != want {
		t.Errorf("commands:\n%swant:\n%s", log, want)
	}
	if env := f.read("env-uam-aaaaaaaa-owner"); !strings.Contains(env, "PLAYWRIGHT_MCP_CDP_TIMEOUT=30000\n") || !strings.Contains(env, "PLAYWRIGHT_MCP_OUTPUT_DIR="+out+"\n") {
		t.Errorf("environment:\n%s", env)
	}
	// It is private, and does not have the page that the owner looked at.
	info, err := os.Stat(out)
	files, _ := os.ReadDir(out)
	if err != nil || info.Mode().Perm() != 0o700 || len(files) > 0 {
		t.Errorf("output folder: %v, %v, %v", info, err, files)
	}
	if _, cards := f.core.cardsNow(); cards > 0 {
		t.Error("a browser that does not ask got a card")
	}

	f.must(f.use(threadA, onOwner), false, "still open", "-s=uam-aaaaaaaa-owner")
	if log := f.read("log"); log != want {
		t.Errorf("the second call connected again:\n%s", log)
	}
	f.must(f.use(threadB, onOwner), false, "-s=uam-bbbbbbbb-owner")
	if s := f.http(http.MethodGet, "/api/browser"); s.Owner.Threads != 2 || s.Owner.Asks || s.Owner.PortState != portReady || s.CLI.State != cliReady {
		t.Errorf("status %+v %+v", s, s.Owner)
	}
	f.remove("session-uam-aaaaaaaa-owner") // the agent detached it
	f.must(f.use(threadA, onOwner), false, "is ready")
	if n := strings.Count(f.read("log"), "-s=uam-aaaaaaaa-owner --config"); n != 2 {
		t.Errorf("connected %d times", n)
	}
	f.ThreadEnded(threadA)
	if _, err := os.Stat(out); !errors.Is(err, os.ErrNotExist) || f.sessionsRun() != 1 {
		t.Errorf("after the end of the Thread: %v, %d sessions", err, f.sessionsRun())
	}
	if f.core.counts["browser_calls"] != 4 {
		t.Errorf("counts %v", f.core.counts)
	}
}

func TestAllow(t *testing.T) {
	t.Parallel()
	f := newFixture(t, asks(t))
	f.write("ask", "")
	waits := func() bool { open, _ := f.core.cardsNow(); return open == 1 && f.read("env-uam-aaaaaaaa-owner") != "" }

	call := f.start(threadA, onOwner)
	f.until("card", waits)
	if !strings.Contains(f.read("log"), fmt.Sprintf("--cdp=ws://127.0.0.1:%d/devtools/browser --idle", f.core.port)) || !strings.Contains(f.core.cards[0], "Press Allow") || !strings.Contains(f.read("env-uam-aaaaaaaa-owner"), "CDP_TIMEOUT=180000\n") {
		t.Errorf("card %q\n%s", f.core.cards, f.read("log"))
	}
	second := f.start(threadA, onOwner)
	f.until("second call", func() bool { f.core.mu.Lock(); defer f.core.mu.Unlock(); return f.core.asked == 2 })
	time.Sleep(200 * time.Millisecond) // it waits for the first
	f.core.goOn <- struct{}{}
	f.must(f.result(call), true, "continue without the browser")
	f.must(f.result(second), true, "continue without the browser")
	f.until("end of the command", func() bool { return strings.Contains(f.read("log"), "stopped uam-aaaaaaaa-owner") })

	f.remove("env-uam-aaaaaaaa-owner")
	call = f.start(threadA, onOwner)
	f.until("card", waits)
	f.core.stops[threadA](errors.New("the turn was stopped"))
	f.must(f.result(call), true, "the turn was stopped")

	call = f.start(threadA, onOwner)
	f.until("card", waits)
	f.write("allow", "")
	f.must(f.result(call), false, "is ready")
	if open, all := f.core.cardsNow(); open != 0 || all != 3 {
		t.Errorf("%d of %d cards are open", open, all)
	}
	for said, want := range map[string]string{"WebSocket error 403 Forbidden": "refused", "[TimeoutError2: Timeout": "nobody pressed Allow", "\x1b[31mno <b>": "It said: no <b>"} {
		f.write("fail", said)
		f.must(f.use(threadB, onOwner), true, want)
	}
}

func TestTheSetupIsNotReady(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		port  func(*testing.T) int
		state string
		says  string
	}{
		"closed": {func(*testing.T) int { return 1 }, portClosed, "port 1 on this server does not answer"},
		"other":  {func(t *testing.T) int { return port(t, 200, "<html>") }, portOther, "a different program answers"},
		"strange": {func(t *testing.T) int {
			return port(t, 200, `{"webSocketDebuggerUrl":"ws://x/devtools/browser/a --b"}`)
		}, portOther, "a different program answers"},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := newFixture(t, c.port(t))
			f.must(f.use(threadA, onOwner), true, c.says, "Settings, My browser")
			if s := f.http(http.MethodGet, "/api/browser"); s.Owner.PortState != c.state || s.Owner.Threads != 0 {
				t.Errorf("status %+v", s.Owner)
			}
			if _, cards := f.core.cardsNow(); cards > 0 || strings.Contains(f.read("log"), "attach") {
				t.Errorf("%d cards\n%s", cards, f.read("log"))
			}
		})
	}
}

func TestPlaywrightCLIIsLookedFor(t *testing.T) {
	t.Parallel()
	f := newFixture(t, quiet(t))
	get := func() cliStatus { return f.http(http.MethodGet, "/api/browser").CLI }
	if s := get(); s.State != cliReady || s.Version != minCLI || s.Path != filepath.Join(f.bin, cliName) {
		t.Fatalf("status %+v", s)
	}
	_ = get()
	if n := strings.Count(f.read("versions"), "asked"); n != 1 {
		t.Errorf("the program ran %d times for two looks", n)
	}
	f.write("version", "0.1.9\n")
	if s := f.http(http.MethodPost, "/api/browser/check").CLI; s.State != cliOld || s.Version != "0.1.9" || s.Minimum != minCLI {
		t.Errorf("status %+v", s)
	}
	f.must(f.use(threadA, onServer), true, "too old", "Do not install it yourself")
	f.write(cliName, "#!/bin/sh\necho 'env: node: No such file' >&2; exit 127\n")
	if s := get(); s.State != cliBroken || !strings.Contains(s.Detail, "node: No such file") {
		t.Errorf("status %+v", s)
	}
	f.must(f.use(threadA, onServer), true, "does not start")
	f.remove(cliName)
	if s := get(); s.State != cliMissing || s.Detail != os.Getenv("PATH") {
		t.Errorf("status %+v", s)
	}
	f.must(f.use(threadA, onOwner), true, "is not installed", "shows what to do")
	f.write("version", "0.2.0")
	f.write(cliName, fakeCLI)
	if s := f.http(http.MethodPost, "/api/browser/check").CLI; s.State != cliReady || s.Version != "0.2.0" {
		t.Errorf("after the install: %+v", s)
	}
	f.must(f.use(threadA, onOwner), false)
}

func TestDisconnect(t *testing.T) {
	t.Parallel()
	f := newFixture(t, quiet(t))
	f.must(f.use(threadA, onOwner), false)
	f.http(http.MethodPost, "/api/browser/disconnect")
	if s := f.http(http.MethodGet, "/api/browser").Owner; !s.Cut || s.Threads != 0 || f.sessionsRun() != 0 {
		t.Errorf("status %+v, %d sessions", s, f.sessionsRun())
	}
	f.must(f.use(threadA, onOwner), true, "Only the owner can connect it again")
	if s := f.http(http.MethodPost, "/api/browser/check").Owner; s.Cut {
		t.Error("a check does not permit a connection")
	}
	f.must(f.use(threadA, onOwner), false)
	f.remove(cliName) // it must also end without the program
	f.http(http.MethodPost, "/api/browser/disconnect")
	if f.sessionsRun() != 0 {
		t.Error("Disconnect left a session")
	}
	f.write(cliName, fakeCLI)
	// It is the same for a browser that asks.
	f.core.mu.Lock()
	f.core.port = asks(t)
	f.core.mu.Unlock()
	f.must(f.use(threadA, onOwner), true, "Only the owner can connect it again")
	f.http(http.MethodPost, "/api/browser/check")
	f.must(f.use(threadA, onOwner), false)

	f.write("ask", "")
	call := f.start(threadB, onOwner)
	f.until("card", func() bool { open, _ := f.core.cardsNow(); return open == 1 })
	f.http(http.MethodPost, "/api/browser/disconnect")
	f.must(f.result(call), true, "the owner disconnected the browser")
}

func TestSettingsEndTheSessions(t *testing.T) {
	t.Parallel()
	f := newFixture(t, quiet(t))
	threads := func() (owner, server int) {
		s := f.http(http.MethodGet, "/api/browser")
		if s.Owner != nil {
			owner = s.Owner.Threads
		}
		return owner, s.Server.Threads
	}
	both := func() {
		t.Helper()
		f.must(f.use(threadA, onOwner), false)
		f.must(f.use(threadA, onServer), false)
		f.SettingsChanged(true, true)
		if o, s := threads(); o != 1 || s != 1 {
			t.Fatalf("%d and %d Threads after a change of something else", o, s)
		}
	}
	both()
	f.SettingsChanged(false, true)
	if o, s := threads(); o != 0 || s != 1 {
		t.Errorf("%d and %d Threads after a new port", o, s)
	}
	both()
	f.SettingsChanged(true, false)
	if o, s := threads(); o != 1 || s != 0 {
		t.Errorf("%d and %d Threads after a new way to start Chrome", o, s)
	}
	// A call that comes before the old Chrome is gone must not get it.
	both()
	old := f.chrome
	f.SettingsChanged(true, false)
	f.must(f.use(threadB, onServer), false)
	if f.chrome == old {
		t.Error("the Chrome of the old setting is still in use")
	}
	f.ThreadEnded(threadB)
	// One Thread loses the owner's browser, and nothing else.
	both()
	f.must(f.use(threadB, onOwner), false)
	f.core.mu.Lock()
	f.core.refused = errors.New("not in this run")
	f.core.mu.Unlock()
	f.EndOwner(threadA, f.core.refused)
	f.EndOwner(threadA, f.core.refused)
	if o, s := threads(); o != 1 || s != 1 {
		t.Errorf("%d and %d Threads after one lost the owner's browser", o, s)
	}
	f.must(f.use(threadA, onOwner), true, "not in this run")
	f.must(f.use(threadA, onServer), false)
	f.core.mu.Lock()
	f.core.refused = nil
	f.core.mu.Unlock()
	f.ThreadEnded(threadB)
	both()
	f.core.mu.Lock()
	f.core.owner, f.core.server = false, false
	f.core.mu.Unlock()
	f.SettingsChanged(true, true)
	if o, s := threads(); o != 0 || s != 0 {
		t.Errorf("%d and %d Threads with both off", o, s)
	}
	f.must(f.use(threadA, onOwner), true, "My browser is turned off")
	f.must(f.use(threadA, onServer), true, "The browser on the server is turned off")
}

func TestASessionThatEndsByItselfLeavesNothing(t *testing.T) {
	t.Parallel()
	f := newFixture(t, quiet(t))
	f.look = 10 * time.Millisecond
	f.must(f.use(threadA, onServer), false)
	f.remove("session-uam-aaaaaaaa")
	f.until("end", func() bool { left, _ := os.ReadDir(f.dir); return len(left) == 0 })
	if s := f.http(http.MethodGet, "/api/browser").Server; s.Runs || s.Threads != 0 {
		t.Errorf("status %+v", s)
	}
}

// The look that ends the session of one Thread keeps that of another one, which
// looked first.
func TestASessionThatRunsStays(t *testing.T) {
	t.Parallel()
	f := newFixture(t, quiet(t))
	f.look = 10 * time.Millisecond
	f.must(f.use(threadA, onServer), false)
	f.must(f.use(threadB, onServer), false)
	f.remove("session-uam-bbbbbbbb")
	f.until("end of the other session", func() bool { return f.http(http.MethodGet, "/api/browser").Server.Threads < 2 })
	if s := f.http(http.MethodGet, "/api/browser").Server; !s.Runs || s.Threads != 1 || f.sessionsRun() != 1 {
		t.Errorf("status %+v, %d processes", s, f.sessionsRun())
	}
}

func TestOneChromeForAllThreads(t *testing.T) {
	t.Parallel()
	f := newFixture(t, 1)
	a, b := f.start(threadA, onServer), f.start(threadB, "")
	f.must(f.result(a), false, "-s=uam-aaaaaaaa <command>", "finished: close")
	f.must(f.result(b), false, "-s=uam-bbbbbbbb <command>")
	if n := strings.Count(f.read("chromes"), "--headless"); n != 1 || strings.Contains(f.read("chromes"), "--no-sandbox") {
		t.Errorf("started %d times:\n%s", n, f.read("chromes"))
	}
	if env := f.read("env-uam-aaaaaaaa"); !strings.Contains(env, "ENDPOINT=ws://127.0.0.1:4567/devtools/browser/x\n") || !strings.Contains(env, "ISOLATED=true\n") || !strings.Contains(f.read("log"), "open --idle-timeout=600000") {
		t.Errorf("environment:\n%s%s", env, f.read("log"))
	}
	if s := f.http(http.MethodGet, "/api/browser").Server; !s.Runs || s.Threads != 2 || s.Version != "Chrome 149" {
		t.Errorf("status %+v", s)
	}
	// A call that was stopped before it had its session does not keep Chrome.
	stopped, stop := context.WithCancel(t.Context())
	stop()
	const threadC = "cccccccc-0000-4000-8000-000000000000"
	f.must(f.Call(stopped, Offer{Server: true}, threadC, agentapi.HostToolCall{Name: ToolName, TaskID: threadC, CallID: "call"}), true)
	f.until("end of the stopped call", func() bool { f.mu.Lock(); defer f.mu.Unlock(); return len(f.sessions) == 2 })
	f.ThreadEnded(threadA)
	if strings.Contains(f.read("chromes"), "ended") {
		t.Error("Chrome ended while a Thread uses it")
	}
	f.http(http.MethodPost, "/api/server-browser/close")
	if s := f.http(http.MethodGet, "/api/browser").Server; s.Runs || s.Threads != 0 || !strings.Contains(f.read("chromes"), "ended") {
		t.Errorf("status %+v after Close it", s)
	}
	f.core.mu.Lock()
	f.core.noSandbox = true
	f.core.mu.Unlock()
	f.must(f.use(threadA, onServer), false)
	if !strings.Contains(f.read("chromes"), "--no-sandbox") {
		t.Error("the setting does not reach Chrome")
	}
}

func TestChromeDoesNotStart(t *testing.T) {
	t.Parallel()
	f := newFixture(t, 1)
	for said, want := range map[string]serverStatus{
		"No usable sandbox!":     {Problem: problemSandbox},
		"cannot open libnss3.so": {Problem: problemStart, Detail: "chrome did not start on this server: cannot open libnss3.so"},
	} {
		f.write("chrome-fails", said)
		f.must(f.use(threadA, onServer), true, "did not start")
		if s := f.http(http.MethodGet, "/api/browser").Server; s.Runs || s.Problem != want.Problem || s.Detail != want.Detail {
			t.Errorf("%s: %+v", said, s)
		}
	}
	f.SettingsChanged(true, false)
	if s := f.http(http.MethodGet, "/api/browser").Server; s.Problem != "" {
		t.Errorf("after a new way to start: %+v", s)
	}
	f.findChrome = func() string { return filepath.Join(f.bin, "no-chrome") }
	f.must(f.use(threadA, onServer), true, "did not start")
	f.findChrome = func() string { return "" }
	f.must(f.use(threadA, onServer), true, "no Chrome or Chromium")
}

func TestTheStartEndsWhatAKilledServiceLeft(t *testing.T) {
	t.Parallel()
	f := newFixture(t, 1)
	other := newFixture(t, quiet(t))
	f.core.port = quiet(t)
	f.must(f.use(threadA, onOwner), false)
	other.must(other.use(threadA, onOwner), false)
	f.remove(cliName)
	// Another program with nearly the same argument is not a session.
	like := configArg + filepath.Join(f.dir, "uam-aaaaaaaa-owner", configName+".bak")
	editor := exec.Command(filepath.Join(f.bin, "session"), f.bin, like) // #nosec G204 -- a program of the test.
	if err := editor.Start(); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = editor.Process.Kill(); _ = editor.Wait() }()
	f.until("start of the other program", func() bool { return len(processes(like)) == 1 })
	next := New(f.core, f.dir)
	next.Start()
	if len(processes(like)) != 1 {
		t.Error("the start ended a program that is not a session")
	}
	if _, err := os.Stat(f.dir); !errors.Is(err, os.ErrNotExist) || f.sessionsRun() != 0 || other.sessionsRun() != 1 {
		t.Errorf("%v, %d sessions, %d of another service", err, f.sessionsRun(), other.sessionsRun())
	}
}

// The agent can have ended its session, or changed where playwright-cli looks for it.
func TestASessionThatNoCommandReaches(t *testing.T) {
	t.Parallel()
	f := newFixture(t, quiet(t))
	f.must(f.use(threadA, onOwner), false)
	f.write("deaf", "")
	f.must(f.use(threadA, onOwner), false, "is ready")
	if f.sessionsRun() != 1 {
		t.Errorf("%d sessions", f.sessionsRun())
	}
}

func TestTheStopEndsACall(t *testing.T) {
	t.Parallel()
	f := newFixture(t, asks(t))
	f.write("ask", "")
	call := f.start(threadA, onOwner)
	f.until("card", func() bool { open, _ := f.core.cardsNow(); return open == 1 })
	f.Stop()
	f.must(f.result(call), true, "shutting down")
	f.must(f.use(threadA, onOwner), true, "shutting down")
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	f.Wait(ctx)
	if ctx.Err() != nil {
		t.Error("the stop left something behind")
	}
}
