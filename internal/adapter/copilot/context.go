package copilot

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"
)

const (
	maxContextSources = 200
	maxContextLabel   = 512
	maxContextID      = 1024
	maxContextHeavy   = 5
)

type contextSession interface {
	ContextInfo(context.Context, *rpc.MetadataContextInfoRequest) (*rpc.MetadataContextInfoResult, error)
	ContextAttribution(context.Context) (*rpc.MetadataContextAttributionResult, error)
}

func (a sdkSessionAdapter) ContextInfo(ctx context.Context, req *rpc.MetadataContextInfoRequest) (*rpc.MetadataContextInfoResult, error) {
	return a.s.RPC.Metadata.ContextInfo(ctx, req)
}

func (a sdkSessionAdapter) ContextAttribution(ctx context.Context) (*rpc.MetadataContextAttributionResult, error) {
	return a.s.RPC.Metadata.GetContextAttribution(ctx)
}

// heaviestSession isolates the experimental heaviest-messages RPC.
type heaviestSession interface {
	ContextHeaviestMessages(context.Context, *rpc.MetadataContextHeaviestMessagesRequest) (*rpc.MetadataContextHeaviestMessagesResult, error)
}

func (a sdkSessionAdapter) ContextHeaviestMessages(ctx context.Context, req *rpc.MetadataContextHeaviestMessagesRequest) (*rpc.MetadataContextHeaviestMessagesResult, error) {
	return a.s.RPC.Metadata.GetContextHeaviestMessages(ctx, req)
}

func (c *conversation) contextReader() (contextSession, error) {
	if c.isClosed() {
		return nil, agentapi.ErrClosed
	}
	reader, ok := c.sess.(contextSession)
	if !ok {
		return nil, agentapi.ErrUnsupported
	}
	return reader, nil
}

func contextReadError(err error) error {
	var rpcErr *copilot.RPCError
	if errors.As(err, &rpcErr) && rpcErr.Code == -32601 {
		return agentapi.ErrUnsupported
	}
	return err
}

func (c *conversation) ContextInfo(ctx context.Context) (*agentapi.ContextInfo, error) {
	reader, err := c.contextReader()
	if err != nil {
		return nil, err
	}
	// Zero limits and no model override resolve the actual session selection,
	// context tier and requested output allowance, including Auto's resolution.
	res, err := reader.ContextInfo(ctx, &rpc.MetadataContextInfoRequest{})
	if err != nil {
		return nil, contextReadError(err)
	}
	if res == nil {
		return nil, errors.New("copilot returned no context result")
	}
	if res.ContextInfo == nil {
		return nil, nil
	}
	i := res.ContextInfo
	if negativeContext(i.TotalTokens, i.Limit, i.PromptTokenLimit, i.CompactionThreshold, i.BufferTokens, i.SystemTokens, i.ConversationTokens, i.ToolDefinitionsTokens, i.MCPToolsTokens) {
		return nil, errors.New("copilot returned invalid context counts")
	}
	return &agentapi.ContextInfo{Model: contextLabel(i.ModelName), TotalTokens: i.TotalTokens, Limit: i.Limit, PromptTokenLimit: i.PromptTokenLimit, CompactionThreshold: i.CompactionThreshold, BufferTokens: i.BufferTokens, SystemTokens: i.SystemTokens, ConversationTokens: i.ConversationTokens, ToolDefinitionTokens: i.ToolDefinitionsTokens, MCPToolsTokens: i.MCPToolsTokens}, nil
}

func (c *conversation) ContextAttribution(ctx context.Context) (*agentapi.ContextAttribution, error) {
	reader, err := c.contextReader()
	if err != nil {
		return nil, err
	}
	res, err := reader.ContextAttribution(ctx)
	if err != nil {
		return nil, contextReadError(err)
	}
	if res == nil {
		return nil, errors.New("copilot returned no context attribution result")
	}
	if res.ContextAttribution == nil {
		return nil, nil
	}
	i, b := res.ContextAttribution, res.ContextAttribution.Categories
	if negativeContext(i.TotalTokens, i.Limit, i.PromptTokenLimit, i.CompactionThreshold, i.BufferTokens, i.Compactions.Count, b.SystemPrompt, b.CustomInstructions, b.SystemTools, b.MCPTools, b.Messages, b.FreeSpace, b.Buffer) {
		return nil, errors.New("copilot returned invalid context attribution counts")
	}
	out := &agentapi.ContextAttribution{Model: contextLabel(i.ModelID), ModelSource: contextLabel(i.ModelSource), TotalTokens: i.TotalTokens, Limit: i.Limit, PromptTokenLimit: i.PromptTokenLimit, CompactionThreshold: i.CompactionThreshold, BufferTokens: i.BufferTokens, Compactions: i.Compactions.Count, Categories: agentapi.ContextCategories{SystemPrompt: b.SystemPrompt, CustomInstructions: b.CustomInstructions, SystemTools: b.SystemTools, MCPTools: b.MCPTools, Messages: b.Messages, FreeSpace: b.FreeSpace, Buffer: b.Buffer}, Entries: []agentapi.ContextSource{}}
	seen := map[string]bool{}
	for _, entry := range i.Entries {
		if len(out.Entries) == maxContextSources {
			out.Truncated = true
			break
		}
		parent := deref(entry.ParentID)
		if !contextIdentity(entry.ID) || parent != "" && !contextIdentity(parent) || entry.Tokens < 0 || seen[entry.ID] {
			out.Truncated = true
			continue
		}
		seen[entry.ID] = true
		out.Entries = append(out.Entries, agentapi.ContextSource{ID: strings.Clone(entry.ID), Kind: contextLabel(entry.Kind), Label: contextLabel(entry.Label), ParentID: strings.Clone(parent), Tokens: entry.Tokens})
	}
	return out, nil
}

