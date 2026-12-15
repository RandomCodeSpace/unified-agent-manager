package copilot

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func TestMCPNativeStatusSupportIsKnownBeforeFirstEvent(t *testing.T) {
	t.Parallel()
	fc := &switchingClient{fakeClient: &fakeClient{}, switched: make(chan string, 8)}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	sink := &recSink{}
	conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "native", Workdir: "/work", Events: sink})
	if err != nil {
		t.Fatal(err)
	}
	initial := latestMCPStatus(t, webHarness{sink: sink})
	if !initial.Supported || initial.Ready || len(initial.Servers) != 0 {
		t.Fatalf("initial support=%+v", initial)
	}
	read, err := conv.(agentapi.MCPStatusReader).MCPStatusSnapshot(context.Background())
	if err != nil || !read.Supported || !read.Ready || len(read.Servers) != 0 {
		t.Fatalf("quiet supported read=%+v error=%v", read, err)
	}
}

type statusSession struct {
	*mcpSwitchSession
	list      func() []rpc.MCPServer
	toolNames []string
}

func (s *statusSession) MCPList(context.Context) ([]rpc.MCPServer, error) { return s.list(), nil }
func (s *statusSession) MCPTools(_ context.Context, name string) ([]rpc.MCPTools, error) {
	s.toolNames = append(s.toolNames, name)
	description := "Only this server's description"
	return []rpc.MCPTools{{Name: "search", Description: &description}}, nil
}

func TestMCPNativeStatusReadDoesNotFetchToolsOrLoseReconnect(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	url := "https://private.example/mcp?token=private-value"
	s := &statusSession{mcpSwitchSession: &mcpSwitchSession{fakeSession: h.fs}, list: func() []rpc.MCPServer {
		return []rpc.MCPServer{{Name: "notes", Status: rpc.MCPServerStatusConnected, URL: &url}}
	}}
	c.sess = s
	snapshot, err := c.MCPStatusSnapshot(context.Background())
	if err != nil || !snapshot.Supported || !snapshot.Ready || len(snapshot.Servers) != 1 || !snapshot.Servers[0].Remote || len(s.toolNames) != 0 {
		t.Fatalf("summary=%+v error=%v tools=%v", snapshot, err, s.toolNames)
	}
	raw, err := json.Marshal(snapshot)
	if err != nil || strings.Contains(string(raw), "private-value") || strings.Contains(string(raw), "description") || strings.Contains(string(raw), "tools") {
		t.Fatalf("summary carries native bodies: %s error=%v", raw, err)
	}
	h.fs.onEvent(ev("reconnect", &rpc.SessionMCPServerNeedsReconnectData{ServerName: "notes"}))
	snapshot, err = c.MCPStatusSnapshot(context.Background())
	if err != nil || !snapshot.Servers[0].NeedsReconnect {
		t.Fatalf("refresh forgot reconnect request: %+v error=%v", snapshot, err)
	}
	tools, err := c.MCPTools(context.Background(), "notes")
	if err != nil || len(tools) != 1 || tools[0].Description != "Only this server's description" || len(s.toolNames) != 1 || s.toolNames[0] != "notes" {
		t.Fatalf("tools=%+v calls=%v error=%v", tools, s.toolNames, err)
	}
}

func TestMCPNativeStatusReadCannotOverwriteNewerEvent(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	c.sess = &statusSession{mcpSwitchSession: &mcpSwitchSession{fakeSession: h.fs}, list: func() []rpc.MCPServer {
		h.fs.onEvent(ev("loaded", &rpc.SessionMCPServersLoadedData{Servers: []rpc.MCPServersLoadedServer{{Name: "notes", Status: rpc.MCPServerStatusFailed}}}))
		return []rpc.MCPServer{{Name: "notes", Status: rpc.MCPServerStatusConnected}}
	}}
	snapshot, err := c.MCPStatusSnapshot(context.Background())
	if err != nil || !snapshot.Ready || snapshot.Servers[0].Status != agentapi.MCPFailed {
		t.Fatalf("stale list replaced newer event: %+v error=%v", snapshot, err)
	}
}

func latestMCPStatus(t *testing.T, h webHarness) agentapi.MCPStatusSnapshot {
	t.Helper()
	events := h.sink.all()
	for i := len(events) - 1; i >= 0; i-- {
		event := events[i]
		if event.Kind == agentapi.EventMCPStatus && event.MCPStatus != nil {
			return *event.MCPStatus
		}
	}
	t.Fatal("native MCP status did not reach the event sink")
	return agentapi.MCPStatusSnapshot{}
}

