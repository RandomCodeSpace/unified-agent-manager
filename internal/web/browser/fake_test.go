package browser

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// testCore stands for the service.
type testCore struct {
	mu     sync.Mutex
	off    bool
	port   int
	blind  bool
	column map[string]string // what the work column shows, by Thread
	open   []string          // the cards that are open
	cards  []string          // all cards there were
	counts map[string]int
	end    context.CancelCauseFunc // of the last call
	goOn   chan struct{}           // presses the button of a card
	ended  func()                  // runs at the end of a call
	noBox  bool                    // starts Chrome without its sandbox
}

func newCore(port int) *testCore {
	return &testCore{port: port, column: map[string]string{}, counts: map[string]int{}, goOn: make(chan struct{})}
}

func (c *testCore) BrowserOn() bool  { c.mu.Lock(); defer c.mu.Unlock(); return !c.off }
func (c *testCore) BrowserPort() int { c.mu.Lock(); defer c.mu.Unlock(); return c.port }

func (c *testCore) ServerBrowserOn() bool                   { return c.BrowserOn() }
func (c *testCore) SetServerBrowser(id, name, title string) { c.SetBrowser(id, name, title) }

func (c *testCore) ServerBrowserNoSandbox() bool { c.mu.Lock(); defer c.mu.Unlock(); return c.noBox }

func (c *testCore) StartTurnCall(ctx context.Context, _ string) (context.Context, func(), error) {
	ctx, cancel := context.WithCancelCause(ctx)
	c.mu.Lock()
	defer c.mu.Unlock()
	c.end = cancel
	return ctx, func() {
		cancel(nil)
		if c.ended != nil {
			c.ended()
		}
	}, nil
}

func (c *testCore) AskOwner(ctx context.Context, _, _, _, text, choice string) error {
	c.mu.Lock()
	c.open, c.cards = append(c.open, text), append(c.cards, text)
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		defer c.mu.Unlock()
		c.open = slices.DeleteFunc(c.open, func(s string) bool { return s == text })
	}()
	if choice != "Continue without it" {
		return fmt.Errorf("the choice is %q", choice)
	}
	select {
	case <-c.goOn:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (c *testCore) SetBrowser(id, name, title string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if name == "" {
		delete(c.column, id)
		return
	}
	c.column[id] = name + ": " + title
}

func (c *testCore) SeesImages(string) bool { return !c.blind }
func (c *testCore) Count(name string)      { c.mu.Lock(); defer c.mu.Unlock(); c.counts[name]++ }

func (c *testCore) counted() map[string]int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return maps.Clone(c.counts)
}

func (c *testCore) openCards() []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return slices.Clone(c.open)
}

func (c *testCore) shown() map[string]string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return maps.Clone(c.column)
}

// newFeature is a feature with short waits, stopped at the end of the test.
func newFeature(t *testing.T, core Core) *Feature {
	t.Helper()
	f := New(core)
	f.look, f.grace = 20*time.Millisecond, 20*time.Millisecond
	t.Cleanup(func() {
		f.Stop()
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		f.Wait(ctx)
		if ctx.Err() != nil {
			t.Error("the connection did not end")
		}
	})
	return f
}

// do runs the steps for the Thread id. A step is "click|Send" or "fill|Reply|Hello".
func do(t *testing.T, f *Feature, id string, steps ...string) agentapi.HostToolResult {
	t.Helper()
	return f.Call(t.Context(), id, toolCall(id, steps...))
}

func toolCall(id string, steps ...string) agentapi.HostToolCall {
	list := []step{}
	for _, s := range steps {
		p := append(strings.SplitN(s, "|", 3), "", "")
		list = append(list, step{Do: p[0], On: p[1], Text: p[2]})
	}
	args, _ := json.Marshal(map[string]any{"steps": list})
	return agentapi.HostToolCall{TaskID: id, CallID: "call", Arguments: args}
}

