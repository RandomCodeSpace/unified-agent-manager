package web

import (
	"context"
	"runtime"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

func TestCompletionOutcomeUsesOnlyMatchingAcceptedSummary(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name       string
		completion *agentapi.TaskCompletion
		accepted   bool
	}{
		{"accepted", &agentapi.TaskCompletion{Decision: agentapi.CompletionAccepted, UserItemID: "native-message", Summary: "  Fixed the parser\x1b[31m  "}, true},
		{"rejected", &agentapi.TaskCompletion{Decision: agentapi.CompletionRejected, UserItemID: "native-message", Summary: "Wrong shortcut"}, false},
		{"blocked", &agentapi.TaskCompletion{Decision: agentapi.CompletionBlocked, UserItemID: "native-message", Summary: "Wrong shortcut"}, false},
		{"unknown", &agentapi.TaskCompletion{Decision: agentapi.CompletionUnknown, UserItemID: "native-message", Summary: "Wrong shortcut"}, false},
		{"empty summary", &agentapi.TaskCompletion{Decision: agentapi.CompletionAccepted, UserItemID: "native-message", Summary: " \x1b[31m "}, false},
		{"wrong message", &agentapi.TaskCompletion{Decision: agentapi.CompletionAccepted, UserItemID: "native-event", Summary: "Wrong shortcut"}, false},
		{"missing correlation", &agentapi.TaskCompletion{Decision: agentapi.CompletionAccepted, Summary: "Wrong shortcut"}, false},
		{"missing", nil, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			prov := newAssistProvider()
			st := openTestStore(t)
			m, project := assistManager(t, st, prov)
			sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "t"})
			if err != nil {
				t.Fatal(err)
			}
			conv := prov.Last()
			conv.EmitTurn(agentapi.TurnWorking, "")
			conv.EmitItem(agentapi.Item{ID: "native-message", Kind: agentapi.ItemUser, Text: "fix parser"})
			conv.EmitItem(agentapi.Item{ID: "tool", Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: "edit", Input: `{"path":"a.go"}`, Status: agentapi.ToolCompleted}})
			conv.EmitItem(agentapi.Item{ID: "answer", Kind: agentapi.ItemAssistant, Text: "Fixed the parser."})
			if tc.completion != nil {
				conv.EmitItem(agentapi.Item{ID: "receipt", Kind: agentapi.ItemNotice, Text: "Native completion", Completion: tc.completion})
			}
			conv.Emit(agentapi.Event{Kind: agentapi.EventTurn, Turn: &agentapi.Turn{State: agentapi.TurnCompleted, Completion: tc.completion}})
			want := "1 file changed"
			if tc.accepted {
				want = "Fixed the parser; 1 file changed"
			}
			if got := summaryOf(t, m, sum.ID).Outcome; got != want {
				t.Fatalf("outcome=%q, want %q", got, want)
			}
			// The existing stored outcome survives a cold Manager reload.
			if tc.accepted {
				if err := m.Shutdown(context.Background()); err != nil {
					t.Fatal(err)
				}
				m2 := startManager(t, st, prov)
				if got := summaryOf(t, m2, sum.ID).Outcome; got != want {
					t.Fatalf("stored native outcome=%q", got)
				}
			}
		})
	}
}

func TestCompletionMetadataIsClonedBoundedAndAccounted(t *testing.T) {
	t.Parallel()
	c := &agentapi.TaskCompletion{Decision: agentapi.CompletionAccepted, UserItemID: strings.Repeat("u", 257), Summary: strings.Repeat("界", 300) + "\x1b[31m", Reason: strings.Repeat("r", 300), Blocker: &agentapi.CompletionBlocker{Kind: strings.Repeat("k", 100), Reason: strings.Repeat("b", 100), Resumable: true}}
	input := agentapi.Item{ID: "receipt", Kind: agentapi.ItemNotice, Completion: c}
	got := checkItem(input, time.Unix(1, 0))
	if got.Completion == c || got.Completion.Blocker == c.Blocker {
		t.Fatal("mutable completion aliases provider memory")
	}
	if got.Completion.UserItemID != "" || got.Completion.Summary != strings.Repeat("界", 300) || len(got.Completion.Reason) > 256 || len(got.Completion.Blocker.Kind) > 64 || len(got.Completion.Blocker.Reason) > 64 {
		t.Fatalf("unbounded metadata=%+v", got.Completion)
	}
	if c.UserItemID == "" || len(c.Summary) != 905 {
		t.Fatal("provider metadata mutated")
	}
	n := len(got.ID) + len(got.Completion.Decision) + len(got.Completion.Summary) + len(got.Completion.Reason) + len(got.Completion.Blocker.Kind) + len(got.Completion.Blocker.Reason)
	if size := itemSize(got); size != n {
		t.Fatalf("retained bytes=%d want=%d", size, n)
	}
	clone := cloneBody(got)
	clone.Completion.Blocker.Kind = "changed"
	if got.Completion.Blocker.Kind == "changed" {
		t.Fatal("body snapshot aliases completion blocker")
	}
}

