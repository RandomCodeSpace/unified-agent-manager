package web

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

func newMCPServer(t *testing.T) (*testServer, reqOpt) {
	t.Helper()
	caps := allCaps
	caps.MCP = true
	prov := agenttest.NewProvider("fake", caps)
	m := startManager(t, openTestStore(t), prov)
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m, prov: prov}
	return ts, ts.login(t, "127.0.0.1:8260")
}

func TestMCPTaskActionsTakeEveryListedName(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	for _, name := range []string{"my server", "@scope/tool:1"} {
		if err := m.TaskMCPAction("no-task", name, "enable"); err == nil || err.Error() != msgSessionNotFound {
			t.Errorf("action on %q = %v, want the Task looked up", name, err)
		}
		if _, err := m.StartMCPSignIn("no-task", name, false); err == nil || err.Error() != msgSessionNotFound {
			t.Errorf("sign-in on %q = %v, want the Task looked up", name, err)
		}
	}
	for _, name := range []string{"", "a\nb", strings.Repeat("x", 257)} {
		if err := m.TaskMCPAction("no-task", name, "enable"); err == nil || err.Error() != "MCP server not found" {
			t.Errorf("action on %q = %v", name, err)
		}
	}
}

// fakeCallback mimics the provider's loopback listener: it records the
// query it was called with.
func fakeCallback(t *testing.T, status int) (*httptest.Server, *url.URL, chan url.Values) {
	t.Helper()
	got := make(chan url.Values, 4)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/callback" {
			http.NotFound(w, r)
			return
		}
		got <- r.URL.Query()
		w.WriteHeader(status)
	}))
	t.Cleanup(srv.Close)
	callback, _ := url.Parse(srv.URL + "/callback")
	return srv, callback, got
}

func pendSignIn(m *Manager, id, name string, callback *url.URL, expires time.Time) {
	m.signIns.mu.Lock()
	defer m.signIns.mu.Unlock()
	if m.signIns.pending == nil {
		m.signIns.pending = map[string]*signIn{}
	}
	m.signIns.pending[signInKey(id, name)] = &signIn{callback: callback, state: "s1", expires: expires}
}

func TestMCPSignInRelayForwardsOnlyThePendingCallbackOnce(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	_, callback, got := fakeCallback(t, http.StatusOK)
	port := callback.Port()
	pendSignIn(m, "task", "docs", callback, time.Now().Add(time.Minute))
	for _, bad := range []string{
		"https://127.0.0.1:" + port + "/callback?code=c&state=s1",
		"http://evil.example:" + port + "/callback?code=c&state=s1",
		"http://127.0.0.1:1/callback?code=c&state=s1",
		"http://127.0.0.1:" + port + "/other?code=c&state=s1",
		"http://127.0.0.1:" + port + "/callback?code=c&state=other",
		"http://127.0.0.1:" + port + "/callback?state=s1",
		"not a url",
	} {
		if err := m.FinishMCPSignIn("task", "docs", bad); err == nil {
			t.Errorf("relayed %q", bad)
		}
	}
	if len(got) != 0 {
		t.Fatal("a refused address reached the listener")
	}
	if err := m.FinishMCPSignIn("other-task", "docs", "http://127.0.0.1:"+port+"/callback?code=c&state=s1"); err == nil {
		t.Fatal("another Task's sign-in was relayed")
	}
	// localhost names the same listener; the query is passed as it came.
	if err := m.FinishMCPSignIn("task", "docs", " http://localhost:"+port+"/callback?code=the-code&state=s1 "); err != nil {
		t.Fatal(err)
	}
	if q := <-got; q.Get("code") != "the-code" || q.Get("state") != "s1" {
		t.Fatalf("relayed query = %v", q)
	}
	if err := m.FinishMCPSignIn("task", "docs", "http://127.0.0.1:"+port+"/callback?code=c&state=s1"); err == nil {
		t.Fatal("a sign-in was relayed twice")
	}
}