func TestMCPNativeStatusUpdatesReachTheSameConversation(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	transport := rpc.MCPServerTransport("http")
	h.fs.onEvent(ev("loaded", &rpc.SessionMCPServersLoadedData{Servers: []rpc.MCPServersLoadedServer{{Name: "notes", Status: rpc.MCPServerStatusPending, Transport: &transport}}}))
	first := latestMCPStatus(t, h)
	if !first.Supported || !first.Ready || len(first.Servers) != 1 || first.Servers[0].Status != agentapi.MCPPending || !first.Servers[0].Remote {
		t.Fatalf("loaded status = %+v", first)
	}
	before := len(h.sink.all())
	h.fs.onEvent(ev("same", &rpc.SessionMCPServerStatusChangedData{ServerName: "notes", Status: rpc.MCPServerStatusPending}))
	if len(h.sink.all()) != before {
		t.Fatal("identical MCP state emitted another frame")
	}
	h.fs.onEvent(ev("connected", &rpc.SessionMCPServerStatusChangedData{ServerName: "notes", Status: rpc.MCPServerStatusConnected}))
	last := h.sink.last()
	if last.MCPStatus == nil || last.MCPStatus.Servers[0].Status != agentapi.MCPConnected || !last.MCPStatus.Servers[0].Remote {
		t.Fatalf("connected status = %+v", last)
	}
	h.fs.onEvent(ev("reconnect", &rpc.SessionMCPServerNeedsReconnectData{ServerName: "notes"}))
	if last = h.sink.last(); last.MCPStatus == nil || !last.MCPStatus.Servers[0].NeedsReconnect {
		t.Fatalf("reconnect state = %+v", last)
	}
	h.fs.onEvent(ev("removed", &rpc.SessionMCPServerRemovedData{ServerName: "notes"}))
	if last = h.sink.last(); last.MCPStatus == nil || len(last.MCPStatus.Servers) != 0 || !last.MCPStatus.Ready {
		t.Fatalf("removed state = %+v", last)
	}
	if h.fs.disconnected || len(h.fc.resume) != 0 {
		t.Fatal("status updates replaced the conversation")
	}
}

func TestMCPNativeStatusIsBoundedAndReportsOverflow(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	rows := make([]rpc.MCPServersLoadedServer, agentapi.MaxMCPStatusServers+1)
	for i := range rows {
		rows[i] = rpc.MCPServersLoadedServer{Name: fmt.Sprintf("server-%03d", i), Status: rpc.MCPServerStatusConnected}
	}
	h.fs.onEvent(ev("loaded", &rpc.SessionMCPServersLoadedData{Servers: rows}))
	snapshot := latestMCPStatus(t, h)
	if len(snapshot.Servers) != agentapi.MaxMCPStatusServers || !snapshot.Truncated {
		t.Fatalf("bounded snapshot = %d rows, truncated=%t", len(snapshot.Servers), snapshot.Truncated)
	}
	long := strings.Repeat("x", 1<<16)
	h.fs.onEvent(ev("failed", &rpc.SessionMCPServerStatusChangedData{ServerName: "server-000", Status: rpc.MCPServerStatusFailed, Error: &long}))
	if last := h.sink.last(); last.MCPStatus == nil || len(last.MCPStatus.Servers[0].Error) > maxErrorText {
		t.Fatal("unbounded MCP failure text")
	}
}

// Only a server seen waiting for a sign-in is marked as using one, and it
// stays marked once connected; a remote server without one is not.
func TestMCPStatusMarksOnlyServersThatUseASignIn(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	transport := rpc.MCPServerTransport("http")
	h.fs.onEvent(ev("loaded", &rpc.SessionMCPServersLoadedData{Servers: []rpc.MCPServersLoadedServer{
		{Name: "oauth", Status: rpc.MCPServerStatusNeedsAuth, Transport: &transport},
		{Name: "plain", Status: rpc.MCPServerStatusConnected, Transport: &transport},
	}}))
	h.fs.onEvent(ev("signed-in", &rpc.SessionMCPServerStatusChangedData{ServerName: "oauth", Status: rpc.MCPServerStatusConnected}))
	got := latestMCPStatus(t, h)
	if len(got.Servers) != 2 || got.Servers[0].Name != "oauth" || !got.Servers[0].SignIn || got.Servers[0].Status != agentapi.MCPConnected || got.Servers[1].SignIn || !got.Servers[1].Remote {
		t.Fatalf("status = %+v", got.Servers)
	}
}