func wants(t *testing.T, r agentapi.HostToolResult, failed bool, texts ...string) {
	t.Helper()
	if r.Failed != failed {
		t.Errorf("failed is %v", r.Failed)
	}
	for _, text := range texts {
		if !strings.Contains(r.Text, text) {
			t.Errorf("the answer lacks %q", text)
		}
	}
	if t.Failed() {
		t.Fatalf("the answer:\n%s", r.Text)
	}
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for until := time.Now().Add(5 * time.Second); !ok(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(until) {
			t.Fatalf("not in time: %s", what)
		}
	}
}

// fakeBrowser answers the protocol as far as chromedp and this package need it
// for a page that has one button. Its first tab is the owner's.
type fakeBrowser struct {
	port int

	mu sync.Mutex
	// allow holds each handshake until it gets the owner's answer; nil accepts.
	allow chan bool
	// info is the body of /json/version; "" is the browser's own switch.
	info   string
	silent string // the method that gets no answer
	broken string // the method that fails, with "broken" or why
	late   string // the method whose next answer waits for goOn
	goOn   chan struct{}
	why    string
	tabs   []string
	urls   map[string]string   // what a tab shows, if not its first page
	opener map[string]string   // the tab that a tab came from
	places map[string]string   // the browser context of a tab, if not the first one
	spaces []string            // the browser contexts that were made
	hook   func(method string) // runs before the answer
	name   string              // of the button
	made   int
	dials  int
	path   string
	calls  []string // "method target"
	conns  []*websocket.Conn
}

func startFake(t *testing.T) *fakeBrowser {
	t.Helper()
	b := &fakeBrowser{tabs: []string{"owner"}, places: map[string]string{}, spaces: []string{}}
	s := httptest.NewServer(b)
	b.port = s.Listener.Addr().(*net.TCPAddr).Port
	t.Cleanup(func() { b.cut(); s.Close() })
	return b
}

// cut ends the connections, as a forwarding that stops.
func (b *fakeBrowser) cut() {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, c := range b.conns {
		_ = c.CloseNow()
	}
	b.conns = nil
}

func (b *fakeBrowser) set(change func()) { b.mu.Lock(); defer b.mu.Unlock(); change() }

func (b *fakeBrowser) url(tab string) string {
	return cmp.Or(b.urls[tab], "https://example.com/"+tab)
}

func (b *fakeBrowser) open() []string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return slices.Clone(b.tabs)
}

func (b *fakeBrowser) count(call string) (n int) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, c := range b.calls {
		if strings.HasPrefix(c, call) {
			n++
		}
	}
	return n
}

func (b *fakeBrowser) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	b.mu.Lock()
	info, allow := b.info, b.allow
	b.mu.Unlock()
	if r.Header.Get("Upgrade") == "" {
		if info == "" {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = w.Write([]byte(info))
		return
	}
	b.set(func() { b.dials++; b.path = r.URL.Path })
	if allow != nil {
		select {
		case ok := <-allow:
			if !ok {
				http.Error(w, "Connection rejected", http.StatusForbidden)
				return
			}
		case <-r.Context().Done():
			return
		}
	}
	c, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	c.SetReadLimit(1 << 20)
	b.set(func() { b.conns = append(b.conns, c) })
	for {
		_, data, err := c.Read(context.Background())
		if err != nil {
			return
		}
		b.answer(c, data)
	}
}

