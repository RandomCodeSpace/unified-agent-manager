package copilot

import (
	"context"
	"os/exec"
	"strconv"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// CLISetup implements agentapi.CLIInspector. Like CheckSetup it looks for
// Node.js only when the CLI came from npm.
func (p *webProvider) CLISetup(ctx context.Context) agentapi.CLISetup {
	out := agentapi.CLISetup{Minimum: minCLIVersion, Install: cliInstallCommand}
	path, err := exec.LookPath("copilot")
	out.Found = err == nil
	if out.Found && nodeScript(path) {
		out.NodeMinimum = strconv.Itoa(minNodeMajor)
		if node, err := exec.LookPath("node"); err == nil {
			out.Node, out.NodeTooOld = nodeVersion(ctx, node)
			out.Node = installedVersionExpr.FindString(out.Node)
		}
	}
	if out.Found {
		out.Installed, out.Err = askVersion(ctx, path)
		out.Err = inTime(out.Err)
		out.TooOld = belowMinimum(out.Installed)
	}
	return out
}

// RuntimeAccount implements agentapi.CLIInspector.
func (p *webProvider) RuntimeAccount(ctx context.Context) (acct agentapi.Account, running bool, err error) {
	p.mu.Lock()
	client := p.client
	p.mu.Unlock()
	if client == nil {
		return agentapi.Account{}, false, nil
	}
	ac, ok := client.(accountClient)
	if !ok {
		return agentapi.Account{}, true, agentapi.ErrUnsupported
	}
	if acct, err = readAccount(ctx, ac); err == nil && acct.SignedIn {
		acct.Rejected = p.rejectedReason()
	}
	return acct, true, err
}
