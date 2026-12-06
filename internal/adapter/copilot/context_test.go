package copilot

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"
)

type fakeContextSession struct {
	*fakeSession
	info                        *rpc.MetadataContextInfoResult
	attribution                 *rpc.MetadataContextAttributionResult
	err                         error
	infoCalls, attributionCalls int
	request                     *rpc.MetadataContextInfoRequest
	heaviest                    *rpc.MetadataContextHeaviestMessagesResult
	heaviestRequest             *rpc.MetadataContextHeaviestMessagesRequest
}

func (f *fakeContextSession) ContextHeaviestMessages(_ context.Context, request *rpc.MetadataContextHeaviestMessagesRequest) (*rpc.MetadataContextHeaviestMessagesResult, error) {
	f.heaviestRequest = request
	return f.heaviest, f.err
}

func (f *fakeContextSession) ContextInfo(_ context.Context, request *rpc.MetadataContextInfoRequest) (*rpc.MetadataContextInfoResult, error) {
	f.infoCalls++
	f.request = request
	return f.info, f.err
}

func (f *fakeContextSession) ContextAttribution(context.Context) (*rpc.MetadataContextAttributionResult, error) {
	f.attributionCalls++
	return f.attribution, f.err
}

func TestContextReaderPreservesNativeCountsAndSessionSelection(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	reader := &fakeContextSession{fakeSession: h.fs, info: &rpc.MetadataContextInfoResult{ContextInfo: &rpc.SessionContextInfo{
		ModelName: "resolved-model", TotalTokens: 170, Limit: 2000, PromptTokenLimit: 1600, CompactionThreshold: 1280, BufferTokens: 400,
		SystemTokens: 20, ConversationTokens: 100, ToolDefinitionsTokens: 50, MCPToolsTokens: 30,
	}}}
	c := h.conv.(*conversation)
	c.sess = reader
	if !h.p.Capabilities().ContextBreakdown {
		t.Fatal("native context capability missing")
	}
	got, err := c.ContextInfo(context.Background())
	if err != nil || got == nil || got.TotalTokens != 170 || got.Limit != 2000 || got.PromptTokenLimit != 1600 || got.BufferTokens != 400 || got.MCPToolsTokens != 30 || got.Model != "resolved-model" {
		t.Fatalf("context = %+v, %v", got, err)
	}
	if reader.request.SelectedModel != nil || reader.request.PromptTokenLimit != 0 || reader.request.OutputTokenLimit != 0 {
		t.Fatalf("overrode live/Auto selection: %+v", reader.request)
	}
	if len(h.fs.sent) != 0 || len(h.fc.resume) != 0 || len(h.sink.all()) != 0 {
		t.Fatal("metadata read ran a turn, resumed or emitted transcript data")
	}
	reader.info.ContextInfo.SystemTokens = -1
	if _, err := c.ContextInfo(context.Background()); err == nil {
		t.Fatal("negative native counts became a valid snapshot")
	}
}

func TestContextAttributionBoundsMetadataAndKeepsOverlappingIdentity(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	parent := "plugin:tools"
	attr := &rpc.SessionContextAttribution{ModelID: "resolved-model", ModelSource: "autoResolved", TotalTokens: 75, Limit: 200, PromptTokenLimit: 160, BufferTokens: 40,
		Categories: rpc.SessionContextAttributionCategories{SystemPrompt: 5, CustomInstructions: 5, SystemTools: 10, MCPTools: 5, Messages: 50, FreeSpace: 85, Buffer: 40},
		Entries: []rpc.SessionContextAttributionEntriesItem{
			{ID: parent, Kind: "plugin", Label: "Tools", Tokens: 30, Attributes: map[string]string{"content": "body must not leave SDK"}},
			{ID: "future:child", Kind: "future-kind", Label: "\x1b[31m" + strings.Repeat("x", 600), Tokens: 20, ParentID: &parent},
			{ID: parent, Kind: "duplicate", Tokens: 90},
			{ID: "bad\nidentity", Tokens: 1},
		}}
	for i := range maxContextSources {
		attr.Entries = append(attr.Entries, rpc.SessionContextAttributionEntriesItem{ID: fmt.Sprintf("source:%d", i), Kind: "skill", Label: "row", Tokens: 1})
	}
	reader := &fakeContextSession{fakeSession: h.fs, attribution: &rpc.MetadataContextAttributionResult{ContextAttribution: attr}}
	c := h.conv.(*conversation)
	c.sess = reader
	got, err := c.ContextAttribution(context.Background())
	if err != nil || got == nil || got.TotalTokens != 75 || got.Categories.FreeSpace != 85 || got.Categories.Buffer != 40 || !got.Truncated || len(got.Entries) != maxContextSources {
		t.Fatalf("attribution = %+v, %v", got, err)
	}
	child := got.Entries[1]
	if child.ID != "future:child" || child.ParentID != parent || child.Kind != "future-kind" || child.Tokens != 20 || len(child.Label) > maxContextLabel || strings.Contains(child.Label, "\x1b") {
		t.Fatalf("source identity/presentation = %+v", child)
	}
	wire, _ := json.Marshal(got)
	if strings.Contains(string(wire), "attributes") || strings.Contains(string(wire), "body must not leave SDK") {
		t.Fatal("source body/arbitrary attributes leaked")
	}
	attr.TotalTokens = -1
	if _, err := c.ContextAttribution(context.Background()); err == nil {
		t.Fatal("negative attribution total accepted")
	}
}

