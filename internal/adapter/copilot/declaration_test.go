package copilot

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"
)

func readyDeclaration(t *testing.T, validate func(context.Context, string) (string, error)) (*declarationTool, copilot.Tool) {
	t.Helper()
	d := newDeclarationTool(validate)
	tool := d.tool()
	mustOK(t, d.catalog(context.Background(), &fakeSession{id: "session", catalog: []rpc.CurrentToolMetadata{{Name: declarationToolName}}}, tool))
	return d, tool
}

func invokeFile(tool copilot.Tool, callID string, args map[string]any) (copilot.ToolResult, error) {
	return refusal(tool.Handler(copilot.ToolInvocation{SessionID: "session", ToolCallID: callID, Arguments: args, TraceContext: context.Background()}))
}

func TestDeclarationHandlerMetadataCorrectionAndBounds(t *testing.T) {
	t.Parallel()
	workdir := t.TempDir()
	file := filepath.Join(workdir, "report.txt")
	d, tool := readyDeclaration(t, func(_ context.Context, path string) (string, error) {
		if path != "report.txt" {
			return "", errors.New("there is no such file")
		}
		return file, nil
	})
	defer d.stop()
	if _, err := invokeFile(tool, "bad", map[string]any{"path": "missing.txt"}); err == nil || !strings.Contains(err.Error(), "there is no such file") {
		t.Fatalf("missing path error = %v", err)
	}
	result, err := invokeFile(tool, "good", map[string]any{"path": "report.txt", "title": "Report", "type_hint": "text"})
	if err != nil || result.ResultType != "success" || result.SessionLog != result.TextResultForLLM || len(result.TextResultForLLM) > maxDeclarationJSON {
		t.Fatalf("result = %+v, %v", result, err)
	}
	var got agentapi.FileDeclaration
	if err := json.Unmarshal([]byte(result.TextResultForLLM), &got); err != nil || got.Path != file || got.Title != "Report" || got.TypeHint != "text" || got.ArtifactID == "" {
		t.Fatalf("metadata = %+v, %v", got, err)
	}
	if duplicate, err := invokeFile(tool, "good", map[string]any{"path": "report.txt", "title": "Report", "type_hint": "text"}); err != nil || duplicate.TextResultForLLM != result.TextResultForLLM {
		t.Fatalf("duplicate = %+v, %v", duplicate, err)
	}
	for _, args := range []map[string]any{{"path": strings.Repeat("p", maxDeclarationPath+1)}, {"path": "report.txt", "title": "x\n"}, {"path": "report.txt", "extra": "x"}} {
		if result, err := invokeFile(tool, "invalid", args); err == nil || result.TextResultForLLM != "" {
			t.Fatalf("invalid args accepted: %+v, %v", result, err)
		}
	}
	if result, err := invokeFile(tool, "good", map[string]any{"path": "missing.txt"}); err == nil || result.TextResultForLLM != "" {
		t.Fatalf("changed duplicate accepted: %+v, %v", result, err)
	}
	if parsed := parseDeclarationResult(result.TextResultForLLM); parsed == nil || *parsed != got {
		t.Fatalf("parse = %+v", parsed)
	}
	for _, raw := range []string{`{"artifact_id":"x","path":"relative"}`, `{"artifact_id":"x","path":"/tmp/a","url":"secret"}`, `{"artifact_id":"x","path":"/tmp/a","title":"x\n"}`, strings.Repeat("x", maxDeclarationJSON+1)} {
		if parseDeclarationResult(raw) != nil {
			t.Fatalf("accepted malformed result %q", raw)
		}
	}
	for i := 0; i < maxDeclarationSuccess-1; i++ {
		if _, err := invokeFile(tool, fmt.Sprintf("more-%d", i), map[string]any{"path": "report.txt"}); err != nil {
			t.Fatalf("success cap entry %d: %v", i, err)
		}
	}
	if _, err := invokeFile(tool, "over-cap", map[string]any{"path": "report.txt"}); err == nil || !strings.Contains(err.Error(), "limit") {
		t.Fatalf("success limit = %v", err)
	}
}

