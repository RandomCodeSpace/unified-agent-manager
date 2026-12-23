package copilot

import (
	"context"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// A host tool marked OnDemand is left to the tool search, which every open
// and resume turns on; the others stay in every request.
func TestOnDemandHostTools(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	defers := func(conversation string) map[string]copilot.ToolDefer {
		t.Helper()
		req := agentapi.OpenRequest{SessionID: "s", ConversationID: conversation, Workdir: "/work", Events: &recSink{},
			Tools:    []agentapi.HostTool{{Name: "uam_rare", OnDemand: true}, {Name: "uam_often"}},
			CallTool: func(context.Context, agentapi.HostToolCall) agentapi.HostToolResult { return agentapi.HostToolResult{} }}
		if _, err := p.Open(context.Background(), req); err != nil {
			t.Fatal(err)
		}
		if !req.Tools[0].OnDemand {
			t.Fatal("Open changed the caller's tools")
		}
		var tools copilot.SessionToolOptions
		if conversation == "" {
			tools = fc.create[len(fc.create)-1].Tools
		} else {
			tools = fc.resume[len(fc.resume)-1].Tools
		}
		if tools.Search == nil || !*tools.Search.Enabled || *tools.Search.DeferThreshold != 0 {
			t.Fatalf("tool search = %+v", tools.Search)
		}
		got := map[string]copilot.ToolDefer{}
		for _, tool := range tools.Definitions {
			got[tool.Name] = tool.Defer
		}
		return got
	}
	for _, conversation := range []string{"", "s-1"} {
		if got := defers(conversation); got["uam_rare"] != copilot.ToolDeferAuto || got["uam_often"] != copilot.ToolDeferNever {
			t.Fatalf("conversation %q: %v", conversation, got)
		}
	}
}

func TestDirectoryGrantsOnCreateAndResume(t *testing.T) {
	h := openWeb(t)
	if !h.p.Capabilities().DirectoryGrants {
		t.Fatal("Copilot did not advertise directory grants")
	}
	req := agentapi.OpenRequest{SessionID: "s-2", Workdir: "/work", AdditionalDirectories: []string{"/shared"}, Events: &recSink{}}
	if _, err := h.p.Open(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	req.ConversationID = "s-1"
	if _, err := h.p.Open(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	for _, got := range [][]string{h.fc.create[1].Filesystem.AdditionalDirectories, h.fc.resume[0].Filesystem.AdditionalDirectories} {
		if len(got) != 1 || got[0] != "/shared" {
			t.Fatalf("extra directories = %v", got)
		}
	}
}

func TestDirectoryGrantAndSaveRPCs(t *testing.T) {
	t.Parallel()
	rt := startFakeRuntime(t)
	client := startFakeSDK(t, rt)
	rt.set("session.create", `{"sessionId":"s-1","workspacePath":"/ws"}`)
	s, err := client.CreateSession(t.Context(), &copilot.CreateSessionOptions{
		SessionID: "s-1", Permissions: copilot.SessionPermissionOptions{OnRequest: copilot.PermissionHandler.ApproveAll},
	})
	if err != nil {
		t.Fatal(err)
	}
	c := &conversation{id: s.ID(), client: client, sess: s}
	const grant = "session.permissions.paths.add"
	rt.set(grant, `{"success":true}`)
	if err := c.GrantDirectory(t.Context(), "/shared"); err != nil {
		t.Fatal(err)
	}
	if params := rt.last(grant); params["sessionId"] != c.id || params["path"] != "/shared" {
		t.Fatalf("grant sent to wrong session or path: %v", params)
	}
	if err := c.SaveForReopen(t.Context()); err != nil {
		t.Fatal(err)
	}
	if params := rt.last("sessions.save"); params["sessionId"] != c.id || params["force"] != true {
		t.Fatalf("expected a forced save for the same session: %v", params)
	}
	rt.set(grant, `{"success":false}`)
	if err := c.GrantDirectory(t.Context(), "/denied"); err != agentapi.ErrUnsupported {
		t.Fatalf("failed grant = %v", err)
	}
	rt.fail(grant, "path rejected")
	if err := c.GrantDirectory(t.Context(), "/rejected"); err == nil {
		t.Fatal("lost grant error")
	}
	rt.fail("sessions.save", "save failed")
	if err := c.SaveForReopen(t.Context()); err == nil {
		t.Fatal("lost save error")
	}
}

func TestDirectoryGrantUnsupportedAndClosed(t *testing.T) {
	t.Parallel()
	c := openWeb(t).conv.(*conversation)
	if err := c.GrantDirectory(t.Context(), "/shared"); err != agentapi.ErrUnsupported {
		t.Fatalf("unsupported grant = %v", err)
	}
	if err := c.SaveForReopen(t.Context()); err != agentapi.ErrUnsupported {
		t.Fatalf("unsupported save = %v", err)
	}
	if err := c.Close(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := c.GrantDirectory(t.Context(), "/shared"); err != agentapi.ErrClosed {
		t.Fatalf("closed grant = %v", err)
	}
}

// Clear all on the session grants asks the runtime to drop its session tool
// approvals and keep location grants, which hold the Thread's directories.
func TestResetSessionApprovalsRPC(t *testing.T) {
	t.Parallel()
	rt := startFakeRuntime(t)
	client := startFakeSDK(t, rt)
	rt.set("session.create", `{"sessionId":"s-1","workspacePath":"/ws"}`)
	s, err := client.CreateSession(t.Context(), &copilot.CreateSessionOptions{
		SessionID: "s-1", Permissions: copilot.SessionPermissionOptions{OnRequest: copilot.PermissionHandler.ApproveAll},
	})
	if err != nil {
		t.Fatal(err)
	}
	c := &conversation{id: s.ID(), client: client, sess: s}
	const reset = "session.permissions.resetSessionApprovals"
	rt.set(reset, `{"success":true}`)
	if err := c.ResetSessionApprovals(t.Context()); err != nil {
		t.Fatal(err)
	}
	if params := rt.last(reset); params["sessionId"] != c.id || params["includeLocation"] != false {
		t.Fatalf("reset params = %v", params)
	}
	rt.set(reset, `{"success":false}`)
	if err := c.ResetSessionApprovals(t.Context()); err != agentapi.ErrUnsupported {
		t.Fatalf("refused reset = %v", err)
	}
	rt.fail(reset, "no such method")
	if err := c.ResetSessionApprovals(t.Context()); err == nil {
		t.Fatal("lost reset error")
	}
	closed := openWeb(t).conv.(*conversation)
	if err := closed.ResetSessionApprovals(t.Context()); err != agentapi.ErrUnsupported {
		t.Fatalf("unsupported reset = %v", err)
	}
	if err := closed.Close(t.Context()); err != nil {
		t.Fatal(err)
	}
	if err := closed.ResetSessionApprovals(t.Context()); err != agentapi.ErrClosed {
		t.Fatalf("closed reset = %v", err)
	}
}
