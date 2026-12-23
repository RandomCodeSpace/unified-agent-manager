package copilot

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func TestWebPermissionDetailsAndSessionScope(t *testing.T) {
	t.Parallel()
	// The option for the session names what it allows.
	labels := map[string]string{
		"write": "Allow all writing of files in this session", "read": "Allow all reading of files in this session",
		"shell": "Allow all rm, git push commands in this session", "memory": "Allow storing memories in this session",
		"MCP tool": "Allow the MCP tool project/search in this session", "MCP tool with a display name": "Allow the MCP tool project/search in this session",
		"custom tool": "Allow the tool deploy in this session",
	}
	for _, tc := range []struct {
		name, title string
		prompt      rpc.PermissionPromptRequest
		details     []string
		approval    rpc.PermissionDecisionApproveForSessionApproval
	}{
		{"shell escalation", "Run shell command", &rpc.PermissionPromptRequestCommands{FullCommandText: "build release", Warning: option("untrusted script"), RequestSandboxBypass: option(true), RequestSandboxBypassReason: option("needs network")}, []string{"build release", "Warning: untrusted script", "outside the sandbox", "needs network"}, nil},
		{"shell", "Run shell command", &rpc.PermissionPromptRequestCommands{FullCommandText: "rm a && git push", CanOfferSessionApproval: true, CommandIdentifiers: []string{"r\u202em", "git push"}}, []string{"rm a && git push"}, &rpc.PermissionDecisionApproveForSessionApprovalCommands{CommandIdentifiers: []string{"r\u202em", "git push"}}},
		{"write", "Write file", &rpc.PermissionPromptRequestWrite{FileName: "app.go", Diff: "-old\n+new", CanOfferSessionApproval: true}, []string{"app.go", "-old\n+new"}, &rpc.PermissionDecisionApproveForSessionApprovalWrite{}},
		{"write without session approval", "Write file", &rpc.PermissionPromptRequestWrite{FileName: "app.go", Diff: "+new"}, []string{"app.go", "+new"}, nil},
		{"read", "Read file", &rpc.PermissionPromptRequestRead{Path: "/work/config"}, []string{"/work/config"}, &rpc.PermissionDecisionApproveForSessionApprovalRead{}},
		{"external paths", "Access paths outside the workspace", &rpc.PermissionPromptRequestPath{AccessKind: rpc.PermissionPromptRequestPathAccessKindShell, Paths: []string{"/outside/a", "/outside/b"}}, []string{"/outside/a\n/outside/b"}, nil},
		{"external paths with the command", "Access paths outside the workspace", &rpc.PermissionPromptRequestPath{AccessKind: rpc.PermissionPromptRequestPathAccessKindShell, Paths: []string{"/outside/a", "/outside/b"}, FullCommandText: option("cat /outside/a /outside/b")}, []string{"/outside/a\n/outside/b\n\ncat /outside/a /outside/b"}, nil},
		{"URL escalation", "Fetch URL", &rpc.PermissionPromptRequestURL{URL: "https://example.com", RequestSandboxBypass: option(true)}, []string{"https://example.com", "outside the sandbox"}, nil},
		{"MCP tool", "Run MCP tool project/search", &rpc.PermissionPromptRequestMCP{ServerName: "project", ToolName: "search", Args: map[string]string{"query": "needle"}}, []string{"query", "needle"}, &rpc.PermissionDecisionApproveForSessionApprovalMCP{ServerName: "project", ToolName: option("search")}},
		{"MCP tool with a display name", "Run MCP tool Project Search/search", &rpc.PermissionPromptRequestMCP{ServerName: "project", ServerDisplayName: option("Project Search"), ToolName: "search", Args: map[string]string{"query": "needle"}}, []string{"query", "needle"}, &rpc.PermissionDecisionApproveForSessionApprovalMCP{ServerName: "project", ToolName: option("search")}},
		{"custom tool", "Run tool deploy", &rpc.PermissionPromptRequestCustomTool{ToolName: "deploy", Args: map[string]string{"environment": "staging"}}, []string{"environment", "staging"}, &rpc.PermissionDecisionApproveForSessionApprovalCustomTool{ToolName: "deploy"}},
		{"memory", "Store memory", &rpc.PermissionPromptRequestMemory{Fact: "use Go 1.26.5"}, []string{"use Go 1.26.5"}, &rpc.PermissionDecisionApproveForSessionApprovalMemory{}},
		{"hook", "Confirm deploy", &rpc.PermissionPromptRequestHook{ToolName: "deploy", HookMessage: option("Requires review"), ToolArgs: map[string]string{"target": "staging"}}, []string{"Requires review", "target", "staging"}, nil},
		{"hook on a shell call", "Run shell command", &rpc.PermissionPromptRequestHook{ToolName: "bash", ToolArgs: map[string]any{"command": "uam web status", "description": "Read it"}}, []string{"uam web status"}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := openWeb(t)
			req := shellRequest("permission")
			req.PromptRequest = tc.prompt
			h.fs.onEvent(ev("request", req))
			ix := h.sink.interaction(req.RequestID)
			if ix == nil || ix.Title != tc.title || ix.State != agentapi.InteractionPending {
				t.Fatalf("permission = %+v", ix)
			}
			if _, path := tc.prompt.(*rpc.PermissionPromptRequestPath); path != (ix.PathAccess == "shell") {
				t.Fatalf("path access = %q", ix.PathAccess)
			}
			for _, detail := range tc.details {
				if !strings.Contains(ix.Detail, detail) {
					t.Errorf("permission detail %q omits %q", ix.Detail, detail)
				}
			}
			hasSessionOption := false
			for _, opt := range ix.Options {
				if opt.ID == "approve_session" {
					hasSessionOption = true
					if opt.AllowOnce || opt.Label != labels[tc.name] {
						t.Fatalf("session option = %+v, want one for the owner alone that reads %q", opt, labels[tc.name])
					}
				}
			}
			if hasSessionOption != (tc.approval != nil) {
				t.Fatalf("session option offered=%v, supported=%v", hasSessionOption, tc.approval != nil)
			}
			err := h.conv.Respond(context.Background(), req.RequestID, agentapi.Answer{Decision: "approve_session"})
			if tc.approval == nil {
				if err == nil || h.fs.answer(req.RequestID) != nil || h.sink.interaction(req.RequestID).State != agentapi.InteractionPending {
					t.Fatalf("unsupported session approval reached provider: %v, %v", err, h.fs.answer(req.RequestID))
				}
				return
			}
			decision, ok := h.fs.answer(req.RequestID).(*rpc.PermissionDecisionApproveForSession)
			if err != nil || !ok || !reflect.DeepEqual(decision.Approval, tc.approval) {
				t.Fatalf("session scope = %#v, err %v; want %#v", decision, err, tc.approval)
			}
		})
	}
}