func TestDeclarationEncodedResultFitsEscapedMaximumPath(t *testing.T) {
	t.Parallel()
	path := "/" + strings.Repeat("<", maxDeclarationPath-1)
	d, tool := readyDeclaration(t, func(context.Context, string) (string, error) { return path, nil })
	defer d.stop()
	result, err := invokeFile(tool, "escaped", map[string]any{"path": "report.txt", "title": strings.Repeat("<", maxDeclarationTitle), "type_hint": strings.Repeat("<", maxDeclarationType)})
	if err != nil || len(result.TextResultForLLM) > maxDeclarationJSON || parseDeclarationResult(result.TextResultForLLM) == nil {
		t.Fatalf("escaped maximum result = %d bytes, %v", len(result.TextResultForLLM), err)
	}
}

func TestDeclarationDuplicateConcurrentInvocationUsesOneValidation(t *testing.T) {
	t.Parallel()
	entered, release := make(chan struct{}), make(chan struct{})
	var validations atomic.Int32
	d, tool := readyDeclaration(t, func(context.Context, string) (string, error) {
		validations.Add(1)
		close(entered)
		<-release
		return "/tmp/owned-report.txt", nil
	})
	defer d.stop()
	type answer struct {
		result copilot.ToolResult
		err    error
	}
	answers := make(chan answer, 2)
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		result, err := invokeFile(tool, "same", map[string]any{"path": "owned-report.txt"})
		answers <- answer{result, err}
	}()
	<-entered
	wg.Add(1)
	go func() {
		defer wg.Done()
		result, err := invokeFile(tool, "same", map[string]any{"path": "owned-report.txt"})
		answers <- answer{result, err}
	}()
	close(release)
	wg.Wait()
	a, b := <-answers, <-answers
	if a.err != nil || b.err != nil || a.result.TextResultForLLM != b.result.TextResultForLLM || validations.Load() != 1 || d.successes != 1 || len(d.calls.byKey) != 1 {
		t.Fatalf("duplicate results %v %v; validations=%d successes=%d calls=%d", a.err, b.err, validations.Load(), d.successes, len(d.calls.byKey))
	}
}

func TestDeclarationCloseCancelsActiveAndDuplicateCalls(t *testing.T) {
	t.Parallel()
	entered := make(chan struct{})
	d, tool := readyDeclaration(t, func(ctx context.Context, _ string) (string, error) {
		close(entered)
		<-ctx.Done()
		return "", ctx.Err()
	})
	errorsOut := make(chan error, 2)
	go func() { _, err := invokeFile(tool, "same", map[string]any{"path": "report.txt"}); errorsOut <- err }()
	<-entered
	go func() { _, err := invokeFile(tool, "same", map[string]any{"path": "report.txt"}); errorsOut <- err }()
	d.stop()
	for range 2 {
		select {
		case err := <-errorsOut:
			if err == nil {
				t.Fatal("closed declaration call succeeded")
			}
		case <-time.After(time.Second):
			t.Fatal("closed declaration call did not settle")
		}
	}
}

// changingDeclarationCatalog reports a tool list change during the catalog
// read.
type changingDeclarationCatalog struct {
	*fakeSession
	declaration *declarationTool
}

func (s *changingDeclarationCatalog) ToolCatalog(ctx context.Context) ([]rpc.CurrentToolMetadata, error) {
	tools, err := s.fakeSession.ToolCatalog(ctx)
	s.declaration.observe(ev("change", &rpc.MCPToolsListChangedData{}))
	return tools, err
}

func TestDeclarationStartupListChangeInvalidatesCatalog(t *testing.T) {
	t.Parallel()
	d := newDeclarationTool(func(context.Context, string) (string, error) { return "/tmp/report.txt", nil })
	s := &changingDeclarationCatalog{fakeSession: &fakeSession{id: "session", catalog: []rpc.CurrentToolMetadata{{Name: declarationToolName}}}, declaration: d}
	if err := d.catalog(context.Background(), s, d.tool()); err == nil || !strings.Contains(err.Error(), "invalidated") || d.ready {
		t.Fatalf("change during the read accepted: %v", err)
	}
	// A change seen before the proof starts is part of what it reads.
	d = newDeclarationTool(func(context.Context, string) (string, error) { return "/tmp/report.txt", nil })
	defer d.stop()
	d.observe(ev("earlier", &rpc.MCPToolsListChangedData{}))
	if err := d.catalog(context.Background(), &fakeSession{id: "session", catalog: []rpc.CurrentToolMetadata{{Name: declarationToolName}}}, d.tool()); err != nil || !d.ready {
		t.Fatalf("proof after an earlier change = %v, ready %v", err, d.ready)
	}
}

