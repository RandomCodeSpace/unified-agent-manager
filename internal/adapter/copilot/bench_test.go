package copilot

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// benchJournal is a recorded conversation of n events shaped like a long
// coding Thread: each turn a prompt, a reasoned step with three tool calls
// and a reply, and every 25th turn a subagent with work of its own.
func benchJournal(n int) []copilot.SessionEvent {
	reasoning, reply, output := strings.Repeat("think ", 50), strings.Repeat("reply text ", 55), strings.Repeat("line of tool output\n", 75)
	journal := make([]copilot.SessionEvent, 0, n+32)
	add := func(agent string, data rpc.SessionEventData) {
		e := ev(fmt.Sprintf("e%06d", len(journal)), data)
		e.Timestamp = e.Timestamp.Add(time.Duration(len(journal)) * time.Second)
		if agent != "" {
			e.AgentID = &agent
		}
		journal = append(journal, e)
	}
	tool := func(agent, call string) {
		add(agent, &rpc.ToolExecutionStartData{ToolCallID: call, ToolName: "bash", Arguments: map[string]any{"command": "go test ./... 2>&1 | tail -40", "description": "Run the tests"}})
		add(agent, &rpc.ToolExecutionCompleteData{ToolCallID: call, Success: true, Result: &rpc.ToolExecutionCompleteResult{Content: output}})
	}
	for turn := 0; len(journal) < n; turn++ {
		id := fmt.Sprintf("%05d", turn)
		add("", userMessage("u"+id, rpc.UserMessageDeliveryIdle, "Fix the failing build and explain what changed. "+id))
		add("", &rpc.AssistantTurnStartData{TurnID: id})
		add("", &rpc.AssistantMessageData{MessageID: "p" + id, Content: "Looking at the build.", ReasoningText: &reasoning})
		for i := range 3 {
			tool("", fmt.Sprintf("t%s-%d", id, i))
		}
		if turn%25 == 0 {
			agent, call := "sa"+id, "task"+id
			add("", &rpc.ToolExecutionStartData{ToolCallID: call, ToolName: taskTool, Arguments: map[string]any{"description": "Explore the failure", "prompt": "Find why the build fails."}})
			add(agent, &rpc.SubagentStartedData{ToolCallID: call, AgentName: "explore", AgentDisplayName: "Explore"})
			tool(agent, "st"+id)
			add(agent, &rpc.AssistantMessageData{MessageID: "sm" + id, Content: reply})
			add("", &rpc.SubagentCompletedData{ToolCallID: call, AgentName: "explore"})
			add("", &rpc.ToolExecutionCompleteData{ToolCallID: call, Success: true, Result: &rpc.ToolExecutionCompleteResult{Content: reply}})
		}
		add("", &rpc.AssistantMessageData{MessageID: "a" + id, Content: reply})
		add("", &rpc.AssistantTurnEndData{TurnID: id})
	}
	return journal[:n]
}

const benchEvents = 10_000

// benchReader serves benchJournal in the CLI's pages. A conversation named
// in journals has a journal file under a COPILOT_HOME of its own, as a
// recorded conversation does on disk.
func benchReader(b *testing.B, journals ...string) *webProvider {
	b.Helper()
	return benchReaderOf(b, benchJournal(benchEvents), journals...)
}

// benchReaderOf is benchReader serving journal.
func benchReaderOf(b *testing.B, journal []copilot.SessionEvent, journals ...string) *webProvider {
	b.Helper()
	home := b.TempDir()
	for _, conv := range journals {
		dir := filepath.Join(home, "session-state", conv)
		mustOK(b, os.MkdirAll(dir, 0o700))
		mustOK(b, os.WriteFile(filepath.Join(dir, "events.jsonl"), []byte("{}\n"), 0o600))
	}
	old := lookupEnv
	lookupEnv = func(name string) (string, bool) {
		if name == "COPILOT_HOME" {
			return home, true
		}
		return old(name)
	}
	p := readerProvider(&fakeClient{journal: journal, pageSize: webReadEvents})
	b.Cleanup(func() {
		_ = p.Shutdown(context.Background())
		lookupEnv = old
	})
	return p
}

func BenchmarkReadHistory(b *testing.B) {
	p := benchReader(b)
	b.ReportAllocs()
	for b.Loop() {
		h, err := p.ReadHistory(context.Background(), agentapi.ReadRequest{ConversationID: "bench"})
		if err != nil || len(h.Items) == 0 {
			b.Fatalf("%d items, %v", len(h.Items), err)
		}
	}
}