// Names that do not fit on the button stay in the text above it, and the answer
// the service saves is still the button's text.
func TestWebSessionScopeWithLongNames(t *testing.T) {
	t.Parallel()
	long := strings.Repeat("n", 5000)
	for name, tc := range map[string]struct {
		prompt      rpc.PermissionPromptRequest
		label, hint string
	}{
		"shell":       {&rpc.PermissionPromptRequestCommands{FullCommandText: long, CanOfferSessionApproval: true, CommandIdentifiers: []string{long, "rm"}}, "Allow all commands of these kinds in this session", "Allows every " + long + " or rm command without asking until this Copilot session ends."},
		"MCP tool":    {&rpc.PermissionPromptRequestMCP{ServerName: "project", ToolName: long}, "Allow this MCP tool in this session", "Allows the MCP tool project/" + long + " without asking until this Copilot session ends."},
		"custom tool": {&rpc.PermissionPromptRequestCustomTool{ToolName: long}, "Allow this tool in this session", "Allows the tool " + long + " without asking until this Copilot session ends."},
	} {
		h := openWeb(t)
		req := shellRequest("permission")
		req.PromptRequest = tc.prompt
		h.fs.onEvent(ev("request", req))
		mustOK(t, h.conv.Respond(context.Background(), req.RequestID, agentapi.Answer{Decision: "approve_session"}))
		ix := h.sink.interaction(req.RequestID)
		if o := ix.Options[1]; o.Label != tc.label || o.Hint != tc.hint || ix.Resolution != tc.label {
			t.Errorf("%s: button %q, text %q, answer %q", name, o.Label, o.Hint, ix.Resolution)
		}
	}
}