func (b *fakeBrowser) answer(c *websocket.Conn, data []byte) {
	var in struct {
		ID      int            `json:"id"`
		Session string         `json:"sessionId"`
		Method  string         `json:"method"`
		Params  map[string]any `json:"params"`
	}
	_ = json.Unmarshal(data, &in)
	send := func(v map[string]any) {
		if in.Session != "" {
			v["sessionId"] = in.Session
		}
		text, _ := json.Marshal(v)
		_ = c.Write(context.Background(), websocket.MessageText, text)
	}
	b.mu.Lock()
	hook := b.hook
	b.mu.Unlock()
	if hook != nil {
		hook(in.Method)
	}
	b.mu.Lock()
	tab := strings.TrimPrefix(in.Session, "on-")
	id, _ := in.Params["targetId"].(string)
	b.calls = append(b.calls, strings.TrimSpace(in.Method+" "+tab+id))
	silent, broken := b.silent == in.Method, b.broken == in.Method
	result := map[string]any{}
	switch in.Method {
	case "Browser.getVersion":
		result = map[string]any{"product": "Chrome/149.0.1.2", "userAgent": "Mozilla/5.0 Chrome/149.0.0.0 Safari/537.36 Edg/149.0.4022.52"}
	case "Target.getTargets":
		infos := []any{}
		for _, t := range b.tabs {
			infos = append(infos, map[string]any{"targetId": t, "type": "page", "title": "Tab of " + t, "url": b.url(t), "attached": false, "canAccessOpener": false, "openerId": b.opener[t], "browserContextId": cmp.Or(b.places[t], "first")})
		}
		result["targetInfos"] = infos
	case "Target.createTarget":
		b.made++
		b.tabs = append(b.tabs, fmt.Sprintf("tab%d", b.made))
		result["targetId"] = b.tabs[len(b.tabs)-1]
		if place, _ := in.Params["browserContextId"].(string); place != "" {
			b.places[b.tabs[len(b.tabs)-1]] = place
		}
	case "Target.createBrowserContext":
		b.spaces = append(b.spaces, fmt.Sprintf("space%d", len(b.calls)))
		result["browserContextId"] = b.spaces[len(b.spaces)-1]
	case "Target.getBrowserContexts":
		result["browserContextIds"] = b.spaces
	case "Target.disposeBrowserContext":
		place, _ := in.Params["browserContextId"].(string)
		b.spaces = slices.DeleteFunc(b.spaces, func(s string) bool { return s == place })
		b.tabs = slices.DeleteFunc(b.tabs, func(t string) bool { return b.places[t] == place })
	case "Target.closeTarget":
		b.tabs = slices.DeleteFunc(b.tabs, func(t string) bool { return t == id })
		result["success"] = true
	case "Page.close":
		b.tabs = slices.DeleteFunc(b.tabs, func(t string) bool { return t == tab })
	case "Target.attachToTarget":
		result["sessionId"] = "on-" + id
	case "Page.getFrameTree":
		result["frameTree"] = map[string]any{"frame": map[string]any{"id": tab, "loaderId": "l", "url": "about:blank", "domainAndRegistry": "", "securityOrigin": "", "mimeType": "text/html"}}
	case "Runtime.evaluate":
		result["result"] = map[string]any{"type": "object", "className": "Window"}
	case "Page.navigate":
		result = map[string]any{"frameId": tab, "loaderId": "l2"}
	case "DOM.getDocument":
		result["root"] = map[string]any{"nodeId": 1, "backendNodeId": 1, "nodeType": 9, "nodeName": "#document", "localName": "", "nodeValue": ""}
	case "Page.captureScreenshot":
		result["data"] = "c2hvdA=="
	case "Accessibility.getFullAXTree":
		text := func(s string) map[string]any { return map[string]any{"type": "string", "value": s} }
		result["nodes"] = []any{
			map[string]any{"nodeId": "1", "ignored": false, "role": text("RootWebArea"), "name": text("Page of " + tab), "childIds": []string{"2", "3"}, "backendDOMNodeId": 1,
				"properties": []any{map[string]any{"name": "url", "value": text(b.url(tab))}}},
			map[string]any{"nodeId": "2", "ignored": false, "role": text("button"), "name": text(cmp.Or(b.name, "Send")), "childIds": []string{}, "backendDOMNodeId": 7},
			map[string]any{"nodeId": "3", "ignored": false, "role": text("StaticText"), "name": text("Hello"), "childIds": []string{}, "backendDOMNodeId": 8},
		}
	}
	why := cmp.Or(b.why, "broken")
	late := b.late == in.Method
	if late {
		b.late = ""
	}
	b.mu.Unlock()
	switch {
	case late:
		go func() {
			<-b.goOn
			send(map[string]any{"id": in.ID, "result": result})
		}()
	case silent:
	case broken:
		send(map[string]any{"id": in.ID, "error": map[string]any{"code": -32000, "message": why}})
	default:
		send(map[string]any{"id": in.ID, "result": result})
	}
}
