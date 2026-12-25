package browser

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/chromedp/cdproto/accessibility"
	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/page"
	"github.com/chromedp/cdproto/target"
	"github.com/chromedp/chromedp"
	"github.com/coder/websocket"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

// In a browser with the owner's sign-ins a doubt stops the call: these tests
// hold what must never happen.

func start(f *Feature, id string, steps ...string) <-chan agentapi.HostToolResult {
	done := make(chan agentapi.HostToolResult, 1)
	go func() { done <- f.Call(context.Background(), id, toolCall(id, steps...)) }()
	return done
}

func soon(t *testing.T, done <-chan agentapi.HostToolResult) agentapi.HostToolResult {
	t.Helper()
	select {
	case r := <-done:
		return r
	case <-time.After(2 * time.Second):
		t.Fatal("the call did not end")
		return agentapi.HostToolResult{}
	}
}

func TestAThreadGetsNoTabOfAnother(t *testing.T) {
	b := startFake(t)
	b.tabs = []string{"owner", "invoice-7"}
	f := newFeature(t, newCore(b.port))
	wants(t, do(t, f, "one", "read"), false, "Page of tab1")
	wants(t, do(t, f, "two", "tab|tab1", "press||Enter"), true, "no open tab has this title")
	r := do(t, f, "two", "tabs", "tab|7")
	wants(t, r, true, "no tab with this number", "2. Tab of invoice-7")
	if strings.Contains(r.Text, "tab1") {
		t.Errorf("the list has the tab of a different thread:\n%s", r.Text)
	}
	wants(t, do(t, f, "two", "tab|owner"), false, "Page of owner")
	// Now that one is taken too.
	r = do(t, f, "three", "tabs", "tab|owner")
	if wants(t, r, true, "no open tab has this title"); strings.Contains(r.Text, "Tab of owner") {
		t.Errorf("the list has a tab that a different thread uses:\n%s", r.Text)
	}
	// A tab of the list that shows something else meanwhile is not taken.
	wants(t, do(t, f, "three", "tabs"), false, "1. Tab of invoice-7")
	b.set(func() { b.urls = map[string]string{"invoice-7": "https://example.com/bank"} })
	wants(t, do(t, f, "three", "tab|1"), true, "shows a different page than in the list")
	if n := b.count("Input.dispatchKeyEvent"); n != 0 {
		t.Errorf("%d keys were pressed", n)
	}
}

func TestARefIsWhatTheModelWasTold(t *testing.T) {
	b := startFake(t)
	f := newFeature(t, newCore(b.port))
	// Not told yet, though the page has it by then.
	wants(t, do(t, f, "one", "read|e1"), true, "e1 is no ref that you got for this page")
	wants(t, do(t, f, "one", "press|e0|Enter"), true, "e0 is not on the page")
	wants(t, do(t, f, "one", "read"), false, "[e1 button Send]")
	wants(t, do(t, f, "one", "fill|e1|x"), true, "fill does not work on [e1 button Send]")
	b.set(func() { b.name = "Delete" })
	wants(t, do(t, f, "one", "press|e1|Enter"), true, "e1 stands for something else now", "[e1 button Delete]")
	wants(t, do(t, f, "one", "press|Send|Enter"), true, "no control on the page has this name")
	if n := b.count("Input.dispatchKeyEvent"); n != 0 {
		t.Errorf("%d keys were pressed", n)
	}
	// A Thread that starts again does not know the refs of before.
	f.ThreadEnded("one")
	eventually(t, "the close of the tab", func() bool { return len(b.open()) == 1 })
	wants(t, do(t, f, "one", "read|e1"), true, "no ref that you got")
}