// A request carries its command and the addresses it names to the host's
// checks, from the request or from its prompt.
func TestWebPermissionCarriesItsCommandAndAddresses(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name    string
		request rpc.PermissionRequest
		prompt  rpc.PermissionPromptRequest
		command string
		urls    []string
	}{
		{"shell", &rpc.PermissionRequestShell{FullCommandText: "cat notes"}, nil, "cat notes", nil},
		{"shell prompt only", nil, &rpc.PermissionPromptRequestCommands{FullCommandText: "cat notes"}, "cat notes", nil},
		{"shell asking for paths", &rpc.PermissionRequestShell{FullCommandText: "cat /outside/a"}, &rpc.PermissionPromptRequestPath{AccessKind: rpc.PermissionPromptRequestPathAccessKindShell, Paths: []string{"/outside/a"}}, "cat /outside/a", nil},
		{"path prompt only", nil, &rpc.PermissionPromptRequestPath{AccessKind: rpc.PermissionPromptRequestPathAccessKindShell, Paths: []string{"/outside/a"}, FullCommandText: option("cat /outside/a")}, "cat /outside/a", nil},
		{"fetch", &rpc.PermissionRequestURL{URL: "https://example.com/a"}, nil, "", []string{"https://example.com/a"}},
		{"fetch prompt only", nil, &rpc.PermissionPromptRequestURL{URL: "https://example.com/a"}, "", []string{"https://example.com/a"}},
		{"fetch in both", &rpc.PermissionRequestURL{URL: "https://example.com/a"}, &rpc.PermissionPromptRequestURL{URL: "https://example.com/a"}, "", []string{"https://example.com/a"}},
		{"hook on a shell call", &rpc.PermissionRequestHook{ToolName: "bash", ToolArgs: map[string]any{"command": "uam web status"}}, &rpc.PermissionPromptRequestHook{ToolName: "bash", ToolArgs: map[string]any{"command": "uam web status"}}, "uam web status", nil},
		{"hook on another tool", &rpc.PermissionRequestHook{ToolName: "deploy", ToolArgs: map[string]any{"command": "x"}}, nil, "", nil},
		{"fetch prompt differs", &rpc.PermissionRequestURL{URL: "https://example.com/a"}, &rpc.PermissionPromptRequestURL{URL: "https://example.com/b"}, "", []string{"https://example.com/a", "https://example.com/b"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := openWeb(t)
			h.fs.onEvent(ev("request", &rpc.PermissionRequestedData{RequestID: "permission", PermissionRequest: tc.request, PromptRequest: tc.prompt}))
			ix := h.sink.interaction("permission")
			if ix == nil || ix.Command != tc.command || !slices.Equal(ix.URLs, tc.urls) {
				t.Fatalf("permission = %+v, want command %q addresses %q", ix, tc.command, tc.urls)
			}
		})
	}
	// A request for a tool carries the texts of its arguments as they are.
	args := map[string]any{"note": "first\nuam web stop", "to": []any{map[string]any{"port": 8443.0}}}
	for name, request := range map[string]rpc.PermissionRequest{
		"MCP tool":    &rpc.PermissionRequestMCP{ServerName: "s", ToolName: "t", Args: args},
		"custom tool": &rpc.PermissionRequestCustomTool{ToolName: "t", Args: args},
	} {
		h := openWeb(t)
		h.fs.onEvent(ev("request", &rpc.PermissionRequestedData{RequestID: "permission", PermissionRequest: request}))
		if ix := h.sink.interaction("permission"); ix == nil || ix.Command != "" || !strings.Contains(ix.ToolArgs, "first\nuam web stop") || !strings.Contains(ix.ToolArgs, "port:8443]") {
			t.Errorf("%s = %+v, want the texts of its arguments", name, ix)
		}
	}
	// A shell request says the folder its command runs in.
	h, cwd := openWeb(t), "/work/sub"
	h.fs.onEvent(ev("request", &rpc.PermissionRequestedData{RequestID: "permission", PermissionRequest: &rpc.PermissionRequestShell{FullCommandText: "ls", ResolvedWorkingDirectory: &cwd}}))
	if ix := h.sink.interaction("permission"); ix == nil || ix.Cwd != cwd {
		t.Fatalf("permission = %+v, want its folder %q", ix, cwd)
	}
}

