package copilot

import (
	"context"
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
