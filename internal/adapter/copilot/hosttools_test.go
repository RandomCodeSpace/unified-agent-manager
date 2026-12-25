package copilot

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// hostCalls records every CallTool call; reply decides the result.
type hostCalls struct {
	mu    sync.Mutex
	calls []agentapi.HostToolCall
	reply func(context.Context, agentapi.HostToolCall) agentapi.HostToolResult
}

func (h *hostCalls) call(ctx context.Context, c agentapi.HostToolCall) agentapi.HostToolResult {
	h.mu.Lock()
	h.calls = append(h.calls, c)
	reply := h.reply
	h.mu.Unlock()
	if reply != nil {
		return reply(ctx, c)
	}
	return agentapi.HostToolResult{Text: "ok " + c.Name, Payload: []byte(`{"entry":1}`)}
}

func (h *hostCalls) recorded() []agentapi.HostToolCall {
	h.mu.Lock()
	defer h.mu.Unlock()
	return slices.Clone(h.calls)
}

func notesTools() []agentapi.HostTool {
	object := func(property string) map[string]any {
		return map[string]any{"type": "object", "additionalProperties": false,
			"properties": map[string]any{property: map[string]any{"type": "string"}}}
	}
	return []agentapi.HostTool{
		{Name: "notes_get", Description: "Read one note", Parameters: object("ref")},
		{Name: "notes_list", Description: "List notes", Parameters: object("query")},
	}
}

func catalogOf(names ...string) []rpc.CurrentToolMetadata {
	out := make([]rpc.CurrentToolMetadata, 0, len(names))
	for _, name := range names {
		out = append(out, rpc.CurrentToolMetadata{Name: name})
	}
	return out
}

func toolNames(tools []copilot.Tool) []string {
	out := make([]string, 0, len(tools))
	for _, tool := range tools {
		out = append(out, tool.Name)
	}
	return out
}

func callTool(tool copilot.Tool, session, callID string, args any) (copilot.ToolResult, error) {
	return refusal(tool.Handler(copilot.ToolInvocation{SessionID: session, ToolCallID: callID, ToolName: tool.Name, Arguments: args, TraceContext: context.Background()}))
}

// refusal reads a refusal modelVisible returned as a failed result back as
// the handler's error.
func refusal(result copilot.ToolResult, err error) (copilot.ToolResult, error) {
	if err == nil && result.Error != "" {
		return copilot.ToolResult{}, errors.New(result.Error)
	}
	return result, err
}

// readyHostTools returns the sample tools with their catalog verified for
// the session "session".
func readyHostTools(t *testing.T, call func(context.Context, agentapi.HostToolCall) agentapi.HostToolResult) (*toolGate, []copilot.Tool) {
	t.Helper()
	gate, tools, err := sessionTools("task", nil, notesTools(), call)
	mustOK(t, err)
	mustOK(t, gate.catalog(context.Background(), &fakeSession{id: "session", catalog: catalogOf("notes_get", "notes_list")}, tools...))
	return gate, tools
}