// A reauthorization drops the server and reports it again, and a reload
// lists it connected: it still uses a sign-in, in this session and in one
// that never saw it wait for one, until its configuration is removed.
func TestMCPStatusKeepsSignInThroughReauthorizationAndReload(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.onEvent(ev("loaded", &rpc.SessionMCPServersLoadedData{Servers: []rpc.MCPServersLoadedServer{{Name: "oauth", Status: rpc.MCPServerStatusNeedsAuth}}}))
	h.fs.onEvent(ev("signed-in", &rpc.SessionMCPServerStatusChangedData{ServerName: "oauth", Status: rpc.MCPServerStatusConnected}))
	h.fs.onEvent(ev("removed", &rpc.SessionMCPServerRemovedData{ServerName: "oauth"}))
	for _, status := range []rpc.MCPServerStatus{rpc.MCPServerStatusNotConfigured, rpc.MCPServerStatusPending, rpc.MCPServerStatusConnected} {
		h.fs.onEvent(ev(string(status), &rpc.SessionMCPServerStatusChangedData{ServerName: "oauth", Status: status}))
	}
	if got := latestMCPStatus(t, h); len(got.Servers) != 1 || got.Servers[0].Status != agentapi.MCPConnected || !got.Servers[0].SignIn {
		t.Fatalf("after reauthorization = %+v", got.Servers)
	}
	h.fs.onEvent(ev("reloaded", &rpc.SessionMCPServersLoadedData{Servers: []rpc.MCPServersLoadedServer{{Name: "oauth", Status: rpc.MCPServerStatusConnected}}}))
	if got := latestMCPStatus(t, h); len(got.Servers) != 1 || !got.Servers[0].SignIn {
		t.Fatalf("after reload = %+v", got.Servers)
	}
	other, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-2", Workdir: "/work", Events: &recSink{}})
	if err != nil {
		t.Fatal(err)
	}
	c := other.(*conversation)
	c.sess = &statusSession{mcpSwitchSession: &mcpSwitchSession{fakeSession: c.sess.(*fakeSession)}, list: func() []rpc.MCPServer {
		return []rpc.MCPServer{{Name: "oauth", Status: rpc.MCPServerStatusConnected}}
	}}
	read, err := c.MCPStatusSnapshot(context.Background())
	if err != nil || len(read.Servers) != 1 || !read.Servers[0].SignIn {
		t.Fatalf("other session = %+v error=%v", read.Servers, err)
	}
	h.p.mcpSignIns.Delete("oauth")
	read, err = c.MCPStatusSnapshot(context.Background())
	if err != nil || len(read.Servers) != 1 || read.Servers[0].SignIn {
		t.Fatalf("after removal = %+v error=%v", read.Servers, err)
	}
}

// loginSession reports each sign-in a session starts.
type loginSession struct {
	*mcpSwitchSession
	logins chan *rpc.MCPOauthLoginRequest
	url    string
}

func (s *loginSession) MCPLogin(_ context.Context, req *rpc.MCPOauthLoginRequest) (*rpc.MCPOauthLoginResult, error) {
	s.logins <- req
	if s.url != "" {
		return &rpc.MCPOauthLoginResult{AuthorizationURL: &s.url}, nil
	}
	return &rpc.MCPOauthLoginResult{}, nil
}

