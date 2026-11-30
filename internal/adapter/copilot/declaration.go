package copilot

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"path/filepath"
	"slices"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"
)

const (
	declarationToolName   = "uam_show_file"
	maxDeclarationPath    = 4096
	maxDeclarationTitle   = 128
	maxDeclarationType    = 32
	maxDeclarationJSON    = 32 << 10
	maxDeclarationCalls   = 256
	maxDeclarationSuccess = 128
	maxDeclarationCatalog = 256
)

type declarationInput struct {
	Path     string `json:"path" jsonschema:"Existing file to show to the owner; this does not open or grant access"`
	Title    string `json:"title,omitempty" jsonschema:"Optional display title"`
	TypeHint string `json:"type_hint,omitempty" jsonschema:"Optional display hint; does not control file handling"`
}

type declarationCall struct {
	args   string
	done   chan struct{}
	result copilot.ToolResult
	err    error
}

// toolGate is the SDK registration observation every uam tool of one session
// shares: their calls run only after catalog proved each of them is uam's
// own, only for that session, and only until the tool list changes or stop.
// After a change, reprove proves them again between turns. mu also guards
// the tools' own call state.
type toolGate struct {
	// proof is held while a proof runs, so a message waits for one in flight.
	proof      sync.Mutex
	mu         sync.Mutex
	stopCtx    context.Context
	stopCancel context.CancelFunc
	session    string
	ready      bool
	closed     bool

	permissionKinds map[string]string // verified MCP names; invalidated with ready
	// mainOnly names the host tools only the main agent may call, and
	// mainCalls maps the call IDs the preToolUse hook allowed the main agent
	// to make to their tool.
	mainOnly  map[string]bool
	mainCalls map[string]string
	// changes counts the tool list changes seen. A proof holds only if none
	// came while it ran. One seen before it started is part of what it
	// reads: the CLI lists the server's tools again when the server reports
	// the change, and ToolCatalog's InitializeAndValidate, even called as
	// the event arrives, waits for that listing (measured on CLI 1.0.93).
	changes uint64
	// rebuild builds the tool set again for a stale catalog; nil uses
	// rebuildTools. A conversation's also keeps its model (agent.go).
	rebuild func(context.Context) error
}

func newToolGate() *toolGate {
	ctx, cancel := context.WithCancel(context.Background())
	return &toolGate{stopCtx: ctx, stopCancel: cancel}
}

// declarationTool owns only bounded call idempotence; its gate owns the SDK
// registration observation. The journal holds successful display metadata
// for history.
type declarationTool struct {
	*toolGate
	validate  func(context.Context, string) (string, error)
	calls     map[string]*declarationCall
	successes int
}

func newDeclarationTool(validate func(context.Context, string) (string, error)) *declarationTool {
	if validate == nil {
		return nil
	}
	return &declarationTool{toolGate: newToolGate(), validate: validate, calls: make(map[string]*declarationCall)}
}

func declarationText(s string, limit int) bool {
	if len(s) > limit || !utf8.ValidString(s) {
		return false
	}
	return !containsControl(s)
}

func containsControl(s string) bool {
	for _, r := range s {
		if unicode.IsControl(r) {
			return true
		}
	}
	return false
}

