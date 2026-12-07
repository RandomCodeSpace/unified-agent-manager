package copilot

import (
	copilot "github.com/microsoft/copilot-sdk/go/v2"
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
