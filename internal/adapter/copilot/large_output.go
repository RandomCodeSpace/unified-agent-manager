package copilot

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// toolOutputCap is the tool output size, in bytes, above which the CLI saves
// the output to a file and gives the model a short preview and the file's
// path instead. The CLI's own default (about 20 KB in CLI 1.0.98) lets a
// single call put several thousand tokens into the context.
const toolOutputCap int64 = 8 << 10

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