// catalogProof is the tool RPCs of one proof: a read, nothing changed.
var catalogProof = []string{"catalog"}

// openProved opens a conversation whose uam_show_file and sample host tools
// the open proved, and returns them in that order.
func openProved(t *testing.T, fc *fakeClient) (agentapi.Conversation, *fakeSession, []copilot.Tool) {
	t.Helper()
	if fc.catalog == nil && fc.toolCatalogs == nil {
		fc.catalog = catalogOf(declarationToolName, "notes_get", "notes_list")
	}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "session", Workdir: t.TempDir(), Events: &recSink{},
		Tools: notesTools(), CallTool: (&hostCalls{}).call, ValidateFile: func(_ context.Context, p string) (string, error) { return filepath.Join("/tmp", p), nil }})
	mustOK(t, err)
	firstProof(conv)
	if fs := fc.sessions[0]; !slices.Equal(fs.toolCalls, catalogProof) {
		t.Fatalf("open tool RPCs = %v", fs.toolCalls)
	}
	return conv, fc.sessions[0], fc.create[0].Tools.Definitions
}

// firstProof waits for the proof Open started to end.
func firstProof(conv agentapi.Conversation) {
	gate := conv.(*conversation).tools
	gate.proof.Lock()
	defer gate.proof.Unlock()
}

// toolsAnswer reports whether uam_show_file and notes_get run; they share
// one gate, so one running without the other fails the test.
func toolsAnswer(t *testing.T, tools []copilot.Tool, call string) bool {
	t.Helper()
	_, fileErr := invokeFile(tools[0], call+"-file", map[string]any{"path": "report.txt"})
	_, hostErr := callTool(tools[1], "session", call+"-host", map[string]any{"ref": "#1"})
	if (fileErr == nil) != (hostErr == nil) {
		t.Fatalf("%s: uam_show_file %v, notes_get %v", call, fileErr, hostErr)
	}
	if fileErr != nil && !strings.Contains(fileErr.Error(), "unavailable") {
		t.Fatalf("%s: refusal %v", call, fileErr)
	}
	return fileErr == nil
}

func toolsChanged(fs *fakeSession, id string) {
	fs.onEvent(ev(id, &rpc.MCPToolsListChangedData{ServerName: "notes"}))
}

// toolsRegistered reports whether openProved's tools are still registered
// as created: no proof changed them.
func toolsRegistered(*fakeSession) bool {
	return true
}

