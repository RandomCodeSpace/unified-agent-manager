package web

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
)

// splitLine is one journal line at second s after a fixed start.
func splitLine(s float64, typ, agent, data string) string {
	at := time.Date(2026, 10, 1, 10, 0, 0, 0, time.UTC).Add(time.Duration(s * float64(time.Second)))
	agentField := ""
	if agent != "" {
		agentField = `,"agentId":"` + agent + `"`
	}
	return fmt.Sprintf(`{"type":%q,"timestamp":%q%s,"data":%s}`, typ, at.Format(time.RFC3339Nano), agentField, data)
}

func toolStart(s float64, agent, id, name string) string {
	return splitLine(s, "tool.execution_start", agent, `{"toolCallId":"`+id+`","toolName":"`+name+`","arguments":{"command":"secret"}}`)
}

func toolDone(s float64, agent, id string) string {
	return splitLine(s, "tool.execution_complete", agent, `{"toolCallId":"`+id+`","success":true,"result":{"content":"secret output"}}`)
}

func modelCall(s float64, agent string, ms int) string {
	return splitLine(s, "session.usage_record", agent, fmt.Sprintf(`{"usage":{"model":"m","duration":%d}}`, ms))
}

func readSplit(t *testing.T, lines ...string) TimeSplit {
	t.Helper()
	got, err := readTimeSplit(context.Background(), strings.NewReader(strings.Join(lines, "\n")+"\n"))
	noErr(t, err)
	return got
}

func TestTimeSplitIntervalMath(t *testing.T) {
	t.Parallel()
	got := readSplit(t,
		splitLine(0, "session.start", "", `{}`),
		modelCall(10, "", 10000), // model [0,10]
		toolStart(10, "", "c1", "bash"),
		toolStart(12, "", "c2", "view"), // parallel with c1: counted once
		toolDone(15, "", "c2"),
		toolDone(20, "", "c1"), // local [10,20]
		toolStart(21, "", "c3", "bash"),
		splitLine(21, "permission.requested", "", `{"requestId":"r1","permissionRequest":{"toolCallId":"c3"}}`),
		splitLine(31, "permission.completed", "", `{"requestId":"r1","toolCallId":"c3","result":{"kind":"approved"}}`),
		toolDone(33, "", "c3"), // local [31,33], waiting [21,31]
		toolStart(34, "", "c4", "ask_user"),
		toolDone(40, "", "c4"), // waiting [34,40]
		toolStart(41, "", "c5", "task"),
		modelCall(50, "a1", 5000), // subagent model [45,50]
		toolStart(50, "a1", "c1", "bash"),
		toolDone(53, "a1", "c1"), // local [50,53]
		toolStart(60, "", "c6", "bash"),
		modelCall(64, "a1", 2000), // model [62,64] wins over c6
		toolDone(66, "", "c6"),    // local [60,62] + [64,66]
		toolDone(100, "", "c5"),   // the task tool is its subagent's time
		toolStart(70, "", "c7", "bash"),
		splitLine(75, "session.shutdown", "", `{}`), // c7 ends here: [70,75]
		splitLine(1000, "session.resume", "", `{}`),
		toolDone(1001, "", "c7"), // already ended
		toolStart(1010, "", "c8", "bash"),
		splitLine(1010, "permission.requested", "", `{"requestId":"r2"}`),
		splitLine(1015, "assistant.message", "", `{"content":"secret"}`),
		// The CLI stopped without a shutdown; a new one resumed. The wait and
		// the tool last only to the old CLI's last event: [1010,1015].
		splitLine(2010, "session.resume", "", `{}`),
		toolStart(2020, "", "c9", "bash"),
		toolDone(2021, "", "c9"), // local [2020,2021]
		toolStart(2022, "", "c11", "bash"),
		splitLine(2025, "abort", "", `{"reason":"user_initiated"}`), // c11: [2022,2025]
		toolDone(2026, "", "c11"),
		`not json`,
		toolStart(2030, "", "c10", "bash"),
		splitLine(2032, "assistant.message", "", `{"content":"secret"}`), // the journal ends: c10 [2030,2032]
	)
	model := int64(17000)
	want := TimeSplit{
		ModelMS: &model, ModelCalls: 3,
		LocalMS: (10 + 2 + 3 + 4 + 5 + 1 + 3 + 2) * 1000, LocalRuns: 10,
		WaitingMS: (10 + 6 + 5) * 1000, Waits: 3,
		Tools: []TimeSplitTool{{Name: "bash", MS: (10 + 2 + 3 + 6 + 5 + 0 + 1 + 3 + 2) * 1000, Runs: 9}, {Name: "view", MS: 3000, Runs: 1}},
	}
	if !reflect.DeepEqual(got, want) {
		g, _ := json.Marshal(got)
		w, _ := json.Marshal(want)
		t.Fatalf("got  %s\nwant %s", g, w)
	}
}