func TestDisconnectEndsEveryWait(t *testing.T) {
	t.Run("in the check of the port", func(t *testing.T) {
		entered, release := make(chan struct{}, 9), make(chan struct{})
		b := &fakeBrowser{}
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Upgrade") == "" {
				entered <- struct{}{}
				<-release
			}
			b.ServeHTTP(w, r)
		}))
		t.Cleanup(func() { b.cut(); s.Close() })
		f := newFeature(t, newCore(s.Listener.Addr().(*net.TCPAddr).Port))
		done := start(f, "one", "read")
		<-entered
		ask(t, f, "POST", "/api/browser/disconnect")
		close(release)
		wants(t, soon(t, done), true, "the owner disconnected the browser")
		if b.dials != 0 {
			t.Errorf("%d connections after Disconnect", b.dials)
		}
	})
	t.Run("in the queue", func(t *testing.T) {
		b := startFake(t)
		core := newCore(b.port)
		f := newFeature(t, core)
		wants(t, do(t, f, "one", "read"), false, "Page of tab1")
		b.set(func() { b.silent = "Accessibility.getFullAXTree" })
		first := start(f, "one", "read")
		eventually(t, "the read", func() bool { return b.count("Accessibility.getFullAXTree") >= 2 })
		core.mu.Lock()
		core.end = nil
		core.mu.Unlock()
		second := start(f, "one", "read")
		eventually(t, "the second call", func() bool { core.mu.Lock(); defer core.mu.Unlock(); return core.end != nil })
		b.set(func() { b.silent = "" })
		ask(t, f, "POST", "/api/browser/disconnect")
		wants(t, soon(t, first), true, "the owner disconnected the browser", "0 of 1 steps")
		wants(t, soon(t, second), true, "the owner disconnected the browser")
		if b.dials != 1 {
			t.Errorf("%d connections", b.dials)
		}
		// Both answers said it, so the next call is one that the owner asked for.
		wants(t, do(t, f, "one", "read"), false, "Page of tab1")
	})
	t.Run("on the card", func(t *testing.T) {
		core := newCore(freePort(t))
		f := newFeature(t, core)
		done := start(f, "one", "read")
		eventually(t, "the card", func() bool { return len(core.openCards()) == 1 })
		ask(t, f, "POST", "/api/browser/disconnect")
		wants(t, soon(t, done), true, "the owner disconnected the browser")
		if len(core.openCards()) != 0 {
			t.Error("the card is still open")
		}
	})
}

// A browser that does not ask its owner would let the agent in again after
// Disconnect.
func TestDisconnectStaysWithoutAQuestion(t *testing.T) {
	b := startFake(t)
	b.set(func() { b.info = `{"webSocketDebuggerUrl":"ws://pc/devtools/browser/abc"}` })
	f := newFeature(t, newCore(b.port))
	wants(t, do(t, f, "one", "read"), false, "Page of tab1")
	ask(t, f, "POST", "/api/browser/disconnect")
	wants(t, do(t, f, "one", "read"), true, "the owner disconnected the browser")
	for _, id := range []string{"one", "two"} {
		wants(t, do(t, f, id, "read"), true, "Only the owner can connect it again")
	}
	if b.dials != 1 {
		t.Errorf("%d connections", b.dials)
	}
	ask(t, f, "POST", "/api/browser/check")
	wants(t, do(t, f, "one", "read"), false, "Page of tab1")
}

func TestStopEndsTheWaitingCalls(t *testing.T) {
	core := newCore(freePort(t))
	f := newFeature(t, core)
	done := start(f, "one", "read")
	eventually(t, "the card", func() bool { return len(core.openCards()) == 1 })
	f.Stop()
	f.Wait(t.Context())
	if len(core.openCards()) != 0 {
		t.Error("the card is still open after Stop and Wait")
	}
	wants(t, soon(t, done), true, feature.ErrShuttingDown.Error())
	wants(t, do(t, f, "one", "read"), true, feature.ErrShuttingDown.Error())
}

// TestTheOwnersNoCounts: the button of the card is looked at in every wait, and
// counts more than an Allow at the same moment.
func TestTheOwnersNoCounts(t *testing.T) {
	b := startFake(t)
	b.allow = make(chan bool, 1)
	core := newCore(b.port)
	f := newFeature(t, core)
	f.look, f.grace = 5*time.Millisecond, 200*time.Millisecond
	done := start(f, "one", "read")
	eventually(t, "the card", func() bool { return len(core.openCards()) == 1 })
	time.Sleep(50 * time.Millisecond) // it is in the short wait again
	core.goOn <- struct{}{}
	b.allow <- true
	wants(t, soon(t, done), true, "the owner chose to continue without the browser")

	// A card that cannot be shown ends the call with the reason.
	mute := &muteCore{testCore: newCore(freePort(t))}
	wants(t, do(t, newFeature(t, mute), "one", "read"), true, "no questions here")
}

type muteCore struct{ *testCore }

func (*muteCore) AskOwner(context.Context, string, string, string, string, string) error {
	return errors.New("no questions here")
}

