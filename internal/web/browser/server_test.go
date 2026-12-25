package browser

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// program writes a program that stands for Chrome.
func program(t *testing.T, script string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "chrome")
	// Without the lock, a program that a parallel test starts can hold the file open
	// for writing, and then this one does not start.
	syscall.ForkLock.RLock()
	defer syscall.ForkLock.RUnlock()
	if err := os.WriteFile(path, []byte("#!/bin/sh\ncase $1 in --version) echo Google Chrome 149.0.7827.114; exit;; esac\n"+script+"\n"), 0o700); err != nil { //nolint:gosec // it must run
		t.Fatal(err)
	}
	return path
}

// newServer is a feature whose Chrome is b.
func newServer(t *testing.T, core *testCore, b *fakeBrowser) *Feature {
	t.Helper()
	f := NewServer(core, filepath.Join(t.TempDir(), "profile"))
	path := program(t, fmt.Sprintf(`for a; do case $a in --user-data-dir=*) dir=${a#*=};; esac; done
echo "$@" > "$0.args"
printf '%d\n/devtools/browser/x' > "$dir/DevToolsActivePort"
echo 'DevTools listening on ws://127.0.0.1:%d/devtools/browser/x' >&2
exec sleep 600`, b.port, b.port))
	f.load = 100 * time.Millisecond
	f.server.find = func() string {
		if _, err := os.Stat(path); err != nil {
			return ""
		}
		return path
	}
	t.Cleanup(func() {
		f.Stop()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		f.Wait(ctx)
		if ctx.Err() != nil {
			t.Error("Chrome did not end")
		}
		if _, err := os.Stat(f.server.dir); err == nil {
			t.Error("the profile stays")
		}
	})
	return f
}

func serverState(t *testing.T, f *Feature) (s serverStatus) {
	t.Helper()
	w := httptest.NewRecorder()
	f.handleServerStatus(w, httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/", nil))
	if err := json.Unmarshal(w.Body.Bytes(), &s); err != nil {
		t.Fatal(err)
	}
	return s
}

func TestEachThreadHasItsPartOfTheServersBrowser(t *testing.T) {
	t.Parallel()
	b, core := startFake(t), newCore(0)
	f := newServer(t, core, b)
	if s := serverState(t, f); s.Runs || s.Version != "Chrome 149" {
		t.Fatalf("before the first use: %+v", s)
	}
	if err := os.MkdirAll(filepath.Join(f.server.dir, "left"), 0o700); err != nil { // by a crash
		t.Fatal(err)
	}
	wants(t, do(t, f, "one", "read"), false, "Page of tab1", "[s1 button Send]")
	if _, err := os.Stat(filepath.Join(f.server.dir, "left")); err == nil {
		t.Error("the profile was not empty at the start")
	}
	wants(t, do(t, f, "two", "read"), false, "Page of tab2")
	if len(core.cards) > 0 || b.dials != 1 || len(b.spaces) != 2 || b.places["tab1"] == b.places["tab2"] {
		t.Fatalf("cards %q, %d connections, contexts %v of %v", core.cards, b.dials, b.places, b.spaces)
	}
	if got := core.shown(); got["one"] != "Chrome: Page of tab1" && got["one"] != "Edge: Page of tab1" {
		t.Errorf("the work column shows %q", got)
	}

	// A tab that a page opened belongs to the Thread, and only to that one.
	b.set(func() {
		b.tabs, b.places["pop"], b.opener = append(b.tabs, "pop"), b.places["tab1"], map[string]string{"pop": "tab1"}
	})
	res := do(t, f, "one", "tabs")
	wants(t, res, false, "Your open tabs:", "Tab of tab1", "(you are here)", "Tab of pop")
	if strings.Contains(res.Text, "tab2") || strings.Contains(res.Text, "owner") {
		t.Errorf("tabs of others: %s", res.Text)
	}
	wants(t, do(t, f, "one", "tab|pop"), false, "Page of pop")
	wants(t, do(t, f, "one", "reload"), true, "a new page was asked for") // allowed, but the fake loads nothing
	if s := serverState(t, f); !s.Runs || s.Tabs != 3 {
		t.Errorf("the state is %+v", s)
	}

	f.ThreadEnded("one")
	eventually(t, "only the tab of the second Thread", func() bool { return slices.Equal(b.open(), []string{"owner", "tab2"}) })
}

func TestCloseTheServersBrowser(t *testing.T) {
	t.Parallel()
	b, core := startFake(t), newCore(0)
	f := newServer(t, core, b)
	wants(t, do(t, f, "one", "read"), false)
	before := b.count("Accessibility")
	b.set(func() { b.silent = "Accessibility.getFullAXTree" })
	res := make(chan agentapi.HostToolResult, 1)
	go func() { res <- f.Call(t.Context(), "one", toolCall("one", "read")) }()
	eventually(t, "the call reads", func() bool { return b.count("Accessibility") > before })
	f.handleClose(httptest.NewRecorder(), nil)
	wants(t, <-res, true, "the owner closed the browser on the server")
	b.set(func() { b.silent, b.tabs, b.spaces = "", []string{"owner"}, nil })
	if s := serverState(t, f); s.Runs || len(core.shown()) > 0 {
		t.Errorf("after Close it: %+v, %v", s, core.shown())
	}
	// It starts again, and the steps for the old page do not run.
	wants(t, do(t, f, "one", "click|Send"), true, "your tab was closed", "You have no tab now")
	wants(t, do(t, f, "one", "read"), false, "Page of")
	f.disconnect(errClosed)
	wants(t, do(t, f, "one", "open||example.com"), true, "Your tab was closed. You are in a different tab now.") // which loads nothing here
	f.SettingsChanged(true, true)
	if !serverState(t, f).Runs {
		t.Error("a different setting ended it")
	}
	core.mu.Lock()
	core.off = true
	core.mu.Unlock()
	f.SettingsChanged(false, true)
	if serverState(t, f).Runs {
		t.Error("it runs while it is off")
	}
	wants(t, do(t, f, "one", "read"), true, "The browser on the server is turned off in Settings")
}

func TestUnusedTabsAndChromeEnd(t *testing.T) {
	t.Parallel()
	b := startFake(t)
	f := newServer(t, newCore(0), b)
	f.server.tabRest = 200 * time.Millisecond
	f.heartbeat = 20 * time.Millisecond
	wants(t, do(t, f, "one", "read"), false)
	eventually(t, "the tab ends", func() bool { return slices.Equal(b.open(), []string{"owner"}) })
	if !serverState(t, f).Runs {
		t.Fatal("Chrome ended with the tab")
	}
	wants(t, do(t, f, "one", "read"), true, "Your tab was closed. You have no tab now")

	// A tab of playwright-cli keeps Chrome for a longer time.
	b.set(func() { b.spaces, b.tabs, b.places["cli"] = append(b.spaces, "pw"), append(b.tabs, "cli"), "pw" })
	rest := func(chrome, cli time.Duration) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.server.chromeRest, f.server.cliRest = chrome, cli
	}
	rest(time.Millisecond, time.Hour)
	time.Sleep(100 * time.Millisecond)
	if s := serverState(t, f); !s.Runs || s.Tabs != 1 {
		t.Fatalf("with a tab of playwright-cli: %+v", s)
	}
	rest(time.Millisecond, time.Millisecond)
	eventually(t, "Chrome ends", func() bool { return !serverState(t, f).Runs })
}

