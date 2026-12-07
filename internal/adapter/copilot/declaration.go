package copilot

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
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
	maxDeclarationSuccess = 128
)

type declarationInput struct {
	Path     string `json:"path" jsonschema:"Existing file to show to the owner; this does not open or grant access"`
	Title    string `json:"title,omitempty" jsonschema:"Optional display title"`
	TypeHint string `json:"type_hint,omitempty" jsonschema:"Optional display hint; does not control file handling"`
}

// toolGate is the SDK registration observation every uam tool of one session
// shares: their calls run only after catalog found each of them is uam's
// own, only for that session, and only until the tool list changes or stop.
// After a change, reprove checks them again between turns. mu also guards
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
	// calls is every uam tool's call idempotence for the session.
	calls toolCalls
	// rebuild is unused since the proof stopped clearing tools; open.go
	// still sets it. Remove both with the integration.
	rebuild func(context.Context) error
}

// maxToolCalls bounds the calls a session remembers for idempotence; the
// oldest finished one makes room for a new one.
const maxToolCalls = 256

type idemCall struct {
	name, args string
	done       chan struct{}
	result     copilot.ToolResult
	err        error
}

// toolCalls maps (session, call ID) to a call, so a repeated call gets the
// first one's result instead of running again. The gate's mu guards it.
type toolCalls struct {
	byKey map[string]*idemCall
	order []string // keys, oldest first
}

// wait returns the outcome of call, made earlier under the same key, for a
// repeat of it with name and args.
func (call *idemCall) wait(ctx context.Context, name, args string) (copilot.ToolResult, error) {
	if call.name != name || call.args != args {
		return copilot.ToolResult{}, fmt.Errorf("the %s call was repeated with different arguments", name)
	}
	select {
	case <-call.done:
		return call.result, call.err
	case <-ctx.Done():
		return copilot.ToolResult{}, ctx.Err()
	}
}

// add registers a new call under key, forgetting the oldest finished one
// when full; nil means every remembered call is still running.
func (c *toolCalls) add(key, name, args string) *idemCall {
	if len(c.order) >= maxToolCalls {
		i := slices.IndexFunc(c.order, func(k string) bool {
			select {
			case <-c.byKey[k].done:
				return true
			default:
				return false
			}
		})
		if i < 0 {
			return nil
		}
		delete(c.byKey, c.order[i])
		c.order = slices.Delete(c.order, i, i+1)
	}
	if c.byKey == nil {
		c.byKey = map[string]*idemCall{}
	}
	call := &idemCall{name: name, args: args, done: make(chan struct{})}
	c.byKey[key] = call
	c.order = append(c.order, key)
	return call
}

// finish records a call's outcome; the caller holds the gate's mu.
func (call *idemCall) finish(result copilot.ToolResult, err error) {
	call.result, call.err = result, err
	close(call.done)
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
	successes int
}

func newDeclarationTool(validate func(context.Context, string) (string, error)) *declarationTool {
	if validate == nil {
		return nil
	}
	return &declarationTool{toolGate: newToolGate(), validate: validate}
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
		if previous := d.calls.byKey[key]; previous != nil {
			d.mu.Unlock()
			return previous.wait(ctx, declarationToolName, string(encoded))
		}
		if d.successes >= maxDeclarationSuccess {
			d.mu.Unlock()
			return copilot.ToolResult{}, errors.New("file declaration limit reached for this session")
		}
		call := d.calls.add(key, declarationToolName, string(encoded))
		if call == nil {
			d.mu.Unlock()
			return copilot.ToolResult{}, errors.New("too many uam tool calls are running; retry the declaration later")
		}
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
		call.finish(result, err)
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

// catalog reads the session's tool catalog without changing it: each of
// originals must be listed exactly once and from no MCP server, so no MCP
// tool shadows it. The MCP tools it lists are kept for permission
// classification.
func (d *toolGate) catalog(ctx context.Context, session sdkSession, originals ...copilot.Tool) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	d.mu.Lock()
	changes := d.changes
	d.mu.Unlock()
	tools, err := session.ToolCatalog(ctx)
	if err != nil || tools == nil {
		return errors.New("uam tool catalog is unavailable")
	}
	matches := make(map[string]int, len(originals))
	for _, tool := range originals {
		matches[tool.Name] = 0
	}
	kinds := make(map[string]string)
	for _, tool := range tools {
		if tool.MCPServerName != nil && tool.MCPToolName != nil {
			kinds[tool.Name] = "mcp"
		}
		if _, own := matches[tool.Name]; !own {
			continue
		}
		matches[tool.Name]++
		if tool.MCPServerName != nil || tool.MCPToolName != nil || tool.NamespacedName != nil {
			return fmt.Errorf("%s has ambiguous tool origin", tool.Name)
		}
	}
	for name, n := range matches {
		if n != 1 {
			return fmt.Errorf("%s is missing or ambiguous in the tool catalog", name)
		}
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.closed || d.changes != changes || ctx.Err() != nil {
		return errors.New("uam tool catalog observation was invalidated")
	}
	d.permissionKinds = kinds
	d.session, d.ready = session.ID(), true
	return nil
}

// proveFirst starts the session's first proof without waiting for it. It
// holds proof until the proof ends, so a message sent meanwhile waits for
// it. After a failed proof the tools stay refused, and the next message
// tries again, as after a change.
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

// reprove proves originals again after a tool list change refused them,
// between turns, before uam sends the next message. After a failed proof
// they stay refused, and the next message tries again.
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
