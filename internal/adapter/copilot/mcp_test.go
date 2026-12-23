package copilot

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func TestMCPErrorTextDropsTheRPCWrapping(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ in, want string }{
		{"JSON-RPC Error -32603: Request session.mcp.restartServer failed with message: failed to spawn MCP server process", "failed to spawn MCP server process"},
		// The wrapping goes before the text is clipped, and the rest is trimmed.
		{"JSON-RPC Error -32603: Request " + strings.Repeat("x", maxErrorText) + " failed with message:  spawn failed \n", "spawn failed"},
	} {
		if got := rpcText(errors.New(tc.in)); got != tc.want {
			t.Errorf("rpcText = %q, want %q", got, tc.want)
		}
	}
}

// Every server state the CLI reports maps to one the contract names.
func TestMCPStatusesAreTheContracts(t *testing.T) {
	t.Parallel()
	for _, s := range []rpc.MCPServerStatus{rpc.MCPServerStatusConnected, rpc.MCPServerStatusFailed, rpc.MCPServerStatusNeedsAuth, rpc.MCPServerStatusPending,
		rpc.MCPServerStatusDisabled, rpc.MCPServerStatusStopped, rpc.MCPServerStatusNotConfigured} {
		if _, ok := mcpStatuses[s]; !ok {
			t.Errorf("state %q has no contract state", s)
		}
	}
	if got := mcpStatus(rpc.MCPServerStatusNotConfigured); got != agentapi.MCPNotConfigured {
		t.Fatalf("not configured = %q", got)
	}
}

// Tasks and Utility calls leave the built-in GitHub MCP server off, on create
// and on resume.
func TestGitHubMCPServerOpensOff(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fc.mu.Lock()
	h.fc.reply = func(context.Context, copilot.MessageOptions) (string, error) { return "ok", nil }
	h.fc.mu.Unlock()
	open := func(session, conversation string) {
		t.Helper()
		if _, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: session, ConversationID: conversation, Workdir: "/work", Events: &recSink{}}); err != nil {
			t.Fatal(err)
		}
		if _, err := h.p.RunUtility(context.Background(), agentapi.UtilityRequest{Model: "gpt-6-luna", Purpose: "title", System: "Write a title.", Prompt: "x"}); err != nil {
			t.Fatal(err)
		}
	}
	open("s-2", "s-1")
	off := []string{githubMCPServer}
	for name, got := range map[string][]string{"create": h.fc.create[0].MCP.DisabledServers, "resume": h.fc.resume[0].MCP.DisabledServers, "utility": h.fc.create[1].MCP.DisabledServers} {
		if !slices.Equal(got, off) {
			t.Fatalf("%s disabled servers = %q, want %q", name, got, off)
		}
	}
}

// mcpSwitchSession is a session that reports each MCP server it turns on or
// off.
type mcpSwitchSession struct {
	*fakeSession
	switched chan string
}

func (s *mcpSwitchSession) MCPList(context.Context) ([]rpc.MCPServer, error) { return nil, nil }
func (s *mcpSwitchSession) MCPTools(context.Context, string) ([]rpc.MCPTools, error) {
	return nil, nil
}
func (s *mcpSwitchSession) MCPRestart(context.Context, string) error { return nil }
func (s *mcpSwitchSession) MCPLogin(context.Context, *rpc.MCPOauthLoginRequest) (*rpc.MCPOauthLoginResult, error) {
	return nil, nil
}
func (s *mcpSwitchSession) MCPEnable(_ context.Context, name string, enabled bool) error {
	s.switched <- fmt.Sprintf("%s=%v", name, enabled)
	return nil
}

// switchingClient creates mcpSwitchSessions.
type switchingClient struct {
	*fakeClient
	switched chan string
}

func (c *switchingClient) CreateSession(ctx context.Context, cfg *copilot.CreateSessionOptions) (sdkSession, error) {
	s, err := c.fakeClient.CreateSession(ctx, cfg)
	if err != nil {
		return nil, err
	}
	return &mcpSwitchSession{fakeSession: s.(*fakeSession), switched: c.switched}, nil
}

func TestMCPToolCarriesTitleAndHints(t *testing.T) {
	t.Parallel()
	yes, no := true, false
	got := mcpTool(rpc.MCPTools{Name: "delete_repo", Description: copilot.String("Deletes"), Annotations: &rpc.MCPToolAnnotations{Title: copilot.String("Delete\x1b[31m repository"), ReadOnlyHint: &no, DestructiveHint: &yes, OpenWorldHint: &yes}})
	if got.Name != "delete_repo" || got.Description != "Deletes" || got.Title != "Delete repository" || got.ReadOnly != &no || got.Destructive != &yes || got.Idempotent != nil || got.OpenWorld != &yes {
		t.Fatalf("annotated tool = %+v", got)
	}
	// The tool's own title wins over the annotation's.
	if got := mcpTool(rpc.MCPTools{Name: "t", Title: copilot.String("Own"), Annotations: &rpc.MCPToolAnnotations{Title: copilot.String("Hint")}}); got.Title != "Own" {
		t.Fatalf("title = %q", got.Title)
	}
	raw, err := json.Marshal(mcpTool(rpc.MCPTools{Name: "bare"}))
	if err != nil || string(raw) != `{"name":"bare"}` {
		t.Fatalf("bare tool = %s, %v", raw, err)
	}
}

// The open after the owner applied current settings turns the GitHub server
// off again, ending the Thread's own switch. Other opens
// switch nothing.
func TestGitHubMCPApplyCurrentSettingsEndsTheThreadSwitch(t *testing.T) {
	t.Parallel()
	fc := &switchingClient{fakeClient: &fakeClient{}, switched: make(chan string, 8)}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	open := func(session string, apply bool) {
		t.Helper()
		if _, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: session, Workdir: "/work", Events: &recSink{}, ApplyMCPSettings: apply}); err != nil {
			t.Fatal(err)
		}
	}
	open("s-1", false)
	select {
	case got := <-fc.switched:
		t.Fatalf("a plain open switched %s", got)
	case <-time.After(100 * time.Millisecond):
	}
	open("s-2", true)
	select {
	case got := <-fc.switched:
		if got != githubMCPServer+"=false" {
			t.Fatalf("the open after applying switched %s, want it off", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the open after applying switched nothing")
	}
}