func TestContextReaderUninitializedUnsupportedAndClosedAreDistinct(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	c := h.conv.(*conversation)
	if _, err := c.ContextInfo(context.Background()); !errors.Is(err, agentapi.ErrUnsupported) {
		t.Fatalf("absent optional capability = %v", err)
	}
	reader := &fakeContextSession{fakeSession: h.fs, info: &rpc.MetadataContextInfoResult{}, attribution: &rpc.MetadataContextAttributionResult{}}
	c.sess = reader
	if info, err := c.ContextInfo(context.Background()); info != nil || err != nil {
		t.Fatalf("uninitialized info = %+v, %v", info, err)
	}
	if attr, err := c.ContextAttribution(context.Background()); attr != nil || err != nil {
		t.Fatalf("uninitialized attribution = %+v, %v", attr, err)
	}
	reader.err = &copilot.RPCError{Code: -32601, Message: "method missing"}
	if _, err := c.ContextInfo(context.Background()); !errors.Is(err, agentapi.ErrUnsupported) {
		t.Fatalf("typed unsupported = %v", err)
	}
	reader.err = errors.New("method not found while loading one source")
	if _, err := c.ContextAttribution(context.Background()); errors.Is(err, agentapi.ErrUnsupported) || err == nil {
		t.Fatalf("partial failure disguised as unsupported: %v", err)
	}
	reader.err = nil
	reader.info = nil
	if _, err := c.ContextInfo(context.Background()); err == nil {
		t.Fatal("missing entire RPC result disguised as uninitialized")
	}
	if err := c.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	before := reader.infoCalls + reader.attributionCalls
	if _, err := c.ContextInfo(context.Background()); !errors.Is(err, agentapi.ErrClosed) {
		t.Fatalf("closed info = %v", err)
	}
	if _, err := c.ContextAttribution(context.Background()); !errors.Is(err, agentapi.ErrClosed) {
		t.Fatalf("closed attribution = %v", err)
	}
	if before != reader.infoCalls+reader.attributionCalls {
		t.Fatal("closed reader reached native SDK")
	}
}

func TestContextHeaviestMessagesBoundsRowsAndLabels(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	res := &rpc.MetadataContextHeaviestMessagesResult{TotalTokens: 900, Messages: []rpc.ContextHeaviestMessage{
		{ID: "a", Role: "tool", Label: "tool: bash\x1b[31m", Tokens: 400},
		{ID: "bad\nid", Role: "user", Label: "dropped", Tokens: 300},
		{ID: "neg", Role: "user", Label: "dropped", Tokens: -1},
	}}
	for i := range 10 {
		res.Messages = append(res.Messages, rpc.ContextHeaviestMessage{ID: fmt.Sprintf("m%d", i), Role: "assistant", Label: "reply", Tokens: 10})
	}
	reader := &fakeContextSession{fakeSession: h.fs, heaviest: res}
	c := h.conv.(*conversation)
	c.sess = reader
	got, err := c.ContextHeaviestMessages(context.Background())
	if err != nil || got.TotalTokens != 900 || len(got.Messages) != maxContextHeavy || got.Messages[0].Label != "tool: bash" || got.Messages[1].ID != "m0" {
		t.Fatalf("heaviest = %+v, %v", got, err)
	}
	if reader.heaviestRequest == nil || reader.heaviestRequest.Limit == nil || *reader.heaviestRequest.Limit != maxContextHeavy {
		t.Fatalf("request = %+v", reader.heaviestRequest)
	}
	if len(h.fs.sent) != 0 || len(h.sink.all()) != 0 {
		t.Fatal("metadata read ran a turn or emitted transcript data")
	}
	reader.err = &copilot.RPCError{Code: -32601}
	if _, err := c.ContextHeaviestMessages(context.Background()); !errors.Is(err, agentapi.ErrUnsupported) {
		t.Fatalf("missing method = %v", err)
	}
	c.sess = h.fs
	if _, err := c.ContextHeaviestMessages(context.Background()); !errors.Is(err, agentapi.ErrUnsupported) {
		t.Fatalf("unsupported session = %v", err)
	}
}

type fakePrefixSession struct {
	*fakeSession
	tools                *rpc.MCPToolTokenBreakdownResult
	sources              *rpc.InstructionsGetSourcesResult
	toolsErr, sourcesErr error
}

