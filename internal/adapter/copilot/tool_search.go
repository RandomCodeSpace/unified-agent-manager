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

// SetToolsOnDemand turns tool search and the skill search on or off
// (agentapi.ToolsOnDemandUser). Off, a conversation opened afterwards gets
// the CLI's own tool list, and a CLI started afterwards describes skills
// itself; until that start its list holds names only, so the conversations
// on it keep skillSearch.
func (p *webProvider) SetToolsOnDemand(on bool) { p.sendAll.Store(!on) }

// SetToolPrograms turns the CLI's programmatic tool calling (its run_program
// tool) on or off for conversations opened or reopened afterwards
// (agentapi.ToolProgramsUser).
func (p *webProvider) SetToolPrograms(on bool) { p.programs.Store(on) }

// toolPrograms is the option an open or a resume sends, nil for none: the
// CLI does not keep it across a resume, so each one says it again. It is
// left out while the switch is off. Each call a program makes still runs the
// pre-tool hook and asks for its own permission (probed on CLI 1.0.124).
func (p *webProvider) toolPrograms() *copilot.ProgrammaticToolCallingConfig {
	if !p.programs.Load() {
		return nil
	}
	return &copilot.ProgrammaticToolCallingConfig{Enabled: copilot.Bool(true)}
}
