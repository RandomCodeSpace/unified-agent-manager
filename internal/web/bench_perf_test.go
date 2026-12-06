package web

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// benchManager is a started Manager with n Threads in one Project; the
// first Thread holds items transcript items.
func benchManager(b *testing.B, n, items int) (*Manager, []string) {
	b.Helper()
	st, err := store.Open(filepath.Join(b.TempDir(), "sessions.json"))
	noErr(b, err)
	prov := agenttest.NewProvider("fake", allCaps)
	m := NewManager(st, []agentapi.Provider{prov})
	noErr(b, m.Start(context.Background()))
	b.Cleanup(func() { _ = m.Shutdown(context.Background()) })
	p, err := m.AddProject(b.TempDir(), "")
	noErr(b, err)
	ids := make([]string, n)
	for i := range ids {
		sum, err := m.Create(CreateRequest{Provider: "fake", ProjectID: p.ID, Name: fmt.Sprintf("task %d", i)})
		noErr(b, err)
		ids[i] = sum.ID
	}
	if items == 0 {
		return m, ids
	}
	m.mu.Lock()
	s := m.sessions[ids[0]]
	for i := range items {
		it := agentapi.Item{ID: fmt.Sprintf("i%d", i), Kind: agentapi.ItemAssistant, Text: strings.Repeat("word ", 40), Time: time.Unix(int64(i), 0)}
		if i%3 == 0 {
			it = agentapi.Item{ID: fmt.Sprintf("i%d", i), Kind: agentapi.ItemTool, Time: time.Unix(int64(i), 0), Tool: &agentapi.ToolCall{Name: "bash", Status: agentapi.ToolCompleted, Input: `{"command":"ls"}`, Output: strings.Repeat("out\n", 50)}}
		}
		m.upsertItemLocked(s, it, false)
	}
	m.mu.Unlock()
	return m, ids
}

func BenchmarkSubscribeView(b *testing.B) {
	m, ids := benchManager(b, 250, 1000)
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		sub, _, err := m.subscribeView(ids[0], true, true, true)
		noErr(b, err)
		m.Unsubscribe(sub)
	}
}

func BenchmarkCompactDetail(b *testing.B) {
	m, ids := benchManager(b, 1, 1000)
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		d, err := m.CompactDetail(ids[0])
		if err != nil || len(d.Items) == 0 {
			b.Fatal(err, len(d.Items))
		}
	}
}

func BenchmarkUpsertLargeToolOutput(b *testing.B) {
	m, ids := benchManager(b, 1, 1000)
	m.mu.Lock()
	s := m.sessions[ids[0]]
	for i := range maxDeclarationCards {
		m.upsertItemLocked(s, agentapi.Item{ID: fmt.Sprintf("d%d", i), Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: "publish", Status: agentapi.ToolCompleted, Declaration: &agentapi.FileDeclaration{Path: fmt.Sprintf("f%d.md", i)}}}, false)
	}
	m.mu.Unlock()
	big := strings.Repeat("x", 512<<10)
	outputs := [2]string{big + "a", big + "b"}
	b.Run("output", func(b *testing.B) {
		b.ReportAllocs()
		i := 0
		for b.Loop() {
			i++
			m.mu.Lock()
			m.upsertItemLocked(s, agentapi.Item{ID: "big", Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: "bash", Status: agentapi.ToolRunning, Input: `{"command":"yes"}`, Output: outputs[i%2]}}, true)
			m.mu.Unlock()
		}
	})
	b.Run("declaration", func(b *testing.B) {
		b.ReportAllocs()
		i := 0
		for b.Loop() {
			i++
			m.mu.Lock()
			m.upsertItemLocked(s, agentapi.Item{ID: fmt.Sprintf("n%d", i%64), Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: "publish", Status: agentapi.ToolCompleted, Output: big, Declaration: &agentapi.FileDeclaration{Path: "x.md"}}}, true)
			m.mu.Unlock()
		}
	})
}

func BenchmarkBroadcastFiltered(b *testing.B) {
	m, ids := benchManager(b, 250, 0)
	subs := make([]*Subscriber, 16)
	for i := range subs {
		sub, _, err := m.subscribeView(ids[i*7], true, true, true)
		noErr(b, err)
		subs[i] = sub
	}
	b.ReportAllocs()
	b.ResetTimer()
	i := 0
	for b.Loop() {
		i++
		id := ids[i%len(ids)]
		m.mu.Lock()
		m.broadcastLocked("turn_activity", id, func(seq uint64) any {
			return turnActivityEvent{Seq: seq, SessionID: id}
		})
		m.mu.Unlock()
		for _, sub := range subs {
			select {
			case f := <-sub.ch:
				sub.Sent(f)
			default:
			}
		}
	}
	for _, sub := range subs {
		if sub.dropped {
			b.Fatal("subscriber dropped")
		}
	}
}

