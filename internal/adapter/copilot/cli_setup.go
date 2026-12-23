package copilot

import (
	"context"
	"os/exec"
	"strconv"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// nodeMinimumMajor is the oldest Node.js the CLI's npm package supports
// (docs.github.com, "Installing GitHub Copilot CLI").
const nodeMinimumMajor = 22

// CLISetup implements agentapi.CLIInspector.
func (p *webProvider) CLISetup(ctx context.Context) agentapi.CLISetup {
	out := agentapi.CLISetup{Minimum: minCLIVersion, Install: "npm install -g " + copilotPackage}
	path, err := exec.LookPath("copilot")
	if err != nil {
		return out
	}
	out.Found = true
	if nodeScript(path) {
		out.NodeMinimum = strconv.Itoa(nodeMinimumMajor)
		if node, err := exec.LookPath("node"); err == nil {
			out.Node, _ = runCLI(ctx, webCheckTimeout, node, "--version")
			out.Node = installedVersionExpr.FindString(out.Node)
		}
		major, err := strconv.Atoi(strings.SplitN(out.Node, ".", 2)[0])
		out.NodeTooOld = err == nil && major < nodeMinimumMajor
	}
	out.Installed, out.Err = cliVersion(ctx, path)
	out.TooOld = belowMinimum(out.Installed)
	return out
}

// RuntimeRunning implements agentapi.CLIInspector.
func (p *webProvider) RuntimeRunning() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.client != nil
}