// Two host tools register beside uam_show_file on create and resume, are
// verified together and forward their calls; a tool list change and Close
// disable all of them.
func TestHostToolsRegisterBesideDeclarationAndAnswer(t *testing.T) {
	t.Parallel()
	for _, resume := range []bool{false, true} {
		t.Run(map[bool]string{false: "create", true: "resume"}[resume], func(t *testing.T) {
			fc := &fakeClient{catalog: catalogOf(declarationToolName, "notes_get", "notes_list")}
			p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
			t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
			calls := &hostCalls{}
			defs := notesTools()
			req := agentapi.OpenRequest{SessionID: "session", Workdir: t.TempDir(), Events: &recSink{}, Tools: defs, CallTool: calls.call,
				ValidateFile: func(_ context.Context, p string) (string, error) { return filepath.Join("/tmp", p), nil }}
			if resume {
				req.ConversationID = "session"
			}
			conv, err := p.Open(context.Background(), req)
			mustOK(t, err)
			firstProof(conv)
			var registered []copilot.Tool
			if resume {
				registered = fc.resume[0].Tools.Definitions
			} else {
				registered = fc.create[0].Tools.Definitions
			}
			if got := toolNames(registered); !slices.Equal(got, []string{declarationToolName, "notes_get", "notes_list"}) {
				t.Fatalf("registered tools = %v", got)
			}
			for _, tool := range registered[1:] {
				if !tool.SkipPermission || tool.Defer != copilot.ToolDeferNever || tool.IsTerminal || tool.OverridesBuiltInTool || tool.Parameters["additionalProperties"] != false || tool.Description == "" {
					t.Fatalf("host tool %+v", tool)
				}
			}
			// The registered schema is a copy of the web service's.
			defs[0].Parameters["additionalProperties"] = true
			if registered[1].Parameters["additionalProperties"] != false {
				t.Fatal("the registered schema follows the caller's map")
			}
			fs := fc.sessions[0]
			if !slices.Equal(fs.toolCalls, catalogProof) || len(registered) != 3 {
				t.Fatalf("catalog calls %v, registered %d", fs.toolCalls, len(registered))
			}
			for _, tool := range registered {
				if !tool.SkipPermission || tool.Defer != copilot.ToolDeferNever {
					t.Fatalf("registered tool %+v", tool)
				}
			}

			result, err := callTool(registered[1], "session", "call-1", map[string]any{"ref": "#12"})
			if err != nil || result.ResultType != "success" || result.TextResultForLLM != "ok notes_get" || result.SessionLog != result.TextResultForLLM {
				t.Fatalf("notes_get = %+v, %v", result, err)
			}
			got := calls.recorded()
			if len(got) != 1 || got[0].Name != "notes_get" || got[0].CallID != "call-1" || got[0].TaskID != "session" || got[0].AgentID != "" || string(got[0].Arguments) != `{"ref":"#12"}` {
				t.Fatalf("forwarded calls = %+v", got)
			}
			if strings.Contains(result.TextResultForLLM, "entry") {
				t.Fatal("the payload reached the model")
			}
			if _, err := invokeFile(registered[0], "show", map[string]any{"path": "report.txt"}); err != nil {
				t.Fatalf("uam_show_file beside host tools = %v", err)
			}
			calls.reply = func(context.Context, agentapi.HostToolCall) agentapi.HostToolResult {
				return agentapi.HostToolResult{Text: "no note #99", Failed: true}
			}
			if result, err := callTool(registered[2], "session", "call-2", map[string]any{"query": "x"}); err != nil || result.ResultType != "failure" || result.TextResultForLLM != "no note #99" {
				t.Fatalf("failed call = %+v, %v", result, err)
			}
			calls.reply = func(context.Context, agentapi.HostToolCall) agentapi.HostToolResult { return agentapi.HostToolResult{} }
			if result, err := callTool(registered[2], "session", "call-3", nil); err != nil || result.TextResultForLLM == "" || string(calls.recorded()[2].Arguments) != "{}" {
				t.Fatalf("empty result or arguments = %+v, %v", result, err)
			}

			fs.onEvent(ev("changed", &rpc.MCPToolsListChangedData{}))
			if _, err := callTool(registered[1], "session", "after-change", map[string]any{}); err == nil || !strings.Contains(err.Error(), "unavailable") {
				t.Fatalf("host tool after a tool list change = %v", err)
			}
			if _, err := invokeFile(registered[0], "after-change", map[string]any{"path": "report.txt"}); err == nil || !strings.Contains(err.Error(), "unavailable") {
				t.Fatalf("uam_show_file after a tool list change = %v", err)
			}
			mustOK(t, conv.Close(context.Background()))
			if n := len(calls.recorded()); n != 3 {
				t.Fatalf("refused calls reached CallTool: %d calls", n)
			}
		})
	}
}

// uam's tools refuse every call unless a proof finds each of them uam's own
// in the catalog. A failed first proof leaves the conversation open, and the
// next message tries again.
func TestHostToolCatalogRefusals(t *testing.T) {
	t.Parallel()
	server, name := "notes", "notes_list"
	mcpNotes := rpc.CurrentToolMetadata{Name: "notes_list", MCPServerName: &server, MCPToolName: &name}
	own := catalogOf(declarationToolName, "notes_get", "notes_list")
	validate := func(context.Context, string) (string, error) { return "/tmp/report.txt", nil }
	for label, tc := range map[string]struct {
		catalogs []fakeToolCatalog
		want     string
	}{
		"from MCP":     {[]fakeToolCatalog{{tools: append(catalogOf(declarationToolName, "notes_get"), mcpNotes)}}, "notes_list has ambiguous tool origin"},
		"one missing":  {[]fakeToolCatalog{{tools: own[:2]}}, "notes_list is missing or ambiguous"},
		"one repeated": {[]fakeToolCatalog{{tools: append(slices.Clone(own), own[1])}}, "notes_get is missing or ambiguous"},
	} {
		t.Run(label, func(t *testing.T) {
			calls := &hostCalls{}
			gate, tools, err := sessionTools("session", validate, notesTools(), calls.call)
			mustOK(t, err)
			defer gate.stop()
			if err := gate.catalog(context.Background(), &fakeSession{id: "session", toolCatalogs: tc.catalogs}, tools...); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("proof = %v", err)
			}
			fc := &fakeClient{toolCatalogs: tc.catalogs}
			p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
			t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
			conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "session", Workdir: t.TempDir(), Events: &recSink{}, Tools: notesTools(), CallTool: calls.call, ValidateFile: validate})
			mustOK(t, err)
			firstProof(conv)
			if _, err := callTool(fc.create[0].Tools.Definitions[1], "session", "call", map[string]any{}); err == nil || len(calls.recorded()) != 0 || fc.sessions[0].disconnected {
				t.Fatalf("an unverified host tool answered: %v; calls %v", err, fc.sessions[0].toolCalls)
			}
		})
	}
}