func (c *conversation) ContextHeaviestMessages(ctx context.Context) (*agentapi.ContextHeaviest, error) {
	if c.isClosed() {
		return nil, agentapi.ErrClosed
	}
	reader, ok := c.sess.(heaviestSession)
	if !ok {
		return nil, agentapi.ErrUnsupported
	}
	limit := int64(maxContextHeavy)
	res, err := reader.ContextHeaviestMessages(ctx, &rpc.MetadataContextHeaviestMessagesRequest{Limit: &limit})
	if err != nil {
		return nil, contextReadError(err)
	}
	if res == nil {
		return nil, errors.New("copilot returned no heaviest messages result")
	}
	if res.TotalTokens < 0 {
		return nil, errors.New("copilot returned invalid context counts")
	}
	out := &agentapi.ContextHeaviest{TotalTokens: res.TotalTokens, Messages: []agentapi.ContextMessage{}}
	for _, m := range res.Messages {
		if len(out.Messages) == maxContextHeavy {
			break
		}
		if !contextIdentity(m.ID) || m.Tokens < 0 {
			continue
		}
		out.Messages = append(out.Messages, agentapi.ContextMessage{ID: strings.Clone(m.ID), Role: contextLabel(m.Role), Label: contextLabel(m.Label), Tokens: m.Tokens})
	}
	return out, nil
}

// prefixSession isolates the experimental prompt-prefix RPCs.
type prefixSession interface {
	MCPToolTokenBreakdown(context.Context) (*rpc.MCPToolTokenBreakdownResult, error)
	InstructionSources(context.Context) (*rpc.InstructionsGetSourcesResult, error)
}

func (a sdkSessionAdapter) MCPToolTokenBreakdown(ctx context.Context) (*rpc.MCPToolTokenBreakdownResult, error) {
	return a.s.RPC.MCP.GetToolTokenBreakdown(ctx)
}

func (a sdkSessionAdapter) InstructionSources(ctx context.Context) (*rpc.InstructionsGetSourcesResult, error) {
	return a.s.RPC.Instructions.GetSources(ctx)
}

// ContextPrefix reads both halves independently: a CLI that lacks one method
// still reports the other, and one that lacks both is unsupported.
func (c *conversation) ContextPrefix(ctx context.Context) (*agentapi.ContextPrefix, error) {
	if c.isClosed() {
		return nil, agentapi.ErrClosed
	}
	reader, ok := c.sess.(prefixSession)
	if !ok {
		return nil, agentapi.ErrUnsupported
	}
	out := &agentapi.ContextPrefix{}
	tools, err := reader.MCPToolTokenBreakdown(ctx)
	if err = contextReadError(err); err != nil && !errors.Is(err, agentapi.ErrUnsupported) {
		return nil, err
	}
	if err == nil {
		if tools == nil {
			return nil, errors.New("copilot returned no MCP tool token result")
		}
		out.MCPServers = []agentapi.ContextMCPServer{}
		for _, server := range tools.Servers {
			if server.TotalTokens < 0 {
				out.Truncated = true
				continue
			}
			row := agentapi.ContextMCPServer{Name: contextLabel(server.ServerName), Tokens: server.TotalTokens, Tools: []agentapi.ContextMCPTool{}}
			for _, tool := range server.Tools {
				if tool.Tokens < 0 {
					out.Truncated = true
					continue
				}
				row.Tools = append(row.Tools, agentapi.ContextMCPTool{Name: contextLabel(cmp.Or(tool.MCPToolName, tool.Name)), Tokens: tool.Tokens, Deferred: tool.Deferred})
			}
			slices.SortStableFunc(row.Tools, func(a, b agentapi.ContextMCPTool) int { return cmp.Compare(b.Tokens, a.Tokens) })
			if len(row.Tools) > maxContextSources {
				row.Tools, out.Truncated = row.Tools[:maxContextSources], true
			}
			out.MCPServers = append(out.MCPServers, row)
		}
		slices.SortStableFunc(out.MCPServers, func(a, b agentapi.ContextMCPServer) int { return cmp.Compare(b.Tokens, a.Tokens) })
		if len(out.MCPServers) > maxContextSources {
			out.MCPServers, out.Truncated = out.MCPServers[:maxContextSources], true
		}
	}
	sources, err := reader.InstructionSources(ctx)
	if err = contextReadError(err); err != nil && !errors.Is(err, agentapi.ErrUnsupported) {
		return nil, err
	}
	if err == nil {
		if sources == nil {
			return nil, errors.New("copilot returned no instruction sources result")
		}
		out.Instructions = []agentapi.ContextInstruction{}
		for _, source := range sources.Sources {
			if len(out.Instructions) == maxContextSources {
				out.Truncated = true
				break
			}
			// The file's content stays in the adapter; only its size leaves.
			out.Instructions = append(out.Instructions, agentapi.ContextInstruction{Label: contextLabel(source.Label), Path: contextLabel(source.SourcePath), Location: contextLabel(string(source.Location)), Chars: int64(utf8.RuneCountInString(source.Content)), Conditional: len(source.ApplyTo) > 0})
		}
	}
	if out.MCPServers == nil && out.Instructions == nil {
		return nil, agentapi.ErrUnsupported
	}
	return out, nil
}

func contextLabel(s string) string {
	return strings.Clone(clip(strings.TrimSpace(displaytext.Sanitize(s)), maxContextLabel))
}

func contextIdentity(s string) bool {
	return s != "" && len(s) <= maxContextID && utf8.ValidString(s) && !strings.ContainsFunc(s, unicode.IsControl)
}

func negativeContext(values ...int64) bool {
	for _, value := range values {
		if value < 0 {
			return true
		}
	}
	return false
}