func TestTheStepForPlaywright(t *testing.T) {
	t.Parallel()
	b, core := startFake(t), newCore(0)
	f := newServer(t, core, b)
	const one, two = "aaaaaaaa-0000-4000-8000-000000000001", "bbbbbbbb-0000-4000-8000-000000000001"
	res := do(t, f, one, "cli")
	wants(t, res, false, fmt.Sprintf("\nPLAYWRIGHT_CLI_SESSION=uam-aaaaaaaa PLAYWRIGHT_MCP_CDP_ENDPOINT=http://127.0.0.1:%d PLAYWRIGHT_MCP_ISOLATED=true\n", b.port), "`close`")
	if len(b.open()) != 1 || len(core.shown()) > 0 {
		t.Errorf("the step opened a tab: %v, %v", b.open(), core.shown())
	}
	wants(t, do(t, f, two, "read", "cli"), false, "uam-bbbbbbbb")
	for _, step := range []string{"close|Page", "show|Page", "window||a.example"} {
		wants(t, do(t, f, one, step), true, "works only with the owner's browser")
	}
	// The owner's browser has no such step.
	mine := newFeature(t, newCore(b.port))
	mine.grace = 5 * time.Second
	b.set(func() { b.info = `{"webSocketDebuggerUrl":"ws://localhost/devtools/browser/x"}` })
	wants(t, do(t, mine, one, "cli"), true, "cli works only with the browser on the server")
}