// Bad definitions fail before any session is created.
func TestHostToolDefinitionRefusals(t *testing.T) {
	t.Parallel()
	calls := &hostCalls{}
	good := notesTools()
	for label, tc := range map[string]struct {
		tools []agentapi.HostTool
		call  func(context.Context, agentapi.HostToolCall) agentapi.HostToolResult
	}{
		"no CallTool":           {good, nil},
		"bad name":              {[]agentapi.HostTool{{Name: "notes get"}}, calls.call},
		"repeated name":         {[]agentapi.HostTool{good[0], good[0]}, calls.call},
		"declaration name":      {[]agentapi.HostTool{{Name: declarationToolName}}, calls.call},
		"unencodable parameter": {[]agentapi.HostTool{{Name: "notes_get", Parameters: map[string]any{"x": func() {}}}}, calls.call},
	} {
		fc := &fakeClient{}
		p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
		if _, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "session", Events: &recSink{}, Tools: tc.tools, CallTool: tc.call}); err == nil || len(fc.create) != 0 {
			t.Errorf("%s: open = %v, sessions %d", label, err, len(fc.create))
		}
		if _, err := p.RunUtility(context.Background(), agentapi.UtilityRequest{Model: "gpt-6-luna", Purpose: "summary", Tools: tc.tools, CallTool: tc.call}); err == nil || len(fc.create) != 0 {
			t.Errorf("%s: utility run = %v, sessions %d", label, err, len(fc.create))
		}
		_ = p.Shutdown(context.Background())
	}
	// A tool without parameters is registered without a schema.
	gate, tools, err := sessionTools("task", nil, []agentapi.HostTool{{Name: "notes_ping"}}, calls.call)
	if err != nil || gate == nil || len(tools) != 1 || tools[0].Parameters != nil {
		t.Fatalf("tool without parameters = %+v, %v", tools, err)
	}
	gate.stop()
	if gate, tools, err := sessionTools("task", nil, nil, nil); err != nil || gate != nil || tools != nil {
		t.Fatalf("no tools = %v, %v, %v", gate, tools, err)
	}
}

// Malformed, oversized, unidentified or foreign calls never reach CallTool.
func TestHostToolHandlerGuards(t *testing.T) {
	t.Parallel()
	calls := &hostCalls{}
	gate, tools := readyHostTools(t, calls.call)
	defer gate.stop()
	get := tools[0]
	for label, inv := range map[string]copilot.ToolInvocation{
		"not an object":  {SessionID: "session", ToolCallID: "a", Arguments: "ref"},
		"too large":      {SessionID: "session", ToolCallID: "b", Arguments: map[string]any{"ref": strings.Repeat("x", agentapi.MaxHostToolArguments)}},
		"unencodable":    {SessionID: "session", ToolCallID: "c", Arguments: map[string]any{"ref": func() {}}},
		"no call id":     {SessionID: "session", Arguments: map[string]any{}},
		"long call id":   {SessionID: "session", ToolCallID: strings.Repeat("i", 257), Arguments: map[string]any{}},
		"no session":     {ToolCallID: "d", Arguments: map[string]any{}},
		"other session":  {SessionID: "other", ToolCallID: "e", Arguments: map[string]any{}},
		"untraced other": {SessionID: "other", ToolCallID: "f"},
	} {
		if result, err := refusal(get.Handler(inv)); err == nil || result.TextResultForLLM != "" {
			t.Errorf("%s: %+v, %v", label, result, err)
		}
	}
	// The model reads the refusal: a failed result with its text, not a Go
	// error, whose text the CLI keeps from the model.
	big, err := get.Handler(copilot.ToolInvocation{SessionID: "session", ToolCallID: "big", Arguments: map[string]any{"ref": strings.Repeat("x", agentapi.MaxHostToolArguments)}})
	if err != nil || big.ResultType != "failure" || !strings.Contains(big.TextResultForLLM, fmt.Sprint(agentapi.MaxHostToolArguments)) || big.Error != big.TextResultForLLM {
		t.Fatalf("oversized call = %+v, %v", big, err)
	}
	if n := len(calls.recorded()); n != 0 {
		t.Fatalf("refused calls reached CallTool %d times", n)
	}
	// Tools answer only once their catalog is verified.
	_, unverified, err := sessionTools("task", nil, notesTools(), calls.call)
	mustOK(t, err)
	if _, err := callTool(unverified[0], "session", "early", map[string]any{}); err == nil || len(calls.recorded()) != 0 {
		t.Fatalf("an unverified tool answered: %v", err)
	}
}

