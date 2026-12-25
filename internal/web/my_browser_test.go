package web

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/browser"
)

// browserFixture has a Thread and the setting on, with a port that nothing
// listens on.
func browserFixture(t *testing.T) approvalFixture {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	noErr(t, err)
	port := new(l.Addr().(*net.TCPAddr).Port)
	noErr(t, l.Close())
	m, prov, _ := newTestManager(t)
	_, err = m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"my_browser": true}, BrowserPort: &port})
	noErr(t, err)
	dir := t.TempDir()
	sum, err := m.Create(CreateRequest{ProjectID: addProject(t, m, dir), Provider: prov.Name(), Mode: "yolo"})
	noErr(t, err)
	return approvalFixture{m, budgetSession(t, m, sum.ID), taskConv(t, prov, sum.ID), dir}
}

// browserCall starts a uam_browser call and waits for its card.
func (f approvalFixture) browserCall(t *testing.T) (agentapi.Interaction, <-chan agentapi.HostToolResult) {
	t.Helper()
	call := agentapi.HostToolCall{Name: browser.ToolName, TaskID: f.s.id, CallID: mustUUID(t), Arguments: json.RawMessage(`{"steps":[{"do":"read"}]}`)}
	done := make(chan agentapi.HostToolResult, 1)
	go func() {
		res, err := f.conv.CallTool(context.Background(), call)
		if err != nil {
			res = agentapi.HostToolResult{Failed: true, Text: err.Error()}
		}
		done <- res
	}()
	return f.browserCard(t, 1)[0], done
}

func (f approvalFixture) browserCard(t *testing.T, want int) (cards []agentapi.Interaction) {
	t.Helper()
	waitUntil(t, "the card", func() bool {
		cards = slices.DeleteFunc(slices.Clone(detail(t, f.m, f.s.id).Interactions), func(ix agentapi.Interaction) bool {
			return ix.State != agentapi.InteractionPending || !strings.HasPrefix(ix.ID, "uam-browser-")
		})
		return len(cards) == want
	})
	return cards
}

func TestBrowserSetting(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	project := addProject(t, m, t.TempDir())
	offered := func() (on, mainOnly bool) {
		sum, err := m.Create(CreateRequest{ProjectID: project, Provider: prov.Name()})
		noErr(t, err)
		for _, tool := range taskConv(t, prov, sum.ID).Request().Tools {
			if tool.Name == browser.ToolName {
				return true, tool.MainAgentOnly
			}
		}
		return false, false
	}
	if on, _ := offered(); on || m.Settings().browserPort() != 9222 {
		t.Fatal("the browser is on by default, or has a different port")
	}
	_, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"my_browser": true}})
	noErr(t, err)
	if on, main := offered(); !on || !main {
		t.Fatalf("turned on: offered %v, to the main agent only %v", on, main)
	}
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m}
	for _, c := range []struct {
		method, path, body string
		want               int
	}{
		{http.MethodPatch, "/api/settings", `{"browser_port":80}`, http.StatusBadRequest},
		{http.MethodPatch, "/api/settings", `{"browser_port":9333}`, http.StatusOK},
		{http.MethodGet, "/api/browser", "", http.StatusOK},
		{http.MethodPost, "/api/browser/disconnect", "", http.StatusNoContent},
		{http.MethodPatch, "/api/settings", `{"my_browser":false}`, http.StatusOK},
		{http.MethodPost, "/api/browser/check", "", http.StatusConflict},
	} {
		if w := ts.do(c.method, c.path, c.body, withCookie(ts)); w.Code != c.want {
			t.Errorf("%s %s %s = %d %s, want %d", c.method, c.path, c.body, w.Code, w.Body, c.want)
		}
	}
}

func TestBrowserCard(t *testing.T) {
	t.Parallel()
	f := browserFixture(t)
	ix, done := f.browserCall(t)
	if ix.Title != "This thread needs your browser" || len(ix.Questions) != 1 || !strings.Contains(ix.Questions[0].Text, "does not answer") {
		t.Fatalf("card = %+v", ix)
	}
	_, err := f.m.Answer(f.s.id, ix.ID, agentapi.Answer{Answers: [][]string{ix.Questions[0].Choices}})
	noErr(t, err)
	if res := awaitResult(t, done); !res.Failed || !strings.Contains(res.Text, "continue without the browser") {
		t.Fatalf("result = %+v", res)
	}
}