// Cold reads a conversation with no journal file, so every read folds the
// whole journal. Scrollback pages a recorded conversation from its newest
// items back to its first, 150 at a time as the web transcript does, and
// starts over: one op is one page.
func BenchmarkReadHistoryWindow(b *testing.B) {
	const page = 150
	b.Run("cold", func(b *testing.B) {
		p := benchReader(b)
		b.ReportAllocs()
		for b.Loop() {
			w, err := p.ReadHistoryWindow(context.Background(), agentapi.WindowRequest{ReadRequest: agentapi.ReadRequest{ConversationID: "bench"}, Before: page})
			if err != nil || len(w.Items) != page {
				b.Fatalf("%d items, %v", len(w.Items), err)
			}
		}
	})
	b.Run("scrollback", func(b *testing.B) {
		p := benchReader(b, "bench")
		at := ""
		b.ReportAllocs()
		for b.Loop() {
			w, err := p.ReadHistoryWindow(context.Background(), agentapi.WindowRequest{ReadRequest: agentapi.ReadRequest{ConversationID: "bench"}, ItemID: at, Before: page})
			if err != nil || len(w.Items) == 0 {
				b.Fatalf("page before %q: %d items, %v", at, len(w.Items), err)
			}
			at = w.Items[0].ID
			if w.Start {
				at = ""
			}
		}
	})
}

// The repeated whole-journal scans of a recorded conversation.
func BenchmarkJournalScans(b *testing.B) {
	read := agentapi.ReadRequest{ConversationID: "bench"}
	scans := map[string]func(*webProvider) error{
		"subagents": func(p *webProvider) error {
			w, err := p.ReadSubagents(context.Background(), agentapi.SubagentRequest{ReadRequest: read, AgentID: "sa00500", Before: 10})
			if err == nil && len(w.Subagents) != 11 {
				err = fmt.Errorf("%d subagents", len(w.Subagents))
			}
			return err
		},
		"fusion": func(p *webProvider) error {
			_, err := p.ReadFusion(context.Background(), read)
			return err
		},
		"plan": func(p *webProvider) error {
			_, _, err := p.readPlanVersions(context.Background(), read, "", nil)
			return err
		},
	}
	for name, scan := range scans {
		b.Run(name, func(b *testing.B) {
			p := benchReader(b, "bench")
			b.ReportAllocs()
			for b.Loop() {
				mustOK(b, scan(p))
			}
		})
	}
}

// benchEdited is benchJournal as a Thread on Fusion Standard that edits a
// file in every turn: each turn's first tool call records a native patch, and
// the journal ends with Standard's pick.
func benchEdited() []copilot.SessionEvent {
	patch := "diff --git a/work/main.go b/work/main.go\n--- a/work/main.go\n+++ b/work/main.go\n@@ -1,20 +1,20 @@\n" +
		strings.Repeat("-an old line of code\n", 20) + strings.Repeat("+a new line of code\n", 20)
	journal := benchJournal(benchEvents)
	for _, e := range journal {
		if d, ok := e.Data.(*rpc.ToolExecutionCompleteData); ok && strings.HasSuffix(d.ToolCallID, "-0") {
			d.FileEdits, d.Result.DetailedContent = []rpc.ToolExecutionCompleteFileEdit{{Path: "/work/main.go", Kind: "edit"}}, &patch
		}
	}
	return append(journal, ev("pick", &rpc.SessionAutoModeResolvedData{ChosenModel: "gpt-6-luna"}))
}