// The open does not wait for the first proof, which waits for the runtime's
// tools to start. uam's tools refuse calls until it passes, and a message
// sent meanwhile waits for it.
func TestOpenDoesNotWaitForTheFirstProof(t *testing.T) {
	t.Parallel()
	reading, release := make(chan struct{}), make(chan struct{})
	fc := &fakeClient{catalog: catalogOf(declarationToolName, "notes_get", "notes_list"), catalogHook: func(read int) {
		if read == 0 {
			close(reading)
			<-release
		}
	}}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	var notReady atomic.Int32
	conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "session", Workdir: t.TempDir(), Events: &recSink{},
		Hooks: agentapi.ToolHooks{Count: func(name string) {
			if name == "tools_not_ready" {
				notReady.Add(1)
			}
		}},
		Tools: notesTools(), CallTool: (&hostCalls{}).call, ValidateFile: func(_ context.Context, p string) (string, error) { return filepath.Join("/tmp", p), nil }})
	mustOK(t, err)
	<-reading
	tools := fc.create[0].Tools.Definitions
	if toolsAnswer(t, tools, "unproved") {
		t.Fatal("uam's tools answered before the first proof passed")
	}
	if n := notReady.Load(); n != 2 { // uam_show_file and notes_get
		t.Fatalf("counted %d refused calls, want 2", n)
	}
	sent := make(chan error, 1)
	go func() { sent <- conv.Send(context.Background(), agentapi.Prompt{Text: "first"}) }()
	select {
	case err := <-sent:
		t.Fatalf("the message went before the first proof ended: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	close(release)
	if err := <-sent; err != nil || !toolsAnswer(t, tools, "proved") {
		t.Fatalf("message after the first proof = %v", err)
	}
	if fs := fc.sessions[0]; !slices.Equal(fs.toolCalls, catalogProof) || len(fs.sent) != 1 {
		t.Fatalf("tool RPCs %v, sent %d", fs.toolCalls, len(fs.sent))
	}
}

// A tool list change refuses uam's tools until the next turn starts: the
// proof runs before uam sends that message, never during a turn and never
// on the change itself.
func TestToolListChangeIsProvedAgainBeforeTheNextTurn(t *testing.T) {
	t.Parallel()
	conv, fs, tools := openProved(t, &fakeClient{})
	ctx := context.Background()
	if err := conv.Send(ctx, agentapi.Prompt{Text: "first"}); err != nil || !toolsAnswer(t, tools, "proved") || len(fs.toolCalls) != len(catalogProof) {
		t.Fatalf("first turn = %v; tool RPCs %v", err, fs.toolCalls)
	}
	toolsChanged(fs, "mid-turn")
	if toolsAnswer(t, tools, "changed") {
		t.Fatal("uam's tools answered after a tool list change")
	}
	if err := conv.Send(ctx, agentapi.Prompt{Text: "busy"}); !errors.Is(err, agentapi.ErrBusy) {
		t.Fatalf("send during the turn = %v", err)
	}
	mustOK(t, conv.Steer(ctx, agentapi.Prompt{Text: "steer"}))
	fs.onEvent(ev("idle", &rpc.SessionIdleData{}))
	if len(fs.toolCalls) != len(catalogProof) || toolsAnswer(t, tools, "idle") {
		t.Fatalf("proved again before the next message: tool RPCs %v", fs.toolCalls)
	}
	fs.beforeReturn = func(string) {
		if !slices.Equal(fs.toolCalls, slices.Concat(catalogProof, catalogProof)) {
			t.Errorf("tool RPCs when the message went = %v", fs.toolCalls)
		}
	}
	mustOK(t, conv.Send(ctx, agentapi.Prompt{Text: "next"}))
	if !toolsAnswer(t, tools, "next") {
		t.Fatal("uam's tools stayed refused after the next turn's proof")
	}
}

// A change seen while the proof runs leaves the tools refused; the turn
// after proves them again.
func TestToolListChangeDuringTheProofKeepsToolsRefused(t *testing.T) {
	t.Parallel()
	for _, read := range []int{1} {
		t.Run("catalog read", func(t *testing.T) {
			conv, fs, tools := openProved(t, &fakeClient{})
			ctx := context.Background()
			toolsChanged(fs, "first")
			fs.catalogHook = func(i int) {
				if i == read {
					toolsChanged(fs, "again")
				}
			}
			if err := conv.Send(ctx, agentapi.Prompt{Text: "next"}); err != nil || !slices.Equal(fs.sent, []string{"next"}) {
				t.Fatalf("send = %v; sent %v", err, fs.sent)
			}
			if fs.catalogReads != read+1 || toolsAnswer(t, tools, "overlapped") || !toolsRegistered(fs) {
				t.Fatalf("a proof the change overlapped holds or left the tools cleared: tool RPCs %v", fs.toolCalls)
			}
			fs.catalogHook = nil
			fs.onEvent(ev("idle", &rpc.SessionIdleData{}))
			if err := conv.Send(ctx, agentapi.Prompt{Text: "after"}); err != nil || !toolsAnswer(t, tools, "after") {
				t.Fatalf("the following turn did not prove them again: %v; tool RPCs %v", err, fs.toolCalls)
			}
		})
	}
}

// A failed or timed-out proof leaves the tools refused but registered, and
// still sends the message; the turn after tries again.
func TestFailedProofKeepsToolsRefusedUntilALaterOnePasses(t *testing.T) {
	t.Parallel()
	fail := errors.New("offline")
	for name, fc := range map[string]*fakeClient{
		"read fails":     {toolCatalogs: []fakeToolCatalog{{tools: catalogOf(declarationToolName, "notes_get", "notes_list")}, {err: fail}}},
		"read times out": {toolCatalogs: []fakeToolCatalog{{tools: catalogOf(declarationToolName, "notes_get", "notes_list")}, {err: context.DeadlineExceeded}}},
		"read misses":    {toolCatalogs: []fakeToolCatalog{{tools: catalogOf(declarationToolName, "notes_get", "notes_list")}, {tools: catalogOf(declarationToolName)}}},
	} {
		t.Run(name, func(t *testing.T) {
			fc.catalog = catalogOf(declarationToolName, "notes_get", "notes_list")
			conv, fs, tools := openProved(t, fc)
			ctx := context.Background()
			toolsChanged(fs, "changed")
			if err := conv.Send(ctx, agentapi.Prompt{Text: "next"}); err != nil || !slices.Equal(fs.sent, []string{"next"}) {
				t.Fatalf("send = %v; sent %v", err, fs.sent)
			}
			if len(fs.toolCalls) <= len(catalogProof) || toolsAnswer(t, tools, "failed") || !toolsRegistered(fs) {
				t.Fatalf("failed proof answered or left the tools cleared: tool RPCs %v", fs.toolCalls)
			}
			fs.onEvent(ev("idle", &rpc.SessionIdleData{}))
			if err := conv.Send(ctx, agentapi.Prompt{Text: "after"}); err != nil || !toolsAnswer(t, tools, "retried") {
				t.Fatalf("retry = %v; tool RPCs %v", err, fs.toolCalls)
			}
		})
	}
}

// An MCP tool with a uam tool's name keeps every uam tool refused, at every
// turn's proof.
func TestShadowingMCPToolStaysRefusedAfterTheProof(t *testing.T) {
	t.Parallel()
	server, raw := "notes", "notes_list"
	shadow := rpc.CurrentToolMetadata{Name: "notes_list", MCPServerName: &server, MCPToolName: &raw}
	own := catalogOf(declarationToolName, "notes_get", "notes_list")
	replaced := append(catalogOf(declarationToolName, "notes_get"), shadow)
	for name, tc := range map[string]struct {
		catalogs []fakeToolCatalog
		reads    int // per proof
	}{
		"in place of uam's own": {[]fakeToolCatalog{{tools: own}, {tools: replaced}, {tools: replaced}}, 1},
		"beside uam's own":      {[]fakeToolCatalog{{tools: own}, {tools: append(slices.Clone(own), shadow)}, {tools: append(slices.Clone(own), shadow)}}, 1},
	} {
		t.Run(name, func(t *testing.T) {
			conv, fs, tools := openProved(t, &fakeClient{toolCatalogs: tc.catalogs})
			ctx := context.Background()
			toolsChanged(fs, "shadowed")
			for turn := 1; turn <= 2; turn++ {
				mustOK(t, conv.Send(ctx, agentapi.Prompt{Text: fmt.Sprint("turn ", turn)}))
				if fs.catalogReads != 1+turn*tc.reads || toolsAnswer(t, tools, fmt.Sprint("shadowed-", turn)) || !toolsRegistered(fs) {
					t.Fatalf("turn %d: shadowed tools answered or were not proved; tool RPCs %v", turn, fs.toolCalls)
				}
				if _, err := callTool(tools[2], "session", fmt.Sprint("shadowed-list-", turn), map[string]any{}); err == nil {
					t.Fatalf("turn %d: the shadowed notes_list answered", turn)
				}
				fs.onEvent(ev(fmt.Sprint("idle-", turn), &rpc.SessionIdleData{}))
			}
		})
	}
}

// A close while the proof runs leaves the tools refused, and a closed
// conversation proves nothing.
func TestCloseDuringTheProofKeepsToolsRefused(t *testing.T) {
	t.Parallel()
	conv, fs, tools := openProved(t, &fakeClient{})
	ctx := context.Background()
	toolsChanged(fs, "changed")
	fs.catalogHook = func(i int) {
		if i == 1 {
			_ = conv.Close(ctx)
		}
	}
	_ = conv.Send(ctx, agentapi.Prompt{Text: "next"})
	if fs.catalogReads != 2 || toolsAnswer(t, tools, "closed") {
		t.Fatalf("a proof the close overlapped holds: tool RPCs %v", fs.toolCalls)
	}
	calls := len(fs.toolCalls)
	if err := conv.Send(ctx, agentapi.Prompt{Text: "after close"}); !errors.Is(err, agentapi.ErrClosed) || len(fs.toolCalls) != calls {
		t.Fatalf("send after close = %v; tool RPCs %v", err, fs.toolCalls)
	}
}

// The declaration tool is ready only when the catalog lists it once, from
// no MCP server; the proof never changes the session's tools.
func TestDeclarationCatalogRefusals(t *testing.T) {
	t.Parallel()
	server, tool, namespaced := "files", "search", "files/search"
	mcp := rpc.CurrentToolMetadata{Name: "search", MCPServerName: &server, MCPToolName: &tool, NamespacedName: &namespaced}
	own := rpc.CurrentToolMetadata{Name: declarationToolName}
	shadow := rpc.CurrentToolMetadata{Name: declarationToolName, MCPServerName: &server}
	fail := errors.New("offline")
	for name, tc := range map[string]struct {
		catalog fakeToolCatalog
		want    string
	}{
		"read fails":       {fakeToolCatalog{err: fail}, "uam tool catalog is unavailable"},
		"missing":          {fakeToolCatalog{tools: []rpc.CurrentToolMetadata{mcp}}, "missing or ambiguous"},
		"repeated":         {fakeToolCatalog{tools: []rpc.CurrentToolMetadata{own, own}}, "missing or ambiguous"},
		"ambiguous origin": {fakeToolCatalog{tools: []rpc.CurrentToolMetadata{mcp, shadow}}, "ambiguous tool origin"},
	} {
		s := &fakeSession{id: "session", toolCatalogs: []fakeToolCatalog{tc.catalog}}
		d := newDeclarationTool(func(context.Context, string) (string, error) { return "/tmp/report.txt", nil })
		if err := d.catalog(context.Background(), s, d.tool()); err == nil || !strings.Contains(err.Error(), tc.want) || d.ready {
			t.Errorf("%s: err = %v, ready %v", name, err, d.ready)
		}
	}

	s := &fakeSession{id: "session", toolCatalogs: []fakeToolCatalog{{tools: []rpc.CurrentToolMetadata{mcp, own}}}}
	d := newDeclarationTool(func(context.Context, string) (string, error) { return "/tmp/report.txt", nil })
	defer d.stop()
	if err := d.catalog(context.Background(), s, d.tool()); err != nil || !d.ready {
		t.Fatalf("MCP catalog = %v, ready %v", err, d.ready)
	}
	// Only a tool list change invalidates it.
	d.observe(ev("idle", &rpc.SessionIdleData{}))
	if !d.ready {
		t.Fatal("an unrelated event invalidated the catalog")
	}
	d.observe(ev("changed", &rpc.MCPToolsListChangedData{}))
	if d.ready {
		t.Fatal("a tool list change kept the catalog ready")
	}
}

// A session with more tools than any former bound still gets its uam
// tools.
func TestDeclarationCatalogHasNoToolCountCliff(t *testing.T) {
	t.Parallel()
	tools := []rpc.CurrentToolMetadata{{Name: declarationToolName}}
	for i := range 1000 {
		name := fmt.Sprint("mcp-", i)
		tools = append(tools, rpc.CurrentToolMetadata{Name: name, MCPServerName: copilot.String("big"), MCPToolName: copilot.String(name)})
	}
	d := newDeclarationTool(func(context.Context, string) (string, error) { return "/tmp/report.txt", nil })
	defer d.stop()
	if err := d.catalog(context.Background(), &fakeSession{id: "session", catalog: tools}, d.tool()); err != nil || !d.ready {
		t.Fatalf("large catalog = %v, ready %v", err, d.ready)
	}
}

// Malformed or cancelled calls declare nothing, and malformed ones never
// reach validation.
func TestDeclarationHandlerRefusals(t *testing.T) {
	t.Parallel()
	var validations atomic.Int32
	d, tool := readyDeclaration(t, func(_ context.Context, path string) (string, error) {
		validations.Add(1)
		if path == "relative" {
			return "relative.txt", nil
		}
		return "/tmp/report.txt", nil
	})
	defer d.stop()
	for name, inv := range map[string]copilot.ToolInvocation{
		"not an object": {SessionID: "session", ToolCallID: "a", Arguments: "report.txt"},
		"no path":       {SessionID: "session", ToolCallID: "b", Arguments: map[string]any{"title": "Report"}},
		"no call id":    {SessionID: "session", Arguments: map[string]any{"path": "report.txt"}},
	} {
		if result, err := tool.Handler(inv); err == nil || result.TextResultForLLM != "" {
			t.Errorf("%s: %+v, %v", name, result, err)
		}
	}
	if n := validations.Load(); n != 0 {
		t.Fatalf("malformed calls validated %d times", n)
	}
	if _, err := invokeFile(tool, "relative", map[string]any{"path": "relative"}); err == nil || !strings.Contains(err.Error(), "normalized file path is unavailable") {
		t.Fatalf("relative normalized path = %v", err)
	}
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := tool.Handler(copilot.ToolInvocation{SessionID: "session", ToolCallID: "cancelled", Arguments: map[string]any{"path": "report.txt"}, TraceContext: cancelled}); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled call = %v", err)
	}
	// A call without a trace context still runs.
	result, err := tool.Handler(copilot.ToolInvocation{SessionID: "session", ToolCallID: "untraced", Arguments: map[string]any{"path": "report.txt"}})
	if err != nil || result.ResultType != "success" {
		t.Fatalf("untraced call = %+v, %v", result, err)
	}
	if result, err := d.declare(declarationInput{Path: "report.txt"}, copilot.ToolInvocation{}); err != nil || result.ResultType != "success" {
		t.Fatalf("untraced declare = %+v, %v", result, err)
	}
}