func TestTimeSplitModelTimeCountsParallelCallsOnce(t *testing.T) {
	t.Parallel()
	got := readSplit(t,
		modelCall(10, "", 10000),  // main [0,10]
		modelCall(8, "a1", 6000),  // subagent [2,8], inside main's call
		modelCall(14, "a2", 8000), // subagent [6,14], past it
		modelCall(30, "a1", 5000), // [25,30], apart
		toolStart(12, "", "c1", "bash"),
		toolDone(20, "", "c1"), // local [14,20]
	)
	if got.ModelMS == nil || *got.ModelMS != 19000 || got.ModelCalls != 4 || got.LocalMS != 6000 {
		t.Fatalf("got model=%v calls=%d local=%d", got.ModelMS, got.ModelCalls, got.LocalMS)
	}
}

func TestTimeSplitWithoutUsageRecordsReportsLocalOnly(t *testing.T) {
	t.Parallel()
	got := readSplit(t,
		toolStart(0, "", "c1", "bash"),
		toolDone(2, "", "c1"),
	)
	if got.ModelMS != nil || got.ModelCalls != 0 || got.LocalMS != 2000 || got.LocalRuns != 1 {
		t.Fatalf("got %+v", got)
	}
	empty := readSplit(t)
	if empty.ModelMS != nil || empty.LocalMS != 0 || empty.Tools == nil {
		t.Fatalf("empty %+v", empty)
	}
}

// A closed Thread's Usage tokens come from its records: summed over the main
// agent and subagents, each count only where some record reports it.
func TestTimeSplitTotalsTheUsageRecordsTokens(t *testing.T) {
	t.Parallel()
	if got := readSplit(t, modelCall(1, "", 500), toolStart(1, "", "c1", "bash"), toolDone(2, "", "c1")); got.Tokens != nil {
		t.Fatalf("no token counts: tokens=%+v", got.Tokens)
	}
	got := readSplit(t,
		splitLine(1, "session.usage_record", "", `{"usage":{"model":"m","duration":500,"inputTokens":1200,"outputTokens":80,"cacheReadTokens":900}}`),
		splitLine(2, "session.usage_record", "a1", `{"usage":{"model":"m","duration":400,"inputTokens":300,"outputTokens":20,"cacheReadTokens":0}}`),
		splitLine(3, "session.usage_record", "", `{"usage":{"model":"m","duration":100}}`),
	)
	b, err := json.Marshal(got.Tokens)
	if err != nil || string(b) != `{"input":1500,"output":100,"cache_read":900}` || got.ModelCalls != 3 {
		t.Fatalf("tokens=%s calls=%d err=%v", b, got.ModelCalls, err)
	}
}

// A stopped subagent records subagent.completed (or failed) but no completion
// for its running tool: its runs and waits end there, other agents' do not.
func TestTimeSplitEndsAStoppedSubagentsRunsAtItsEnd(t *testing.T) {
	t.Parallel()
	for _, end := range []string{
		splitLine(20, "subagent.completed", "a1", `{"toolCallId":"t1","agentName":"general-purpose","cancelled":true}`),
		splitLine(20, "subagent.failed", "a1", `{"toolCallId":"t1","agentName":"general-purpose","error":"stopped"}`),
	} {
		got := readSplit(t,
			splitLine(0, "session.start", "", `{}`),
			toolStart(5, "", "m1", "bash"), // the main agent's: runs to the journal's end
			toolStart(10, "a1", "c1", "bash"),
			toolStart(10, "a2", "c1", "bash"), // another subagent, same call ID
			splitLine(12, "permission.requested", "a1", `{"requestId":"r1"}`),
			end,                      // a1's c1 ends here: [10,20], its wait [12,20]
			toolDone(25, "a2", "c1"), // [10,25]
			splitLine(100, "assistant.message", "", `{"content":"x"}`), // m1 [5,100]
		)
		want := TimeSplit{
			LocalMS: (95 - 8) * 1000, LocalRuns: 3,
			WaitingMS: 8000, Waits: 1,
			Tools: []TimeSplitTool{{Name: "bash", MS: (2 + 7 + 87) * 1000, Runs: 3}},
		}
		if !reflect.DeepEqual(got, want) {
			g, _ := json.Marshal(got)
			w, _ := json.Marshal(want)
			t.Fatalf("%s\ngot  %s\nwant %s", end, g, w)
		}
	}
}

