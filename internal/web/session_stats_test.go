package web

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func newStatsManager(t *testing.T) (*Manager, string) {
	t.Helper()
	home := filepath.Join(t.TempDir(), ".copilot")
	m, _, _ := newTestManager(t)
	m.copilotHome = home
	return m, home
}

func assertStats(t *testing.T, stats map[string]string, want map[string]string) {
	t.Helper()
	for key, expected := range want {
		if stats[key] != expected {
			t.Errorf("%s = %q, want %q", key, stats[key], expected)
		}
	}
}

func assertStatsFileExcludes(t *testing.T, m *Manager, forbidden ...string) string {
	t.Helper()
	text := savedRecord(t, m, filepath.Join(filepath.Dir(m.store.Path()), sessionStatsFile))
	lower := strings.ToLower(text)
	for _, needle := range forbidden {
		if strings.Contains(lower, strings.ToLower(needle)) {
			t.Fatalf("file holds %q:\n%s", needle, text)
		}
	}
	return text
}

func TestSessionStatsCountsJournalsAndWritesKeyValueFile(t *testing.T) {
	t.Parallel()
	m, home := newStatsManager(t)
	statsJournal(t, home, "a",
		`{"type":"session.start","timestamp":"2026-10-01T10:00:00Z","data":{}}`,
		`{"type":"user.message","timestamp":"2026-10-01T10:00:01Z","data":{"content":"secret prompt"}}`,
		`{"type":"assistant.turn_start","timestamp":"2026-10-01T10:00:02Z","data":{}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-01T10:00:03Z","data":{"toolCallId":"c1","toolName":"bash"}}`,
		`{"type":"tool.execution_complete","timestamp":"2026-10-01T10:00:04Z","data":{"toolCallId":"c1","success":false,"result":{"content":"boom"}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-01T10:00:05Z","data":{"toolCallId":"c2","toolName":"view"}}`,
		`{"type":"tool.execution_complete","timestamp":"2026-10-01T10:00:06Z","data":{"toolCallId":"c2","success":true,"result":{"content":"ok"}}}`,
		`{"type":"permission.requested","timestamp":"2026-10-01T10:00:07Z","data":{}}`,
		`{"type":"permission.completed","timestamp":"2026-10-01T10:00:08Z","data":{"result":{"kind":"denied-interactively-by-user"}}}`,
		`{"type":"abort","timestamp":"2026-10-01T10:00:09Z","data":{"reason":"user_initiated"}}`,
		`not json`,
	)
	statsJournal(t, home, "b",
		`{"type":"session.start","timestamp":"2026-10-03T09:00:00Z","data":{}}`,
		`{"type":"session.error","timestamp":"2026-10-03T09:00:01Z","data":{"errorType":"query","message":"secret error"}}`,
	)

	got, err := m.SessionStats(context.Background())
	noErr(t, err)
	assertStats(t, statsMap(got.Stats), map[string]string{
		"scan.skipped":                             "1",
		"sessions.total":                           "2",
		"sessions.with_prompts":                    "1",
		"sessions.first":                           "2026-10-01",
		"sessions.last":                            "2026-10-03",
		"work.prompts":                             "1",
		"work.tool_calls":                          "2",
		"friction.turns_unfinished":                "1",
		"friction.tool_failures":                   "1",
		"friction.tool_failure_pct":                "50",
		"friction.permission_prompts":              "1",
		"aborts.user_initiated":                    "1",
		"errors.query":                             "1",
		"permissions.denied-interactively-by-user": "1",
		"tools.bash":                               "1",
		"tool_failures.bash":                       "1",
	})
	text := assertStatsFileExcludes(t, m, "secret")
	if filepath.Dir(got.Path) != filepath.Dir(m.store.Path()) || !strings.Contains(text, "\nsessions.total=2\n") {
		t.Fatalf("file %s:\n%s", got.Path, text)
	}
}

