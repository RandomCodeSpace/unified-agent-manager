package web

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// A Thread whose saved command results this version cannot read still loads,
// and the log names the Thread and the part. The results are not in the log.
func TestUnreadCommandResultsAreLogged(t *testing.T) {
	var out bytes.Buffer
	previous := log.SetLogger(slog.New(slog.NewJSONHandler(&out, nil)))
	t.Cleanup(func() { log.SetLogger(previous) })
	s := sessionFromRecord(store.SessionRecord{ID: "abc12345", Surface: store.SurfaceWeb, Web: &store.WebState{
		RequestID: "r1", RequestStatus: SubmissionAccepted,
		CommandSubmissions: json.RawMessage(`{"private words":1}`), CommandResult: json.RawMessage(`["private words"]`),
	}})
	if s.sends.last == nil || s.sends.last.RequestID != "r1" || s.sends.savedLedger == "" {
		t.Fatalf("the Thread did not load its request: %+v, ledger %q", s.sends.last, s.sends.savedLedger)
	}
	for _, part := range []string{"command_submissions", "command_result"} {
		if !strings.Contains(out.String(), `"thread":"abc12345","part":"`+part+`"`) {
			t.Errorf("the log does not name %s: %s", part, out.String())
		}
	}
	if strings.Contains(out.String(), "private words") {
		t.Errorf("the log has the content: %s", out.String())
	}
}