// The whole-journal lookups of a recorded conversation: a tool call's patch,
// a branch boundary and Standard's pick, each from the middle of the journal.
// Cold reads a conversation with no journal file, so every read folds the
// whole journal; repeat reads an unchanged journal again.
func BenchmarkJournalLookups(b *testing.B) {
	ctx, read, journal := context.Background(), agentapi.ReadRequest{ConversationID: "bench"}, benchEdited()
	edit := slices.IndexFunc(journal, func(e copilot.SessionEvent) bool {
		d, ok := e.Data.(*rpc.ToolExecutionCompleteData)
		return ok && d.ToolCallID == "t00500-0"
	})
	lookups := map[string]func(*webProvider) error{
		"item_diff": func(p *webProvider) error {
			d, err := p.ReadItemDiff(ctx, agentapi.ItemDiffRequest{ReadRequest: read, ItemID: "t00500-0", EventID: journal[edit].ID, Path: "/work/main.go"})
			if err == nil && d.Status != "available" {
				err = fmt.Errorf("patch is %s", d.Status)
			}
			return err
		},
		"fork_boundary": func(p *webProvider) error {
			boundary, err := p.ReadForkBoundary(ctx, agentapi.ForkBoundaryRequest{ConversationID: read.ConversationID, UserItemID: "u00500"})
			if err == nil && boundary.ToEventID == "" {
				err = fmt.Errorf("boundary %+v", boundary)
			}
			return err
		},
		"standard_pick": func(p *webProvider) error {
			client, err := p.ensureStarted(ctx)
			if err != nil {
				return err
			}
			pick, err := p.readStandardPick(ctx, client, read.ConversationID)
			if err == nil && pick == nil {
				err = errors.New("no pick")
			}
			return err
		},
	}
	for name, lookup := range lookups {
		for mode, files := range map[string][]string{"cold": nil, "repeat": {read.ConversationID}} {
			b.Run(name+"/"+mode, func(b *testing.B) {
				p := benchReaderOf(b, journal, files...)
				b.ReportAllocs()
				for b.Loop() {
					mustOK(b, lookup(p))
				}
			})
		}
	}
}

type discardSink struct{}

func (discardSink) Emit(agentapi.Event) {}

// BenchmarkOnEvent measures the live event path of an open conversation:
// a streamed reply's deltas, and tool calls starting and completing eight
// at a time.
func BenchmarkOnEvent(b *testing.B) {
	open := func(b *testing.B) *fakeSession {
		b.Helper()
		fc := &fakeClient{}
		p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
		conv, err := p.Open(context.Background(), agentapi.OpenRequest{SessionID: "s-1", Workdir: "/work", Events: discardSink{}})
		mustOK(b, err)
		b.Cleanup(func() { _ = p.Shutdown(context.Background()) })
		mustOK(b, conv.Send(context.Background(), agentapi.Prompt{Text: "hi"}))
		return fc.sessions[0]
	}
	b.Run("delta", func(b *testing.B) {
		fs := open(b)
		// Four replies of 255 deltas each, every one ended by its message.
		var evs []copilot.SessionEvent
		for m := range 4 {
			id := fmt.Sprintf("m%d", m)
			for range 255 {
				delta := ev("d", &rpc.AssistantMessageDeltaData{MessageID: id, DeltaContent: "some streamed text "})
				delta.Ephemeral = copilot.Bool(true)
				evs = append(evs, delta)
			}
			evs = append(evs, ev("e"+id, &rpc.AssistantMessageData{MessageID: id, Content: strings.Repeat("some streamed text ", 255)}))
		}
		b.ReportAllocs()
		i := 0
		for b.Loop() {
			fs.onEvent(evs[i%len(evs)])
			i++
		}
	})
	const batch = 8
	var starts, completes [batch]copilot.SessionEvent
	for i := range batch {
		call := fmt.Sprintf("call-%d", i)
		starts[i] = ev("s"+call, &rpc.ToolExecutionStartData{ToolCallID: call, ToolName: "bash", Arguments: map[string]any{"command": "go test ./... 2>&1 | tail -40", "description": "Run the tests"}})
		completes[i] = ev("c"+call, &rpc.ToolExecutionCompleteData{ToolCallID: call, Success: true, Result: &rpc.ToolExecutionCompleteResult{Content: strings.Repeat("line of tool output\n", 75)}})
	}
	// timed runs b.N events of one half of the calls' lives and leaves the
	// other half out of the measurement.
	timed := func(b *testing.B, measured, other *[batch]copilot.SessionEvent, measuredFirst bool) {
		fs := open(b)
		b.ReportAllocs()
		b.ResetTimer()
		for done := 0; done < b.N; done += batch {
			if !measuredFirst {
				b.StopTimer()
				for _, e := range other {
					fs.onEvent(e)
				}
				b.StartTimer()
			}
			for _, e := range measured {
				fs.onEvent(e)
			}
			if measuredFirst {
				b.StopTimer()
				for _, e := range other {
					fs.onEvent(e)
				}
				b.StartTimer()
			}
		}
	}
	b.Run("tool_start", func(b *testing.B) { timed(b, &starts, &completes, true) })
	b.Run("tool_complete", func(b *testing.B) { timed(b, &completes, &starts, false) })
}
