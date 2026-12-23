package copilot

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// Every Task session, created or resumed, saves tool output over
// toolOutputCap to a file instead of the context, where the CLI saves by
// default: a folder only the owner can open.
func TestWebLargeOutputCapOnCreateAndResume(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	if _, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-2", ConversationID: "s-1", Workdir: "/work", Events: &recSink{}}); err != nil {
		t.Fatal(err)
	}
	for name, got := range map[string]*copilot.LargeToolOutputConfig{"create": h.fc.create[0].Tools.LargeOutput, "resume": h.fc.resume[0].Tools.LargeOutput} {
		if got == nil || got.MaxSizeBytes == nil || *got.MaxSizeBytes != 8192 || got.OutputDirectory != "" || got.Enabled != nil {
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

// A result saved to a file gets the host's digest appended: a direct shell
// call's from the file the CLI saved, a program's call from the result the
// hook was given. Without a digest, or for a file the CLI did not save in
// the temp folder, the result is left as it is.
func TestDigestOutput(t *testing.T) {
	tmp := t.TempDir()
	t.Setenv("TMPDIR", tmp)
	type seen struct {
		use    agentapi.ToolUse
		exit   int
		output string
	}
	var got []seen
	digest := "the digest"
	fc := &fakeClient{}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	_, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", Workdir: "/work", Events: &recSink{}, Hooks: agentapi.ToolHooks{Digest: func(_ context.Context, use agentapi.ToolUse, exit *int, output func() string) string {
		if digest == "" {
			return ""
		}
		s := seen{use: use, exit: -1, output: output()}
		if exit != nil {
			s.exit = *exit
		}
		got = append(got, s)
		return digest
	}}})
	if err != nil {
		t.Fatal(err)
	}
	hook := func(id string, result map[string]any) *copilot.PostToolUseHookOutput {
		t.Helper()
		out, err := fc.create[0].Hooks.Handlers.OnPostToolUse(copilot.PostToolUseHookInput{ToolCallID: id, ToolName: "bash", ToolArgs: map[string]any{"command": "go test ./..."}, ToolResult: result}, copilot.HookInvocation{})
		if err != nil {
			t.Fatal(err)
		}
		return out
	}
	text := func(out *copilot.PostToolUseHookOutput) string {
		if out == nil {
			return ""
		}
		r, _ := out.ModifiedResult.(copilot.ToolResult)
		return r.TextResultForLLM
	}
	saved := filepath.Join(tmp, "1796930285587-copilot-tool-output-924560-63e59bb9.txt")
	if err := os.WriteFile(saved, []byte("whole output"), 0o600); err != nil {
		t.Fatal(err)
	}
	spilled := func(path string) map[string]any {
		return map[string]any{"textResultForLlm": "Output too large to read at once (13.6 KB). Saved to: " + path, "resultType": "success",
			"contents": []any{map[string]any{"type": "shell_exit", "exitCode": float64(1), "outputTruncated": true, "outputFilePath": path}}}
	}
	if got := text(hook("call_1", spilled(saved))); got != "Output too large to read at once (13.6 KB). Saved to: "+saved+"\n\nthe digest" {
		t.Fatalf("direct call = %q", got)
	}
	// Where only the owner may write, the CLI saves in the temp folder itself;
	// in a shared one, in its own folder there.
	own := filepath.Join(tmp, "copilot-4df5fb9c-d484-4564-950a-bf5b064b08c0", filepath.Base(saved))
	mustOK(t, os.Mkdir(filepath.Dir(own), 0o700))
	mustOK(t, os.WriteFile(own, []byte("own output"), 0o600))
	if text(hook("call_0", spilled(own))) == "" || got[1].output != "own output" {
		t.Fatalf("a file in the CLI's own folder: digest was given %+v", got)
	}
	if got[0].exit != 1 || got[0].output != "whole output" || got[0].use.Tool != "bash" || got[0].use.Args["command"] != "go test ./..." || got[0].use.ToolCallID != "call_1" {
		t.Fatalf("digest was given %+v", got)
	}
	// A small result, and a file that is not the CLI's own, are left alone.
	other, link := filepath.Join(t.TempDir(), filepath.Base(saved)), filepath.Join(tmp, "1-copilot-tool-output-link.txt")
	mustOK(t, os.Symlink(saved, link))
	for name, result := range map[string]map[string]any{
		"small":          {"textResultForLlm": "ok", "contents": []any{map[string]any{"type": "shell_exit", "exitCode": float64(0)}}},
		"another folder": spilled(other),
		"another name":   spilled(filepath.Join(tmp, "notes.txt")),
		"a link":         spilled(link),
	} {
		if out := hook("call_2", result); out != nil {
			t.Errorf("%s: hook answered %q", name, text(out))
		}
	}
	got = nil
	// Inside a program the hook saves the result itself and digests what it was given.
	big := strings.Repeat("m", 20000)
	if got := text(hook("call_1:program:1", map[string]any{"textResultForLlm": big})); !strings.HasPrefix(got, "Output too large to read at once (19.5 KB). Saved to: ") || !strings.HasSuffix(got, strings.Repeat("m", 500)+"\n\nthe digest") {
		t.Fatalf("program call = %.200q", got)
	}
	if last := got[len(got)-1]; len(got) != 1 || last.output != big || last.exit != -1 {
		t.Fatalf("program digest was given %d calls, exit %d, %d bytes", len(got), last.exit, len(last.output))
	}
	digest = ""
	if out := hook("call_3", spilled(saved)); out != nil {
		t.Fatalf("no digest: hook answered %q", text(out))
	}
	if got := text(hook("call_1:program:2", map[string]any{"textResultForLlm": big})); !strings.HasSuffix(got, strings.Repeat("m", 500)) {
		t.Fatalf("program call without a digest = %.200q", got)
	}
}