func TestStopAndSettingEndABrowserCall(t *testing.T) {
	t.Parallel()
	for name, c := range map[string]struct {
		end  func(f approvalFixture) error
		want string
	}{
		"stop": {func(f approvalFixture) error { _, err := f.m.Cancel(f.s.id); return err }, "the turn was stopped"},
		"off": {func(f approvalFixture) error {
			_, err := f.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"my_browser": false}})
			return err
		}, "turned off in Settings"},
		"shutdown": {func(f approvalFixture) error {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			return f.m.Shutdown(ctx)
		}, ""},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			f := browserFixture(t)
			_, err := f.m.Submit(f.s.id, PromptRequest{Text: "look at my mail", RequestID: mustUUID(t)})
			noErr(t, err)
			_, done := f.browserCall(t)
			noErr(t, c.end(f))
			if res := awaitResult(t, done); !res.Failed || !strings.Contains(res.Text, c.want) {
				t.Fatalf("result = %+v", res)
			}
			if name != "shutdown" {
				f.browserCard(t, 0)
			}
		})
	}
}

// TestNoBrowserCallAfterAStop: a call that comes late from the turn that the
// owner stopped does not start, and the owner's next message lets calls start.
func TestNoBrowserCallAfterAStop(t *testing.T) {
	t.Parallel()
	f := browserFixture(t)
	c := core{m: f.m}
	_, err := f.m.Submit(f.s.id, PromptRequest{Text: "look at my mail", RequestID: mustUUID(t)})
	noErr(t, err)
	_, err = f.m.Cancel(f.s.id)
	noErr(t, err)
	if _, _, err := c.StartTurnCall(t.Context(), f.s.id); !errors.Is(err, errTurnStopped) {
		t.Fatalf("after Stop: %v", err)
	}
	f.browserCard(t, 0)
	f.m.mu.Lock()
	f.m.releaseStopLocked(f.s) // as the owner's next message does
	f.m.mu.Unlock()
	_, end, err := c.StartTurnCall(t.Context(), f.s.id)
	noErr(t, err)
	end()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	noErr(t, f.m.Shutdown(ctx))
	if _, _, err := c.StartTurnCall(t.Context(), f.s.id); err == nil {
		t.Fatal("a call started after the stop of the service")
	}
}

func TestSettingsSnapshotCopiesTheBrowserPort(t *testing.T) {
	t.Parallel()
	port := new(9333)
	*snapshotSettings(Settings{BrowserPort: port}).BrowserPort = 1
	if *port != 9333 {
		t.Fatal("a snapshot shares the port with the settings")
	}
}

func TestBrowserInTheSummary(t *testing.T) {
	t.Parallel()
	f := browserFixture(t)
	c := core{m: f.m}
	c.SetBrowser(f.s.id, "Edge", "Inbox")
	c.SetBrowser("none", "Edge", "Inbox")
	summary := func() (ThreadBrowser, string) {
		sum := detail(t, f.m, f.s.id).SessionSummary
		text, err := json.Marshal(sum)
		noErr(t, err)
		return sum.Browser, string(text)
	}
	if b, text := summary(); b != (ThreadBrowser{Name: "Edge", Title: "Inbox"}) || !strings.Contains(text, `"browser":{"name":"Edge","title":"Inbox"}`) {
		t.Fatalf("the summary has %+v: %s", b, text)
	}
	c.SetBrowser(f.s.id, "", "")
	if _, text := summary(); strings.Contains(text, `"browser"`) {
		t.Fatalf("the summary still has it: %s", text)
	}
	if !c.SeesImages(f.s.id) || c.SeesImages("none") {
		t.Fatal("a model that does not say takes images, and no Thread takes none")
	}
}

// An answer that the service took counts, also when the question ends at the
// same moment.
func TestAnAnswerAtTheEndCounts(t *testing.T) {
	t.Parallel()
	f := browserFixture(t)
	for name, answer := range map[string]agentapi.Answer{"choice": {Answers: [][]string{{"No"}}}, "closed": {Reject: true}} {
		ctx, cancel := context.WithCancel(t.Context())
		reply := make(chan error, 1)
		go func() { reply <- (core{m: f.m}).AskOwner(ctx, f.s.id, "call", "Title", "Text", "No") }()
		asked := f.browserCard(t, 1)[0]
		f.m.mu.Lock()
		ix := f.s.asks.index[asked.ID]
		cancel()
		time.Sleep(20 * time.Millisecond) // it saw the end, and waits for the lock
		f.m.answerOwnLocked(f.s, ix, answer)
		f.m.mu.Unlock()
		if err := <-reply; err != nil {
			t.Errorf("%s: the answer got lost: %v", name, err)
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := (core{m: f.m}).AskOwner(ctx, f.s.id, "call", "Title", "Text", "No"); !errors.Is(err, context.Canceled) {
		t.Errorf("without an answer it gives %v", err)
	}
}