func (d *declarationTool) tool() copilot.Tool {
	tool := copilot.DefineTool(declarationToolName,
		"Declare one existing file, then include its path as a Markdown link or inline code in your reply so the owner can open it. Returns metadata only; never reads file bytes or grants access.", d.declare)
	tool.SkipPermission, tool.Defer = true, copilot.ToolDeferNever
	tool.IsTerminal, tool.OverridesBuiltInTool = false, false
	tool.Parameters["additionalProperties"] = false
	properties := tool.Parameters["properties"].(map[string]any)
	for name, limit := range map[string]int{"path": maxDeclarationPath, "title": maxDeclarationTitle, "type_hint": maxDeclarationType} {
		properties[name].(map[string]any)["maxLength"] = limit
	}
	properties["path"].(map[string]any)["minLength"] = 1
	typed := tool.Handler
	tool.Handler = func(inv copilot.ToolInvocation) (copilot.ToolResult, error) {
		ctx := inv.TraceContext
		if ctx == nil {
			ctx = context.Background()
		}
		ctx, cancel := context.WithCancel(ctx)
		stop := context.AfterFunc(d.stopCtx, cancel)
		defer func() { stop(); cancel() }()
		inv.TraceContext = ctx
		args, ok := inv.Arguments.(map[string]any)
		if !ok || len(args) == 0 || len(args) > 3 {
			return copilot.ToolResult{}, errors.New("use path and optional title/type_hint strings")
		}
		for name, value := range args {
			limit := map[string]int{"path": maxDeclarationPath, "title": maxDeclarationTitle, "type_hint": maxDeclarationType}[name]
			s, isString := value.(string)
			if limit == 0 || !isString || !declarationText(s, limit) {
				return copilot.ToolResult{}, errors.New("declaration fields must be bounded plain strings")
			}
		}
		if path, ok := args["path"].(string); !ok || path == "" {
			return copilot.ToolResult{}, errors.New("path is required")
		}
		encoded, err := json.Marshal(args)
		if err != nil || len(encoded) > maxDeclarationJSON {
			return copilot.ToolResult{}, errors.New("declaration arguments are too large")
		}
		if inv.ToolCallID == "" || len(inv.ToolCallID) > 256 || inv.SessionID == "" {
			return copilot.ToolResult{}, errors.New("declaration call identity is unavailable")
		}
		key := inv.SessionID + "\x00" + inv.ToolCallID
		d.mu.Lock()
		if !d.ready || d.closed || inv.SessionID != d.session {
			d.mu.Unlock()
			return copilot.ToolResult{}, errors.New("file declaration is unavailable; continue without a declaration")
		}
		if previous := d.calls[key]; previous != nil {
			if previous.args != string(encoded) {
				d.mu.Unlock()
				return copilot.ToolResult{}, errors.New("the declaration call was repeated with different arguments")
			}
			d.mu.Unlock()
			select {
			case <-previous.done:
				return previous.result, previous.err
			case <-ctx.Done():
				return copilot.ToolResult{}, ctx.Err()
			}
		}
		if len(d.calls) >= maxDeclarationCalls || d.successes >= maxDeclarationSuccess {
			d.mu.Unlock()
			return copilot.ToolResult{}, errors.New("file declaration limit reached for this session")
		}
		call := &declarationCall{args: string(encoded), done: make(chan struct{})}
		d.calls[key] = call
		d.mu.Unlock()
		result, err := typed(inv)
		d.mu.Lock()
		if d.closed || !d.ready {
			result, err = copilot.ToolResult{}, errors.New("file declaration is unavailable; continue without a declaration")
		} else if err == nil {
			if d.successes >= maxDeclarationSuccess {
				result, err = copilot.ToolResult{}, errors.New("file declaration limit reached for this session")
			} else {
				d.successes++
			}
		}
		call.result, call.err = result, err
		close(call.done)
		d.mu.Unlock()
		return result, err
	}
	return tool
}

func (d *declarationTool) declare(in declarationInput, inv copilot.ToolInvocation) (copilot.ToolResult, error) {
	ctx := inv.TraceContext
	if ctx == nil {
		ctx = context.Background()
	}
	if err := ctx.Err(); err != nil {
		return copilot.ToolResult{}, err
	}
	path, err := d.validate(ctx, in.Path)
	if err != nil {
		return copilot.ToolResult{}, errors.New("file is unavailable or outside the allowed workdir and temporary-file scope; correct the path")
	}
	if !filepath.IsAbs(path) || !declarationText(path, maxDeclarationPath) {
		return copilot.ToolResult{}, errors.New("normalized file path is unavailable")
	}
	if err := ctx.Err(); err != nil {
		return copilot.ToolResult{}, err
	}
	metadata := agentapi.FileDeclaration{ArtifactID: rand.Text(), Path: path, Title: in.Title, TypeHint: in.TypeHint}
	data, err := json.Marshal(metadata)
	if err != nil || len(data) > maxDeclarationJSON {
		return copilot.ToolResult{}, errors.New("declaration metadata is too large")
	}
	result := string(data)
	return copilot.ToolResult{ResultType: "success", TextResultForLLM: result, SessionLog: result}, nil
}

// A completed result is still untrusted display metadata. The owning file
// route revalidates the object on every actual open.
func parseDeclarationResult(raw string) *agentapi.FileDeclaration {
	if raw == "" || len(raw) > maxDeclarationJSON {
		return nil
	}
	dec := json.NewDecoder(bytes.NewBufferString(raw))
	dec.DisallowUnknownFields()
	var value agentapi.FileDeclaration
	if dec.Decode(&value) != nil || dec.Decode(new(any)) != io.EOF {
		return nil
	}
	if !declarationText(value.ArtifactID, 64) || value.ArtifactID == "" ||
		!filepath.IsAbs(value.Path) || !declarationText(value.Path, maxDeclarationPath) ||
		!declarationText(value.Title, maxDeclarationTitle) || !declarationText(value.TypeHint, maxDeclarationType) {
		return nil
	}
	return &value
}

func declarationDefinition(tool copilot.Tool) rpc.ProtocolExternalToolDefinition {
	definition := rpc.ProtocolExternalToolDefinition{
		Name: tool.Name, Description: tool.Description, Parameters: tool.Parameters, Metadata: tool.Metadata,
		OverridesBuiltInTool: &tool.OverridesBuiltInTool, SkipPermission: &tool.SkipPermission, IsTerminal: &tool.IsTerminal,
	}
	if tool.Defer != "" {
		mode := rpc.ProtocolExternalToolDefer(tool.Defer)
		definition.Defer = &mode
	}
	return definition
}

