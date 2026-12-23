package copilot

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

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

// programCall is in the ID of every call a program (run_program) makes:
// "<the program's call ID>:program:<n>".
const programCall = ":program:"

// capProgramOutput gives the result of a call made inside a program the cap
// a direct call has. The CLI saves a direct result over toolOutputCap to a
// file before the post-tool hook runs, but hands a program the results of
// its calls whole (sql, MCP tools and uam's own tools, CLI 1.0.124). So the
// hook saves such a result and answers with the CLI's own note: the size,
// the file and a preview. A result that tells the CLI to skip the cap (the
// shell's own saved output, a ranged or forced view) passes, as it does
// directly. The file is kept as long as the CLI keeps its own: until the
// conversation closes.
func (c *conversation) capProgramOutput(in copilot.PostToolUseHookInput) *copilot.PostToolUseHookOutput {
	result, _ := in.ToolResult.(map[string]any)
	text, _ := result["textResultForLlm"].(string)
	if skip, _ := result["skipLargeOutputProcessing"].(bool); skip || !strings.Contains(in.ToolCallID, programCall) || int64(len(text)) <= toolOutputCap {
		return nil
	}
	f, err := os.CreateTemp("", strconv.FormatInt(time.Now().UnixMilli(), 10)+"-copilot-tool-output-*.txt")
	if err != nil {
		log.Warn("save large tool output failed", "conversation", c.id, "tool", in.ToolName, "error", err)
		return nil
	}
	// Recorded before the write, so a file a failed write leaves is removed too.
	c.mu.Lock()
	c.spills = append(c.spills, f.Name())
	c.mu.Unlock()
	_, err = f.WriteString(text)
	if err = errors.Join(err, f.Close()); err != nil {
		log.Warn("save large tool output failed", "conversation", c.id, "tool", in.ToolName, "error", err)
		return nil
	}
	return &copilot.PostToolUseHookOutput{ModifiedResult: copilot.ToolResult{TextResultForLLM: fmt.Sprintf(
		"Output too large to read at once (%.1f KB). Saved to: %s\nConsider using tools like grep (for searching), head/tail (for viewing start/end), view with view_range (for specific sections), or jq (for JSON) to examine portions of the output.\n\nPreview (first 500 chars):\n%s",
		float64(len(text))/1024, f.Name(), clipRuneCount(text, 500))}}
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
// check came out. capped is capProgramOutput's answer: for a call inside a
// program the digest reads the result the hook was given whole. A direct
// call's result is saved by the CLI before the hook runs; the hook then gets
// the note, the shell's exit code and the file's path, and its answer
// replaces the note (probed with aimock on CLI 1.0.129). Only the file the CLI
// names with the call is read, at most maxDigestRead of it.
func (c *conversation) digestOutput(in copilot.PostToolUseHookInput, capped *copilot.PostToolUseHookOutput) *copilot.PostToolUseHookOutput {
	if c.hooks.Digest == nil {
		return capped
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
	if capped != nil {
		note, _ := capped.ModifiedResult.(copilot.ToolResult)
		if digest := c.hooks.Digest(context.Background(), use, exit, func() string { return text }); digest != "" {
			note.TextResultForLLM += "\n\n" + digest
			capped.ModifiedResult = note
		}
		return capped
	}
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

// removeSpills deletes the files capProgramOutput saved.
func (c *conversation) removeSpills() {
	c.mu.Lock()
	spills := c.spills
	c.spills = nil
	c.mu.Unlock()
	for _, name := range spills {
		_ = os.Remove(name)
	}
}