// recordedShellRequest is a request of CLI 1.0.129 for a bash call, shortened: it
// names no folder that the SDK reads.
const recordedShellRequest = `{"requestId":"permission","permissionRequest":{"kind":"shell","toolCallId":"call_2","fullCommandText":"git push -u origin uam/work","shellType":"bash","intention":"Run the step",
"commands":[{"identifier":"git push","readOnly":false,"allowMatchIdentifier":null}],"hasParseErrors":false,"commandSegments":[{"identifier":"git push","fullCommandText":"git push -u origin uam/work","allowMatchIdentifier":null,"staticTokens":["git","push","-u","origin","uam/work"],"hasUnboundExecutableContent":false,"workingDirectory":"/work/sub"}],
"possiblePaths":["push","origin","uam/work"],"canOfferSessionApproval":false,"hasWriteFileRedirection":false,"possibleUrls":[]},"promptRequest":{"kind":"commands","toolCallId":"call_2","fullCommandText":"git push -u origin uam/work","intention":"Run the step","commandIdentifiers":["git push"],"canOfferSessionApproval":false}}`

// The CLI starts each command afresh in the session's folder, which its hook
// before the call names. A call in a shell with a name, which stays open, one of a
// subagent, and one with an argument uam does not know can run elsewhere.
func TestShellRequestFolderComesFromTheCall(t *testing.T) {
	t.Parallel()
	for name, tc := range map[string]struct {
		change func(*copilot.PreToolUseHookInput, map[string]any)
		want   string
	}{
		"plain": {func(*copilot.PreToolUseHookInput, map[string]any) {}, "/work/sub"},
		"waits longer": {func(_ *copilot.PreToolUseHookInput, args map[string]any) {
			args["mode"], args["initial_wait"] = "sync", 120.0
		}, "/work/sub"},
		"a shell with a name": {func(_ *copilot.PreToolUseHookInput, args map[string]any) { args["shellId"] = "build" }, ""},
		"a folder of its own": {func(_ *copilot.PreToolUseHookInput, args map[string]any) { args["workdir"] = "/other" }, ""},
		"a subagent":          {func(in *copilot.PreToolUseHookInput, _ map[string]any) { in.AgentID = "agent" }, ""},
		"another call":        {func(in *copilot.PreToolUseHookInput, _ map[string]any) { in.ToolCallID = "call_1" }, ""},
		"another tool":        {func(in *copilot.PreToolUseHookInput, _ map[string]any) { in.ToolName = "write_bash" }, ""},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			h := openWeb(t)
			args := map[string]any{"command": "git push -u origin uam/work", "description": "Run the step"}
			in := copilot.PreToolUseHookInput{ToolCallID: "call_2", ToolName: "bash", WorkingDirectory: "/work/sub", ToolArgs: args}
			tc.change(&in, args)
			c := h.conv.(*conversation)
			_, err := c.preToolUse(in, copilot.HookInvocation{SessionID: "s-1"})
			mustOK(t, err)
			var request rpc.PermissionRequestedData
			mustOK(t, json.Unmarshal([]byte(recordedShellRequest), &request))
			h.fs.onEvent(ev("request", &request))
			if ix := h.sink.interaction("permission"); ix == nil || ix.Command != "git push -u origin uam/work" || ix.Cwd != tc.want {
				t.Fatalf("permission = %+v, want the folder %q", ix, tc.want)
			}
			// The same words from a subagent have no folder, and its end is not the call's.
			agent, theirs := "agent", request
			theirs.RequestID = "theirs"
			h.fs.onEvent(copilot.SessionEvent{ID: "their request", AgentID: &agent, Data: &theirs})
			if ix := h.sink.interaction("theirs"); ix == nil || ix.Cwd != "" {
				t.Fatalf("permission of a subagent = %+v", ix)
			}
			h.fs.onEvent(copilot.SessionEvent{ID: "their end", AgentID: &agent, Data: &rpc.ToolExecutionCompleteData{ToolCallID: in.ToolCallID}})
			c.mu.Lock()
			kept := c.shellDirs["call_2"]
			c.mu.Unlock()
			if kept != tc.want {
				t.Fatalf("kept %q after the end of a subagent's call, want %q", kept, tc.want)
			}
			h.fs.onEvent(ev("done", &rpc.ToolExecutionCompleteData{ToolCallID: in.ToolCallID}))
			c.mu.Lock()
			defer c.mu.Unlock()
			if len(c.shellDirs) != 0 {
				t.Fatalf("kept after the call: %v", c.shellDirs)
			}
		})
	}
}