// A repeated call ID gets the first call's result without a second CallTool;
// the same ID with other arguments or another tool is refused.
func TestHostToolRepeatedCallReturnsTheFirstResult(t *testing.T) {
	t.Parallel()
	calls := &hostCalls{}
	n := 0
	calls.reply = func(_ context.Context, c agentapi.HostToolCall) agentapi.HostToolResult {
		n++
		return agentapi.HostToolResult{Text: fmt.Sprintf("%s result %d", c.Name, n)}
	}
	gate, tools := readyHostTools(t, calls.call)
	defer gate.stop()
	first, err := callTool(tools[0], "session", "same", map[string]any{"ref": "#1"})
	mustOK(t, err)
	again, err := callTool(tools[0], "session", "same", map[string]any{"ref": "#1"})
	if err != nil || again.TextResultForLLM != first.TextResultForLLM || again.ResultType != "success" || len(calls.recorded()) != 1 {
		t.Fatalf("repeat = %+v, %v; calls %d", again, err, len(calls.recorded()))
	}
	if _, err := callTool(tools[0], "session", "same", map[string]any{"ref": "#2"}); err == nil || !strings.Contains(err.Error(), "different arguments") {
		t.Fatalf("changed arguments = %v", err)
	}
	if _, err := callTool(tools[1], "session", "same", map[string]any{"ref": "#1"}); err == nil {
		t.Fatal("another tool reused the call ID")
	}
	sub, err := tools[0].Handler(copilot.ToolInvocation{SessionID: "session", ToolCallID: "same", AgentID: "child", Arguments: map[string]any{"ref": "#1"}})
	if err != nil || sub.TextResultForLLM == first.TextResultForLLM || len(calls.recorded()) != 2 {
		t.Fatalf("subagent received cached main result: %+v, %v", sub, err)
	}
	// A repeat waiting for the first stops waiting when cancelled.
	entered, release := make(chan struct{}), make(chan struct{})
	calls.reply = func(context.Context, agentapi.HostToolCall) agentapi.HostToolResult {
		close(entered)
		<-release
		return agentapi.HostToolResult{Text: "slow"}
	}
	done := make(chan error, 1)
	go func() { _, err := callTool(tools[1], "session", "slow", map[string]any{}); done <- err }()
	<-entered
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := tools[1].Handler(copilot.ToolInvocation{SessionID: "session", ToolCallID: "slow", Arguments: map[string]any{}, TraceContext: cancelled}); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled repeat = %v", err)
	}
	close(release)
	if err := <-done; err != nil {
		t.Fatalf("first call = %v", err)
	}
}

// A screenshot reaches the model as an image beside the text.
func TestHostToolResultWithAnImage(t *testing.T) {
	t.Parallel()
	calls := &hostCalls{reply: func(context.Context, agentapi.HostToolCall) agentapi.HostToolResult {
		return agentapi.HostToolResult{Text: "The visible part.", Images: []agentapi.HostToolImage{{MIMEType: "image/jpeg", Data: []byte("picture")}}}
	}}
	gate, tools := readyHostTools(t, calls.call)
	defer gate.stop()
	got, err := callTool(tools[0], "session", "shot", map[string]any{"ref": "#1"})
	mustOK(t, err)
	want := []copilot.ToolBinaryResult{{Data: "cGljdHVyZQ==", MIMEType: "image/jpeg", Type: "image"}}
	if got.TextResultForLLM != "The visible part." || !reflect.DeepEqual(got.BinaryResultsForLLM, want) {
		t.Fatalf("result = %+v", got)
	}
}