func compactionStart(s float64) string {
	return splitLine(s, "session.compaction_start", "", `{"trigger":"threshold"}`)
}

// compactionDone completes a compaction; used is its compactionTokensUsed,
// "" for none (nothing to compact).
func compactionDone(s float64, used string) string {
	data := `{"success":false,"error":"Nothing to compact."}`
	if used != "" {
		data = `{"success":true,"compactionTokensUsed":` + used + `}`
	}
	return splitLine(s, "session.compaction_complete", "", data)
}

// Compaction calls a model that session.usage_record never records: its
// duration from its start is model time, else up to its completion, else its
// whole run.
func TestTimeSplitCountsCompactionAsModelTime(t *testing.T) {
	t.Parallel()
	got := readSplit(t,
		compactionStart(0),
		toolStart(1, "", "c1", "bash"),
		toolDone(3, "", "c1"), // inside the compaction's call
		compactionDone(20, `{"model":"gpt-6-luna","duration":4000,"inputTokens":9}`), // [0,4]
	)
	// A CLI that records no model calls has no model time: the compactions
	// alone would understate it. Their time still is not local time.
	if got.ModelMS != nil || got.ModelCalls != 0 || got.LocalMS != 0 || got.LocalRuns != 1 {
		t.Fatalf("without usage records: model=%v calls=%d local=%d", got.ModelMS, got.ModelCalls, got.LocalMS)
	}
	got = readSplit(t,
		splitLine(0, "session.start", "", `{}`),
		modelCall(50, "", 1000), // [49,50]
		compactionStart(0),
		toolStart(17, "", "c1", "bash"),
		toolDone(19, "", "c1"),
		compactionDone(20, `{"model":"gpt-6-luna","duration":4000,"inputTokens":9}`), // [0,4]
		compactionStart(30),
		compactionDone(36, `{"model":"gpt-6-luna"}`), // no duration: [30,36]
		compactionStart(40),
		compactionDone(40.5, ""), // nothing to compact: no model call
	)
	if got.ModelMS == nil || *got.ModelMS != 11000 || got.ModelCalls != 3 || got.LocalMS != 2000 {
		t.Fatalf("with a usage record: model=%v calls=%d local=%d", got.ModelMS, got.ModelCalls, got.LocalMS)
	}
	// With the turns' own calls: overlapping time counts once.
	got = readSplit(t,
		modelCall(10, "", 10000), // [0,10]
		compactionStart(7),
		compactionDone(12, `{"duration":5000}`), // [7,12]
		modelCall(30, "a1", 2000),               // [28,30]
	)
	if got.ModelMS == nil || *got.ModelMS != 14000 || got.ModelCalls != 3 {
		t.Fatalf("with usage records: model=%v calls=%d", got.ModelMS, got.ModelCalls)
	}
	// Only nothing to compact: still no model time recorded.
	if got = readSplit(t, compactionStart(0), compactionDone(1, "")); got.ModelMS != nil || got.ModelCalls != 0 {
		t.Fatalf("nothing compacted: %+v", got)
	}
}

// Automatic compaction runs beside the turn and completes only with it: its
// call is placed at its start, not at the turn's end, and the turn's tools
// after it are local time. Without its start, it ends at its completion; a
// duration past the completion stops there.
func TestTimeSplitPlacesBackgroundCompactionAtItsStart(t *testing.T) {
	t.Parallel()
	got := readSplit(t,
		splitLine(0, "session.start", "", `{}`),
		compactionStart(0),
		modelCall(10, "", 2000), // [8,10], inside the compaction's call
		toolStart(100, "", "c1", "view"),
		toolDone(110, "", "c1"),  // the compaction ended long before
		modelCall(268, "", 1000), // [267,268]
		splitLine(268.788, "assistant.turn_end", "", `{"turnId":"0"}`),
		compactionDone(269.102, `{"model":"gpt-6-luna","duration":16117}`), // [0,16.117]
	)
	if got.ModelMS == nil || *got.ModelMS != 17117 || got.ModelCalls != 3 || got.LocalMS != 10000 {
		t.Fatalf("in the background: model=%v calls=%d local=%d", got.ModelMS, got.ModelCalls, got.LocalMS)
	}
	got = readSplit(t,
		splitLine(0, "session.start", "", `{}`),
		modelCall(1, "", 1000),                  // [0,1]
		compactionDone(20, `{"duration":4000}`), // no start: [16,20]
		compactionStart(30),
		compactionDone(33, `{"duration":5000}`), // past its completion: [30,33]
	)
	if got.ModelMS == nil || *got.ModelMS != 8000 || got.ModelCalls != 3 {
		t.Fatalf("without its start or past its end: model=%v calls=%d", got.ModelMS, got.ModelCalls)
	}
}