func TestCompletionBoundsReleaseOversizedBacking(t *testing.T) {
	for _, tc := range []struct {
		name, unit string
	}{
		{"visible text clipped", "x"},
		{"control sequences removed", "\x1b[31m"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			runtime.GC()
			var before, after runtime.MemStats
			runtime.ReadMemStats(&before)
			c := func() *agentapi.TaskCompletion {
				large := "fact" + strings.Repeat(tc.unit, 1<<20)
				return checkCompletion(&agentapi.TaskCompletion{Decision: agentapi.CompletionAccepted, Summary: large, Reason: large, Blocker: &agentapi.CompletionBlocker{Kind: large, Reason: large}})
			}()
			runtime.GC()
			runtime.ReadMemStats(&after)
			for _, field := range []struct {
				text  string
				limit int
			}{{c.Summary, maxItemText}, {c.Reason, 256}, {c.Blocker.Kind, 64}, {c.Blocker.Reason, 64}} {
				if !strings.HasPrefix(field.text, "fact") || len(field.text) > field.limit || !utf8.ValidString(field.text) {
					t.Fatalf("bounded facts changed: length=%d limit=%d", len(field.text), field.limit)
				}
			}
			runtime.KeepAlive(c)
			retained := int64(after.HeapAlloc) - int64(before.HeapAlloc)
			t.Logf("completion retained heap delta: %d bytes", retained)
			// The summary is kept whole; the other three facts are not.
			if retained > 2<<20 {
				t.Fatalf("compact completion retained oversized backing: %d bytes", retained)
			}
		})
	}
}

func TestCompletionNoticePreservesSuggestedReplies(t *testing.T) {
	t.Parallel()
	prov := newAssistProvider()
	m, project := assistManager(t, openTestStore(t), prov)
	suggests(prov, "Yes, commit it")
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "t"})
	if err != nil {
		t.Fatal(err)
	}
	conv := prov.Last()
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitItem(agentapi.Item{ID: "u", Kind: agentapi.ItemUser, Text: "fix it"})
	conv.EmitItem(agentapi.Item{ID: "a", Kind: agentapi.ItemAssistant, Text: "Fixed it. Commit it?"})
	c := &agentapi.TaskCompletion{Decision: agentapi.CompletionAccepted, UserItemID: "u", Summary: "Fixed it"}
	conv.EmitItem(agentapi.Item{ID: "receipt", Kind: agentapi.ItemNotice, Text: "Completion accepted: Fixed it", Completion: c})
	conv.Emit(agentapi.Event{Kind: agentapi.EventTurn, Turn: &agentapi.Turn{State: agentapi.TurnCompleted, Completion: c}})
	got, err := m.SuggestReplies(context.Background(), sum.ID)
	if err != nil || got.ItemID != "a" || len(got.Replies) != 1 || got.Replies[0] != "Yes, commit it" {
		t.Fatalf("completion hid suggestions: %+v %v", got, err)
	}
}

func TestCompletionPreviousUserCannotShortcutLatestTiming(t *testing.T) {
	t.Parallel()
	prov := newAssistProvider()
	m, project := assistManager(t, openTestStore(t), prov)
	sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: project, Name: "t"})
	if err != nil {
		t.Fatal(err)
	}
	conv := prov.Last()
	finish := func(userID, summary string, completion *agentapi.TaskCompletion) {
		conv.EmitTurn(agentapi.TurnWorking, "")
		conv.EmitItem(agentapi.Item{ID: userID, Kind: agentapi.ItemUser, Text: userID})
		conv.EmitItem(agentapi.Item{ID: "a-" + userID, Kind: agentapi.ItemAssistant, Text: summary})
		conv.Emit(agentapi.Event{Kind: agentapi.EventTurn, Turn: &agentapi.Turn{State: agentapi.TurnCompleted, Completion: completion}})
	}
	old := &agentapi.TaskCompletion{Decision: agentapi.CompletionAccepted, UserItemID: "message-1", Summary: "First summary"}
	finish("message-1", "First reply", old)
	if got := summaryOf(t, m, sum.ID).Outcome; got != "First summary" {
		t.Fatalf("first outcome=%q", got)
	}
	finish("message-2", "Second reply", old)
	if got := summaryOf(t, m, sum.ID).Outcome; got != "Answered" {
		t.Fatalf("latest outcome=%q", got)
	}
}

