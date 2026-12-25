package browser

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// freePort is a port that nothing listens on.
func freePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = l.Close() }()
	return l.Addr().(*net.TCPAddr).Port
}

// ask calls a route of f.
func ask(t *testing.T, f *Feature, method, path string) (int, status) {
	t.Helper()
	mux := http.NewServeMux()
	f.Routes(mux)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), method, path, nil))
	var s status
	if w.Code == http.StatusOK {
		if err := json.Unmarshal(w.Body.Bytes(), &s); err != nil {
			t.Fatal(err)
		}
	}
	return w.Code, s
}

func TestOneConnectionServesAllThreads(t *testing.T) {
	b := startFake(t)
	b.allow = make(chan bool)
	core := newCore(b.port)
	f := newFeature(t, core)
	results := make(chan agentapi.HostToolResult, 2)
	for _, id := range []string{"one", "two"} {
		go func() { results <- f.Call(context.Background(), id, toolCall(id, "read")) }()
	}
	eventually(t, "a card for each Thread", func() bool { return len(core.openCards()) == 2 })
	if text := core.openCards()[0]; !strings.Contains(text, "Press Allow") {
		t.Errorf("the card says %q", text)
	}
	if _, s := ask(t, f, "GET", "/api/browser"); s.Permission != permissionWaiting || s.PortState != portReady {
		t.Errorf("the state is %+v", s)
	}
	b.allow <- true
	for range 2 {
		wants(t, <-results, false, "Page of tab", "button Send]", "Hello")
	}
	if len(core.openCards()) != 0 {
		t.Error("a card is still open")
	}
	want := status{Port: b.port, PortState: portReady, Permission: permissionAllowed, Browser: "Edge", Version: "149.0.4022.52"}
	if _, s := ask(t, f, "GET", "/api/browser"); s != want {
		t.Errorf("the state is %+v", s)
	}
	if b.dials != 1 || b.path != "/devtools/browser" {
		t.Errorf("%d connections to %s", b.dials, b.path)
	}
	if shown := core.shown(); !strings.HasPrefix(shown["one"], "Edge: Page of tab") || len(shown) != 2 {
		t.Errorf("the work column has %v", shown)
	}
	// The refs belong to a Thread, and go on over its calls.
	wants(t, do(t, f, "one", "read|e1"), false, "[e1 button Send]")
	wants(t, do(t, f, "one", "tabs"), false, "1. Tab of owner (https://example.com/owner)")
}