func (f *fakePrefixSession) MCPToolTokenBreakdown(context.Context) (*rpc.MCPToolTokenBreakdownResult, error) {
	return f.tools, f.toolsErr
}

func (f *fakePrefixSession) InstructionSources(context.Context) (*rpc.InstructionsGetSourcesResult, error) {
	return f.sources, f.sourcesErr
}

func TestContextPrefixOrdersToolCostsAndKeepsInstructionContentOut(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	reader := &fakePrefixSession{fakeSession: h.fs,
		tools: &rpc.MCPToolTokenBreakdownResult{Servers: []rpc.MCPServerToolTokenBreakdown{
			{ServerName: "small", TotalTokens: 40, Tools: []rpc.MCPToolTokenCount{{MCPToolName: "only", Name: "small-only", Tokens: 40}}},
			{ServerName: "big\x1b[31m", TotalTokens: 900, Tools: []rpc.MCPToolTokenCount{
				{MCPToolName: "later", Name: "big-later", Deferred: true},
				{MCPToolName: "light", Name: "big-light", Tokens: 100},
				{Name: "big-heavy", Tokens: 800},
				{MCPToolName: "bad", Tokens: -1},
			}},
			{ServerName: "negative", TotalTokens: -1},
		}},
		sources: &rpc.InstructionsGetSourcesResult{Sources: []rpc.InstructionSource{
			{ID: "a", Label: "AGENTS.md", SourcePath: "AGENTS.md", Location: rpc.InstructionSourceLocationRepository, Content: "héllo secret body"},
			{ID: "b", Label: "go rules", SourcePath: ".github/instructions/go.instructions.md", Location: rpc.InstructionSourceLocationRepository, Content: "x", ApplyTo: []string{"**/*.go"}},
		}},
	}
	c := h.conv.(*conversation)
	c.sess = reader
	got, err := c.ContextPrefix(context.Background())
	if err != nil || len(got.MCPServers) != 2 || !got.Truncated {
		t.Fatalf("prefix = %+v, %v", got, err)
	}
	big := got.MCPServers[0]
	if big.Name != "big" || big.Tokens != 900 || got.MCPServers[1].Name != "small" || len(big.Tools) != 3 ||
		big.Tools[0] != (agentapi.ContextMCPTool{Name: "big-heavy", Tokens: 800}) || big.Tools[1].Name != "light" || big.Tools[2] != (agentapi.ContextMCPTool{Name: "later", Deferred: true}) {
		t.Fatalf("servers = %+v", got.MCPServers)
	}
	if len(got.Instructions) != 2 || got.Instructions[0] != (agentapi.ContextInstruction{Label: "AGENTS.md", Path: "AGENTS.md", Location: "repository", Chars: 17}) || !got.Instructions[1].Conditional {
		t.Fatalf("instructions = %+v", got.Instructions)
	}
	if wire, _ := json.Marshal(got); strings.Contains(string(wire), "secret body") {
		t.Fatalf("instruction content left the adapter: %s", wire)
	}
	if len(h.fs.sent) != 0 || len(h.sink.all()) != 0 {
		t.Fatal("metadata read ran a turn or emitted transcript data")
	}

	// An older CLI lacks a method: that half is nil, and with neither the read is unsupported.
	missing := &copilot.RPCError{Code: -32601}
	reader.toolsErr = missing
	if got, err = c.ContextPrefix(context.Background()); err != nil || got.MCPServers != nil || len(got.Instructions) != 2 {
		t.Fatalf("without tool breakdown = %+v, %v", got, err)
	}
	reader.toolsErr, reader.sourcesErr = nil, missing
	if got, err = c.ContextPrefix(context.Background()); err != nil || len(got.MCPServers) != 2 || got.Instructions != nil {
		t.Fatalf("without sources = %+v, %v", got, err)
	}
	reader.toolsErr = missing
	if _, err = c.ContextPrefix(context.Background()); !errors.Is(err, agentapi.ErrUnsupported) {
		t.Fatalf("missing methods = %v", err)
	}
	reader.sourcesErr = errors.New("boom")
	if _, err = c.ContextPrefix(context.Background()); err == nil || errors.Is(err, agentapi.ErrUnsupported) {
		t.Fatalf("provider failure = %v", err)
	}
	c.sess = h.fs
	if _, err = c.ContextPrefix(context.Background()); !errors.Is(err, agentapi.ErrUnsupported) {
		t.Fatalf("unsupported session = %v", err)
	}
	// Neither computed nor configured: empty lists, not unsupported.
	c.sess = &fakePrefixSession{fakeSession: h.fs, tools: &rpc.MCPToolTokenBreakdownResult{}, sources: &rpc.InstructionsGetSourcesResult{}}
	if got, err = c.ContextPrefix(context.Background()); err != nil || got.MCPServers == nil || got.Instructions == nil || len(got.MCPServers)+len(got.Instructions) != 0 {
		t.Fatalf("empty prefix = %+v, %v", got, err)
	}
}