// Stop cancels a running call and a repeat waiting for it, promptly; later
// calls are refused.
func TestHostToolStopCancelsActiveAndRepeatedCalls(t *testing.T) {
	t.Parallel()
	entered := make(chan struct{})
	calls := &hostCalls{reply: func(ctx context.Context, _ agentapi.HostToolCall) agentapi.HostToolResult {
		close(entered)
		<-ctx.Done()
		return agentapi.HostToolResult{Text: "stopped: " + ctx.Err().Error(), Failed: true}
	}}
	gate, tools := readyHostTools(t, calls.call)
	results := make(chan copilot.ToolResult, 2)
	go func() { r, _ := callTool(tools[0], "session", "same", map[string]any{}); results <- r }()
	<-entered
	go func() { r, _ := callTool(tools[0], "session", "same", map[string]any{}); results <- r }()
	gate.stop()
	for range 2 {
		select {
		case r := <-results:
			if r.ResultType == "success" {
				t.Fatalf("a stopped call succeeded: %+v", r)
			}
		case <-time.After(time.Second):
			t.Fatal("a stopped call did not return")
		}
	}
	if _, err := callTool(tools[1], "session", "later", map[string]any{}); err == nil || len(calls.recorded()) != 1 {
		t.Fatalf("call after stop = %v", err)
	}
}