// A call that did not run, or that runs elsewhere, has not the folder of an
// earlier one with its ID.
func TestShellFolderIsOfTheLastCall(t *testing.T) {
	t.Parallel()
	call := func(args map[string]any) copilot.PreToolUseHookInput {
		args["command"] = "git push"
		return copilot.PreToolUseHookInput{ToolCallID: "call", ToolName: "bash", WorkingDirectory: "/work", ToolArgs: args}
	}
	for name, again := range map[string]func(*conversation){
		"refused": func(c *conversation) { c.noteShellDir(call(map[string]any{}), false) },
		"a shell": func(c *conversation) { c.noteShellDir(call(map[string]any{"shellId": "build"}), true) },
	} {
		c := &conversation{}
		c.noteShellDir(call(map[string]any{}), true)
		if c.shellDirs["call"] != "/work" {
			t.Fatalf("%s: before = %v", name, c.shellDirs)
		}
		if again(c); len(c.shellDirs) != 0 {
			t.Errorf("%s: after = %v", name, c.shellDirs)
		}
	}
}

func TestWebUnreadablePermissionRemainsActionableWithoutSessionGrant(t *testing.T) {
	t.Parallel()
	for _, request := range []rpc.PermissionRequest{nil, &rpc.RawPermissionRequest{Discriminator: "future-kind", Raw: []byte(`{"kind":"future-kind","operation":"publish"}`)}} {
		h := openWeb(t)
		h.fs.onEvent(ev("future", &rpc.PermissionRequestedData{RequestID: "unknown", PermissionRequest: request}))
		ix := h.sink.interaction("unknown")
		if ix == nil || !strings.HasPrefix(ix.Title, "Permission request:") || len(ix.Options) != 2 {
			t.Fatalf("unreadable permission = %+v", ix)
		}
		if request != nil && (!strings.Contains(ix.Title, "future-kind") || !strings.Contains(ix.Detail, "publish")) {
			t.Fatalf("unknown permission lost provider details: %+v", ix)
		}
		if err := h.conv.Respond(context.Background(), "unknown", agentapi.Answer{Decision: "reject"}); err != nil {
			t.Fatal(err)
		}
		if _, ok := h.fs.answer("unknown").(*rpc.PermissionDecisionReject); !ok || h.sink.interaction("unknown").State != agentapi.InteractionRejected {
			t.Fatalf("unreadable request could not be denied: %+v", h.sink.interaction("unknown"))
		}
	}
}

func TestWebPermissionReplyFailureAllowsExplicitRetry(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.onEvent(ev("request", shellRequest("p")))
	h.fs.respondHook = func(context.Context, string, rpc.PermissionDecision) (bool, error) {
		return false, errors.New("transport unavailable")
	}
	if err := h.conv.Respond(context.Background(), "p", agentapi.Answer{Decision: "approve_once"}); err == nil || !strings.Contains(err.Error(), "transport unavailable") {
		t.Fatalf("provider failure = %v", err)
	}
	if ix := h.sink.interaction("p"); ix.State != agentapi.InteractionPending {
		t.Fatalf("failed reply resolved the permission: %+v", ix)
	}
	h.fs.respondHook = nil
	if err := h.conv.Respond(context.Background(), "p", agentapi.Answer{Decision: "reject"}); err != nil {
		t.Fatalf("explicit retry: %v", err)
	}
	if ix := h.sink.interaction("p"); ix.State != agentapi.InteractionRejected || ix.Resolution != "Deny" {
		t.Fatalf("retry = %+v", ix)
	}
}