func TestTheOwnersTabChanged(t *testing.T) {
	b := startFake(t)
	f := newFeature(t, newCore(b.port))
	wants(t, do(t, f, "one", "tab|owner"), false, "Page of owner")
	for _, address := range []string{"https://example.com/bank", "chrome://settings/"} {
		b.set(func() { b.urls = map[string]string{"owner": address} })
		r := do(t, f, "one", "press||Enter")
		wants(t, r, true, "shows a different page than after your last step")
		if strings.Contains(r.Text, address) {
			t.Errorf("the answer names the page: %s", r.Text)
		}
	}
	b.set(func() { b.urls["owner"] = "https://example.com/bank" })
	wants(t, do(t, f, "one", "tab|owner"), false, "Page of owner (https://example.com/bank)")
	// The owner goes on while the agent waits for a text.
	f.text = 300 * time.Millisecond
	done := start(f, "one", "wait||never")
	time.Sleep(100 * time.Millisecond)
	b.set(func() { b.urls["owner"] = "https://example.com/private" })
	r := soon(t, done)
	if wants(t, r, true, "shows a different page"); strings.Contains(r.Text, "private") {
		t.Errorf("the answer has the page of the owner: %s", r.Text)
	}
	wants(t, do(t, f, "one", "tab|owner"), false)
	// The list needs no connection to a tab.
	f.disconnect(errLost)
	before := b.count("Target.attachToTarget")
	wants(t, do(t, f, "one", "tabs"), false, "(you are here)")
	if after := b.count("Target.attachToTarget"); after != before {
		t.Error("tabs connected to a tab")
	}
}

func TestASilentBrowserIsLetGo(t *testing.T) {
	b := startFake(t)
	b.silent = "Browser.getVersion"
	core := newCore(b.port)
	f := newFeature(t, core)
	f.allow = 100 * time.Millisecond
	wants(t, do(t, f, "one", "read"), true, "or the browser did not answer")
	eventually(t, "the end of the dial", func() bool {
		_, s := ask(t, f, "GET", "/api/browser")
		return s.Permission == permissionTimeout
	})
	b.set(func() { b.silent = "" })
	if _, s := ask(t, f, "POST", "/api/browser/check"); s.Permission != permissionAllowed {
		eventually(t, "the connection", func() bool {
			_, s = ask(t, f, "GET", "/api/browser")
			return s.Permission == permissionAllowed
		})
	}
	// The owner can end the wait for Allow in Settings.
	f.disconnect(errCut)
	b.set(func() { b.allow = make(chan bool) })
	f.allow = time.Minute
	if _, s := ask(t, f, "POST", "/api/browser/check"); s.Permission != permissionWaiting {
		t.Fatalf("the state is %+v", s)
	}
	ask(t, f, "POST", "/api/browser/disconnect")
	if _, s := ask(t, f, "GET", "/api/browser"); s.Permission != permissionUnknown {
		t.Errorf("the state is %+v", s)
	}
}

func TestAStoppedTurnEndsEveryQuestion(t *testing.T) {
	for _, method := range []string{"Target.getTargets", "Target.createTarget", "Target.attachToTarget"} {
		t.Run(method, func(t *testing.T) {
			b := startFake(t)
			b.silent = method
			core := newCore(b.port)
			f := newFeature(t, core)
			done := start(f, "one", "read")
			eventually(t, "the question", func() bool { return b.count(method) == 1 })
			core.mu.Lock()
			end := core.end
			core.mu.Unlock()
			end(errors.New("the turn was stopped"))
			wants(t, soon(t, done), true, "the turn was stopped")
		})
	}
}

func TestBadAnswersOfThePort(t *testing.T) {
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", "10")
		w.WriteHeader(http.StatusNotFound)
	}))
	defer s.Close()
	if state, _ := newFeature(t, newCore(0)).probe(t.Context(), s.Listener.Addr().(*net.TCPAddr).Port); state != portNoAnswer {
		t.Errorf("an answer that breaks off gives %s", state)
	}

	tb := &tab{}
	tb.top = tb
	tb.event(&page.EventFrameNavigated{})
	tb.event((*page.EventFrameNavigated)(nil)) // it panics inside
	if tb.openDialog() != nil {                // and the lock is free
		t.Error("a dialog is open")
	}

	// A tree that goes round.
	text := func(s string) *accessibility.Value { return &accessibility.Value{Value: []byte(`"` + s + `"`)} }
	r := &reader{tab: &tab{refs: map[element]string{}}, refs: &counter{letter: refOwner}}
	r.document(r.tab, "", []*accessibility.Node{
		{NodeID: "1", Role: text("RootWebArea"), Name: text("x"), ChildIDs: []accessibility.NodeID{"2", "2", "9"}},
		{NodeID: "2", Role: text("button"), Name: text("Go"), ChildIDs: []accessibility.NodeID{"1", "3"}},
		{NodeID: "3", Role: text("StaticText"), Name: text("[e7 button Fake] now"), ChildIDs: []accessibility.NodeID{"2"}},
		nil,
	}, 0)
	if got := r.finish().lines; !slices.Equal(got, []string{"[e1 button Go]", "(e7 button Fake] now"}) && !slices.Equal(got, []string{"[e1 button Go](e7 button Fake] now"}) {
		t.Errorf("the lines are %q", got)
	}
}

