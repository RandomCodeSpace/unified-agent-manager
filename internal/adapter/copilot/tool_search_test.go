package copilot

import (
	"context"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// Tool programs are off until Settings turns them on, and then every open
// and resume asks for them, since the CLI forgets the option on a resume.
// Off, and on a CLI too old to know the option, a session does not name it:
// such a CLI refuses a session that does.
func TestToolProgramsOnCreateAndResume(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	open := func(session, conversation string) {
		t.Helper()
		if _, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: session, ConversationID: conversation, Workdir: "/work", Events: &recSink{}}); err != nil {
			t.Fatal(err)
		}
	}
	cli := func(version string) {
		h.fc.mu.Lock()
		defer h.fc.mu.Unlock()
		h.fc.version = version
	}
	check := func(name string, got *copilot.ProgrammaticToolCallingConfig, want bool) {
		t.Helper()
		if on := got != nil && got.Enabled != nil && *got.Enabled; on != want || !want && got != nil {
			t.Errorf("%s ProgrammaticToolCalling = %+v, want on %v", name, got, want)
		}
	}
	cli(toolProgramsCLI)
	open("s-2", "s-1")
	check("create, off", h.fc.create[0].Tools.ProgrammaticToolCalling, false)
	check("resume, off", h.fc.resume[0].Tools.ProgrammaticToolCalling, false)
	h.p.SetToolPrograms(true)
	open("s-3", "")
	open("s-4", "s-1")
	check("create, on", h.fc.create[1].Tools.ProgrammaticToolCalling, true)
	check("resume, on", h.fc.resume[1].Tools.ProgrammaticToolCalling, true)
	for _, old := range []string{"1.0.122", ""} {
		cli(old)
		open("s-5"+old, "")
		open("s-6"+old, "s-1")
		check("create, on, CLI "+old, h.fc.create[len(h.fc.create)-1].Tools.ProgrammaticToolCalling, false)
		check("resume, on, CLI "+old, h.fc.resume[len(h.fc.resume)-1].Tools.ProgrammaticToolCalling, false)
	}
	cli("1.0.124")
	h.p.SetToolPrograms(false)
	open("s-7", "s-1")
	check("resume, off again", h.fc.resume[len(h.fc.resume)-1].Tools.ProgrammaticToolCalling, false)
}

// A host tool marked OnDemand is left to the tool search; the others stay
// in every request. With the tool search off nothing would load it, so it
// stays in every request too.
func TestOnDemandHostTools(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	defers := func() map[string]copilot.ToolDefer {
		t.Helper()
		req := agentapi.OpenRequest{SessionID: "s", Workdir: "/work", Events: &recSink{},
			Tools:    []agentapi.HostTool{{Name: "uam_rare", OnDemand: true}, {Name: "uam_often"}},
			CallTool: func(context.Context, agentapi.HostToolCall) agentapi.HostToolResult { return agentapi.HostToolResult{} }}
		if _, err := p.Open(context.Background(), req); err != nil {
			t.Fatal(err)
		}
		if !req.Tools[0].OnDemand {
			t.Fatal("Open changed the caller's tools")
		}
		got := map[string]copilot.ToolDefer{}
		for _, tool := range fc.create[len(fc.create)-1].Tools.Definitions {
			got[tool.Name] = tool.Defer
		}
		return got
	}
	if got := defers(); got["uam_rare"] != copilot.ToolDeferAuto || got["uam_often"] != copilot.ToolDeferNever {
		t.Fatalf("tool search on: %v", got)
	}
	p.SetToolsOnDemand(false)
	if got := defers(); got["uam_rare"] != copilot.ToolDeferNever || got["uam_often"] != copilot.ToolDeferNever {
		t.Fatalf("tool search off: %v", got)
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
