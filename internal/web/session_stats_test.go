package web

import (
	"cmp"
	"context"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func TestSessionStatsCountsJournalsAndWritesKeyValueFile(t *testing.T) {
	home := filepath.Join(t.TempDir(), ".copilot")
	t.Setenv("COPILOT_HOME", home)
	writeJournal := func(id string, lines ...string) {
		t.Helper()
		dir := filepath.Join(home, "session-state", id)
		noErr(t, os.MkdirAll(dir, 0o700))
		noErr(t, os.WriteFile(filepath.Join(dir, "events.jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o600))
	}
	writeJournal("a",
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
	writeJournal("b",
		`{"type":"session.start","timestamp":"2026-10-03T09:00:00Z","data":{}}`,
		`{"type":"session.error","timestamp":"2026-10-03T09:00:01Z","data":{"errorType":"query","message":"secret error"}}`,
	)
	m, _, _ := newTestManager(t)

	got, err := m.SessionStats(context.Background())
	noErr(t, err)
	stats := map[string]string{}
	for _, s := range got.Stats {
		stats[s.Key] = s.Value
	}
	for key, want := range map[string]string{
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
	} {
		if stats[key] != want {
			t.Errorf("%s = %q, want %q", key, stats[key], want)
		}
	}
	data, err := os.ReadFile(got.Path)
	noErr(t, err)
	if filepath.Dir(got.Path) != filepath.Dir(m.store.Path()) || !strings.Contains(string(data), "\nsessions.total=2\n") {
		t.Fatalf("file %s:\n%s", got.Path, data)
	}
	if strings.Contains(string(data), "secret") {
		t.Fatalf("file holds journal text:\n%s", data)
	}
}

// Session errors are also counted by kind. The rows come from the fixed list:
// a category outside it is "other", and no error text reaches the file.
func TestSessionStatsCountsErrorsByKind(t *testing.T) {
	home := filepath.Join(t.TempDir(), ".copilot")
	t.Setenv("COPILOT_HOME", home)
	dir := filepath.Join(home, "session-state", "a")
	noErr(t, os.MkdirAll(dir, 0o700))
	journal := strings.Join([]string{
		`{"type":"session.error","timestamp":"2026-10-03T09:00:01Z","data":{"errorType":"rate_limit","errorCode":"secret_code","message":"secret text /home/secret"}}`,
		`{"type":"session.error","timestamp":"2026-10-03T09:00:02Z","data":{"errorType":"rate_limit","message":"secret again"}}`,
		`{"type":"session.error","timestamp":"2026-10-03T09:00:03Z","data":{"errorType":"authentication","message":"secret"}}`,
		`{"type":"session.error","timestamp":"2026-10-03T09:00:04Z","data":{"errorType":"brand_new","message":"secret"}}`,
		`{"type":"session.error","timestamp":"2026-10-03T09:00:05Z","data":{"message":"secret"}}`,
	}, "\n") + "\n"
	noErr(t, os.WriteFile(filepath.Join(dir, "events.jsonl"), []byte(journal), 0o600))
	m, _, _ := newTestManager(t)
	got, err := m.SessionStats(context.Background())
	noErr(t, err)
	stats := map[string]string{}
	for _, s := range got.Stats {
		stats[s.Key] = s.Value
	}
	want := map[string]string{"friction.session_errors": "5", "friction.session_errors_rate_limit": "2", "friction.session_errors_authentication": "1", "friction.session_errors_other": "2"}
	for _, kind := range agentapi.ErrorKinds {
		key := "friction.session_errors_" + string(kind)
		if stats[key] != cmp.Or(want[key], "0") {
			t.Errorf("%s = %q, want %q", key, stats[key], cmp.Or(want[key], "0"))
		}
	}
	if stats["friction.session_errors"] != "5" {
		t.Errorf("friction.session_errors = %q, want 5", stats["friction.session_errors"])
	}
	data, err := os.ReadFile(got.Path)
	noErr(t, err)
	// Once for all time and once for the last seven days.
	if strings.Contains(string(data), "secret") || strings.Count(string(data), "friction.session_errors_") != 2*len(agentapi.ErrorKinds) {
		t.Fatalf("file holds journal text, or rows outside the fixed list:\n%s", data)
	}
}

func TestSessionStatsRecentCountsTheLastSevenDays(t *testing.T) {
	home := filepath.Join(t.TempDir(), ".copilot")
	t.Setenv("COPILOT_HOME", home)
	recent := time.Now().Add(-time.Hour).UTC().Format(time.RFC3339Nano)
	for id, lines := range map[string][]string{
		"old": {
			`{"type":"user.message","timestamp":"2026-01-01T10:00:00Z","data":{}}`,
			`{"type":"tool.execution_start","timestamp":"2026-01-01T10:00:01Z","data":{"toolCallId":"c1","toolName":"bash"}}`,
		},
		"both": {
			`{"type":"tool.execution_start","timestamp":"2026-01-02T10:00:01Z","data":{"toolCallId":"c1","toolName":"view"}}`,
			`{"type":"user.message","timestamp":"` + recent + `","data":{}}`,
			`{"type":"tool.execution_start","timestamp":"` + recent + `","data":{"toolCallId":"c2","toolName":"bash"}}`,
		},
	} {
		dir := filepath.Join(home, "session-state", id)
		noErr(t, os.MkdirAll(dir, 0o700))
		noErr(t, os.WriteFile(filepath.Join(dir, "events.jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o600))
	}
	m, _, _ := newTestManager(t)

	got, err := m.SessionStats(context.Background())
	noErr(t, err)
	values := func(list []SessionStat) map[string]string {
		out := map[string]string{}
		for _, s := range list {
			out[s.Key] = s.Value
		}
		return out
	}
	all, last := values(got.Stats), values(got.Recent)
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

func TestSessionStatsRoadmapCounts(t *testing.T) {
	home := filepath.Join(t.TempDir(), ".copilot")
	t.Setenv("COPILOT_HOME", home)
	dir := filepath.Join(home, "session-state", "c")
	noErr(t, os.MkdirAll(dir, 0o700))
	lines := []string{
		`{"type":"user.message","timestamp":"2026-10-05T10:00:00Z","data":{"content":"secret prompt"}}`,
		`{"type":"assistant.turn_start","timestamp":"2026-10-05T10:00:00Z","data":{"turnId":"0"}}`,
		`{"type":"permission.requested","timestamp":"2026-10-05T10:00:01Z","data":{"requestId":"r1","permissionRequest":{"kind":"shell","fullCommandText":"rm secret-file","intention":"secret intent","canOfferSessionApproval":true}}}`,
		`{"type":"permission.completed","timestamp":"2026-10-05T10:00:03Z","data":{"requestId":"r1","result":{"kind":"approved"}}}`,
		`{"type":"permission.requested","timestamp":"2026-10-05T10:00:04Z","data":{"requestId":"r2","permissionRequest":{"kind":"shell","fullCommandText":"rm secret-file"}}}`,
		`{"type":"permission.completed","timestamp":"2026-10-05T10:00:08Z","data":{"requestId":"r2","result":{"kind":"approved"}}}`,
		`{"type":"permission.requested","timestamp":"2026-10-05T10:00:08Z","data":{"requestId":"r3","permissionRequest":{"kind":"shell","fullCommandText":"rm secret-file"}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:02Z","data":{"toolCallId":"t1","toolName":"bash","arguments":{"command":"gh run view secret"}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:03Z","data":{"toolCallId":"t2","toolName":"bash","arguments":{"command":"gh run view secret"}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:04Z","data":{"toolCallId":"t3","toolName":"bash","arguments":{"command":"sleep 30"}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:05Z","data":{"toolCallId":"t4","toolName":"bash","arguments":{"command":"while true; do date; done"}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:06Z","data":{"toolCallId":"t5","toolName":"view","arguments":"secret"}}`,
		`{"type":"session.usage_record","timestamp":"2026-10-05T10:00:07Z","data":{"usage":{"model":"m1","initiator":"user","inputTokens":100,"outputTokens":10,"cacheReadTokens":50,"cacheWriteTokens":5,"reasoningTokens":3,"cost":1,"timeToFirstTokenMs":200}}}`,
		`{"type":"session.usage_record","timestamp":"2026-10-05T10:00:08Z","data":{"usage":{"model":"m2","initiator":"sub-agent","inputTokens":40,"outputTokens":4,"cost":0.5,"timeToFirstTokenMs":400}}}`,
		`{"type":"assistant.turn_end","timestamp":"2026-10-05T10:00:10Z","data":{"turnId":"0"}}`,
		`{"type":"assistant.turn_start","timestamp":"2026-10-05T10:00:10Z","data":{"turnId":"1"}}`,
		// The same command again in the next model step of the same prompt.
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:11Z","data":{"toolCallId":"t7","toolName":"bash","arguments":{"command":"gh run view secret"}}}`,
		`{"type":"assistant.turn_end","timestamp":"2026-10-05T10:00:12Z","data":{"turnId":"1"}}`,
		`{"type":"user.message","timestamp":"2026-10-05T10:00:12Z","data":{"content":"continue","source":"uam-stall-retry"}}`,
		`{"type":"subagent.started","timestamp":"2026-10-05T10:00:13Z","data":{}}`,
		`{"type":"assistant.turn_start","agentId":"a1","timestamp":"2026-10-05T10:00:13Z","data":{"turnId":"0"}}`,
		// A subagent's command is not a repeat of the main agent's.
		`{"type":"tool.execution_start","agentId":"a1","timestamp":"2026-10-05T10:00:13Z","data":{"toolCallId":"t6","toolName":"bash","arguments":{"command":"sleep 30"}}}`,
		`{"type":"assistant.turn_end","agentId":"a1","timestamp":"2026-10-05T10:00:14Z","data":{"turnId":"0"}}`,
		`{"type":"subagent.completed","timestamp":"2026-10-05T10:00:14Z","data":{}}`,
		`{"type":"session.model_change","timestamp":"2026-10-05T10:00:15Z","data":{"source":"automatic","cause":"rate_limit_auto_switch","newModel":"m3"}}`,
		// A new prompt starts afresh.
		`{"type":"user.message","timestamp":"2026-10-05T10:00:20Z","data":{"content":"secret again"}}`,
		`{"type":"assistant.turn_start","timestamp":"2026-10-05T10:00:20Z","data":{"turnId":"0"}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:20Z","data":{"toolCallId":"t8","toolName":"bash","arguments":{"command":"gh run view secret"}}}`,
		`{"type":"assistant.turn_end","timestamp":"2026-10-05T10:00:21Z","data":{"turnId":"0"}}`,
	}
	noErr(t, os.WriteFile(filepath.Join(dir, "events.jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o600))
	m, _, _ := newTestManager(t)
	got, err := m.SessionStats(context.Background(), SessionStat{"config.uam_version", "test"})
	noErr(t, err)
	stats := map[string]string{}
	for _, s := range got.Stats {
		stats[s.Key] = s.Value
	}
	for key, want := range map[string]string{
		"approvals.wait_median_s":        "2.0",
		"approvals.wait_p90_s":           "4.0",
		"approvals.wait_total_s":         "6",
		"approvals.session_offer_pct":    "33",
		"approvals.with_intention_pct":   "33",
		"approvals.repeats":              "2",
		"approvals.repeat_pct":           "66",
		"approvals.commands_asked_3x":    "1",
		"polling.shell_calls":            "7",
		"polling.sleep_or_loop":          "3",
		"polling.sleep_or_loop_pct":      "42",
		"polling.same_command_in_prompt": "2",
		"turns.completed":                "4",
		"turns.median_s":                 "1.0",
		"turns.p90_s":                    "10.0",
		"turns.tool_calls_median":        "1",
		"turns.no_tools_pct":             "0",
		"turns.per_prompt_median":        "1",
		"tokens.total_calls":             "2",
		"tokens.total_input":             "140",
		"tokens.total_cost":              "1.50",
		"tokens.user_input":              "100",
		"tokens.user_cache_read":         "50",
		"tokens.user_cache_write":        "5",
		"tokens.user_reasoning":          "3",
		"tokens.subagent_calls":          "1",
		"tokens.subagent_output":         "4",
		"tokens.other_calls":             "0",
		"models.ttfb_median_ms":          "200",
		"models.ttfb_p90_ms":             "400",
		"models.rate_limit_switches":     "1",
		"model_calls.m1":                 "1",
		"model_changes.automatic":        "1",
		"activity.owner_prompts":         "2",
		"activity.active_days":           "1",
		"activity.prompts_per_day":       "2.0",
		"activity.subagents_completed":   "1",
		"activity.stall_retries":         "1",
		"config.uam_version":             "test",
		"config.threads":                 "0",
		"config.suggest_replies":         "on",
		"uam.routines":                   "0",
	} {
		if stats[key] != want {
			t.Errorf("%s = %q, want %q", key, stats[key], want)
		}
	}
	data, err := os.ReadFile(got.Path)
	noErr(t, err)
	if strings.Contains(string(data), "secret") || strings.Contains(string(data), "gh run") {
		t.Fatalf("file holds journal text:\n%s", data)
	}
}

// Owner prompts over 8 KB and the prompt-size p90 leave out a subagent's task
// and a stall continuation; background shells are those started async.
func TestSessionStatsPromptSizesAndBackgroundShells(t *testing.T) {
	home := filepath.Join(t.TempDir(), ".copilot")
	t.Setenv("COPILOT_HOME", home)
	dir := filepath.Join(home, "session-state", "p")
	noErr(t, os.MkdirAll(dir, 0o700))
	big := strings.Repeat("secret ", 2000)
	lines := []string{
		`{"type":"user.message","timestamp":"2026-10-05T10:00:00Z","data":{"content":"` + big + `"}}`,
		`{"type":"user.message","timestamp":"2026-10-05T10:00:01Z","data":{"content":"short"}}`,
		`{"type":"user.message","timestamp":"2026-10-05T10:00:02Z","data":{"content":"` + big + `","source":"uam-stall-retry"}}`,
		`{"type":"user.message","agentId":"a1","timestamp":"2026-10-05T10:00:03Z","data":{"content":"` + big + `"}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:04Z","data":{"toolCallId":"t1","toolName":"bash","arguments":{"command":"npm run dev","mode":"async","detach":true}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:05Z","data":{"toolCallId":"t2","toolName":"bash","arguments":{"command":"npm test","mode":"async"}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:06Z","data":{"toolCallId":"t3","toolName":"bash","arguments":{"command":"ls","mode":"sync"}}}`,
	}
	noErr(t, os.WriteFile(filepath.Join(dir, "events.jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o600))
	m, _, _ := newTestManager(t)
	got, err := m.SessionStats(context.Background())
	noErr(t, err)
	for _, want := range []SessionStat{{"work.prompts_over_8kb", "1"}, {"work.prompt_bytes_p90", strconv.Itoa(len(big))}, {"polling.background_shells", "2"}, {"scan.skipped", "0"}} {
		if !slices.Contains(got.Stats, want) {
			t.Errorf("missing %v in %v", want, got.Stats)
		}
	}
	data, err := os.ReadFile(got.Path)
	noErr(t, err)
	if strings.Contains(string(data), "secret") || strings.Contains(string(data), "npm") {
		t.Fatalf("file holds journal text:\n%s", data)
	}
}

func TestUAMCountsRoundTrip(t *testing.T) {
	t.Setenv("COPILOT_HOME", filepath.Join(t.TempDir(), ".copilot"))
	m, _, _ := newTestManager(t)
	m.count("forks")
	m.count("forks")
	m.countN("trail_notes", 3)
	m.countN("nothing", 0)
	m.counts.save()

	var back uamCounts
	back.loadLocked(m.store)
	if len(back.n) != 2 || back.n["forks"] != 2 || back.n["trail_notes"] != 3 {
		t.Fatalf("counts read back = %v", back.n)
	}
	got, err := m.SessionStats(context.Background())
	noErr(t, err)
	if !slices.Contains(got.Stats, SessionStat{"uam.forks", "2"}) || !slices.Contains(got.Stats, SessionStat{"uam.trail_notes", "3"}) {
		t.Fatalf("stats = %v", got.Stats)
	}
}

// A turn's prompt cache breaks land in uam's counts by primary reason, with
// the tokens that were cached before them.
func TestUAMCountsCacheBreaks(t *testing.T) {
	t.Setenv("COPILOT_HOME", filepath.Join(t.TempDir(), ".copilot"))
	m, _, _ := newTestManager(t)
	m.countTurn(agentapi.Turn{State: agentapi.TurnCompleted, CacheBreaks: map[string]int{"tools_changed": 2, "ttl=expired\n": 1}, CacheBreakTokens: 1230})
	m.countTurn(agentapi.Turn{State: agentapi.TurnCompleted, CacheBreaks: map[string]int{"tools_changed": 1}, CacheBreakTokens: 70})
	m.countTurn(agentapi.Turn{State: agentapi.TurnCompleted})
	got, err := m.SessionStats(context.Background())
	noErr(t, err)
	for _, want := range []SessionStat{{"uam.cache_breaks_tools_changed", "3"}, {"uam.cache_breaks_ttl_expired_", "1"}, {"uam.cache_break_frontier_tokens", "1300"}} {
		if !slices.Contains(got.Stats, want) {
			t.Errorf("stats lack %v: %v", want, got.Stats)
		}
	}
}

// The cost counts: each model's cost and AI units, the main agent's model
// calls per prompt (prompts with none recorded left out) and its tool calls,
// and web_fetch failures by class with retries of a blocked host (not one
// that only answered 404). No host or URL reaches the file.
func TestSessionStatsCostCounts(t *testing.T) {
	home := filepath.Join(t.TempDir(), ".copilot")
	t.Setenv("COPILOT_HOME", home)
	usage := func(at, model, initiator string, cost, nano float64, tools int) string {
		return fmt.Sprintf(`{"type":"session.usage_record","timestamp":"2026-10-05T10:00:%sZ","data":{"usage":{"model":%q,"initiator":%q,"cost":%g,"numToolCalls":%d,"copilotUsage":{"totalNanoAiu":%g}}}}`, at, model, initiator, cost, tools, nano)
	}
	fetch := func(at, id, raw, agent string) string {
		return fmt.Sprintf(`{"type":"tool.execution_start","agentId":%q,"timestamp":"2026-10-05T10:00:%sZ","data":{"toolCallId":%q,"toolName":"web_fetch","arguments":{"url":%q}}}`, agent, at, id, raw)
	}
	failed := func(at, id, message string) string {
		return fmt.Sprintf(`{"type":"tool.execution_complete","timestamp":"2026-10-05T10:00:%sZ","data":{"toolCallId":%q,"success":false,"error":{"message":%q}}}`, at, id, message)
	}
	journals := map[string][]string{
		"a": {
			`{"type":"user.message","timestamp":"2026-10-05T10:00:00Z","data":{"content":"p"}}`,
			usage("01", "opus", "user", 10, 3e9, 2),
			fetch("02", "f1", "https://Blocked.test/news", ""),
			failed("03", "f1", "Error: Failed to fetch https://Blocked.test/news - status code 403"),
			usage("04", "opus", "", 10, 2e9, 1),
			fetch("05", "f2", "https://blocked.test/index", ""),
			failed("06", "f2", "Denied by preToolUse hook: uam fuse: blocked.test/* refused 403"),
			usage("07", "opus", "", 10, 1e9, 0),
			fetch("08", "f3", "https://slow.test/x", "a1"),
			failed("09", "f3", "TimeoutError: The operation was aborted due to timeout"),
			usage("10", "sol", "sub-agent", 1, 0.5e9, 1),
			fetch("10", "f4", "https://docs.test/wrong", ""),
			failed("10", "f4", "Error: Failed to fetch https://docs.test/wrong - status code 404"),
			fetch("10", "f5", "https://docs.test/right", ""),
			`{"type":"user.message","timestamp":"2026-10-05T10:00:11Z","data":{"content":"p2"}}`,
			usage("12", "opus", "user", 10, 1e9, 0),
		},
		"b": {
			`{"type":"user.message","timestamp":"2026-10-05T10:00:00Z","data":{"content":"p"}}`,
			fetch("01", "g1", "https://blocked.test/other", ""),
			failed("02", "g1", "Error: Failed to fetch https://blocked.test/other - status code 403"),
			// No usage recorded (an older CLI): these prompts are left out.
			`{"type":"user.message","timestamp":"2026-10-05T10:00:03Z","data":{"content":"p2"}}`,
		},
	}
	for id, lines := range journals {
		dir := filepath.Join(home, "session-state", id)
		noErr(t, os.MkdirAll(dir, 0o700))
		noErr(t, os.WriteFile(filepath.Join(dir, "events.jsonl"), []byte(strings.Join(lines, "\n")+"\n"), 0o600))
	}
	m, _, _ := newTestManager(t)
	got, err := m.SessionStats(context.Background())
	noErr(t, err)
	stats := map[string]string{}
	for _, s := range got.Stats {
		stats[s.Key] = s.Value
	}
	for key, want := range map[string]string{
		"model_cost.opus":                           "40.00",
		"model_cost.sol":                            "1.00",
		"model_ai_units.opus":                       "7.00",
		"tokens.total_ai_units":                     "7.50",
		"tokens.subagent_ai_units":                  "0.50",
		"main.model_calls":                          "4",
		"main.model_calls_per_prompt_median":        "1",
		"main.model_calls_per_prompt_p90":           "3",
		"main.calls_with_tools":                     "2",
		"main.multi_tool_calls_pct":                 "50",
		"main.tool_calls":                           "5",
		"main.tool_calls_pct":                       "83",
		"main_tools.web_fetch":                      "5",
		"web_fetch.calls":                           "6",
		"web_fetch.failed":                          "5",
		"web_fetch.retries_of_blocked_host":         "1",
		"web_fetch.blocked_hosts":                   "2",
		"web_fetch.blocked_hosts_in_2plus_sessions": "1",
		"web_fetch.failure_status_403":              "2",
		"web_fetch.failure_refused_by_fuse":         "1",
		"web_fetch.failure_timeout":                 "1",
	} {
		if stats[key] != want {
			t.Errorf("%s = %q, want %q", key, stats[key], want)
		}
	}
	data, err := os.ReadFile(got.Path)
	noErr(t, err)
	if strings.Contains(strings.ToLower(string(data)), "blocked.test") {
		t.Fatalf("file holds a host:\n%s", data)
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

func TestSessionStatsPrefixToolSkillAndViewFailureCounts(t *testing.T) {
	home := filepath.Join(t.TempDir(), ".copilot")
	t.Setenv("COPILOT_HOME", home)
	system := `intro <available_skills>\n<skill><name>alpha</name></skill>\n<skill><name>beta</name></skill>\n</available_skills> outro`
	statsJournal(t, home, "a",
		`{"type":"system.message","timestamp":"2026-10-01T10:00:00Z","data":{"role":"system","content":"`+system+`"}}`,
		`{"type":"session.tool_baseline","timestamp":"2026-10-01T10:00:00Z","data":{"model":"m","surface":"responses:capi:search:agent=","tools":[{"name":"bash","deferred":false},{"name":"uam_show_file","deferred":false},{"name":"uam_chart","deferred":false},{"name":"extensions_manage","deferred":true}]}}`,
		`{"type":"user.message","timestamp":"2026-10-01T10:00:01Z","data":{}}`,
		`{"type":"session.usage_record","timestamp":"2026-10-01T10:00:02Z","data":{"usage":{"initiator":"user","inputTokens":20000,"toolTokenCount":9000,"availableToolCount":30}}}`,
		`{"type":"session.usage_record","timestamp":"2026-10-01T10:00:03Z","data":{"usage":{"initiator":"agent","inputTokens":30000,"toolTokenCount":9000,"availableToolCount":30}}}`,
		`{"type":"session.usage_record","timestamp":"2026-10-01T10:00:04Z","agentId":"s1","data":{"usage":{"initiator":"sub-agent","inputTokens":12000,"toolTokenCount":8000,"availableToolCount":28}}}`,
		`{"type":"session.usage_record","timestamp":"2026-10-01T10:00:05Z","agentId":"s1","data":{"usage":{"initiator":"sub-agent","inputTokens":15000,"toolTokenCount":8000,"availableToolCount":28}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-01T10:00:06Z","data":{"toolCallId":"c1","toolName":"uam_show_file"}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-01T10:00:07Z","data":{"toolCallId":"c2","toolName":"view"}}`,
		`{"type":"tool.execution_complete","timestamp":"2026-10-01T10:00:08Z","data":{"toolCallId":"c2","success":false,"error":{"code":"failure","message":"Path does not exist"}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-01T10:00:09Z","data":{"toolCallId":"c3","toolName":"view"}}`,
		`{"type":"tool.execution_complete","timestamp":"2026-10-01T10:00:10Z","data":{"toolCallId":"c3","success":false,"error":{"code":"denied","message":"Permission denied"}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-01T10:00:11Z","data":{"toolCallId":"c4","toolName":"jira-secret_tool","mcpServerName":"jira"}}`,
		`{"type":"tool.execution_complete","timestamp":"2026-10-01T10:00:12Z","data":{"toolCallId":"c4","success":false,"error":{"code":404,"message":"gone"}}}`,
		`{"type":"skill.invoked","timestamp":"2026-10-01T10:00:13Z","data":{"name":"alpha"}}`,
		`{"type":"skill.invoked","timestamp":"2026-10-01T10:00:14Z","data":{"name":"alpha"}}`,
		`{"type":"skill.invoked","timestamp":"2026-10-01T10:00:15Z","data":{"name":"beta"}}`,
	)
	m, _, _ := newTestManager(t)

	got, err := m.SessionStats(context.Background())
	noErr(t, err)
	stats := statsMap(got.Stats)
	for key, want := range map[string]string{
		"scan.skipped":                            "0",
		"prefix.main_tool_tokens_median":          "9000",
		"prefix.main_tools_median":                "30",
		"prefix.main_first_call_input_median":     "20000",
		"prefix.subagent_tool_tokens_median":      "8000",
		"prefix.subagent_tools_median":            "28",
		"prefix.subagent_first_call_input_median": "12000",
		"prefix.system_message_chars_median":      strconv.Itoa(len(strings.ReplaceAll(system, `\n`, "\n"))),
		"prefix.skills_described_median":          "2",
		"prefix.tool_baselines":                   "1",
		"prefix.tool_search_baselines":            "1",
		"prefix.tools_listed_median":              "4",
		"prefix.tools_deferred_median":            "1",
		"skills.loads":                            "3",
		"skills.loaded_distinct":                  "2",
		"view_failures.not_found":                 "1",
		"view_failures.denied":                    "1",
		"tools.view":                              "2",
		"tools.uam_show_file":                     "1",
		"tools.uam_chart":                         "0",
		"tools.mcp_tools":                         "1",
		"tool_failures.mcp_tools":                 "1",
		"main_tools.uam_show_file":                "1",
	} {
		if stats[key] != want {
			t.Errorf("%s = %q, want %q", key, stats[key], want)
		}
	}
	// No MCP tool or skill name leaves the journals: not in the summary, not in the cache.
	for _, file := range []string{sessionStatsFile, sessionStatsCacheFile} {
		data, err := os.ReadFile(filepath.Join(filepath.Dir(got.Path), file))
		noErr(t, err)
		for _, name := range []string{"jira", "secret_tool", "alpha", "beta"} {
			if strings.Contains(string(data), name) {
				t.Errorf("%s holds %q", file, name)
			}
		}
	}
}

func TestSessionStatsReadsOnlyChangedJournals(t *testing.T) {
	home := filepath.Join(t.TempDir(), ".copilot")
	t.Setenv("COPILOT_HOME", home)
	old := statsJournal(t, home, "old",
		`{"type":"user.message","timestamp":"2026-01-01T10:00:00Z","data":{"content":"p"}}`,
		`{"type":"permission.requested","timestamp":"2026-01-01T10:00:01Z","data":{"requestId":"r","permissionRequest":{"fullCommandText":"ls"}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-01-01T10:00:02Z","data":{"toolCallId":"c1","toolName":"bash","arguments":{"command":"ls"}}}`,
		`{"type":"session.usage_record","timestamp":"2026-01-01T10:00:03Z","data":{"usage":{"model":"m","initiator":"user","inputTokens":10,"cost":1}}}`,
	)
	statsJournal(t, home, "older",
		`{"type":"user.message","timestamp":"2025-12-01T10:00:00Z","data":{"content":"p"}}`,
		`{"type":"permission.requested","timestamp":"2025-12-01T10:00:01Z","data":{"requestId":"r","permissionRequest":{"fullCommandText":"ls"}}}`,
		`{"type":"session.usage_record","timestamp":"2025-12-01T10:00:03Z","data":{"usage":{"model":"m","initiator":"user","inputTokens":5,"cost":2}}}`,
	)
	m, _, _ := newTestManager(t)
	scan := func() map[string]string {
		t.Helper()
		got, err := m.SessionStats(context.Background())
		noErr(t, err)
		return statsMap(got.Stats)
	}
	// counts is a scan without the rows that say when and how it was read.
	counts := func(stats map[string]string) map[string]string {
		out := map[string]string{}
		for k, v := range stats {
			if k != "scan.at" && k != "scan.journals_read" {
				out[k] = v
			}
		}
		return out
	}

	first := scan()
	if first["scan.journals"] != "2" || first["scan.journals_read"] != "2" || first["sessions.first"] != "2025-12-01" || first["tokens.total_cost"] != "3.00" {
		t.Fatalf("first scan = %v", first)
	}
	again := scan()
	if again["scan.journals_read"] != "0" {
		t.Fatalf("an unchanged journal was read again: %s read", again["scan.journals_read"])
	}
	if a, b := counts(first), counts(again); !maps.Equal(a, b) {
		t.Fatalf("counts changed without a journal changing:\n%v\n%v", a, b)
	}

	f, err := os.OpenFile(old, os.O_APPEND|os.O_WRONLY, 0o600)
	noErr(t, err)
	if _, err := f.WriteString(`{"type":"tool.execution_start","timestamp":"2026-01-01T10:00:04Z","data":{"toolCallId":"c2","toolName":"view"}}` + "\n"); err != nil {
		t.Fatal(err)
	}
	noErr(t, f.Close())
	grown := scan()
	if grown["scan.journals_read"] != "1" || grown["work.tool_calls"] != "2" || grown["tools.view"] != "1" || grown["approvals.repeats"] != "0" {
		t.Fatalf("after a journal grew = %v", grown)
	}

	// A journal with events in the recent window is read again only once one of them leaves it.
	statsJournal(t, home, "new", `{"type":"user.message","timestamp":"`+time.Now().Add(-time.Hour).UTC().Format(time.RFC3339Nano)+`","data":{"content":"p"}}`)
	for _, read := range []string{"1", "0"} {
		got, err := m.SessionStats(context.Background())
		noErr(t, err)
		if recent, last := statsMap(got.Stats), statsMap(got.Recent); recent["scan.journals"] != "3" || recent["scan.journals_read"] != read || recent["work.prompts"] != "3" || last["work.prompts"] != "1" {
			t.Fatalf("with a recent journal = %v, recent %v", recent, last)
		}
	}

	// Counting every journal afresh gives the cached scan's counts.
	cached := scan()
	noErr(t, os.Remove(filepath.Join(filepath.Dir(m.store.Path()), sessionStatsCacheFile)))
	fresh := scan()
	if fresh["scan.journals_read"] != "3" {
		t.Fatalf("without a cache %s journals were read", fresh["scan.journals_read"])
	}
	if a, b := counts(cached), counts(fresh); !maps.Equal(a, b) {
		t.Fatalf("cached counts differ from a fresh scan:\n%v\n%v", a, b)
	}
}

func TestLastSessionStatsScansInTheBackgroundOnceAnHour(t *testing.T) {
	home := filepath.Join(t.TempDir(), ".copilot")
	t.Setenv("COPILOT_HOME", home)
	statsJournal(t, home, "a", `{"type":"user.message","timestamp":"2026-01-01T10:00:00Z","data":{"content":"p"}}`)
	m, _, _ := newTestManager(t)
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

// A cached journal is read again once its earliest recent event leaves the
// recent window.
func TestSessionStatsRecentCacheExpires(t *testing.T) {
	home := filepath.Join(t.TempDir(), ".copilot")
	t.Setenv("COPILOT_HOME", home)
	edge := time.Now().Add(-sessionStatsRecent + 300*time.Millisecond)
	statsJournal(t, home, "edge", `{"type":"user.message","timestamp":"`+edge.UTC().Format(time.RFC3339Nano)+`","data":{"content":"p"}}`,
		`{"type":"user.message","timestamp":"`+time.Now().Add(-time.Hour).UTC().Format(time.RFC3339Nano)+`","data":{"content":"p"}}`)
	m, _, _ := newTestManager(t)
	for i, want := range [][2]string{{"1", "2"}, {"1", "1"}} {
		if i == 1 {
			time.Sleep(time.Until(edge.Add(sessionStatsRecent + 10*time.Millisecond)))
		}
		got, err := m.SessionStats(context.Background())
		noErr(t, err)
		if read, prompts := statsMap(got.Stats)["scan.journals_read"], statsMap(got.Recent)["work.prompts"]; read != want[0] || prompts != want[1] {
			t.Fatalf("scan %d: read %s, recent prompts %q; want %v", i, read, prompts, want)
		}
	}
}