// A ref of one browser fits no control of the other one, whatever the
// conversation was offered since it got the ref.
func TestRefsBelongToTheirBrowser(t *testing.T) {
	t.Parallel()
	b := startFake(t)
	b.info = `{"webSocketDebuggerUrl":"ws://localhost/devtools/browser/x"}`
	mine := startFake(t)
	mine.info = b.info
	mine.set(func() { mine.name = "Approve" })
	owner, server := newFeature(t, newCore(mine.port)), newServer(t, newCore(0), b)
	owner.grace = 5 * time.Second
	call := func(o Offer, browser, steps string) agentapi.HostToolResult {
		c := toolCall("one", "read")
		c.Arguments = json.RawMessage(fmt.Sprintf(`{"browser":%q,"steps":[%s]}`, browser, steps))
		return o.Call(t.Context(), owner, server, "one", c)
	}
	both := Offer{Owner: true, Server: true}
	wants(t, call(both, "owner", `{"do":"read"}`), false, "[e1 button Approve]")
	wants(t, call(both, "", `{"do":"read"}`), false, "[s1 button Send]")
	server.SettingsChanged(false, true)
	const clickS1, clickE1 = `{"do":"click","on":"s1"}`, `{"do":"click","on":"[e1]"}`
	wants(t, call(Offer{Owner: true}, "", clickS1), true, "s1 is a control in the browser on the server, and this call is for the owner's browser")
	wants(t, call(both, "", `{"do":"read"}`), true, "Your tab was closed")
	wants(t, call(both, "", `{"do":"read"}`), false, "button Send]")
	wants(t, call(both, "", clickE1), true, "e1 is a control in the owner's browser, and this call is for the browser on the server")
	if n := mine.count("Input.") + b.count("Input."); n > 0 {
		t.Errorf("%d clicks", n)
	}
}

// A call that was stopped while its browser context or its tab was made leaves
// nothing, and the next one keeps its own.
func TestACallThatEndedLeavesNothing(t *testing.T) {
	t.Parallel()
	for _, method := range []string{"Browser.setDownloadBehavior", "Target.createTarget"} {
		t.Run(method, func(t *testing.T) {
			t.Parallel()
			b := startFake(t)
			f := newServer(t, newCore(0), b)
			goOn := sync.OnceFunc(func() { close(b.goOn) })
			defer goOn()
			b.set(func() { b.late, b.goOn = method, make(chan struct{}) })
			ctx, cancel := context.WithCancel(t.Context())
			res := make(chan agentapi.HostToolResult, 1)
			go func() { res <- f.Call(ctx, "one", toolCall("one", "read")) }()
			eventually(t, "it is asked", func() bool { return b.count(method) == 1 })
			cancel()
			wants(t, <-res, true, "canceled")
			wants(t, do(t, f, "one", "read"), false, "button Send]")
			f.mu.Lock()
			own, current := slices.Clone(f.threads["one"].own), f.threads["one"].current
			f.mu.Unlock()
			if len(own) != 1 || own[0] != current {
				t.Errorf("the tabs of the Thread are %v, and it is in %s", own, current)
			}
			goOn()
			eventually(t, "one context and one tab", func() bool { b.mu.Lock(); defer b.mu.Unlock(); return len(b.spaces) == 1 && len(b.tabs) == 2 })
			wants(t, do(t, f, "one", "read"), false, "button Send]") // still in its tab
			f.ThreadEnded("one")
			eventually(t, "no tab", func() bool { return slices.Equal(b.open(), []string{"owner"}) })
		})
	}
}

// The end of a call counts from before the next one can start.
func TestTheLastUseIsKnownBeforeTheTurnIsFree(t *testing.T) {
	t.Parallel()
	core := newCore(0)
	f := newServer(t, core, startFake(t))
	seen := false
	core.ended = func() {
		f.mu.Lock()
		defer f.mu.Unlock()
		seen = len(f.threads["one"].turn) == 0 && !f.threads["one"].used.IsZero()
	}
	wants(t, do(t, f, "one", "read"), false)
	if !seen {
		t.Error("the turn was free, and the Thread looked unused")
	}
}

func TestTheVersionOfAProgramThatHangs(t *testing.T) {
	t.Parallel()
	s := &server{}
	dir := t.TempDir()
	write := func(name, script string) string {
		path := filepath.Join(dir, name)
		syscall.ForkLock.RLock()
		defer syscall.ForkLock.RUnlock()
		if err := os.WriteFile(path, []byte("#!/bin/sh\n"+script+"\n"), 0o700); err != nil { //nolint:gosec // it must run
			t.Fatal(err)
		}
		return path
	}
	started := time.Now()
	if v := s.versionOf(t.Context(), write("leaves", "sleep 8 &\necho Chromium 149.0.1")); v != "Chromium 149" || time.Since(started) > 4*time.Second {
		t.Errorf("%q after %v", v, time.Since(started))
	}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan string)
	path := write("hangs", "touch \"$0.on\"\nexec sleep 8")
	go func() { done <- s.versionOf(ctx, path) }()
	eventually(t, "it runs", func() bool { _, err := os.Stat(path + ".on"); return err == nil })
	if !s.versionMu.TryLock() {
		t.Error("the lock is held while the program runs")
	} else {
		s.versionMu.Unlock()
	}
	cancel()
	if v := <-done; v != "" {
		t.Errorf("a program that says nothing gives %q", v)
	}
}