// The session remembers a bounded number of calls, forgetting the oldest
// finished one; when every remembered call still runs, a new one is refused.
func TestHostToolCallsForgetTheOldestFinished(t *testing.T) {
	t.Parallel()
	calls := &hostCalls{}
	gate, tools := readyHostTools(t, calls.call)
	defer gate.stop()
	for i := range maxToolCalls + 1 {
		if _, err := callTool(tools[0], "session", fmt.Sprint("call-", i), map[string]any{}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := callTool(tools[0], "session", "call-0", map[string]any{}); err != nil || len(calls.recorded()) != maxToolCalls+2 {
		t.Fatalf("forgotten call = %v; calls %d", err, len(calls.recorded()))
	}
	var c toolCalls
	for i := range maxToolCalls {
		c.add(fmt.Sprint(i), "notes_get", "{}")
	}
	if c.add("new", "notes_get", "{}") != nil {
		t.Fatal("room made while every call runs")
	}
	c.byKey["7"].finish(copilot.ToolResult{}, nil)
	c.byKey["5"].finish(copilot.ToolResult{}, nil)
	if c.add("new", "notes_get", "{}") == nil || c.byKey["5"] != nil || c.byKey["7"] == nil || len(c.order) != maxToolCalls || c.order[len(c.order)-1] != "new" {
		t.Fatalf("not the oldest finished call forgotten: %d remembered", len(c.order))
	}
}

// A Utility run registers only its host tools, verifies them, answers the
// model's calls without a TaskID and deletes the session; titles afterwards
// still run without tools.
func TestRunUtilityRegistersOnlyItsHostTools(t *testing.T) {
	t.Parallel()
	calls := &hostCalls{}
	fc := &fakeClient{catalog: catalogOf("notes_get", "notes_list"), models: []rpc.Model{{ID: "gpt-6-luna", SupportedReasoningEfforts: []string{"none", "low"}}}}
	var deadline bool
	fc.reply = func(ctx context.Context, msg copilot.MessageOptions) (string, error) {
		_, deadline = ctx.Deadline()
		cfg := fc.create[len(fc.create)-1]
		if len(cfg.Tools.Definitions) == 0 {
			return "A title", nil
		}
		result, err := cfg.Tools.Definitions[0].Handler(copilot.ToolInvocation{SessionID: "created-1", ToolCallID: "call-1", Arguments: map[string]any{"ref": "#3"}, TraceContext: ctx})
		if err != nil {
			return "", err
		}
		return msg.Prompt + " after " + result.TextResultForLLM, nil
	}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	var _ agentapi.UtilityRunner = p
	if !p.Capabilities().HostTools {
		t.Fatal("copilot does not report host tools")
	}
	reply, err := p.RunUtility(context.Background(), agentapi.UtilityRequest{Model: "gpt-6-luna", Workdir: "/work", Purpose: "summary",
		System: "Summarize the notes.", Prompt: "Split it", Tools: notesTools(), CallTool: calls.call, Timeout: time.Minute})
	if err != nil || reply != "Split it after ok notes_get" || !deadline {
		t.Fatalf("reply = %q, %v; deadline %v", reply, err, deadline)
	}
	if got := calls.recorded(); len(got) != 1 || got[0].Name != "notes_get" || got[0].CallID != "call-1" || got[0].TaskID != "" || string(got[0].Arguments) != `{"ref":"#3"}` {
		t.Fatalf("utility calls = %+v", got)
	}
	cfg := fc.create[0]
	off := func(b *bool) bool { return b != nil && !*b }
	if cfg.ClientName != "uam-summary" || cfg.Model != "gpt-6-luna" || cfg.Inference.ReasoningEffort != "none" || cfg.WorkingDirectory != "/work" || cfg.SessionID != "" || cfg.Events.OnEvent == nil {
		t.Fatalf("utility session = %+v", cfg)
	}
	if !slices.Equal(cfg.Tools.AvailableTools, []string{"notes_get", "notes_list"}) || !slices.Equal(toolNames(cfg.Tools.Definitions), cfg.Tools.AvailableTools) {
		t.Fatalf("available %v, tools %v", cfg.Tools.AvailableTools, toolNames(cfg.Tools.Definitions))
	}
	if !off(cfg.EnableConfigDiscovery) || !off(cfg.State.EnableCrossSessionStore) || !off(cfg.Skills.Enabled) || !off(cfg.Hooks.EnableRepositoryHooks) || !off(cfg.Instructions.OnDemandDiscovery) ||
		cfg.SystemMessage == nil || cfg.SystemMessage.Mode != "replace" || cfg.SystemMessage.Content != "Summarize the notes." {
		t.Fatalf("utility configuration = %+v", cfg)
	}
	if d, err := cfg.Permissions.OnRequest(&rpc.PermissionRequestShell{FullCommandText: "ls"}, copilot.PermissionInvocation{}); err != nil {
		t.Fatal(err)
	} else if _, ok := d.(*rpc.PermissionDecisionReject); !ok {
		t.Fatalf("permission decision = %T", d)
	}
	fs := fc.sessions[0]
	if !slices.Equal(fs.toolCalls, []string{"catalog", "disconnect"}) || !slices.Equal(fc.deleted, []string{"created-1"}) {
		t.Fatalf("tool calls %v, deleted %v", fs.toolCalls, fc.deleted)
	}
	if _, err := callTool(cfg.Tools.Definitions[1], "created-1", "late", map[string]any{}); err == nil || len(calls.recorded()) != 1 {
		t.Fatalf("a tool answered after its run: %v", err)
	}

	if title, err := p.Title(context.Background(), agentapi.TitleRequest{Model: "gpt-6-luna", Text: "x"}); err != nil || title != "A title" {
		t.Fatalf("title = %q, %v", title, err)
	}
	if cfg := fc.create[1]; cfg.Tools.Definitions != nil || cfg.Tools.AvailableTools == nil || len(cfg.Tools.AvailableTools) != 0 || cfg.Events.OnEvent != nil || len(fc.sessions[1].toolCalls) != 1 {
		t.Fatalf("title session tools %v / %v, calls %v", cfg.Tools, cfg.Tools.AvailableTools, fc.sessions[1].toolCalls)
	}
}

// A Utility run whose tools fail verification sends nothing and still
// deletes its session.
func TestRunUtilityRefusesAClashingTool(t *testing.T) {
	t.Parallel()
	calls := &hostCalls{}
	clash := fakeToolCatalog{tools: catalogOf("notes_get", "notes_get", "notes_list")}
	fc := &fakeClient{toolCatalogs: []fakeToolCatalog{clash, clash}, reply: func(context.Context, copilot.MessageOptions) (string, error) { return "sent", nil }}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	_, err := p.RunUtility(context.Background(), agentapi.UtilityRequest{Model: "gpt-6-luna", Purpose: "summary", Prompt: "Split it", Tools: notesTools(), CallTool: calls.call})
	if err == nil || !strings.Contains(err.Error(), "notes_get is missing or ambiguous") || len(fc.sessions[0].sent) != 0 || !slices.Equal(fc.deleted, []string{"created-1"}) {
		t.Fatalf("clash = %v; sent %v, deleted %v", err, fc.sessions[0].sent, fc.deleted)
	}
	fc.createErr = errors.New("no session")
	if _, err := p.RunUtility(context.Background(), agentapi.UtilityRequest{Model: "gpt-6-luna", Purpose: "summary", Tools: notesTools(), CallTool: calls.call}); err == nil || len(fc.deleted) != 1 {
		t.Fatalf("failed create = %v, deleted %v", err, fc.deleted)
	}
}

// A host tool's progress goes to the SDK as its invocation's progress, with
// the call's context; without a reporter (an invocation the SDK did not
// make) it is dropped.
func TestHostToolReportsProgress(t *testing.T) {
	type report struct {
		callID, message string
		live            bool
	}
	var got []report
	defer func(old func(copilot.ToolInvocation, context.Context, string)) { reportToolProgress = old }(reportToolProgress)
	reportToolProgress = func(inv copilot.ToolInvocation, ctx context.Context, message string) {
		got = append(got, report{inv.ToolCallID, message, ctx.Err() == nil})
	}
	calls := &hostCalls{reply: func(_ context.Context, c agentapi.HostToolCall) agentapi.HostToolResult {
		c.ReportProgress("Copying the files")
		return agentapi.HostToolResult{Text: "done"}
	}}
	gate, tools := readyHostTools(t, calls.call)
	defer gate.stop()
	if _, err := callTool(tools[0], "session", "progress", map[string]any{"ref": "#1"}); err != nil {
		t.Fatal(err)
	}
	if want := []report{{"progress", "Copying the files", true}}; !slices.Equal(got, want) {
		t.Fatalf("progress = %+v, want %+v", got, want)
	}
	reportToolProgress = copilot.ToolInvocation.ReportProgress
	if _, err := callTool(tools[0], "session", "unreported", map[string]any{"ref": "#1"}); err != nil {
		t.Fatal(err)
	}
	agentapi.HostToolCall{}.ReportProgress("no provider")
}

// A main-agent-only tool runs only for a call the preToolUse hook saw the
// main agent make: a subagent's call is denied at the hook and refused by the
// handler, and a call without an ID, or one the hook never saw (a runtime
// that does not attribute calls), is refused. The hook input is decoded from
// the CLI's JSON shape.
func TestHostToolMainAgentOnlyRefusesSubagentAndUnattributedCalls(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{catalog: catalogOf("notes_get", "notes_send")}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	calls := &hostCalls{}
	defs := []agentapi.HostTool{{Name: "notes_get", Description: "Read"}, {Name: "notes_send", Description: "Send", MainAgentOnly: true}}
	conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "session", Workdir: t.TempDir(), Events: &recSink{}, Tools: defs, CallTool: calls.call})
	mustOK(t, err)
	firstProof(conv)
	c := conv.(*conversation)
	get, send := fc.create[0].Tools.Definitions[0], fc.create[0].Tools.Definitions[1]
	hook := func(raw string) *copilot.PreToolUseHookOutput {
		t.Helper()
		var in copilot.PreToolUseHookInput
		mustOK(t, json.Unmarshal([]byte(raw), &in))
		out, err := c.preToolUse(in, copilot.HookInvocation{SessionID: "session"})
		mustOK(t, err)
		return out
	}
	invoke := func(tool copilot.Tool, callID, agentID string) error {
		_, err := refusal(tool.Handler(copilot.ToolInvocation{SessionID: "session", ToolCallID: callID, ToolName: tool.Name, AgentID: agentID, Arguments: map[string]any{}, TraceContext: context.Background()}))
		return err
	}
	denied := func(out *copilot.PreToolUseHookOutput) string {
		if out == nil || out.PermissionDecision != "deny" {
			return ""
		}
		return out.PermissionDecisionReason
	}

	if why := denied(hook(`{"sessionId":"session","toolCallId":"main-1","toolName":"notes_send","toolArgs":{},"cwd":"/w","timestamp":1}`)); why != "" {
		t.Fatalf("main agent denied: %s", why)
	}
	if err := invoke(send, "main-1", ""); err != nil {
		t.Fatalf("main agent's call = %v", err)
	}
	if why := denied(hook(`{"sessionId":"session","toolCallId":"sub-1","agentId":"agent-7","agentType":"general-purpose","toolName":"notes_send","toolArgs":{},"cwd":"/w","timestamp":1}`)); why != subagentRefusal {
		t.Fatalf("subagent hook = %q", why)
	}
	if err := invoke(send, "sub-1", "agent-7"); err == nil || err.Error() != subagentRefusal {
		t.Fatalf("subagent's call = %v", err)
	}
	// The hook saw no agent, but the call says a subagent made it.
	hook(`{"sessionId":"session","toolCallId":"mixed","toolName":"notes_send","toolArgs":{},"cwd":"/w","timestamp":1}`)
	if err := invoke(send, "mixed", "agent-7"); err == nil || err.Error() != subagentRefusal {
		t.Fatalf("subagent's call after a main-agent hook = %v", err)
	}
	if why := denied(hook(`{"sessionId":"session","toolName":"notes_send","toolArgs":{},"cwd":"/w","timestamp":1}`)); why != unattributedRefusal {
		t.Fatalf("hook without a call ID = %q", why)
	}
	if err := invoke(send, "never-hooked", ""); err == nil || err.Error() != unattributedRefusal {
		t.Fatalf("call the hook never saw = %v", err)
	}
	// Other host tools are not limited.
	if why := denied(hook(`{"sessionId":"session","toolCallId":"get-1","agentId":"agent-7","toolName":"notes_get","toolArgs":{},"cwd":"/w","timestamp":1}`)); why != "" {
		t.Fatalf("subagent's notes_get denied: %s", why)
	}
	if err := invoke(get, "get-1", "agent-7"); err != nil {
		t.Fatalf("subagent's notes_get = %v", err)
	}
	if got := calls.recorded(); len(got) != 2 || got[0].CallID != "main-1" || got[1].CallID != "get-1" {
		t.Fatalf("calls that reached CallTool = %+v", got)
	}
}

