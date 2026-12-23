package copilot

import (
	"context"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// toolOutputCap is the tool output size, in bytes, above which the CLI saves
// the output to a file and gives the model a short preview and the file's
// path instead. The CLI's own default (about 20 KB in CLI 1.0.98) lets a
// single call put several thousand tokens into the context.
const toolOutputCap int64 = 8 << 10

// largeOutput leaves the place of saved outputs to the CLI: where others can
// write in the temp folder, a folder of its own there that only the owner can
// open (probed on CLI 1.0.129).
func largeOutput() *copilot.LargeToolOutputConfig {
	limit := toolOutputCap
	return &copilot.LargeToolOutputConfig{MaxSizeBytes: &limit}
}

// maxDigestRead bounds how much of a saved output a digest reads.
const maxDigestRead = 4 << 20

// savedOutput is the file the CLI itself names, with the live end of a shell
// call, as the place of the call's whole output; "" when it saved none.
func savedOutput(res *rpc.ToolExecutionCompleteResult) string {
	for _, part := range res.Contents {
		if shell, ok := part.(*rpc.ToolExecutionCompleteContentShellExit); ok && shell.OutputTruncated != nil && *shell.OutputTruncated {
			return deref(shell.OutputFilePath)
		}
	}
	return ""
}

// digestOutput appends the host's digest (ToolHooks.Digest) to a result
// that was saved to a file, so the model need not search the file for how a
// check came out. The CLI saves the result before the hook runs; the hook
// then gets the note, the shell's exit code and the file's path, and its
// answer replaces the note (probed with aimock on CLI 1.0.129). Only the
// file the CLI names with the call is read, at most maxDigestRead of it.
func (c *conversation) digestOutput(in copilot.PostToolUseHookInput) *copilot.PostToolUseHookOutput {
	if c.hooks.Digest == nil {
		return nil
	}
	result, _ := in.ToolResult.(map[string]any)
	text, _ := result["textResultForLlm"].(string)
	path, exit := "", (*int)(nil)
	contents, _ := result["contents"].([]any)
	for _, part := range contents {
		if shell, _ := part.(map[string]any); shell["type"] == "shell_exit" {
			if code, ok := shell["exitCode"].(float64); ok {
				n := int(code)
				exit = &n
			}
			if cut, _ := shell["outputTruncated"].(bool); cut {
				path, _ = shell["outputFilePath"].(string)
			}
		}
	}
	args, _ := in.ToolArgs.(map[string]any)
	use := agentapi.ToolUse{Tool: in.ToolName, Args: args, Workdir: in.WorkingDirectory, AgentID: in.AgentID, ToolCallID: in.ToolCallID}
	if path == "" {
		return nil
	}
	var err error
	digest := c.hooks.Digest(context.Background(), use, exit, func() (saved string) {
		saved, _, err = agentapi.ReadSavedOutput(path, maxDigestRead)
		return saved
	})
	if err != nil {
		log.Warn("read saved tool output failed", "conversation", c.id, "tool", in.ToolName, "error", err)
	}
	if err != nil || digest == "" {
		return nil
	}
	return &copilot.PostToolUseHookOutput{ModifiedResult: copilot.ToolResult{TextResultForLLM: text + "\n\n" + digest}}
}