// A receipt's summary is Markdown the owner reads whole: it keeps its lines
// up to a reply's limit, and a cut says so.
func TestCompletionSummaryKeepsItsLinesAndMarksACut(t *testing.T) {
	t.Parallel()
	summary := "## Done\n\n> [!WARNING]\n> A draft.\n\n" + strings.Repeat("- one more line\n", 100) + "The end."
	got := checkItem(agentapi.Item{ID: "receipt", Kind: agentapi.ItemNotice, Completion: &agentapi.TaskCompletion{Decision: agentapi.CompletionAccepted, Summary: "\x1b[31m" + summary + "\r\n"}}, time.Unix(1, 0))
	if got.Completion.Summary != summary {
		t.Fatalf("summary=%q", got.Completion.Summary)
	}
	got = checkItem(agentapi.Item{ID: "receipt", Kind: agentapi.ItemNotice, Completion: &agentapi.TaskCompletion{Decision: agentapi.CompletionAccepted, Summary: strings.Repeat("界", maxItemText/3+1)}}, time.Unix(1, 0))
	if s := got.Completion.Summary; len(s) > maxItemText+len(feature.Truncated) || !strings.HasSuffix(s, feature.Truncated) || !utf8.ValidString(s) {
		t.Fatalf("cut summary: %d bytes, tail %q", len(s), s[len(s)-32:])
	}
}

// An export carries a receipt's summary, which is no longer in its line.
func TestExportCarriesTheCompletionSummary(t *testing.T) {
	t.Parallel()
	receipt := agentapi.Item{Kind: agentapi.ItemNotice, Text: "Completion accepted", Completion: &agentapi.TaskCompletion{Decision: agentapi.CompletionAccepted, Summary: "## Done\n\n- one\n- two"}}
	body := string(renderExport(exportTask{items: []agentapi.Item{receipt}}, "", time.Now()))
	if want := "> Completion accepted\n\n> **Summary**\n>\n> ## Done\n>\n> - one\n> - two\n\n"; !strings.Contains(body, want) {
		t.Fatalf("export=%q", body)
	}
	// Raw HTML in a summary has no wrapper of the export's to close.
	receipt.Completion.Summary = "</details>\n<script>"
	body = string(renderExport(exportTask{items: []agentapi.Item{receipt}}, "", time.Now()))
	if strings.Contains(body, "<details>") || !strings.Contains(body, "> **Summary**\n>\n> </details>\n> <script>\n\n") {
		t.Fatalf("export=%q", body)
	}
	// A line keeps every byte: two trailing spaces are a Markdown hard break.
	receipt.Completion.Summary = "first  \nsecond"
	body = string(renderExport(exportTask{items: []agentapi.Item{receipt}}, "", time.Now()))
	if !strings.Contains(body, "> **Summary**\n>\n> first  \n> second\n\n") {
		t.Fatalf("export=%q", body)
	}
	// A reply, such as a promoted summary, keeps its first line's indentation.
	reply := agentapi.Item{Kind: agentapi.ItemAssistant, Text: "    first()\n\nRan it."}
	body = string(renderExport(exportTask{items: []agentapi.Item{reply}}, "", time.Now()))
	if !strings.Contains(body, "\n\n    first()\n\nRan it.\n\n") {
		t.Fatalf("export=%q", body)
	}
}

// A record read that stops before the start without older items is not the
// whole record: the export says so instead of passing a tail off as all.
func TestExportRefusesARecordReadThatMakesNoProgress(t *testing.T) {
	t.Parallel()
	m := startManager(t, openTestStore(t), agenttest.NewPager("fake", agentapi.Capabilities{}))
	_, err := m.readWholeRecord(context.Background(), stuckPager{}, agentapi.ReadRequest{})
	if err == nil || !strings.Contains(err.Error(), "no older items") {
		t.Fatalf("stuck read = %v", err)
	}
}

type stuckPager struct{ agentapi.HistoryPager }

func (stuckPager) ReadHistoryWindow(_ context.Context, req agentapi.WindowRequest) (agentapi.HistoryWindow, error) {
	if req.ItemID == "" {
		return agentapi.HistoryWindow{Items: []agentapi.Item{{ID: "last"}}, At: 1}, nil
	}
	return agentapi.HistoryWindow{Items: []agentapi.Item{{ID: "last"}}}, nil
}

// A summary's first line keeps the indentation Markdown reads as a code block.
func TestCompletionSummaryKeepsItsFirstLineIndentation(t *testing.T) {
	t.Parallel()
	got := checkItem(agentapi.Item{ID: "receipt", Kind: agentapi.ItemNotice, Completion: &agentapi.TaskCompletion{Summary: " \n\n    go test ./...\n\nRan the tests.  \n"}}, time.Unix(1, 0))
	if got.Completion.Summary != "    go test ./...\n\nRan the tests." {
		t.Fatalf("summary=%q", got.Completion.Summary)
	}
}

// A subagent whose latest item is a completion receipt previews its
// summary's first line after the receipt's line.
func TestItemPreviewNamesTheCompletionSummary(t *testing.T) {
	t.Parallel()
	it := agentapi.Item{Kind: agentapi.ItemNotice, Text: "Completion accepted", Completion: &agentapi.TaskCompletion{Summary: "\n  Fixed the build.\nDetails follow."}}
	if got := itemPreview(it); got != "Completion accepted · Fixed the build." {
		t.Fatalf("preview = %q", got)
	}
	it.Completion.Summary = ""
	if got := itemPreview(it); got != "Completion accepted" {
		t.Fatalf("preview without summary = %q", got)
	}
}