func TestSessionStatsRecentCountsTheLastSevenDays(t *testing.T) {
	t.Parallel()
	m, home := newStatsManager(t)
	recent := time.Now().Add(-time.Hour).UTC().Format(time.RFC3339Nano)
	statsJournal(t, home, "old",
		`{"type":"user.message","timestamp":"2026-01-01T10:00:00Z","data":{}}`,
		`{"type":"tool.execution_start","timestamp":"2026-01-01T10:00:01Z","data":{"toolCallId":"c1","toolName":"bash"}}`,
	)
	statsJournal(t, home, "both",
		`{"type":"tool.execution_start","timestamp":"2026-01-02T10:00:01Z","data":{"toolCallId":"c1","toolName":"view"}}`,
		`{"type":"user.message","timestamp":"`+recent+`","data":{}}`,
		`{"type":"tool.execution_start","timestamp":"`+recent+`","data":{"toolCallId":"c2","toolName":"bash"}}`,
	)

	got, err := m.SessionStats(context.Background())
	noErr(t, err)
	all, last := statsMap(got.Stats), statsMap(got.Recent)
	for key, want := range map[string][2]string{
		"sessions.total":  {"2", "1"},
		"work.prompts":    {"2", "1"},
		"work.tool_calls": {"3", "1"},
		"tools.bash":      {"2", "1"},
		"tools.view":      {"1", ""},
	} {
		if all[key] != want[0] || last[key] != want[1] {
			t.Errorf("%s = %q all, %q recent; want %q, %q", key, all[key], last[key], want[0], want[1])
		}
	}
	if _, ok := last["uam.settle"]; ok || last["config.threads"] != "" {
		t.Errorf("recent holds uam or config keys: %v", last)
	}
	data, err := os.ReadFile(got.Path)
	noErr(t, err)
	if !strings.Contains(string(data), "\nwork.prompts=2\n") || !strings.Contains(string(data), "\n7d.work.prompts=1\n") || strings.Contains(string(data), "7d.scan.") {
		t.Fatalf("file:\n%s", data)
	}
}

func TestUAMCountsRoundTrip(t *testing.T) {
	t.Parallel()
	m, _ := newStatsManager(t)
	m.count("forks")
	m.count("forks")
	m.countN("trail_notes", 3)
	m.countN("nothing", 0)
	m.count("drawing.save") // older versions' counts
	m.count("fuse_permission")
	m.count("browser_threads")
	m.count("server_browser_failed")
	m.count("server_browser_calls")
	m.counts.save()

	var back uamCounts
	back.load(m.store)
	if len(back.n) != 3 || back.n["server_browser_calls"] != 1 || back.n["forks"] != 2 || back.n["trail_notes"] != 3 {
		t.Fatalf("counts read back = %v", back.n)
	}
	got, err := m.SessionStats(context.Background())
	noErr(t, err)
	if !slices.Contains(got.Stats, SessionStat{"uam.forks", "2"}) || !slices.Contains(got.Stats, SessionStat{"uam.trail_notes", "3"}) {
		t.Fatalf("stats = %v", got.Stats)
	}
}

// The summary holds uam's own counts and configuration, and what the caller adds.
func TestSessionStatsAddsUAMsOwnCounts(t *testing.T) {
	t.Parallel()
	m, _ := newStatsManager(t)
	got, err := m.SessionStats(context.Background(), SessionStat{"config.uam_version", "test"})
	noErr(t, err)
	assertStats(t, statsMap(got.Stats), map[string]string{
		"config.uam_version":      "test",
		"config.threads":          "0",
		"config.suggest_replies":  "on",
		"config.hidden_input":     "off",
		"config.ci_fix_loop":      "off",
		"config.merge_when_green": "off",
		"config.review_feedback":  "off",
		"config.ship":             "off",
		"config.ship_review":      "off",
		"config.routine_events":   "off",
		"config.open_issues":      "off",
		"config.handoff_evidence": "off",
		"uam.routines":            "0",
	})
}