// A sign-in finished in one session signs in the other open sessions that
// wait for it, without a new authorization; a session where the server is
// connected is left alone, and one the stored sign-in does not fit keeps
// waiting.
func TestMCPSignInReachesOtherSessionsThatWaitForIt(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	open := func(id string, status rpc.MCPServerStatus) *loginSession {
		t.Helper()
		conv, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: id, Workdir: "/work", Events: &recSink{}})
		if err != nil {
			t.Fatal(err)
		}
		c := conv.(*conversation)
		c.mu.Lock()
		s := &loginSession{mcpSwitchSession: &mcpSwitchSession{fakeSession: c.sess.(*fakeSession)}, logins: make(chan *rpc.MCPOauthLoginRequest, 4)}
		c.sess = s
		c.mcpStatus.Servers = []agentapi.MCPServerStatus{{Name: "oauth", Status: mcpStatus(status)}}
		c.mu.Unlock()
		return s
	}
	waiting, connected := open("waiting", rpc.MCPServerStatusNeedsAuth), open("connected", rpc.MCPServerStatusConnected)
	unfit := open("unfit", rpc.MCPServerStatusNeedsAuth)
	unfit.url = "https://authority.example/authorize"
	h.fs.onEvent(ev("loaded", &rpc.SessionMCPServersLoadedData{Servers: []rpc.MCPServersLoadedServer{{Name: "oauth", Status: rpc.MCPServerStatusNeedsAuth}}}))
	h.fs.onEvent(ev("signing-in", &rpc.SessionMCPServerStatusChangedData{ServerName: "oauth", Status: rpc.MCPServerStatusPending}))
	h.fs.onEvent(ev("signed-in", &rpc.SessionMCPServerStatusChangedData{ServerName: "oauth", Status: rpc.MCPServerStatusConnected}))
	select {
	case req := <-waiting.logins:
		if req.ServerName != "oauth" || req.ForceReauth != nil {
			t.Fatalf("login = %+v", req)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the waiting session was not signed in")
	}
	select {
	case <-unfit.logins:
	case <-time.After(5 * time.Second):
		t.Fatal("the other waiting session was not signed in")
	}
	select {
	case req := <-connected.logins:
		t.Fatalf("connected session signed in again: %+v", req)
	case <-time.After(100 * time.Millisecond):
	}
}

// A server switched off is listed again without its source or transport: the
// row keeps what the previous one said, and a listing that names them wins.
func TestMCPStatusKeepsSourceAndRemoteOfASwitchedOffServer(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	transport := rpc.MCPServerTransport("http")
	builtin, user := rpc.MCPServerSourceBuiltin, rpc.MCPServerSource("user")
	h.fs.onEvent(ev("loaded", &rpc.SessionMCPServersLoadedData{Servers: []rpc.MCPServersLoadedServer{
		{Name: "github-mcp-server", Status: rpc.MCPServerStatusConnected, Source: &builtin, Transport: &transport},
	}}))
	h.fs.onEvent(ev("off", &rpc.SessionMCPServersLoadedData{Servers: []rpc.MCPServersLoadedServer{
		{Name: "github-mcp-server", Status: rpc.MCPServerStatusDisabled},
	}}))
	got := latestMCPStatus(t, h)
	if len(got.Servers) != 1 || got.Servers[0].Status != agentapi.MCPDisabled || got.Servers[0].Source != "builtin" || !got.Servers[0].Remote {
		t.Fatalf("switched off = %+v", got.Servers)
	}
	stdio := rpc.MCPServerTransport("stdio")
	h.fs.onEvent(ev("changed", &rpc.SessionMCPServersLoadedData{Servers: []rpc.MCPServersLoadedServer{
		{Name: "github-mcp-server", Status: rpc.MCPServerStatusConnected, Source: &user, Transport: &stdio},
	}}))
	got = latestMCPStatus(t, h)
	if len(got.Servers) != 1 || got.Servers[0].Source != "user" || got.Servers[0].Remote {
		t.Fatalf("changed = %+v", got.Servers)
	}
}

func TestMCPStatusIgnoresSubagentEvents(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.onEvent(ev("loaded", &rpc.SessionMCPServersLoadedData{Servers: []rpc.MCPServersLoadedServer{
		{Name: "notes", Status: rpc.MCPServerStatusConnected},
	}}))
	before := len(h.sink.all())
	agentID := "sub-1"
	for _, e := range []rpc.SessionEventData{
		&rpc.SessionMCPServersLoadedData{Servers: []rpc.MCPServersLoadedServer{{Name: "other", Status: rpc.MCPServerStatusFailed}}},
		&rpc.SessionMCPServerStatusChangedData{ServerName: "notes", Status: rpc.MCPServerStatusFailed},
		&rpc.SessionMCPServerNeedsReconnectData{ServerName: "notes"},
		&rpc.SessionMCPServerRemovedData{ServerName: "notes"},
	} {
		se := ev("sub", e)
		se.AgentID = &agentID
		h.fs.onEvent(se)
	}
	if len(h.sink.all()) != before {
		t.Fatalf("subagent MCP events emitted %d extra frames", len(h.sink.all())-before)
	}
	got := latestMCPStatus(t, h)
	if len(got.Servers) != 1 || got.Servers[0].Name != "notes" || got.Servers[0].Status != agentapi.MCPConnected || got.Servers[0].NeedsReconnect {
		t.Fatalf("subagent events mutated MCP status = %+v", got)
	}
}