// journalLines is n events of a busy Thread.
func journalLines(start time.Time, n int) string {
	var sb strings.Builder
	for i := range n {
		at := start.Add(time.Duration(i) * time.Second)
		ts := at.UTC().Format(time.RFC3339Nano)
		end := at.Add(500 * time.Millisecond).UTC().Format(time.RFC3339Nano)
		fmt.Fprintf(&sb, `{"type":"tool.execution_start","timestamp":%q,"data":{"toolCallId":"c%d","toolName":"bash","arguments":{"command":"go test ./..."}}}`+"\n", ts, i)
		fmt.Fprintf(&sb, `{"type":"tool.execution_complete","timestamp":%q,"data":{"toolCallId":"c%d","result":{"content":"%s"}}}`+"\n", end, i, strings.Repeat("o", 200))
		fmt.Fprintf(&sb, `{"type":"session.usage_record","timestamp":%q,"data":{"usage":{"model":"m","initiator":"user","duration":300,"inputTokens":100,"outputTokens":10,"cost":1}}}`+"\n", end)
	}
	return sb.String()
}

func BenchmarkTimeSplitReadGrowing(b *testing.B) {
	path := filepath.Join(b.TempDir(), "events.jsonl")
	start := time.Now().Add(-24 * time.Hour)
	noErr(b, os.WriteFile(path, []byte(journalLines(start, 6000)), 0o600))
	f, err := os.OpenFile(path, os.O_APPEND|os.O_WRONLY, 0o600)
	noErr(b, err)
	defer func() { _ = f.Close() }()
	var c timeSplitCache
	ctx := context.Background()
	if _, err := c.read(ctx, path); err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	b.ResetTimer()
	i := 0
	for b.Loop() {
		i++
		if _, err := f.WriteString(journalLines(start.Add(time.Duration(6000+i)*time.Second), 1)); err != nil {
			b.Fatal(err)
		}
		if _, err := c.read(ctx, path); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkSessionStatsScan(b *testing.B) {
	home := filepath.Join(b.TempDir(), ".copilot")
	b.Setenv("COPILOT_HOME", home)
	start := time.Now().Add(-48 * time.Hour)
	body := []byte(journalLines(start, 500))
	for i := range 40 {
		dir := filepath.Join(home, "session-state", fmt.Sprintf("s%d", i))
		noErr(b, os.MkdirAll(dir, 0o700))
		noErr(b, os.WriteFile(filepath.Join(dir, "events.jsonl"), body, 0o600))
	}
	m, _ := benchManager(b, 0, 0)
	ctx := context.Background()
	if _, err := m.SessionStats(ctx); err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		if _, err := m.SessionStats(ctx); err != nil {
			b.Fatal(err)
		}
	}
}

// BenchmarkTurnEvidence reads the evidence of a finished turn with edits in
// a git repository and many shell commands, as a browser rereads it.
func BenchmarkTurnEvidence(b *testing.B) {
	repo := gitRepoFixture(b)
	st, err := store.Open(filepath.Join(b.TempDir(), "sessions.json"))
	noErr(b, err)
	prov := agenttest.NewProvider("fake", allCaps)
	m := NewManager(st, []agentapi.Provider{prov})
	noErr(b, m.Start(context.Background()))
	b.Cleanup(func() { _ = m.Shutdown(context.Background()) })
	p, err := m.AddProject(repo, "")
	noErr(b, err)
	sum, err := m.Create(CreateRequest{Provider: prov.Name(), ProjectID: p.ID})
	noErr(b, err)
	conv := prov.Last()
	patch, _ := json.Marshal("*** Begin Patch\n*** Add File: sub/new file.txt\n+a\n*** Update File: tracked.txt\n@@\n-two\n+three\n*** End Patch")
	conv.EmitTurn(agentapi.TurnWorking, "")
	conv.EmitItem(agentapi.Item{ID: "u", Kind: agentapi.ItemUser, Text: "go"})
	for i := range 200 {
		conv.EmitItem(agentapi.Item{ID: fmt.Sprintf("c%d", i), Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: "bash", Status: agentapi.ToolCompleted, Input: `{"command":"go test ./..."}`, Output: "ok\tpkg\t0.1s\n"}})
	}
	conv.EmitItem(agentapi.Item{ID: "p", Kind: agentapi.ItemTool, Tool: &agentapi.ToolCall{Name: "apply_patch", Status: agentapi.ToolCompleted, Input: string(patch)}})
	conv.EmitItem(agentapi.Item{ID: "a", Kind: agentapi.ItemAssistant, Text: "Done. The tests pass."})
	conv.EmitTurn(agentapi.TurnCompleted, "")
	ev, err := m.TurnEvidence(context.Background(), sum.ID, time.Time{}, time.Time{})
	noErr(b, err)
	if len(ev.Files) != 2 || len(ev.Checks) == 0 {
		b.Fatalf("evidence = %+v", ev)
	}
	// Past the files' racy window, as a reread after the turn is.
	time.Sleep(2 * racyStamp)
	b.ReportAllocs()
	b.ResetTimer()
	for b.Loop() {
		if _, err := m.TurnEvidence(context.Background(), sum.ID, time.Time{}, time.Time{}); err != nil {
			b.Fatal(err)
		}
	}
}
