package copilot

import (
	"context"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"golang.org/x/mod/semver"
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

// toolProgramsCLI is the first Copilot CLI that knows the option. 1.0.121
// and 1.0.122 refuse a session that names it, on or off ("Unknown session
// option 'tools.programmaticToolCalling'", tried 2026-12-10).
const toolProgramsCLI = "1.0.123"

// toolPrograms is the option an open or a resume sends, nil for none: the
// CLI does not keep it across a resume, so each one says it again. It is
// left out while the switch is off, and for a running CLI older than
// toolProgramsCLI or of an unknown release, which then has no run_program.
// Each call a program makes still runs the pre-tool hook and asks for its
// own permission (probed on CLI 1.0.124).
func (p *webProvider) toolPrograms(ctx context.Context, client sdkClient) *copilot.ProgrammaticToolCallingConfig {
	if !p.programs.Load() {
		return nil
	}
	if c, ok := client.(interface {
		Version(context.Context) (string, error)
	}); ok {
		if version, err := c.Version(ctx); err != nil || semver.Compare("v"+version, "v"+toolProgramsCLI) < 0 {
			return nil
		}
	}
	return &copilot.ProgrammaticToolCallingConfig{Enabled: copilot.Bool(true)}
}
