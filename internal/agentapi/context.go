package agentapi

import "context"

// ContextReader reads the current window of an already-open conversation.
// Nil means the runtime has not initialized that snapshot. These reads do not
// run a model, change the window, or resume a closed conversation.
type ContextReader interface {
	ContextInfo(context.Context) (*ContextInfo, error)
	ContextAttribution(context.Context) (*ContextAttribution, error)
}

// ContextInfo separates occupied tokens from the advertised prompt allowance
// and the effective input budget after the runtime's output reservation.
type ContextInfo struct {
	Model                string `json:"model"`
	TotalTokens          int64  `json:"total_tokens"`
	Limit                int64  `json:"limit"`
	PromptTokenLimit     int64  `json:"prompt_token_limit"`
	CompactionThreshold  int64  `json:"compaction_threshold"`
	BufferTokens         int64  `json:"buffer_tokens"`
	SystemTokens         int64  `json:"system_tokens"`
	ConversationTokens   int64  `json:"conversation_tokens"`
	ToolDefinitionTokens int64  `json:"tool_definition_tokens"`
	MCPToolsTokens       int64  `json:"mcp_tools_tokens"`
}

// ContextAttribution uses the runtime's native total. Capacity categories and
// parent/child source records overlap; neither is an additive occupied total.
type ContextAttribution struct {
	Model               string            `json:"model"`
	ModelSource         string            `json:"model_source"`
	TotalTokens         int64             `json:"total_tokens"`
	Limit               int64             `json:"limit"`
	PromptTokenLimit    int64             `json:"prompt_token_limit"`
	CompactionThreshold int64             `json:"compaction_threshold"`
	BufferTokens        int64             `json:"buffer_tokens"`
	Compactions         int64             `json:"compactions"`
	Categories          ContextCategories `json:"categories"`
	Entries             []ContextSource   `json:"entries"`
	Truncated           bool              `json:"truncated,omitempty"`
}

type ContextCategories struct {
	SystemPrompt       int64 `json:"system_prompt"`
	CustomInstructions int64 `json:"custom_instructions"`
	SystemTools        int64 `json:"system_tools"`
	MCPTools           int64 `json:"mcp_tools"`
	Messages           int64 `json:"messages"`
	FreeSpace          int64 `json:"free_space"`
	Buffer             int64 `json:"buffer"`
}

// ContextSource contains bounded display metadata, never source content or
// arbitrary provider attributes. ID and ParentID retain their exact identity.
type ContextSource struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"`
	Label    string `json:"label"`
	ParentID string `json:"parent_id,omitempty"`
	Tokens   int64  `json:"tokens"`
}

// ContextHeaviestReader reads the largest messages in the current window of
// an already-open conversation, most expensive first. Nil means the runtime
// has not initialized that snapshot.
type ContextHeaviestReader interface {
	ContextHeaviestMessages(context.Context) (*ContextHeaviest, error)
}

// ContextHeaviest is bounded display metadata: each label is the runtime's
// short, truncated preview of its message.
type ContextHeaviest struct {
	TotalTokens int64            `json:"total_tokens"`
	Messages    []ContextMessage `json:"messages"`
}

// ContextMessage identifies a message only within its snapshot.
type ContextMessage struct {
	ID     string `json:"id"`
	Role   string `json:"role"`
	Label  string `json:"label"`
	Tokens int64  `json:"tokens"`
}

// ContextPrefixReader reads what fills the prompt prefix of an already-open
// conversation: MCP tool definitions and loaded instruction files.
type ContextPrefixReader interface {
	ContextPrefix(context.Context) (*ContextPrefix, error)
}

// ContextPrefix is bounded display metadata, never instruction content. A nil
// list means the runtime cannot report that half; an empty one means none.
type ContextPrefix struct {
	// MCPServers and each server's Tools are ordered most expensive first.
	MCPServers []ContextMCPServer `json:"mcp_servers"`
	// Instructions keeps the runtime's merge order.
	Instructions []ContextInstruction `json:"instructions"`
	Truncated    bool                 `json:"truncated,omitempty"`
}

// ContextMCPServer counts the server's tool definitions sent up front.
type ContextMCPServer struct {
	Name   string           `json:"name"`
	Tokens int64            `json:"tokens"`
	Tools  []ContextMCPTool `json:"tools"`
}

// ContextMCPTool costs no tokens up front while Deferred.
type ContextMCPTool struct {
	Name     string `json:"name"`
	Tokens   int64  `json:"tokens"`
	Deferred bool   `json:"deferred,omitempty"`
}

// ContextInstruction is one loaded instruction file. Conditional files apply
// only to matching paths, so they are not part of every prompt.
type ContextInstruction struct {
	Label       string `json:"label"`
	Path        string `json:"path"`
	Location    string `json:"location"`
	Chars       int64  `json:"chars"`
	Conditional bool   `json:"conditional,omitempty"`
}