// A turn's prompt cache breaks land in uam's counts by primary reason, with
// the tokens that were cached before them.
func TestUAMCountsCacheBreaks(t *testing.T) {
	t.Parallel()
	m, _ := newStatsManager(t)
	m.countTurn(agentapi.Turn{State: agentapi.TurnCompleted, CacheBreaks: map[string]int{"tools_changed": 2, "ttl=expired\n": 1}, CacheBreakTokens: 1230})
	m.countTurn(agentapi.Turn{State: agentapi.TurnCompleted, CacheBreaks: map[string]int{"tools_changed": 1}, CacheBreakTokens: 70})
	m.countTurn(agentapi.Turn{State: agentapi.TurnCompleted, Reconnects: 2, ModelRetries: map[string]int{"streaming_error": 2}})
	m.countTurn(agentapi.Turn{State: agentapi.TurnCompleted, Reconnects: 1, Stalled: true, ModelRetries: map[string]int{"streaming_error": 1, "rate=limit\n": 1}})
	got, err := m.SessionStats(context.Background())
	noErr(t, err)
	for _, want := range []SessionStat{{"uam.cache_breaks_tools_changed", "3"}, {"uam.cache_breaks_ttl_expired_", "1"}, {"uam.cache_break_frontier_tokens", "1300"}, {"uam.transport_reconnects", "3"}, {"uam.stall_turn_reconnects", "1"}, {"uam.model_retries_streaming_error", "3"}, {"uam.model_retries_rate_limit_", "1"}, {"uam.stall_turn_model_retries", "2"}} {
		if !slices.Contains(got.Stats, want) {
			t.Errorf("stats lack %v: %v", want, got.Stats)
		}
	}
}

// countOf is the Manager's session-stats counter name.
func countOf(m *Manager, name string) int {
	m.counts.mu.Lock()
	defer m.counts.mu.Unlock()
	return m.counts.n[name]
}

// statsJournal writes one session's journal under home and returns its path.
func statsJournal(t *testing.T, home, id string, lines ...string) string {
	t.Helper()
	dir := filepath.Join(home, "session-state", id)
	noErr(t, os.MkdirAll(dir, 0o700))
	path := filepath.Join(dir, "events.jsonl")
	noErr(t, os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o600))
	return path
}

func statsMap(list []SessionStat) map[string]string {
	out := map[string]string{}
	for _, s := range list {
		out[s.Key] = s.Value
	}
	return out
}

func TestLastSessionStatsScansInTheBackgroundOnceAnHour(t *testing.T) {
	t.Parallel()
	m, home := newStatsManager(t)
	statsJournal(t, home, "a", `{"type":"user.message","timestamp":"2026-01-01T10:00:00Z","data":{"content":"p"}}`)
	// ahead moves the Manager's clock; a scan in the background reads it too.
	var ahead atomic.Int64
	m.now = func() time.Time { return time.Now().Add(time.Duration(ahead.Load())) }
	// settled waits for the scan a call started and returns the stored result.
	settled := func() map[string]string {
		t.Helper()
		for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
			if got := m.LastSessionStats(false); !got.Scanning {
				if got.Error != "" {
					t.Fatalf("scan failed: %s", got.Error)
				}
				return statsMap(got.Stats)
			}
		}
		t.Fatal("the scan never ended")
		return nil
	}

	// Nothing stored yet: the call answers at once and scans behind it.
	if got := m.LastSessionStats(false); !got.Scanning || got.Stats == nil || len(got.Stats) != 0 {
		t.Fatalf("first call = %+v", got)
	}
	first := settled()
	if first["work.prompts"] != "1" {
		t.Fatalf("first scan = %v", first)
	}

	// Inside the hour the stored scan is served and no journal is read.
	statsJournal(t, home, "b", `{"type":"user.message","timestamp":"2026-01-02T10:00:00Z","data":{"content":"p"}}`)
	if got := m.LastSessionStats(false); got.Scanning || statsMap(got.Stats)["work.prompts"] != "1" {
		t.Fatalf("inside the hour = scanning %v, %v", got.Scanning, statsMap(got.Stats))
	}

	// Asked for by hand, it scans again.
	if got := m.LastSessionStats(true); !got.Scanning {
		t.Fatal("Scan again started no scan")
	}
	if byHand := settled(); byHand["work.prompts"] != "2" {
		t.Fatalf("scan by hand = %v", byHand)
	}

	// After the hour, opening the page starts the next scan.
	statsJournal(t, home, "c", `{"type":"user.message","timestamp":"2026-01-03T10:00:00Z","data":{"content":"p"}}`)
	ahead.Store(int64(sessionStatsFresh + time.Minute))
	if got := m.LastSessionStats(false); !got.Scanning || statsMap(got.Stats)["work.prompts"] != "2" {
		t.Fatalf("after the hour = scanning %v, %v", got.Scanning, statsMap(got.Stats))
	}
	ahead.Store(0)
	if late := settled(); late["work.prompts"] != "3" {
		t.Fatalf("scan after the hour = %v", late)
	}
}