func TestTheOwnerSeesWhatIsMissing(t *testing.T) {
	mute, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = mute.Close() }()
	go func() { // the forwarding is there, and nothing behind it
		for {
			c, err := mute.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()
	other := httptest.NewServer(http.NotFoundHandler())
	defer other.Close()
	wrong := startFake(t)
	wrong.info = `{"webSocketDebuggerUrl":"ws://localhost:9229/6b1c"}`
	for _, c := range []struct {
		name  string
		port  int
		state string
		card  string
	}{
		{"closed", freePort(t), portClosed, ":localhost:9222"},
		{"no answer", mute.Addr().(*net.TCPAddr).Port, portNoAnswer, "no browser answers"},
		{"a web server", other.Listener.Addr().(*net.TCPAddr).Port, portOther, "A different program answers"},
		{"a different debugger", wrong.port, portOther, "A different program answers"},
	} {
		t.Run(c.name, func(t *testing.T) {
			core := newCore(c.port)
			f := newFeature(t, core)
			if code, s := ask(t, f, "POST", "/api/browser/check"); code != http.StatusOK || s.PortState != c.state || s.Permission != permissionUnknown {
				t.Errorf("the check gives %d %+v", code, s)
			}
			done := make(chan agentapi.HostToolResult, 1)
			go func() { done <- f.Call(context.Background(), "one", toolCall("one", "read")) }()
			core.goOn <- struct{}{}
			wants(t, <-done, true, "the owner chose to continue without the browser")
			if len(core.cards) != 1 || !strings.Contains(core.cards[0], c.card) {
				t.Errorf("the cards were %q", core.cards)
			}
			if !maps.Equal(core.counted(), map[string]int{"browser_declined": 1, "browser_not_there": 1}) {
				t.Errorf("counted %v", core.counts)
			}
		})
	}
}

// The statistics say how much each of the two browsers is used.
func TestTheUseIsCounted(t *testing.T) {
	b, core := startFake(t), newCore(0)
	core.port = b.port
	mine, server := newFeature(t, core), newServer(t, core, startFake(t))
	do(t, mine, "one", "read")
	do(t, mine, "one", "close|owner", "window||a.example")
	do(t, mine, "two", "click|Nothing")
	do(t, server, "one", "read", "cli")
	want := map[string]int{
		"browser_connected": 1, "browser_calls": 3, "browser_threads": 2, "browser_failed": 1, "browser_tidied": 2,
		"server_browser_connected": 1, "server_browser_calls": 1, "server_browser_threads": 1, "server_browser_cli": 1,
	}
	eventually(t, "the counts", func() bool { return maps.Equal(core.counted(), want) })
}

func TestACallGoesOnOnceTheBrowserIsThere(t *testing.T) {
	b := startFake(t)
	core := newCore(freePort(t))
	f := newFeature(t, core)
	done := make(chan agentapi.HostToolResult, 1)
	go func() { done <- f.Call(context.Background(), "one", toolCall("one", "read")) }()
	eventually(t, "the card", func() bool { return len(core.openCards()) == 1 })
	core.mu.Lock()
	core.port = b.port // the forwarding starts
	core.mu.Unlock()
	wants(t, <-done, false, "Page of tab1")
	eventually(t, "the end of the card", func() bool { return len(core.openCards()) == 0 })
}

func TestTheWaitForTheBrowserEnds(t *testing.T) {
	core := newCore(freePort(t))
	f := newFeature(t, core)
	f.allow = 60 * time.Millisecond
	wants(t, do(t, f, "one", "read"), true, "nobody made the connection", "does not answer")

	b := startFake(t)
	b.allow = make(chan bool)
	core.port = b.port
	wants(t, do(t, f, "one", "read"), true, "nobody pressed Allow")
	eventually(t, "the state", func() bool {
		_, s := ask(t, f, "GET", "/api/browser")
		return s.Permission == permissionTimeout
	})
}

func TestTheOwnerRefuses(t *testing.T) {
	b := startFake(t)
	b.allow = make(chan bool, 1)
	b.allow <- false
	f := newFeature(t, newCore(b.port))
	wants(t, do(t, f, "one", "read"), true, "the owner refused the connection")
	if _, s := ask(t, f, "GET", "/api/browser"); s.Permission != permissionRefused {
		t.Errorf("the state is %+v", s)
	}
	// A look at the page does not make the browser ask again; the check does.
	if b.dials != 1 {
		t.Errorf("%d dials", b.dials)
	}
	b.allow <- true
	if _, s := ask(t, f, "POST", "/api/browser/check"); s.Permission != permissionAllowed || s.Browser != "Edge" {
		t.Errorf("the check gives %+v", s)
	}
}

func TestABrowserThatWasStartedForIt(t *testing.T) {
	b := startFake(t)
	b.info = `{"Browser":"Chrome/149","webSocketDebuggerUrl":"ws://localhost:9999/devtools/browser/0a-1b"}`
	core := newCore(b.port)
	f := newFeature(t, core)
	f.grace = time.Minute // a busy machine connects slowly; that is not a wait for Allow
	wants(t, do(t, f, "one", "read"), false, "Page of tab1")
	if b.path != "/devtools/browser/0a-1b" || len(core.cards) != 0 {
		t.Errorf("dialled %s, cards %q", b.path, core.cards)
	}
	b.set(func() { b.broken = "Browser.getVersion" })
	wants(t, do(t, newFeature(t, core), "one", "read"), true, "did not accept the connection")
}

// TestTabsSurviveEveryWayOut holds the promise to the owner: UAM closes only
// tabs that it opened itself, and those only for a Thread that was put away.
func TestTabsSurviveEveryWayOut(t *testing.T) {
	for name, out := range map[string]func(*Feature, *testCore, *fakeBrowser){
		"disconnect": func(f *Feature, _ *testCore, _ *fakeBrowser) { f.disconnect(errCut) },
		"switch off": func(f *Feature, _ *testCore, _ *fakeBrowser) { f.SettingsChanged(false, true) },
		"new port":   func(f *Feature, _ *testCore, _ *fakeBrowser) { f.SettingsChanged(true, false) },
		"lost":       func(_ *Feature, _ *testCore, b *fakeBrowser) { b.cut() },
		"dead":       func(_ *Feature, _ *testCore, b *fakeBrowser) { b.set(func() { b.broken = "Target.getTargets" }) },
		"stop":       func(f *Feature, _ *testCore, _ *fakeBrowser) { f.Stop() },
	} {
		t.Run(name, func(t *testing.T) {
			b := startFake(t)
			core := newCore(b.port)
			f := newFeature(t, core)
			f.heartbeat = 30 * time.Millisecond
			wants(t, do(t, f, "one", "read"), false, "Page of tab1")
			wants(t, do(t, f, "two", "tab|owner"), false, "Page of owner")
			f.SettingsChanged(true, true) // some other setting
			if len(core.shown()) != 2 {
				t.Fatalf("the work column has %v", core.shown())
			}
			out(f, core, b)
			eventually(t, "the end of the connection", func() bool { return len(core.shown()) == 0 })
			if open := b.open(); !slices.Equal(open, []string{"owner", "tab1"}) || b.count("Target.closeTarget") != 0 {
				t.Errorf("these tabs are open: %v", open)
			}
			b.set(func() { b.broken = "" })
			r := do(t, f, "one", "read")
			switch name {
			case "stop":
				wants(t, r, true, "shutting down")
				return
			case "new port": // it can lead to a different browser, so nothing is known of its tabs
				wants(t, r, false, "Page of tab2")
				f.ThreadEnded("one")
				eventually(t, "the close of the new tab", func() bool { return slices.Equal(b.open(), []string{"owner", "tab1"}) })
				return
			case "disconnect": // the agent is told once
				wants(t, r, true, "the owner disconnected the browser")
				r = do(t, f, "one", "read")
			}
			// The Thread is in its tab again.
			wants(t, r, false, "Page of tab1")
			f.ThreadEnded("two")
			f.ThreadEnded("one")
			f.ThreadEnded("none")
			eventually(t, "the close of the Thread's tab", func() bool { return slices.Equal(b.open(), []string{"owner"}) })
		})
	}
}

func TestAStoppedTurnEndsTheCall(t *testing.T) {
	b := startFake(t)
	core := newCore(b.port)
	f := newFeature(t, core)
	wants(t, do(t, f, "one", "read"), false)
	b.set(func() { b.silent = "Accessibility.getFullAXTree" })
	done := make(chan agentapi.HostToolResult, 1)
	go func() { done <- f.Call(context.Background(), "one", toolCall("one", "read")) }()
	eventually(t, "the read", func() bool {
		return b.count("Accessibility.getFullAXTree tab1") == 3 || b.count("Accessibility.getFullAXTree tab1") == 2
	})
	// A second call of the Thread waits for its turn and ends too.
	core.mu.Lock()
	end := core.end
	core.mu.Unlock()
	waits, cancel := context.WithCancelCause(context.Background())
	second := make(chan agentapi.HostToolResult, 1)
	go func() { second <- f.Call(waits, "one", toolCall("one", "read")) }()
	cancel(errors.New("the turn was stopped"))
	wants(t, <-second, true, "the turn was stopped")
	end(errors.New("the turn was stopped"))
	wants(t, <-done, true, "the turn was stopped")
	b.set(func() { b.silent = "" })
	wants(t, do(t, f, "one", "read"), false, "Page of tab1")
}

func TestATabThatIsGone(t *testing.T) {
	b := startFake(t)
	f := newFeature(t, newCore(b.port))
	wants(t, do(t, f, "one", "read"), false, "Page of tab1")
	b.set(func() { b.tabs = []string{"owner"} })
	wants(t, do(t, f, "one", "read"), true, "your tab was closed, so this step did not run", "You have no tab now")
	wants(t, do(t, f, "one", "read"), false, "Page of tab2")
	wants(t, do(t, f, "one", "tab|owner"), false, "Page of owner")
	b.set(func() { b.tabs = []string{"tab2"} })
	wants(t, do(t, f, "one", "press||Enter"), true, "did not run", "You are in your earlier tab now: Tab of tab2 (https://example.com/tab2).")
	if b.count("Input.dispatchKeyEvent") != 0 {
		t.Error("a key went to a different tab")
	}
	wants(t, do(t, f, "one", "read"), false, "Page of tab2")
	b.set(func() { b.tabs = []string{"owner"} })
	wants(t, do(t, f, "one", "tabs"), false, "Your tab was closed", "1. Tab of owner")
	wants(t, do(t, f, "one", "tab|1", "read"), false, "Page of owner")
	wants(t, do(t, f, "one", "tab|nothing"), true, "no open tab has this title")

	b.set(func() { b.broken = "Target.createTarget" })
	wants(t, do(t, f, "two", "read"), true, "Step 1 of 1 failed (read)")
	b.set(func() { b.broken = "Target.getTargets" })
	wants(t, do(t, f, "two", "read"), true, "Step 1 of 1 failed (read)")
	b.set(func() { b.broken, b.tabs = "Target.attachToTarget", []string{"owner"} })
	wants(t, do(t, f, "three", "read"), true, "Step 1 of 1 failed (read)")
	if open := b.open(); !slices.Equal(open, []string{"owner"}) {
		t.Errorf("these tabs are open: %v", open)
	}
}

func TestCallsThatAreRefused(t *testing.T) {
	b := startFake(t)
	core := newCore(b.port)
	f := newFeature(t, core)
	for _, c := range []struct{ step, want string }{
		{"jump", `there is no step "jump"`},
		{"click", "click needs `on`"},
		{"press", "press needs `text`"},
		{"open||file:///etc/hosts", "starts with http:// or https://"},
		{"fill|Reply|" + strings.Repeat("x", maxStepText), "longer than 32 KB"},
	} {
		wants(t, do(t, f, "one", c.step), true, c.want)
	}
	wants(t, do(t, f, "one"), true, "give 1 to 30 steps")
	call := toolCall("one", "read")
	call.AgentID = "helper"
	wants(t, f.Call(t.Context(), "one", call), true, "only the main agent")
	call = toolCall("one", "read")
	call.Arguments = json.RawMessage(`{"script":"1"}`)
	wants(t, f.Call(t.Context(), "one", call), true)
	core.blind = true
	wants(t, do(t, f, "one", "screenshot"), true, "your model cannot look at images")
	core.blind = false
	if r := do(t, f, "one", "screenshot"); r.Failed || len(r.Images) != 1 || string(r.Images[0].Data) != "shot" {
		t.Errorf("the screenshot is %+v", r)
	}
	core.off = true
	wants(t, do(t, f, "one", "read"), true, "turned off in Settings")
	for _, route := range []string{"GET /api/browser", "POST /api/browser/check"} {
		method, path, _ := strings.Cut(route, " ")
		if code, _ := ask(t, f, method, path); code != http.StatusConflict {
			t.Errorf("%s gives %d", route, code)
		}
	}
	if code, _ := ask(t, f, "POST", "/api/browser/disconnect"); code != http.StatusNoContent {
		t.Errorf("disconnect gives %d", code)
	}
}

// TestDisconnectWhileTheBrowserAsks: an Allow that comes too late connects nothing.
func TestDisconnectWhileTheBrowserAsks(t *testing.T) {
	b := startFake(t)
	b.allow = make(chan bool)
	core := newCore(b.port)
	f := newFeature(t, core)
	done := make(chan agentapi.HostToolResult, 1)
	go func() { done <- f.Call(context.Background(), "one", toolCall("one", "read")) }()
	eventually(t, "the card", func() bool { return len(core.openCards()) == 1 })
	ask(t, f, "POST", "/api/browser/disconnect")
	wants(t, <-done, true, "the owner disconnected the browser")
	if _, s := ask(t, f, "GET", "/api/browser"); s.Permission != permissionUnknown {
		t.Errorf("the state is %+v", s)
	}
}

func TestNothingStaysBehind(t *testing.T) {
	b := startFake(t)
	before := runtime.NumGoroutine()
	f := New(newCore(b.port))
	f.grace = 20 * time.Millisecond
	for _, id := range []string{"one", "two"} {
		wants(t, do(t, f, id, "read"), false)
	}
	f.ThreadEnded("one")
	f.Stop()
	f.Wait(t.Context())
	eventually(t, "the end of all goroutines", func() bool {
		http.DefaultClient.CloseIdleConnections()
		return runtime.NumGoroutine() <= before+1 // the fake's end of a connection
	})
}

func TestBrowserName(t *testing.T) {
	for _, c := range []struct{ product, agent, name, version string }{
		{"Edg/149.0.1", "", "Edge", "149.0.1"},
		{"Chrome/149.0.1", "Mozilla/5.0 Chrome/149.0.0.0 Safari/537.36 Edg/149.0.4022.52", "Edge", "149.0.4022.52"},
		{"HeadlessChrome/149.0.1", "Mozilla/5.0", "Chrome", "149.0.1"},
		{"", "", "Browser", ""},
	} {
		if name, version := browserName(c.product, c.agent); name != c.name || version != c.version {
			t.Errorf("%q, %q give %q %q", c.product, c.agent, name, version)
		}
	}
}
