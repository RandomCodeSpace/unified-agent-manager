package copilot

import (
	"context"
	"os/exec"
	"strconv"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// CLISetup implements agentapi.CLIInspector. Like CheckSetup it looks for
// Node.js when the CLI came from npm, or has to be installed with it.
func (p *webProvider) CLISetup(ctx context.Context) agentapi.CLISetup {
	out := agentapi.CLISetup{Minimum: minCLIVersion, Install: cliInstallCommand}
	path, err := exec.LookPath("copilot")
	out.Found = err == nil
	if !out.Found || nodeScript(path) {
		out.NodeMinimum = strconv.Itoa(minNodeMajor)
		if node, err := exec.LookPath("node"); err == nil {
			out.Node, out.NodeTooOld = nodeVersion(ctx, node)
			out.Node = installedVersionExpr.FindString(out.Node)
		}
	}
	if out.Found {
		out.Installed, out.Err = cliVersion(ctx, path)
		out.TooOld = belowMinimum(out.Installed)
	}
	return out
}

// RuntimeRunning implements agentapi.CLIInspector.
func (p *webProvider) RuntimeRunning() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.client != nil
}
