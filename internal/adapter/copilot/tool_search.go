package copilot

import copilot "github.com/microsoft/copilot-sdk/go/v2"

// toolSearch routes every MCP and external tool through the CLI's tool
// search, however few there are and whatever the model: their definitions
// stay out of each request, the CLI names them in a short reminder, and the
// model loads one by searching for it. Left to itself the CLI defers them
// only past 30 tools, and not at all for a custom model, so each installed
// MCP server grew every request of the Thread and of its subagents. uam's
// own tools stay loaded (ToolDeferNever).
func toolSearch() *copilot.ToolSearchConfig {
	threshold := 0
	return &copilot.ToolSearchConfig{Enabled: copilot.Bool(true), DeferThreshold: &threshold}
}

// SetToolsOnDemand turns tool search and the skill search on or off
// (agentapi.ToolsOnDemandUser). Off, a conversation opened afterwards gets
// the CLI's own tool list, and a CLI started afterwards describes skills
// itself; until that start its list holds names only, so the conversations
// on it keep skillSearch.
func (p *webProvider) SetToolsOnDemand(on bool) { p.sendAll.Store(!on) }