// A main-agent-only call is recorded only once preToolUse allows it, for its
// own tool: a call another check denies, or a record for another tool, does
// not let it run, and a subagent repeating a call ID the main agent used gets
// the refusal, not the cached result. Every host tool's call carries the
// agent that made it.
func TestHostToolMainAgentRecordFollowsTheFinalDecision(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{catalog: catalogOf("notes_get", "notes_send", "notes_start")}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	calls := &hostCalls{}
	defs := []agentapi.HostTool{{Name: "notes_get", Description: "Read"}, {Name: "notes_send", Description: "Send", MainAgentOnly: true}, {Name: "notes_start", Description: "Start", MainAgentOnly: true}}
	pre := func(_ context.Context, use agentapi.ToolUse) agentapi.ToolVerdict {
		if use.Args["deny"] == true {
			return agentapi.ToolVerdict{Deny: "a fuse"}
		}
		return agentapi.ToolVerdict{}
	}
	conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "session", Workdir: t.TempDir(), Events: &recSink{}, Tools: defs, CallTool: calls.call, Hooks: agentapi.ToolHooks{Pre: pre}})
	mustOK(t, err)
	firstProof(conv)
	c := conv.(*conversation)
	get, send, start := fc.create[0].Tools.Definitions[0], fc.create[0].Tools.Definitions[1], fc.create[0].Tools.Definitions[2]
	hook := func(tool, callID, agentID string, args map[string]any) string {
		t.Helper()
		out, err := c.preToolUse(copilot.PreToolUseHookInput{ToolCallID: callID, ToolName: tool, AgentID: agentID, ToolArgs: args}, copilot.HookInvocation{SessionID: "session"})
		mustOK(t, err)
		if out == nil || out.PermissionDecision != "deny" {
			return ""
		}
		return out.PermissionDecisionReason
	}
	invoke := func(tool copilot.Tool, callID, agentID string, args map[string]any) (copilot.ToolResult, error) {
		return refusal(tool.Handler(copilot.ToolInvocation{SessionID: "session", ToolCallID: callID, ToolName: tool.Name, AgentID: agentID, Arguments: args, TraceContext: context.Background()}))
	}

	denied := map[string]any{"deny": true}
	if why := hook("notes_send", "denied", "", denied); why != "a fuse" {
		t.Fatalf("hook = %q", why)
	}
	if _, err := invoke(send, "denied", "", denied); err == nil || err.Error() != unattributedRefusal {
		t.Errorf("a call preToolUse denied = %v", err)
	}
	if why := hook("notes_send", "for-send", "", map[string]any{}); why != "" {
		t.Fatalf("hook = %q", why)
	}
	if _, err := invoke(start, "for-send", "", map[string]any{}); err == nil || err.Error() != unattributedRefusal {
		t.Errorf("notes_start on notes_send's record = %v", err)
	}
	// A later deny for a call ID drops the record an earlier allow kept.
	hook("notes_send", "redecided", "", map[string]any{})
	if why := hook("notes_send", "redecided", "", denied); why != "a fuse" {
		t.Fatalf("hook = %q", why)
	}
	if _, err := invoke(send, "redecided", "", map[string]any{}); err == nil || err.Error() != unattributedRefusal {
		t.Errorf("a call allowed, then denied = %v", err)
	}
	hook("notes_send", "then-sub", "", map[string]any{})
	if why := hook("notes_send", "then-sub", "agent-7", map[string]any{}); why != subagentRefusal {
		t.Fatalf("hook = %q", why)
	}
	if _, err := invoke(send, "then-sub", "", map[string]any{}); err == nil || err.Error() != unattributedRefusal {
		t.Errorf("a call allowed, then denied as a subagent's = %v", err)
	}
	hook("notes_send", "main-1", "", map[string]any{})
	if _, err := invoke(send, "main-1", "", map[string]any{}); err != nil {
		t.Fatalf("main agent's call = %v", err)
	}
	if res, err := invoke(send, "main-1", "agent-7", map[string]any{}); err == nil || err.Error() != subagentRefusal {
		t.Errorf("a subagent repeating the main agent's call = %+v, %v", res, err)
	}
	hook("notes_get", "get-1", "agent-7", map[string]any{})
	if _, err := invoke(get, "get-1", "agent-7", map[string]any{}); err != nil {
		t.Fatalf("subagent's notes_get = %v", err)
	}
	got := calls.recorded()
	if len(got) != 2 || got[0].CallID != "main-1" || got[0].AgentID != "" || got[1].CallID != "get-1" || got[1].AgentID != "agent-7" {
		t.Errorf("calls that reached CallTool = %+v", got)
	}
}