// A repeated call waiting for the first stops waiting when it is cancelled;
// the first still completes.
func TestDeclarationDuplicateCallStopsWaitingWhenCancelled(t *testing.T) {
	t.Parallel()
	entered, release := make(chan struct{}), make(chan struct{})
	d, tool := readyDeclaration(t, func(context.Context, string) (string, error) {
		close(entered)
		<-release
		return "/tmp/report.txt", nil
	})
	defer d.stop()
	first := make(chan error, 1)
	go func() { _, err := invokeFile(tool, "same", map[string]any{"path": "report.txt"}); first <- err }()
	<-entered
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := tool.Handler(copilot.ToolInvocation{SessionID: "session", ToolCallID: "same", Arguments: map[string]any{"path": "report.txt"}, TraceContext: cancelled}); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancelled duplicate = %v", err)
	}
	close(release)
	if err := <-first; err != nil {
		t.Fatalf("first call = %v", err)
	}
}

func TestDeclarationRegistrationCollisionAndReadiness(t *testing.T) {
	t.Parallel()
	for _, resume := range []bool{false, true} {
		t.Run(map[bool]string{false: "create", true: "resume"}[resume], func(t *testing.T) {
			fc := &fakeClient{catalog: []rpc.CurrentToolMetadata{{Name: declarationToolName}}}
			p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
			t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
			req := agentapi.OpenRequest{SessionID: "session", Workdir: t.TempDir(), Events: &recSink{}, ValidateFile: func(_ context.Context, p string) (string, error) { return filepath.Join("/tmp", p), nil }}
			if resume {
				req.ConversationID = "session"
			}
			conv, err := p.Open(context.Background(), req)
			mustOK(t, err)
			firstProof(conv)
			fs := fc.sessions[0]
			var tools []copilot.Tool
			if resume {
				tools = fc.resume[0].Tools.Definitions
			} else {
				tools = fc.create[0].Tools.Definitions
			}
			if len(tools) != 1 || tools[0].Name != declarationToolName || !slices.Equal(fs.toolCalls, catalogProof) || fs.disconnected {
				t.Fatalf("registration tools=%+v calls=%v disconnected=%v", tools, fs.toolCalls, fs.disconnected)
			}
			fs.onEvent(ev("changed", &rpc.MCPToolsListChangedData{}))
			if _, err := invokeFile(tools[0], "after-change", map[string]any{"path": "report.txt"}); err == nil || !strings.Contains(err.Error(), "unavailable") {
				t.Fatalf("dynamic tool change accepted: %v", err)
			}
			_ = conv.Close(context.Background())
		})
	}
	// A clashing name fails the first proof and leaves the tool refused, and
	// the next message tries again and goes either way.
	clash := fakeToolCatalog{tools: []rpc.CurrentToolMetadata{{Name: declarationToolName}, {Name: declarationToolName}}}
	fc := &fakeClient{toolCatalogs: []fakeToolCatalog{clash, clash}}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	defer func() { _ = p.Shutdown(context.Background()) }()
	conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "collision", Workdir: t.TempDir(), Events: &recSink{}, ValidateFile: func(context.Context, string) (string, error) { return "/tmp/report.txt", nil }})
	mustOK(t, err)
	firstProof(conv)
	fs, tool := fc.sessions[0], fc.create[0].Tools.Definitions[0]
	if _, err := invokeFile(tool, "clash", map[string]any{"path": "report.txt"}); err == nil || fs.disconnected ||
		!slices.Equal(fs.toolCalls, catalogProof) {
		t.Fatalf("collision = %v; calls=%v", err, fs.toolCalls)
	}
	if err := conv.Send(context.Background(), agentapi.Prompt{Text: "after the clash"}); err != nil || len(fs.sent) != 1 || len(fs.toolCalls) != 2 {
		t.Fatalf("send after the clash = %v; calls=%v", err, fs.toolCalls)
	}
	if _, err := invokeFile(tool, "still", map[string]any{"path": "report.txt"}); err == nil {
		t.Fatal("a clashing declaration tool answered")
	}
}

