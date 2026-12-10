package copilot

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	copilot "github.com/microsoft/copilot-sdk/go/v2"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// Every Task session, created or resumed, saves tool output over
// toolOutputCap to a file instead of the context.
func TestWebLargeOutputCapOnCreateAndResume(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	if _, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-2", ConversationID: "s-1", Workdir: "/work", Events: &recSink{}}); err != nil {
		t.Fatal(err)
	}
	for name, got := range map[string]*copilot.LargeToolOutputConfig{"create": h.fc.create[0].Tools.LargeOutput, "resume": h.fc.resume[0].Tools.LargeOutput} {
		if got == nil || got.MaxSizeBytes == nil || *got.MaxSizeBytes != 8192 || got.Enabled != nil {
			t.Errorf("%s LargeOutput = %+v", name, got)
		}
	}
}

// The CLI does not cap the result of a call a program makes, so the post-tool
// hook does: over toolOutputCap the result is saved to a file in the temp
// folder and the program gets the CLI's note. A direct call, a result at the
// cap and a result that skips the cap pass unchanged, and closing the
// conversation removes the file.
func TestProgramOutputCap(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	h := openWeb(t)
	hook := func(id string, result map[string]any) *copilot.PostToolUseHookOutput {
		t.Helper()
		out, err := h.fc.create[0].Hooks.Handlers.OnPostToolUse(copilot.PostToolUseHookInput{ToolCallID: id, ToolName: "probe-big", ToolResult: result}, copilot.HookInvocation{})
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	big := strings.Repeat("é", 300) + strings.Repeat("m", 19400) // 20,000 bytes
	for name, out := range map[string]*copilot.PostToolUseHookOutput{
		"direct":        hook("call_1", map[string]any{"textResultForLlm": big}),
		"at the cap":    hook("call_1:program:1", map[string]any{"textResultForLlm": big[:600] + strings.Repeat("m", 8192-600)}),
		"skips the cap": hook("call_1:program:2", map[string]any{"textResultForLlm": big, "skipLargeOutputProcessing": true}),
	} {
		if out != nil {
			t.Errorf("%s: hook answered %+v, want the result unchanged", name, out)
		}
	}
	if left, _ := os.ReadDir(tmp); len(left) != 0 {
		t.Fatalf("%d files saved for results that pass", len(left))
	}

	out := hook("call_1:program:3", map[string]any{"textResultForLlm": big, "resultType": "success"})
	if out == nil {
		t.Fatal("a result over the cap inside a program passed whole")
	}
	got, _ := out.ModifiedResult.(copilot.ToolResult)
	_, rest, _ := strings.Cut(got.TextResultForLLM, "Saved to: ")
	file, _, _ := strings.Cut(rest, "\n")
	want := "Output too large to read at once (19.5 KB). Saved to: " + file +
		"\nConsider using tools like grep (for searching), head/tail (for viewing start/end), view with view_range (for specific sections), or jq (for JSON) to examine portions of the output.\n\nPreview (first 500 chars):\n" +
		strings.Repeat("é", 300) + strings.Repeat("m", 200)
	if got.TextResultForLLM != want || got.ResultType != "" || got.SessionLog != "" {
		t.Fatalf("note = %+v", got)
	}
	if filepath.Dir(file) != tmp || !regexp.MustCompile(`^\d{13}-copilot-tool-output-\d+\.txt$`).MatchString(filepath.Base(file)) {
		t.Fatalf("saved to %q", file)
	}
	if saved, err := os.ReadFile(file); err != nil || string(saved) != big {
		t.Fatalf("saved %d bytes, %v", len(saved), err)
	}
	if err := h.conv.Close(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatalf("the saved output outlived the conversation: %v", err)
	}
}
