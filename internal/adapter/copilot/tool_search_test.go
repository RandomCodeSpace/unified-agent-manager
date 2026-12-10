package copilot

import (
	"context"
	"testing"

	copilot "github.com/microsoft/copilot-sdk/go/v2"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// Tool programs are off until Settings turns them on, and then every open
// and resume asks for them, since the CLI forgets the option on a resume.
// Off, and on a CLI too old to know the option, a session does not name it:
// such a CLI refuses a session that does.
func TestToolProgramsOnCreateAndResume(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	open := func(session, conversation string) {
		t.Helper()
		if _, err := h.p.Open(context.Background(), agentapi.OpenRequest{SessionID: session, ConversationID: conversation, Workdir: "/work", Events: &recSink{}}); err != nil {
			t.Fatal(err)
		}
	}
	cli := func(version string) {
		h.fc.mu.Lock()
		defer h.fc.mu.Unlock()
		h.fc.version = version
	}
	check := func(name string, got *copilot.ProgrammaticToolCallingConfig, want bool) {
		t.Helper()
		if on := got != nil && got.Enabled != nil && *got.Enabled; on != want || !want && got != nil {
			t.Errorf("%s ProgrammaticToolCalling = %+v, want on %v", name, got, want)
		}
	}
	cli(toolProgramsCLI)
	open("s-2", "s-1")
	check("create, off", h.fc.create[0].Tools.ProgrammaticToolCalling, false)
	check("resume, off", h.fc.resume[0].Tools.ProgrammaticToolCalling, false)
	h.p.SetToolPrograms(true)
	open("s-3", "")
	open("s-4", "s-1")
	check("create, on", h.fc.create[1].Tools.ProgrammaticToolCalling, true)
	check("resume, on", h.fc.resume[1].Tools.ProgrammaticToolCalling, true)
	for _, old := range []string{"1.0.122", ""} {
		cli(old)
		open("s-5"+old, "")
		open("s-6"+old, "s-1")
		check("create, on, CLI "+old, h.fc.create[len(h.fc.create)-1].Tools.ProgrammaticToolCalling, false)
		check("resume, on, CLI "+old, h.fc.resume[len(h.fc.resume)-1].Tools.ProgrammaticToolCalling, false)
	}
	cli("1.0.124")
	h.p.SetToolPrograms(false)
	open("s-7", "s-1")
	check("resume, off again", h.fc.resume[len(h.fc.resume)-1].Tools.ProgrammaticToolCalling, false)
}