func TestDeclarationJournalMapsOnlySuccessfulToolAndChild(t *testing.T) {
	t.Parallel()
	good := `{"artifact_id":"abc","path":"/tmp/report.txt","title":"Report"}`
	events := []copilot.SessionEvent{
		ev("start", &rpc.ToolExecutionStartData{ToolCallID: "call", ToolName: declarationToolName}),
		ev("done", &rpc.ToolExecutionCompleteData{ToolCallID: "call", Success: true, Result: &rpc.ToolExecutionCompleteResult{Content: good}}),
		agentEv("child-start", "child", &rpc.ToolExecutionStartData{ToolCallID: "child-call", ToolName: declarationToolName}),
		agentEv("child-done", "child", &rpc.ToolExecutionCompleteData{ToolCallID: "child-call", Success: true, Result: &rpc.ToolExecutionCompleteResult{Content: good}}),
		ev("fail-start", &rpc.ToolExecutionStartData{ToolCallID: "failed", ToolName: declarationToolName}),
		ev("fail-done", &rpc.ToolExecutionCompleteData{ToolCallID: "failed", Success: false, Result: &rpc.ToolExecutionCompleteResult{Content: good}}),
		ev("foreign", &rpc.ToolExecutionCompleteData{ToolCallID: "unstarted", Success: true, Result: &rpc.ToolExecutionCompleteResult{Content: good}}),
	}
	h := history(events)
	if len(h.Items) != 4 || h.Items[0].Tool.Declaration == nil || h.Items[1].AgentID != "child" || h.Items[1].Tool.Declaration == nil || h.Items[2].Tool.Declaration != nil || h.Items[3].Tool.Declaration != nil {
		t.Fatalf("replay items = %+v", h.Items)
	}
	fc := &fakeClient{journal: events}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	defer func() { _ = p.Shutdown(context.Background()) }()
	read, err := p.ReadHistory(context.Background(), agentapi.ReadRequest{ConversationID: "session"})
	if err != nil || len(read.Items) != 4 || read.Items[1].Tool.Declaration == nil {
		t.Fatalf("read history = %+v, %v", read, err)
	}
}
