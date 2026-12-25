package copilot

import (
	copilot "github.com/microsoft/copilot-sdk/go/v2"
)

// toolSearch routes every MCP and external tool through the CLI's tool
// search, however few there are and whatever the model: their definitions
// stay out of each request, the CLI names them in a short reminder, and the
// model loads one by searching for it. Left to itself the CLI defers them
// only past 30 tools, and not at all for a custom model, so each installed
// MCP server grew every request of the Thread and of its subagents. uam's
// own tools stay loaded (ToolDeferNever), except those the host marks
// HostTool.OnDemand.
func toolSearch() *copilot.ToolSearchConfig {
	threshold := 0
	return &copilot.ToolSearchConfig{Enabled: copilot.Bool(true), DeferThreshold: &threshold}
}

// unusableTools are the CLI's tools for workflows. They need extensions, which
// uam leaves off, so every call of them fails. Their definitions are about a
// third of what the CLI sends with each request of a main agent.
var unusableTools = []string{"run_dynamic_workflow", "dynamic_workflows_manage"}