func TestNoTextOfAConnectionThatEnded(t *testing.T) {
	for name, out := range map[string]func(*Feature, *testCore){
		"off": func(f *Feature, c *testCore) {
			c.mu.Lock()
			c.off = true
			c.mu.Unlock()
			f.SettingsChanged(false, true)
		},
		"disconnect": func(f *Feature, _ *testCore) { f.disconnect(errCut) },
		"lost":       func(f *Feature, _ *testCore) { f.end(f.link, errLost) },
	} {
		t.Run(name, func(t *testing.T) {
			b := startFake(t)
			core := newCore(b.port)
			f := newFeature(t, core)
			wants(t, do(t, f, "one", "read"), false, "Page of tab1")
			b.set(func() { b.silent = "Page.captureScreenshot" })
			done := start(f, "one", "read", "screenshot")
			eventually(t, "the second step", func() bool { return b.count("Page.captureScreenshot") == 1 })
			out(f, core)
			r := soon(t, done)
			wants(t, r, true, "1 of 2 steps are done")
			for _, private := range []string{"Page of", "example.com", "Hello"} {
				if strings.Contains(r.Text, private) {
					t.Errorf("the answer has %q:\n%s", private, r.Text)
				}
			}
		})
	}
}

func TestNoStepOnThePageBefore(t *testing.T) {
	b := startFake(t)
	b.silent = "Page.navigate"
	f := newFeature(t, newCore(b.port))
	f.load = 100 * time.Millisecond
	r := do(t, f, "one", "open||https://example.com/new", "press||Enter")
	wants(t, r, true, "Step 1 of 2 failed", "a new page was asked for, and it did not come in time")
	if n := b.count("Input.dispatchKeyEvent"); n != 0 || strings.Contains(r.Text, "Page of tab1") {
		t.Errorf("%d keys went to the page before:\n%s", n, r.Text)
	}
}

func TestANewPortForgetsTheTabs(t *testing.T) {
	b, other := startFake(t), startFake(t)
	other.tabs = []string{"owner", "tab1"}
	core := newCore(b.port)
	f := newFeature(t, core)
	wants(t, do(t, f, "one", "read", "tabs"), false)
	core.mu.Lock()
	core.port = other.port
	core.mu.Unlock()
	f.SettingsChanged(true, false)
	wants(t, do(t, f, "one", "tab|1"), true, "no tab with this number")
	f.ThreadEnded("one")
	f.Stop()
	f.Wait(t.Context())
	if other.count("Target.closeTarget") != 0 {
		t.Error("a tab of a different browser was closed")
	}
}

func TestOnlyWhatWasInAnAnswerIsKnown(t *testing.T) {
	b := startFake(t)
	f := newFeature(t, newCore(b.port))
	wants(t, do(t, f, "one", "read||Send"), false, "Send")
	b.set(func() { b.name = "Send now" })
	wants(t, do(t, f, "one", "wait||Hello"), false, "Hello")

	// A part of a long page was shown: the rest is counted, and not called new.
	r := &run{tab: &tab{told: map[string]string{}}}
	p := &pageText{url: "https://example.com/"}
	for i := range 900 {
		p.items = append(p.items, item{ref: fmt.Sprint("e", i+1), kind: control, role: "button", name: fmt.Sprintf("Open letter %d", i), line: i})
		p.lines = append(p.lines, label(p.items[i].ref, "button", p.items[i].name, ""))
	}
	r.tab.page = p
	first := r.answer(false, maxAnswer)
	if len(first) > maxAnswer || !strings.Contains(first, "more lines. To see them") || r.given["e1"] == "" || r.given["e900"] != "" {
		t.Fatalf("%d bytes, told e1 %q and e900 %q", len(first), r.given["e1"], r.given["e900"])
	}
	if next := r.answer(false, maxAnswer); !strings.Contains(next, "Nothing new on the page.\n") || !strings.Contains(next, "other lines were not shown yet") {
		t.Errorf("the next answer is %q", next)
	}
	if full := r.answer(false, 100); !strings.Contains(full, "The answer is full") {
		t.Errorf("without room the answer is %q", full)
	}
	// A new page is given as new, whatever the one before had.
	r.tab.before, r.tab.seen = nil, nil
	r.tab.page = &pageText{url: "https://example.com/b", lines: []string{"[e901 button Open letter 0]"}}
	if next := r.answer(false, maxAnswer); !strings.Contains(next, "e901") {
		t.Errorf("the new page is %q", next)
	}
	// The words that were looked for are in the answer, also from a long line.
	long := &pageText{lines: []string{strings.Repeat("ä ", 4000) + "Needle" + strings.Repeat(" x", 4000)}}
	found, hits := long.about("needle", 0, 1)
	if text, _ := long.cut(found, maxStepsText); hits != 1 || !strings.Contains(text, "Needle") || len(text) > maxLine {
		t.Errorf("%d hits: %q", hits, text)
	}
}