func TestTaskTimeSplitRouteReadsJournalAndRefreshesWhenItGrows(t *testing.T) {
	home := filepath.Join(t.TempDir(), ".copilot")
	t.Setenv("COPILOT_HOME", home)
	ts := newTestServer(t, ServerConfig{})
	sum, _ := createSession(t, ts.m, ts.prov)
	path := "/api/sessions/" + sum.ID + "/time-split"
	ts.want(t, http.StatusUnauthorized, http.MethodGet, path, "")
	// No journal yet: nothing recorded.
	if w := ts.do(http.MethodGet, path, "", withCookie(ts)); w.Code != http.StatusOK || w.Body.String() != `{"model_ms":null,"model_calls":0,"local_ms":0,"local_runs":0,"waiting_ms":0,"waits":0,"tools":[]}`+"\n" {
		t.Fatalf("empty=%d %s", w.Code, w.Body)
	}
	dir := filepath.Join(home, "session-state", sum.ConversationID)
	noErr(t, os.MkdirAll(dir, 0o700))
	journal := filepath.Join(dir, "events.jsonl")
	write := func(lines ...string) {
		t.Helper()
		noErr(t, os.WriteFile(journal, []byte(strings.Join(lines, "\n")+"\n"), 0o600))
	}
	write(modelCall(1, "", 1000), toolStart(1, "", "c1", "bash"), toolDone(3, "", "c1"))
	w := ts.do(http.MethodGet, path, "", withCookie(ts))
	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"model_ms":1000,"model_calls":1,"local_ms":2000`) || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") || strings.Contains(w.Body.String(), "secret") {
		t.Fatalf("route=%d %s", w.Code, w.Body)
	}
	write(modelCall(1, "", 1000), toolStart(1, "", "c1", "bash"), toolDone(3, "", "c1"), toolStart(4, "", "c2", "view"), toolDone(9, "", "c2"))
	if w := ts.do(http.MethodGet, path, "", withCookie(ts)); !strings.Contains(w.Body.String(), `"local_ms":7000,"local_runs":2`) {
		t.Fatalf("grown=%s", w.Body)
	}
}

// A journal read as it grows, a line arriving in two writes, splits as one
// read whole; a rewritten journal is read afresh.
func TestTimeSplitCacheFoldsAGrowingJournal(t *testing.T) {
	t.Parallel()
	path := filepath.Join(t.TempDir(), "events.jsonl")
	lines := []string{
		modelCall(10, "", 10000),
		toolStart(10, "", "c1", "bash"),
		splitLine(12, "permission.requested", "", `{"requestId":"r1"}`),
		splitLine(14, "permission.completed", "", `{"requestId":"r1"}`),
		toolDone(20, "", "c1"),
		splitLine(25, "session.usage_record", "", `{"usage":{"duration":1000,"inputTokens":7}}`),
	}
	var c timeSplitCache
	var written string
	for i, line := range lines {
		for _, part := range []string{line[:len(line)/2], line[len(line)/2:] + "\n"} {
			written += part
			noErr(t, os.WriteFile(path, []byte(written), 0o600))
			got, err := c.read(t.Context(), path)
			noErr(t, err)
			want, err := readTimeSplit(t.Context(), strings.NewReader(written))
			noErr(t, err)
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("after line %d: cached %+v, fresh %+v", i, got, want)
			}
		}
	}
	noErr(t, os.WriteFile(path, []byte(strings.Join(lines[:2], "\n")+"\n"), 0o600))
	got, err := c.read(t.Context(), path)
	noErr(t, err)
	if want := readSplit(t, lines[:2]...); !reflect.DeepEqual(got, want) {
		t.Fatalf("after a rewrite: cached %+v, fresh %+v", got, want)
	}
}