func TestMCPSignInRelayExpiresAndReportsRefusals(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	_, callback, got := fakeCallback(t, http.StatusBadRequest)
	pendSignIn(m, "task", "docs", callback, time.Now().Add(-time.Second))
	pasted := fmt.Sprintf("http://127.0.0.1:%s/callback?code=c&state=s1", callback.Port())
	if err := m.FinishMCPSignIn("task", "docs", pasted); err == nil || !strings.Contains(err.Error(), "start it again") {
		t.Fatalf("expired sign-in = %v", err)
	}
	pendSignIn(m, "task", "docs", callback, time.Now().Add(time.Minute))
	if err := m.FinishMCPSignIn("task", "docs", pasted); err == nil || !strings.Contains(err.Error(), "HTTP 400") {
		t.Fatalf("refused callback = %v", err)
	}
	<-got
	// The listener gone: the relay says so instead of hanging.
	closed, callback2, _ := fakeCallback(t, http.StatusOK)
	closed.Close()
	pendSignIn(m, "task", "docs", callback2, time.Now().Add(time.Minute))
	if err := m.FinishMCPSignIn("task", "docs", fmt.Sprintf("http://127.0.0.1:%s/callback?code=c&state=s1", callback2.Port())); err == nil || !strings.Contains(err.Error(), "no longer waiting") {
		t.Fatalf("gone listener = %v", err)
	}
}

// Abandoned sign-ins do not stay held: any later sign-in drops the expired.
func TestMCPSignInDropsAbandonedEntries(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	_, callback, got := fakeCallback(t, http.StatusOK)
	pendSignIn(m, "deleted-task", "docs", callback, time.Now().Add(-time.Second))
	pendSignIn(m, "task", "docs", callback, time.Now().Add(time.Minute))
	if err := m.FinishMCPSignIn("task", "docs", fmt.Sprintf("http://127.0.0.1:%s/callback?code=c&state=s1", callback.Port())); err != nil {
		t.Fatal(err)
	}
	<-got
	m.signIns.mu.Lock()
	defer m.signIns.mu.Unlock()
	if len(m.signIns.pending) != 0 {
		t.Fatalf("held sign-ins = %d, want none", len(m.signIns.pending))
	}
}

func TestMCPSignInRelayDoesNotFollowRedirects(t *testing.T) {
	t.Parallel()
	m, _, _ := newTestManager(t)
	reached := make(chan struct{}, 1)
	elsewhere := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { reached <- struct{}{} }))
	t.Cleanup(elsewhere.Close)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, elsewhere.URL, http.StatusFound)
	}))
	t.Cleanup(srv.Close)
	callback, _ := url.Parse(srv.URL + "/callback")
	pendSignIn(m, "task", "docs", callback, time.Now().Add(time.Minute))
	if err := m.FinishMCPSignIn("task", "docs", srv.URL+"/callback?code=c&state=s1"); err == nil {
		t.Fatal("a redirect counted as a finished sign-in")
	}
	select {
	case <-reached:
		t.Fatal("the relay followed a redirect")
	default:
	}
}

func TestLoopbackCallback(t *testing.T) {
	t.Parallel()
	for raw, want := range map[string]bool{
		"http://127.0.0.1:4321/callback": true,
		"http://localhost:4321/":         true,
		"http://[::1]:4321/cb":           true,
		"http://127.0.0.1/callback":      false,
		"https://127.0.0.1:4321/":        false,
		"http://example.com:4321/":       false,
		"http://u@127.0.0.1:4321/":       false,
	} {
		u, _ := url.Parse(raw)
		if got := loopbackCallback(u); got != want {
			t.Errorf("loopbackCallback(%s) = %v", raw, got)
		}
	}
}

type addressConversation struct {
	*statusConversation
	address string
}

func (c *addressConversation) MCPSignIn(context.Context, string, bool) (string, error) {
	return c.address, nil
}

// The paste relay is offered only for a sign-in address with exactly one
// redirect_uri and one state, as the public callback path requires.
func TestMCPSignInRelayNeedsOneRedirectAndState(t *testing.T) {
	t.Parallel()
	ts, _ := newMCPServer(t)
	sum, conv := createSession(t, ts.m, ts.prov)
	cb := url.QueryEscape("http://127.0.0.1:4567/callback")
	for _, tc := range []struct {
		query string
		relay bool
	}{
		{"redirect_uri=" + cb + "&state=s1", true},
		{"redirect_uri=" + cb + "&redirect_uri=" + url.QueryEscape("http://127.0.0.1:1/other") + "&state=s1", false},
		{"redirect_uri=" + cb + "&state=s1&state=s2", false},
		{"redirect_uri=" + cb, false},
	} {
		c := &addressConversation{statusConversation: &statusConversation{Conversation: conv}, address: "https://auth.example/authorize?" + tc.query}
		ts.m.mu.Lock()
		ts.m.sessions[sum.ID].conv = c
		ts.m.mu.Unlock()
		out, err := ts.m.StartMCPSignIn(sum.ID, "notes", false)
		noErr(t, err)
		if out.Relay != tc.relay || out.URL != c.address {
			t.Fatalf("%s: sign-in = %+v, want relay %v", tc.query, out, tc.relay)
		}
	}
}