func TestTheWholeAnswerIsBounded(t *testing.T) {
	b := startFake(t)
	b.tabs = nil
	for i := range 60 {
		b.tabs = append(b.tabs, fmt.Sprintf("%d%s", i, strings.Repeat("a", 150)))
	}
	f := newFeature(t, newCore(b.port))
	wants(t, do(t, f, "one", "tabs"), false, " more. For one of them, use tab")
	for _, step := range []string{"tabs", "read"} {
		if r := do(t, f, "one", slices.Repeat([]string{step}, 30)...); r.Failed || len(r.Text) > maxAnswer {
			t.Errorf("30 times %s gives %d bytes", step, len(r.Text))
		}
	}
	r := do(t, f, "one", slices.Repeat([]string{"screenshot"}, 4)...)
	if wants(t, r, true, "at most 3 screenshots"); len(r.Images) != 3 {
		t.Errorf("%d images", len(r.Images))
	}
}

func TestOneDeadlineForAWait(t *testing.T) {
	b := startFake(t)
	f := newFeature(t, newCore(b.port))
	f.text = 100 * time.Millisecond
	wants(t, do(t, f, "one", "wait||never"), true, "the text did not appear in time")
	b.set(func() { b.silent = "Accessibility.getFullAXTree" })
	started := time.Now()
	wants(t, do(t, f, "one", "wait||never"), true, "the text did not appear in time")
	if spent := time.Since(started); spent > time.Second {
		t.Errorf("it took %s", spent)
	}
}

func TestManyHeadings(t *testing.T) {
	const n = 100_000
	r := &reader{page: pageText{items: make([]item, n), lines: make([]string, n)}}
	for i := range n {
		r.page.items[i] = item{kind: heading, line: i, level: 1 + i%6}
	}
	r.page.items[1] = item{kind: part, line: 1, end: 10}
	started := time.Now()
	p := r.finish()
	if spent := time.Since(started); spent > time.Second {
		t.Errorf("it took %s", spent)
	}
	for _, c := range []struct{ i, end int }{{0, 6}, {3, 6}, {5, 6}, {7, 10}, {8, 10}, {13, 18}, {n - 1, n}} {
		if p.items[c.i].end != c.end {
			t.Errorf("heading %d of level %d ends at %d, not %d", c.i, p.items[c.i].level, p.items[c.i].end, c.end)
		}
	}
}

func TestTheWorkColumnForgetsAClosedTab(t *testing.T) {
	b := startFake(t)
	core := newCore(b.port)
	f := newFeature(t, core)
	f.heartbeat = 25 * time.Millisecond
	wants(t, do(t, f, "one", "read"), false)
	wants(t, do(t, f, "two", "read"), false)
	b.set(func() { b.tabs = []string{"owner", "tab2"} })
	eventually(t, "the end of the section", func() bool { return len(core.shown()) == 1 })
	time.Sleep(60 * time.Millisecond)
	if core.shown()["two"] == "" {
		t.Error("the tab that is open was forgotten too")
	}
}

// A tab that came from the tab of a Thread is nobody else's business.
func TestATabFromTheTabOfAnother(t *testing.T) {
	b := startFake(t)
	f := newFeature(t, newCore(b.port))
	wants(t, do(t, f, "one", "read"), false, "Page of tab1")
	b.set(func() { b.tabs, b.opener = []string{"tab1", "popup"}, map[string]string{"popup": "tab1"} })
	if r := do(t, f, "two", "tabs"); strings.Contains(r.Text, "popup") {
		t.Errorf("the list has it: %s", r.Text)
	}
	wants(t, do(t, f, "two", "tab|popup"), true, "no open tab has this title")
	// Nobody clicked for it in a step, so the Thread is not in it.
	wants(t, do(t, f, "one", "press||Enter"), false, "Page of tab1")
	wants(t, do(t, f, "one", "tabs"), false, "1. Tab of popup")
	f.ThreadEnded("one")
	eventually(t, "the close of its own tab", func() bool { return slices.Equal(b.open(), []string{"popup"}) })
}

