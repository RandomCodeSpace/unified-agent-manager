package copilot

import (
	"context"
	"os"
	"path/filepath"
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

// A shell result the CLI saved to a file gets the host's digest of that file
// appended. Without a digest, or for a file the CLI did not save in the temp
// folder, the result is left as it is.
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
	digest = ""
	if out := hook("call_3", spilled(saved)); out != nil {
		t.Fatalf("no digest: hook answered %q", text(out))
	}
}