type declarationCatalogName struct {
	name, server, tool, namespace    string
	serverSet, toolSet, namespaceSet bool
}

func declarationCatalogNames(tools []rpc.CurrentToolMetadata, excluding map[string]bool) map[declarationCatalogName]int {
	names := make(map[declarationCatalogName]int, len(tools))
	for _, tool := range tools {
		if excluding[tool.Name] {
			continue
		}
		name := declarationCatalogName{name: tool.Name}
		if tool.MCPServerName != nil {
			name.server, name.serverSet = *tool.MCPServerName, true
		}
		if tool.MCPToolName != nil {
			name.tool, name.toolSet = *tool.MCPToolName, true
		}
		if tool.NamespacedName != nil {
			name.namespace, name.namespaceSet = *tool.NamespacedName, true
		}
		names[name]++
	}
	return names
}

func (a sdkSessionAdapter) ToolCatalog(ctx context.Context) ([]rpc.CurrentToolMetadata, error) {
	if _, err := a.s.RPC.Tools.InitializeAndValidate(ctx); err != nil {
		return nil, err
	}
	metadata, err := a.s.RPC.Tools.GetCurrentMetadata(ctx)
	if err != nil || metadata == nil {
		return nil, err
	}
	return metadata.Tools, nil
}

func (a sdkSessionAdapter) SetTools(ctx context.Context, tools []rpc.ProtocolExternalToolDefinition) error {
	_, err := a.s.RPC.Tools.Set(ctx, &rpc.ToolsSetRequest{Tools: tools})
	return err
}

func (a sdkSessionAdapter) CurrentAgent(ctx context.Context) (*rpc.AgentInfo, error) {
	current, err := a.s.RPC.Agent.GetCurrent(ctx)
	if err != nil {
		return nil, err
	}
	if current == nil {
		return nil, errors.New("current agent is unknown")
	}
	return current.Agent, nil
}

func (a sdkSessionAdapter) SelectAgent(ctx context.Context, id string) (*rpc.AgentInfo, error) {
	res, err := a.s.RPC.Agent.Select(ctx, &rpc.AgentSelectRequest{Name: id})
	if err != nil {
		return nil, err
	}
	if res == nil {
		return nil, errors.New("agent selection returned no result")
	}
	return &res.Agent, nil
}

func (a sdkSessionAdapter) DeselectAgent(ctx context.Context) error {
	_, err := a.s.RPC.Agent.Deselect(ctx)
	return err
}

// rebuildTools has the CLI build the session's tool set again by changing
// to the agent it already uses. After the session's first turn, the catalog
// shows added tools at once but keeps removed ones until the tool set is
// built again: at a turn's start, an agent change or a model switch
// (measured on CLI 1.0.93). The default agent is deselected again; a
// selected custom agent is selected again, so it stays selected.
func rebuildTools(ctx context.Context, session sdkSession) error {
	current, err := session.CurrentAgent(ctx)
	if err != nil {
		return err
	}
	if current == nil {
		return session.DeselectAgent(ctx)
	}
	selected, err := session.SelectAgent(ctx, current.ID)
	if err != nil {
		return err
	}
	if selected == nil || selected.ID != current.ID {
		return errors.New("the custom agent changed while the tool set was built again")
	}
	return nil
}