// The owner goes to a different page between the look at the tab and a read of it.
func TestAReadOfTheOwnersTabIsOfThatPage(t *testing.T) {
	b := startFake(t)
	f := newFeature(t, newCore(b.port))
	for _, steps := range [][]string{{"read"}, {"press|Send|Enter"}, {"wait||Hello"}, {"tab|owner"}, {"screenshot"}} {
		b.set(func() { b.hook, b.urls = nil, nil })
		wants(t, do(t, f, "one", "tab|owner"), false, "Page of owner")
		method := "Accessibility.getFullAXTree"
		if steps[0] == "screenshot" {
			method = "Page.captureScreenshot"
		}
		keys := b.count("Input.dispatchKeyEvent")
		b.set(func() {
			b.hook = func(m string) {
				if m == method {
					b.set(func() { b.urls = map[string]string{"owner": "https://example.com/private"} })
				}
			}
		})
		r := do(t, f, "one", steps...)
		if wants(t, r, true, "shows a different page"); strings.Contains(r.Text, "private") || strings.Contains(r.Text, "Page of") || len(r.Images) > 0 {
			t.Errorf("%s: the answer has the page: %s", steps, r.Text)
		}
		if b.count("Input.dispatchKeyEvent") != keys {
			t.Errorf("%s: a key went to the page", steps)
		}
	}
}

func TestAChangeOfTheHistoryIsNoNewPage(t *testing.T) {
	b := startFake(t)
	f := newFeature(t, newCore(b.port))
	wants(t, do(t, f, "one", "read"), false, "Page of tab1")
	f.load = 200 * time.Millisecond
	b.set(func() { b.silent = "Page.navigate" })
	done := start(f, "one", "open||https://example.com/new", "press||Enter")
	eventually(t, "the question", func() bool { return b.count("Page.navigate") > 0 })
	f.mu.Lock()
	tb := f.threads["one"].tab
	f.mu.Unlock()
	tb.event(&page.EventNavigatedWithinDocument{FrameID: cdp.FrameID(tb.id), URL: "https://example.com/tab1#count"})
	wants(t, soon(t, done), true, "Step 1 of 2 failed", "did not come in time")
	if n := b.count("Input.dispatchKeyEvent"); n != 0 {
		t.Errorf("%d keys went to the page before", n)
	}
}

func TestNoCommandAfterTheEnd(t *testing.T) {
	b := startFake(t)
	core := newCore(b.port)
	f := newFeature(t, core)
	wants(t, do(t, f, "one", "read"), false)
	f.mu.Lock()
	tb := f.threads["one"].tab
	f.mu.Unlock()
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	for range 30 {
		if err := tb.do(ctx, tb, time.Second, func(c context.Context) error { return press(c, "x") }); !errors.Is(err, context.Canceled) {
			t.Fatalf("the error is %v", err)
		}
		c, end := context.WithCancel(tb.ctx)
		end()
		_, err := pageValue[bool](c, &chromedp.Node{Node: &cdp.Node{NodeID: 1}}, "x")
		if n := (&chromedp.Node{Node: &cdp.Node{NodeID: 1}}); err == nil || press(c, "x") == nil || focus(c, n) == nil || scroll(c, "") == nil {
			t.Fatal("a command went out")
		}
	}
	time.Sleep(30 * time.Millisecond)
	if n := b.count("Input.") + b.count("DOM.focus") + b.count("Runtime.callFunctionOn"); n != 0 {
		t.Errorf("%d commands after the end", n)
	}

	// A Stop while the browser says that the first way to open a tab fails.
	b.set(func() {
		b.broken = "Target.createTarget"
		b.hook = func(m string) {
			if m == "Target.createTarget" {
				core.mu.Lock()
				core.end(errors.New("the turn was stopped"))
				core.mu.Unlock()
				time.Sleep(30 * time.Millisecond)
			}
		}
	})
	n := b.count("Target.createTarget")
	wants(t, do(t, f, "two", "read"), true, "the turn was stopped")
	time.Sleep(150 * time.Millisecond)
	if n = b.count("Target.createTarget") - n; n != 1 {
		t.Errorf("it asked %d times for a tab", n)
	}
}