func TestWebPermissionReplyRacingChildCancellationDoesNotReviveRequest(t *testing.T) {
	t.Parallel()
	for _, applied := range []bool{false, true} {
		t.Run(map[bool]string{false: "provider withdrew", true: "provider accepted"}[applied], func(t *testing.T) {
			h := openWeb(t)
			h.fs.onEvent(agentEv("start", "child", &rpc.SubagentStartedData{ToolCallID: "call"}))
			h.fs.onEvent(agentEv("request", "child", shellRequest("p")))
			h.fs.respondHook = func(context.Context, string, rpc.PermissionDecision) (bool, error) {
				if err := h.conv.Respond(context.Background(), "p", agentapi.Answer{Decision: "reject"}); !errors.Is(err, agentapi.ErrInteractionGone) {
					t.Fatalf("second answer won while the first was in flight: %v", err)
				}
				before := len(h.sink.all())
				h.fs.onEvent(agentEv("replayed", "child", shellRequest("p")))
				h.fs.onEvent(ev("completion", &rpc.PermissionCompletedData{RequestID: "p", Result: &rpc.PermissionApproved{}}))
				if len(h.sink.all()) != before {
					t.Fatal("provider replay replaced the in-flight answer")
				}
				h.fs.onEvent(agentEv("cancelled", "child", &rpc.SubagentCompletedData{ToolCallID: "call", Cancelled: option(true)}))
				return applied, nil
			}
			err := h.conv.Respond(context.Background(), "p", agentapi.Answer{Decision: "approve_once"})
			if applied && err != nil || !applied && !errors.Is(err, agentapi.ErrInteractionGone) {
				t.Fatalf("reply applied=%v returned %v", applied, err)
			}
			if ix := h.sink.interaction("p"); ix.State != agentapi.InteractionExpired {
				t.Fatalf("late reply revived cancelled permission: %+v", ix)
			}
		})
	}
}

func TestWebCancelFailureDoesNotPretendTheTurnEnded(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	ctx := context.Background()
	if err := h.conv.Send(ctx, agentapi.Prompt{Text: "work"}); err != nil {
		t.Fatal(err)
	}
	h.fs.abortErr = errors.New("abort unavailable")
	before := len(h.sink.all())
	// The stop check ends a running turn either way (stop.go), so a failed
	// abort is not a failed Stop; the turn has not ended yet, though.
	if err := h.conv.Cancel(ctx); err != nil {
		t.Fatalf("failed abort of a running turn = %v", err)
	}
	if len(h.sink.all()) != before {
		t.Fatal("failed Cancel reported a turn transition")
	}
	h.fs.abortErr = nil
	if err := h.conv.Cancel(ctx); err != nil || h.fs.aborts != 2 || len(h.sink.all()) != before {
		t.Fatalf("Cancel retry = %v, aborts %d", err, h.fs.aborts)
	}
	h.fs.onEvent(ev("idle", &rpc.SessionIdleData{Aborted: option(true)}))
	if got := h.sink.last().Turn; got == nil || got.State != agentapi.TurnCancelled {
		t.Fatalf("provider cancellation = %+v", got)
	}
	if err := h.conv.Close(ctx); err != nil {
		t.Fatal(err)
	}
	if err := h.conv.Cancel(ctx); !errors.Is(err, agentapi.ErrClosed) || h.fs.aborts != 2 {
		t.Fatalf("closed Cancel = %v, aborts %d", err, h.fs.aborts)
	}
}

func TestWebShutdownFailureExpiresRequestsAndKeepsOtherSessionsOpen(t *testing.T) {
	t.Parallel()
	for _, reason := range []*string{nil, option("backend\x1b[31m stopped\nretry later")} {
		h := openWeb(t)
		otherSink := &recSink{}
		other, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "other", Events: otherSink})
		if err != nil {
			t.Fatal(err)
		}
		h.fs.onEvent(ev("request", shellRequest("p")))
		done := askAsync(h.fs, copilot.UserInputRequest{Question: "The run needs your answer. Continue?"})
		waitFor(t, "question", func() bool { return h.sink.question() != nil })
		h.fs.onEvent(ev("shutdown", &rpc.SessionShutdownData{ShutdownType: rpc.ShutdownTypeError, ErrorReason: reason}))
		if got := h.sink.last(); got.Kind != agentapi.EventExit || !strings.Contains(got.Error, "session shut down") || strings.ContainsAny(got.Error, "\x1b\n") {
			t.Fatalf("shutdown = %+v", got)
		}
		if reply := <-done; reply.err == nil || reply.resp.Answer != "" {
			t.Fatalf("shutdown fabricated question answer: %+v", reply)
		}
		if h.sink.interaction("p").State != agentapi.InteractionExpired || h.fs.answer("p") != nil {
			t.Fatal("shutdown left a permission pending or approved it")
		}
		if err := h.conv.Respond(context.Background(), "p", agentapi.Answer{Decision: "approve_once"}); !errors.Is(err, agentapi.ErrClosed) {
			t.Fatalf("reply after shutdown = %v", err)
		}
		if _, err := h.fs.askUser(copilot.UserInputRequest{Question: "The run needs your answer. Late?"}, copilot.UserInputInvocation{}); err == nil {
			t.Fatal("closed conversation accepted a new question")
		}
		if err := other.Send(context.Background(), agentapi.Prompt{Text: "continue"}); err != nil {
			t.Fatalf("one session shutdown closed another: %v", err)
		}
	}
}