// catalog proves originals are the session's uam tools: with the external
// tools cleared, no tool has one of their names; with them restored, each
// name is there exactly once, from no MCP server, and nothing else changed.
// A proof that fails restores the tools, refused until one passes, so the
// model's tool list stays as it was.
func (d *toolGate) catalog(ctx context.Context, session sdkSession, originals ...copilot.Tool) (err error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	d.mu.Lock()
	changes := d.changes
	d.mu.Unlock()
	own := make(map[string]bool, len(originals))
	definitions := make([]rpc.ProtocolExternalToolDefinition, 0, len(originals))
	for _, tool := range originals {
		own[tool.Name] = true
		definitions = append(definitions, declarationDefinition(tool))
	}
	restored := false
	defer func() {
		d.mu.Lock()
		closed := d.closed
		d.mu.Unlock()
		if err == nil || restored || closed {
			return
		}
		// The proof's own deadline may be what failed it.
		restoreCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if restoreErr := session.SetTools(restoreCtx, definitions); restoreErr != nil {
			err = errors.Join(err, fmt.Errorf("restore declaration tools: %w", restoreErr))
		}
	}()
	if err := session.SetTools(ctx, []rpc.ProtocolExternalToolDefinition{}); err != nil {
		return fmt.Errorf("clear declaration tools: %w", err)
	}
	before, err := session.ToolCatalog(ctx)
	// A catalog still listing a cleared tool may predate the clear; one built
	// again shows it. It only lists more than the session has, never less,
	// so a catalog without the names proves them unshadowed either way.
	if err == nil && slices.ContainsFunc(before, func(tool rpc.CurrentToolMetadata) bool { return own[tool.Name] }) {
		rebuild := func(ctx context.Context) error { return rebuildTools(ctx, session) }
		if d.rebuild != nil {
			rebuild = d.rebuild
		}
		if err := rebuild(ctx); err != nil {
			return fmt.Errorf("rebuild the tool catalog: %w", err)
		}
		before, err = session.ToolCatalog(ctx)
	}
	if err != nil || before == nil || len(before) > maxDeclarationCatalog {
		return errors.New("unshadowed declaration tool catalog is unavailable")
	}
	for _, tool := range before {
		if own[tool.Name] {
			return fmt.Errorf("%s already exists in the unshadowed tool catalog", tool.Name)
		}
	}
	d.mu.Lock()
	invalidated := d.closed || d.changes != changes
	d.mu.Unlock()
	if invalidated || ctx.Err() != nil {
		return errors.New("declaration catalog observation was invalidated")
	}
	if err := session.SetTools(ctx, definitions); err != nil {
		return fmt.Errorf("restore declaration tool: %w", err)
	}
	restored = true
	after, err := session.ToolCatalog(ctx)
	if err != nil || after == nil || len(after) > maxDeclarationCatalog {
		return errors.New("restored declaration tool catalog is unavailable")
	}
	matches := make(map[string]int, len(own))
	for _, tool := range after {
		if !own[tool.Name] {
			continue
		}
		matches[tool.Name]++
		if tool.MCPServerName != nil || tool.MCPToolName != nil || tool.NamespacedName != nil {
			return fmt.Errorf("%s has ambiguous tool origin", tool.Name)
		}
	}
	for name := range own {
		if matches[name] != 1 {
			return errors.New("restored declaration catalog changed or is ambiguous")
		}
	}
	if !maps.Equal(declarationCatalogNames(before, own), declarationCatalogNames(after, own)) {
		return errors.New("restored declaration catalog changed or is ambiguous")
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.closed || d.changes != changes || ctx.Err() != nil {
		return errors.New("declaration catalog observation was invalidated")
	}
	d.permissionKinds = make(map[string]string)
	for _, tool := range after {
		if tool.MCPServerName != nil && tool.MCPToolName != nil {
			d.permissionKinds[tool.Name] = "mcp"
		}
	}
	d.session, d.ready = session.ID(), true
	return nil
}

// proveFirst starts the session's first proof without waiting for it. It
// holds proof until the proof ends, so a message sent meanwhile waits for it
// and the tools are never cleared during a turn. After a failed proof the
// tools stay refused, and the next message tries again, as after a change.
func (d *toolGate) proveFirst(session sdkSession, originals []copilot.Tool) {
	d.proof.Lock()
	go func() {
		defer log.Recover("copilot tool catalog", &d.mu)
		defer d.proof.Unlock()
		err := d.catalog(d.stopCtx, session, originals...)
		d.mu.Lock()
		closed := d.closed
		d.mu.Unlock()
		if err != nil && !closed {
			log.Warn("copilot uam tools stay refused until the next message", "conversation", session.ID(), "error", err)
		}
	}()
}

// reprove proves originals again after a tool list change refused them.
// Call it only between turns, before uam sends the next message: catalog
// clears the session's tools for a moment. After a failed proof they stay
// refused, and the next message tries again.
func (d *toolGate) reprove(ctx context.Context, session sdkSession, originals ...copilot.Tool) error {
	d.proof.Lock()
	defer d.proof.Unlock()
	d.mu.Lock()
	current := d.ready || d.closed
	d.mu.Unlock()
	if current {
		return nil
	}
	return d.catalog(ctx, session, originals...)
}

func (d *toolGate) observe(ev copilot.SessionEvent) {
	if _, changed := ev.Data.(*rpc.MCPToolsListChangedData); !changed {
		return
	}
	d.invalidate()
}

func (d *toolGate) invalidate() {
	d.mu.Lock()
	d.ready = false
	d.changes++
	d.mu.Unlock()
}

func (d *toolGate) stop() {
	d.mu.Lock()
	d.closed, d.ready = true, false
	d.mu.Unlock()
	d.stopCancel()
}

// permissionKind uses only the catalog already proved for this session.
func (d *toolGate) permissionKind(name string) string {
	if d == nil {
		return ""
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if !d.ready || d.closed {
		return ""
	}
	return d.permissionKinds[name]
}