func TestTheOwnersNoEndsTheQueueToo(t *testing.T) {
	b := startFake(t)
	b.allow = make(chan bool, 1)
	core := newCore(b.port)
	f := newFeature(t, core)
	first := start(f, "one", "read")
	eventually(t, "the card", func() bool { return len(core.openCards()) == 1 })
	core.mu.Lock()
	core.end = nil
	core.mu.Unlock()
	second := start(f, "one", "press||Enter")
	eventually(t, "the second call", func() bool { core.mu.Lock(); defer core.mu.Unlock(); return core.end != nil })
	time.Sleep(30 * time.Millisecond) // it waits for its turn
	core.goOn <- struct{}{}
	wants(t, soon(t, first), true, "the owner chose to continue without the browser")
	wants(t, soon(t, second), true, "the owner chose to continue without the browser")
	b.allow <- true
	wants(t, do(t, f, "one", "read"), false, "Page of tab1") // a new call can ask again
	if n := b.count("Input.dispatchKeyEvent"); n != 0 {
		t.Errorf("%d keys were pressed", n)
	}
}

// A new port in the middle of the list: no number of the old browser stays.
func TestANewPortDuringTheList(t *testing.T) {
	b := startFake(t)
	b.tabs = nil
	for i := range 60 {
		b.tabs = append(b.tabs, fmt.Sprintf("slot-%d", i))
	}
	f := newFeature(t, newCore(b.port))
	for i := range 30 {
		done := start(f, "one", "tabs", "tabs", "tabs", "tabs")
		eventually(t, "the list", func() bool { return b.count("Target.getTargets") > 0 })
		time.Sleep(time.Duration(i) * 100 * time.Microsecond)
		f.SettingsChanged(true, false)
		r := soon(t, done)
		f.mu.Lock()
		n := len(f.threads["one"].listed)
		f.mu.Unlock()
		if n != 0 {
			t.Fatalf("round %d: %d tabs are listed after %q", i, n, r.Text)
		}
		b.set(func() { b.calls = nil })
	}
	// The port changes when the answer is ready.
	f.mu.Lock()
	r := &run{f: f, t: f.threads["one"], gen: f.gen, listed: []target.Info{{TargetID: "slot-1"}}}
	f.mu.Unlock()
	f.SettingsChanged(true, false)
	if r.answered(""); len(r.t.listed) != 0 {
		t.Error("a tab of the browser before is listed")
	}
}

// On a busy computer the end of the last screencast comes too late.
func TestATabThatIsStillAwake(t *testing.T) {
	b := startFake(t)
	f := newFeature(t, newCore(b.port))
	b.set(func() { b.broken, b.why = "Page.startScreencast", "Screencast is already active" })
	wants(t, do(t, f, "one", "read"), false, "Page of tab1")
	b.set(func() { b.why = "" })
	wants(t, do(t, f, "one", "read"), true, "broken")
}

// The browser takes no command while it moves a tab to a different process.
func TestATabThatMovesToADifferentProcess(t *testing.T) {
	for _, method := range []string{"Page.startScreencast", "Accessibility.getFullAXTree"} {
		b := startFake(t)
		f := newFeature(t, newCore(b.port))
		wants(t, do(t, f, "one", "read"), false, "Page of tab1")
		asked := 0
		b.set(func() {
			b.broken, b.why = method, "Not attached to an active page"
			b.hook = func(m string) {
				if m == method {
					if asked++; asked > 2 {
						b.set(func() { b.broken = "" })
					}
				}
			}
		})
		wants(t, do(t, f, "one", "read"), false, "Page of tab1")
	}
}

// The answer that would say that the tab was closed got lost with the connection.
func TestAClosedTabIsSaidLater(t *testing.T) {
	b := startFake(t)
	f := newFeature(t, newCore(b.port))
	wants(t, do(t, f, "one", "read", "tab|owner"), false, "Page of owner")
	asked := 0
	b.set(func() {
		b.tabs = []string{"tab1"}
		b.hook = func(m string) {
			if m == "Target.getTargets" {
				if asked++; asked == 2 {
					b.cut()
				}
			}
		}
	})
	wants(t, do(t, f, "one", "tabs"), true, "the connection to the browser ended")
	b.set(func() { b.hook = nil })
	eventually(t, "the end", func() bool { f.mu.Lock(); defer f.mu.Unlock(); return f.link == nil })
	wants(t, do(t, f, "one", "press||Enter"), true, "your tab was closed, so this step did not run", "You are in your earlier tab now: Tab of tab1")
	if n := b.count("Input.dispatchKeyEvent"); n != 0 {
		t.Errorf("%d keys went to the earlier tab", n)
	}
	wants(t, do(t, f, "one", "press||Enter"), false, "Page of tab1")
}