func TestWebMalformedQuestionAnswerDoesNotReleaseQuestion(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	done := askAsync(h.fs, copilot.UserInputRequest{Question: "The run needs your answer. Name?"})
	waitFor(t, "question", func() bool { return h.sink.question() != nil })
	id := h.sink.question().ID
	for _, answers := range [][][]string{nil, {{""}}, {{"one", "two"}}, {{"one"}, {"two"}}} {
		if err := h.conv.Respond(context.Background(), id, agentapi.Answer{Answers: answers}); err == nil {
			t.Fatalf("malformed answer accepted: %q", answers)
		}
		select {
		case reply := <-done:
			t.Fatalf("malformed answer released question: %+v", reply)
		default:
		}
	}
	if err := h.conv.Respond(context.Background(), id, agentapi.Answer{Answers: [][]string{{"Ada"}}}); err != nil {
		t.Fatal(err)
	}
	if reply := <-done; reply.err != nil || reply.resp.Answer != "Ada" {
		t.Fatalf("corrected answer = %+v", reply)
	}
}

func TestWebStartupFailureCanBeRetriedWithoutCreatingAConversation(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{startErr: errors.New("CLI unavailable")}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	req := agentapi.OpenRequest{SessionID: "same-task", Events: &recSink{}}
	if conv, err := p.Open(context.Background(), req); err == nil || conv != nil || !strings.Contains(err.Error(), "CLI unavailable") {
		t.Fatalf("failed startup = %v, %v", conv, err)
	}
	if started, forced := fc.counts(); started != 1 || forced != 1 || len(fc.sessions) != 0 {
		t.Fatalf("failed startup: started=%d forced=%d sessions=%d", started, forced, len(fc.sessions))
	}
	fc.startErr = nil
	fc.createErr = errors.New("workspace refused")
	if conv, err := p.Open(context.Background(), req); err == nil || conv != nil || !strings.Contains(err.Error(), "workspace refused") {
		t.Fatalf("failed creation = %v, %v", conv, err)
	}
	fc.createErr = nil
	conv, err := p.Open(context.Background(), req)
	if err != nil || conv.ID() != req.SessionID || len(fc.sessions) != 1 || len(fc.sessions[0].sent) != 0 {
		t.Fatalf("retry = %v, %v; sessions=%d", conv, err, len(fc.sessions))
	}
	if err := p.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Open(context.Background(), req); !errors.Is(err, agentapi.ErrClosed) {
		t.Fatalf("Open after shutdown = %v", err)
	}
}

func TestWebHistoryFailureDoesNotInventOrEndConversation(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.eventsErr = errors.New("history unavailable")
	if hist, err := h.conv.History(context.Background()); err == nil || !strings.Contains(err.Error(), "history unavailable") || len(hist.Items) != 0 {
		t.Fatalf("failed history = %+v, %v", hist, err)
	}
	if len(h.sink.all()) != 0 {
		t.Fatal("history failure changed the live conversation")
	}
	if err := h.conv.Send(context.Background(), agentapi.Prompt{Text: "continue"}); err != nil {
		t.Fatal(err)
	}
	if err := h.conv.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := h.conv.History(context.Background()); !errors.Is(err, agentapi.ErrClosed) {
		t.Fatalf("history after close = %v", err)
	}
}

func TestWebDisconnectFailureStillClosesConversation(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.disconnectHook = func() error { return errors.New("disconnect refused") }
	if err := h.conv.Close(context.Background()); err == nil || !strings.Contains(err.Error(), "disconnect refused") {
		t.Fatalf("Close = %v", err)
	}
	if err := h.conv.Send(context.Background(), agentapi.Prompt{Text: "must not send"}); !errors.Is(err, agentapi.ErrClosed) || len(h.fs.sent) != 0 {
		t.Fatalf("send after disconnect failure = %v, sent %v", err, h.fs.sent)
	}
}