func TestTheSandboxSetting(t *testing.T) {
	t.Parallel()
	core := newCore(0)
	f := newServer(t, core, startFake(t))
	args := func() string {
		text, err := os.ReadFile(f.server.find() + ".args")
		if err != nil {
			t.Fatal(err)
		}
		return string(text)
	}
	wants(t, do(t, f, "one", "read"), false)
	if strings.Contains(args(), "no-sandbox") {
		t.Fatalf("without the setting: %s", args())
	}
	core.mu.Lock()
	core.noBox = true
	core.mu.Unlock()
	f.server.problem = errNoSandbox
	f.SettingsChanged(true, false)
	if s := serverState(t, f); s.Runs || s.Problem != "" {
		t.Errorf("after the change: %+v", s)
	}
	wants(t, do(t, f, "one", "read"), true, "Your tab was closed. You have no tab now")
	if !strings.Contains(args(), "--no-sandbox") {
		t.Errorf("with the setting: %s", args())
	}
}

func TestChromeThatDoesNotStart(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct{ script, want, problem string }{
		"sandbox": {"echo 'FATAL: No usable sandbox! If you want' >&2; sleep 0.2; exit 1", "chrome cannot make its sandbox", problemSandbox},
		"other":   {"echo 'cannot open shared object file' >&2; sleep 0.2; exit 1", "cannot open shared object file", problemStart},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := newServer(t, newCore(0), startFake(t))
			path := program(t, c.script)
			f.server.find = func() string { return path }
			wants(t, do(t, f, "one", "read"), true, c.want)
			if s := serverState(t, f); s.Runs || s.Problem != c.problem {
				t.Errorf("the state is %+v", s)
			}
		})
	}
}

func TestFindChrome(t *testing.T) {
	path, home := t.TempDir(), t.TempDir()
	t.Setenv("PATH", path)
	t.Setenv("XDG_CACHE_HOME", home)
	t.Setenv("HOME", home)
	cache, _ := os.UserCacheDir()
	if got := findChrome(); got != "" {
		t.Fatalf("found %q", got)
	}
	add := func(p string) string {
		if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte("#!/bin/sh\n"), 0o700); err != nil { //nolint:gosec // it must be a program
			t.Fatal(err)
		}
		return p
	}
	add(filepath.Join(cache, "ms-playwright/chromium-998/chrome-linux/chrome"))
	want := add(filepath.Join(cache, "ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-linux64/chrome-headless-shell"))
	add(filepath.Join(cache, "ms-playwright/chromium-1248/chrome-linux64/chrome"))
	if got := findChrome(); got != want {
		t.Errorf("the newest is %q", got)
	}
	if want = add(filepath.Join(path, "chromium")); findChrome() != want {
		t.Errorf("PATH does not come first: %q", findChrome())
	}
}

// The tool of a conversation names the browsers it was offered, and a call goes
// to no other one.
func TestOffer(t *testing.T) {
	t.Parallel()
	core := newCore(0)
	core.off = true // so each browser answers with its own words
	owner, server := New(core), NewServer(core, t.TempDir())
	for _, c := range []struct {
		offer       Offer
		browser     string
		want        string
		argument    bool
		description string
	}{
		{Offer{Owner: true}, "", errOff.Error(), false, "Use the Edge or Chrome on the owner's own computer"},
		{Offer{Owner: true}, "server", "no browser", false, ""},
		{Offer{Server: true}, "", errServerOff.Error(), false, "without the owner's sign-ins"},
		{Offer{Server: true}, "owner", "no browser", false, "step cli"},
		{Offer{Owner: true, Server: true}, "", errServerOff.Error(), true, "`browser` = owner"},
		{Offer{Owner: true, Server: true}, "owner", errOff.Error(), true, "step cli"},
		{Offer{Owner: true, Server: true}, "mine", "no browser", true, ""},
	} {
		tool := c.offer.Tool()
		props, _ := tool.Parameters["properties"].(map[string]any)
		if _, ok := props["browser"]; ok != c.argument || !strings.Contains(tool.Description, c.description) || !tool.MainAgentOnly {
			t.Errorf("%+v gives the tool %+v", c.offer, tool)
		}
		call := toolCall("one", "read")
		if c.browser != "" {
			call.Arguments = json.RawMessage(fmt.Sprintf(`{"browser":%q,"steps":[{"do":"read"}]}`, c.browser))
		}
		wants(t, c.offer.Call(t.Context(), owner, server, "one", call), true, c.want)
	}
	if text := (Offer{Owner: true}).Tool().Description; strings.Contains(fmt.Sprint((Offer{Owner: true}).Tool()), ", cli (") || strings.Contains(text, "server") {
		t.Errorf("the tool of the owner's browser speaks of the server: %s", text)
	}
}