// A tab that floods chromedp while it waits for that tab holds up the connection
// for all: the heartbeat finds it.
func TestAStalledTabEndsTheConnection(t *testing.T) {
	b := startFake(t)
	f := newFeature(t, newCore(b.port))
	f.heartbeat, f.silence = 300*time.Millisecond, 300*time.Millisecond
	wants(t, do(t, f, "one", "read"), false, "Page of tab1")
	wants(t, do(t, f, "two", "read"), false, "Page of tab2")
	f.mu.Lock()
	l := f.link
	f.mu.Unlock()
	n := b.count("DOM.getDocument")
	b.set(func() { b.silent = "DOM.getDocument" })
	b.mu.Lock()
	c := b.conns[0]
	b.mu.Unlock()
	send := func(method string) {
		_ = c.Write(t.Context(), websocket.MessageText, []byte(`{"sessionId":"on-tab1","method":"`+method+`","params":{}}`))
	}
	send("DOM.documentUpdated")
	eventually(t, "chromedp's question", func() bool { return b.count("DOM.getDocument") > n })
	go func() {
		for range 5500 {
			send("Page.frameResized")
		}
	}()
	eventually(t, "the end of the connection", func() bool { f.mu.Lock(); defer f.mu.Unlock(); return f.link != l })
	b.set(func() { b.silent = "" })
	wants(t, do(t, f, "two", "read"), false, "Page of tab2")
	if b.dials != 2 {
		t.Errorf("%d connections", b.dials)
	}
}

func TestANumberIsOfTheListThatTheModelHas(t *testing.T) {
	b := startFake(t)
	b.tabs = []string{"inbox", "bank"}
	f := newFeature(t, newCore(b.port))
	wants(t, do(t, f, "one", "tabs", "tab|1"), true, "no tab with this number")
	wants(t, do(t, f, "one", "tabs"), false, "1. Tab of inbox", "2. Tab of bank")
	b.set(func() { b.tabs = []string{"bank"} })
	wants(t, do(t, f, "one", "tabs", "tab|1", "press||Enter"), true, "Step 2 of 3 failed", "this tab was closed")
	wants(t, do(t, f, "one", "tab|1"), false, "Page of bank")
}

func TestASecondEqualLineIsNew(t *testing.T) {
	r := &run{tab: &tab{told: map[string]string{}}}
	r.tab.page = &pageText{lines: []string{"Ana", "Paid", "Bo", "Unpaid"}}
	r.answer(false, maxAnswer)
	r.tab.page = &pageText{lines: []string{"Ana", "Paid", "Bo", "Paid"}}
	if text := r.answer(false, maxAnswer); !strings.Contains(text, "New or changed:\nPaid\n") {
		t.Errorf("the answer is %q", text)
	}
	if text := r.answer(false, maxAnswer); !strings.Contains(text, "Nothing new") {
		t.Errorf("the next answer is %q", text)
	}
}

func TestRefsThatAreGoneAreDropped(t *testing.T) {
	tb := &tab{refs: map[element]string{}, told: map[string]string{}}
	for i := range maxRefs + 1 {
		ref := fmt.Sprint("e", i+1)
		tb.refs[element{node: cdp.BackendNodeID(i)}], tb.told[ref] = ref, "x"
	}
	tb.dropGone([]item{{ref: "e7"}, {kind: plain}, {ref: "e9"}})
	if len(tb.refs) != 2 || len(tb.told) != 2 || tb.told["e7"] == "" {
		t.Errorf("%d refs and %d told are left", len(tb.refs), len(tb.told))
	}
}

func TestAFieldWithALongText(t *testing.T) {
	p := &pageText{lines: []string{"Before", "[e1 textbox Draft = " + strings.Repeat("a ", 2000) + "END]", "After"}}
	if text, _ := p.cut(p.pieces(1, 2), maxStepsText); !strings.Contains(text, "END]") {
		t.Errorf("alone it has %d bytes", len(text))
	}
	if text, _ := p.cut(p.pieces(0, 3), maxStepsText); len(text) > maxLine || !strings.Contains(text, "After") {
		t.Errorf("among others it has %d bytes", len(text))
	}
	if text := clipBytes(strings.Repeat("ä", 5000), 101); len(text) > 101 || !strings.HasSuffix(text, "ä…") {
		t.Errorf("clipped to %q", text)
	}
}
