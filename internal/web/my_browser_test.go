package web

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/browser"
)

// browserCLI is a playwright-cli that waits as for Allow while the file wait is
// beside it.
const browserCLI = `#!/bin/sh
here=$(dirname "$0")
case "$*" in
--version) echo 0.1.26 ;;
*attach*) trap 'exit 0' TERM; while [ -e "$here/wait" ]; do sleep 0.02; done ;;
esac
`

// browsersOn turns the owner's browser on, besides the one on the server. The browser of the owner asks for Allow, and
// nobody presses it. bin has the stub of playwright-cli.
func browsersOn(t *testing.T, m *Manager) (bin string) {
	t.Helper()
	bin = t.TempDir()
	noErr(t, os.WriteFile(filepath.Join(bin, "wait"), nil, 0o600))
	noErr(t, os.WriteFile(filepath.Join(bin, "playwright-cli"), []byte(browserCLI), 0o700)) // #nosec G306 -- a program.
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	edge := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNotFound) }))
	t.Cleanup(edge.Close)
	port := new(edge.Listener.Addr().(*net.TCPAddr).Port)
	_, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"my_browser": true}, BrowserPort: &port})
	noErr(t, err)
	return bin
}

// browserFixture has a Thread and both browsers, as browsersOn makes them.
func browserFixture(t *testing.T) (f approvalFixture, bin string) {
	t.Helper()
	m, prov, _ := newTestManager(t)
	bin = browsersOn(t, m)
	dir := t.TempDir()
	sum, err := m.Create(CreateRequest{ProjectID: addProject(t, m, dir), Provider: prov.Name(), Mode: "yolo"})
	noErr(t, err)
	return approvalFixture{m, budgetSession(t, m, sum.ID), taskConv(t, prov, sum.ID), dir}, bin
}

// browserCall starts a uam_browser call for the owner's browser.
func (f approvalFixture) browserCall(t *testing.T) <-chan agentapi.HostToolResult {
	t.Helper()
	call := agentapi.HostToolCall{Name: browser.ToolName, TaskID: f.s.id, CallID: mustUUID(t), Arguments: json.RawMessage(`{"browser":"owner"}`)}
	done := make(chan agentapi.HostToolResult, 1)
	go func() {
		res, err := f.conv.CallTool(context.Background(), call)
		if err != nil {
			res = agentapi.HostToolResult{Failed: true, Text: err.Error()}
		}
		done <- res
	}()
	return done
}

// browserSessions are the folders of the sessions that did not end.
func (f approvalFixture) browserSessions() []os.DirEntry {
	left, _ := os.ReadDir(filepath.Join(f.m.configDir(), "browser"))
	return left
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

func TestBrowserSettings(t *testing.T) {
	t.Parallel()
	m, prov, _ := newTestManager(t)
	project := addProject(t, m, t.TempDir())
	offered := func() (tool agentapi.HostTool) {
		sum, err := m.Create(CreateRequest{ProjectID: project, Provider: prov.Name()})
		noErr(t, err)
		for _, tool := range taskConv(t, prov, sum.ID).Request().Tools {
			if tool.Name == browser.ToolName {
				return tool
			}
		}
		return tool
	}
	const server, owner = "a Chrome on this server", "the owner's own computer"
	if tool := offered(); !tool.MainAgentOnly || !strings.Contains(tool.Description, server) || strings.Contains(tool.Description, owner) || m.Settings().browserPort() != 9222 {
		t.Fatalf("at first: %+v, port %d", tool, m.Settings().browserPort())
	}
	_, err := m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"my_browser": true}})
	noErr(t, err)
	if tool := offered(); !strings.Contains(tool.Description, server) || !strings.Contains(tool.Description, owner) {
		t.Fatalf("with my browser: %+v", tool)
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
		{http.MethodPost, "/api/browser/check", "", http.StatusOK},
		{http.MethodPost, "/api/browser/disconnect", "", http.StatusNoContent},
		{http.MethodPost, "/api/server-browser/close", "", http.StatusNoContent},
	} {
		if w := ts.do(c.method, c.path, c.body, withCookie(ts)); w.Code != c.want {
			t.Errorf("%s %s %s = %d %s, want %d", c.method, c.path, c.body, w.Code, w.Body, c.want)
		}
	}
}

// What ends a call that waits for Allow, and the session after it.
func TestTheEndOfABrowserSession(t *testing.T) {
	for name, c := range map[string]struct {
		end  func(f approvalFixture, card agentapi.Interaction) error
		want string
	}{
		"without": {func(f approvalFixture, card agentapi.Interaction) error {
			_, err := f.m.Answer(f.s.id, card.ID, agentapi.Answer{Answers: [][]string{card.Questions[0].Choices}})
			return err
		}, "continue without the browser"},
		"stop": {func(f approvalFixture, _ agentapi.Interaction) error { _, err := f.m.Cancel(f.s.id); return err }, "the turn was stopped"},
		"off": {func(f approvalFixture, _ agentapi.Interaction) error {
			_, err := f.m.UpdateSettings(SettingsPatch{Switches: map[string]bool{"my_browser": false}})
			return err
		}, "turned off in Settings"},
		"shutdown": {func(f approvalFixture, _ agentapi.Interaction) error {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			return f.m.Shutdown(ctx)
		}, ""},
	} {
		t.Run(name, func(t *testing.T) {
			f, _ := browserFixture(t)
			_, err := f.m.Submit(f.s.id, PromptRequest{Text: "look at my mail", RequestID: mustUUID(t)})
			noErr(t, err)
			done := f.browserCall(t)
			card := f.browserCard(t, 1)[0]
			if len(f.browserSessions()) != 1 {
				t.Fatal("no folder of the session")
			}
			if card.Title != "This thread needs your browser" || !strings.Contains(card.Questions[0].Text, "Press Allow") {
				t.Fatalf("card = %+v", card)
			}
			noErr(t, c.end(f, card))
			if res := awaitResult(t, done); !res.Failed || !strings.Contains(res.Text, c.want) {
				t.Fatalf("result = %+v", res)
			}
			if name != "shutdown" {
				f.browserCard(t, 0)
			}
			waitUntil(t, "the end of the session", func() bool {
				return len(f.browserSessions()) == 0
			})
		})
	}
	t.Run("settle", func(t *testing.T) {
		f, bin := browserFixture(t)
		noErr(t, os.Remove(filepath.Join(bin, "wait")))
		if res := awaitResult(t, f.browserCall(t)); res.Failed || !strings.Contains(res.Text, f.dir) {
			t.Fatalf("result = %+v", res)
		}
		_, err := f.m.Settle(f.s.id)
		noErr(t, err)
		if left := f.browserSessions(); len(left) > 0 {
			t.Fatalf("Settle left %v", left)
		}
	})
}

// TestNoBrowserCallAfterAStop: a call that comes late from the turn that the
// owner stopped does not start, and the owner's next message lets calls start.
func TestNoBrowserCallAfterAStop(t *testing.T) {
	f, _ := browserFixture(t)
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

// An answer that the service took counts, also when the question ends at the
// same moment.
func TestAnAnswerAtTheEndCounts(t *testing.T) {
	f, _ := browserFixture(t)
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
