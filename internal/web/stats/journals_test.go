package stats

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
	"testing"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func noErr(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// journal writes one session's journal under home and returns its path.
func journal(t *testing.T, home, id string, lines ...string) string {
	t.Helper()
	path := filepath.Join(home, id, "events.jsonl")
	noErr(t, os.MkdirAll(filepath.Dir(path), 0o700))
	noErr(t, os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o600))
	return path
}

func cacheIn(home string) string { return filepath.Join(home, "counts.cache") }

// count counts the journals under home as of now, and keeps the counts in the
// cache there.
func count(t *testing.T, home string, now time.Time) *Counts {
	t.Helper()
	paths, err := filepath.Glob(filepath.Join(home, "*", "events.jsonl"))
	noErr(t, err)
	got, err := Count(context.Background(), paths, cacheIn(home), now)
	noErr(t, err)
	noErr(t, got.SaveCache())
	return got
}

func rowMap(list []Stat) map[string]string {
	out := map[string]string{}
	for _, s := range list {
		out[s.Key] = s.Value
	}
	return out
}

// text is every row of c, as a summary has it.
func text(c *Counts) string {
	var b strings.Builder
	for _, s := range slices.Concat(c.All, c.Recent) {
		b.WriteString(s.Key + "=" + s.Value + "\n")
	}
	return b.String()
}

func assertRows(t *testing.T, rows map[string]string, want map[string]string) {
	t.Helper()
	for key, expected := range want {
		if rows[key] != expected {
			t.Errorf("%s = %q, want %q", key, rows[key], expected)
		}
	}
}

func assertExcludes(t *testing.T, text string, forbidden ...string) {
	t.Helper()
	lower := strings.ToLower(text)
	for _, needle := range forbidden {
		if strings.Contains(lower, strings.ToLower(needle)) {
			t.Fatalf("it holds %q:\n%s", needle, text)
		}
	}
}

// Session errors are also counted by kind. The rows come from the fixed list:
// a category outside it is "other", and no error text reaches the file.
func TestCountsErrorsByKind(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	journal(t, home, "a",
		`{"type":"session.error","timestamp":"2026-10-03T09:00:01Z","data":{"errorType":"rate_limit","errorCode":"secret_code","message":"secret text /home/secret"}}`,
		`{"type":"session.error","timestamp":"2026-10-03T09:00:02Z","data":{"errorType":"rate_limit","message":"secret again"}}`,
		`{"type":"session.error","timestamp":"2026-10-03T09:00:03Z","data":{"errorType":"authentication","message":"secret"}}`,
		`{"type":"session.error","timestamp":"2026-10-03T09:00:04Z","data":{"errorType":"brand_new","message":"secret"}}`,
		`{"type":"session.error","timestamp":"2026-10-03T09:00:05Z","data":{"message":"secret"}}`,
	)
	got := count(t, home, time.Now())
	stats := rowMap(got.All)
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
	summary := text(got)
	assertExcludes(t, summary, "secret")
	// Once for all time and once for the last seven days.
	if strings.Count(summary, "friction.session_errors_") != 2*len(agentapi.ErrorKinds) {
		t.Fatalf("the summary holds rows outside the fixed list:\n%s", summary)
	}
}

func TestRoadmapCounts(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	journal(t, home, "c",
		`{"type":"user.message","timestamp":"2026-10-05T10:00:00Z","data":{"content":"secret prompt"}}`,
		`{"type":"assistant.turn_start","timestamp":"2026-10-05T10:00:00Z","data":{"turnId":"0"}}`,
		`{"type":"permission.requested","timestamp":"2026-10-05T10:00:01Z","data":{"requestId":"r1","permissionRequest":{"kind":"shell","fullCommandText":"rm secret-file","intention":"secret intent","canOfferSessionApproval":true}}}`,
		`{"type":"permission.completed","timestamp":"2026-10-05T10:00:03Z","data":{"requestId":"r1","result":{"kind":"approved"}}}`,
		`{"type":"permission.requested","timestamp":"2026-10-05T10:00:04Z","data":{"requestId":"r2","permissionRequest":{"kind":"shell","fullCommandText":"rm secret-file"}}}`,
		`{"type":"permission.completed","timestamp":"2026-10-05T10:00:08Z","data":{"requestId":"r2","result":{"kind":"approved"}}}`,
		`{"type":"permission.requested","timestamp":"2026-10-05T10:00:08Z","data":{"requestId":"r3","permissionRequest":{"kind":"shell","fullCommandText":"rm secret-file"}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:02Z","data":{"turnId":"0","toolCallId":"t1","toolName":"bash","arguments":{"command":"gh run view secret"}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:03Z","data":{"turnId":"0","toolCallId":"t2","toolName":"bash","arguments":{"command":"gh run view secret"}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:04Z","data":{"turnId":"0","toolCallId":"t3","toolName":"bash","arguments":{"command":"sleep 30"}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:05Z","data":{"turnId":"0","toolCallId":"t4","toolName":"bash","arguments":{"command":"while true; do date; done"}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:06Z","data":{"turnId":"0","toolCallId":"t5","toolName":"view","arguments":"secret"}}`,
		`{"type":"session.usage_record","timestamp":"2026-10-05T10:00:07Z","data":{"usage":{"model":"m1","initiator":"user","inputTokens":100,"outputTokens":10,"cacheReadTokens":50,"cacheWriteTokens":5,"reasoningTokens":3,"cost":1,"timeToFirstTokenMs":200}}}`,
		`{"type":"session.usage_record","timestamp":"2026-10-05T10:00:08Z","data":{"usage":{"model":"m2","initiator":"sub-agent","inputTokens":40,"outputTokens":4,"cost":0.5,"timeToFirstTokenMs":400}}}`,
		`{"type":"assistant.turn_end","timestamp":"2026-10-05T10:00:10Z","data":{"turnId":"0"}}`,
		`{"type":"assistant.turn_start","timestamp":"2026-10-05T10:00:10Z","data":{"turnId":"1"}}`,
		// The same command again in the next model step of the same prompt.
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:11Z","data":{"turnId":"0","toolCallId":"t7","toolName":"bash","arguments":{"command":"gh run view secret"}}}`,
		`{"type":"assistant.turn_end","timestamp":"2026-10-05T10:00:12Z","data":{"turnId":"1"}}`,
		`{"type":"user.message","timestamp":"2026-10-05T10:00:12Z","data":{"content":"continue","source":"uam-stall-retry"}}`,
		`{"type":"subagent.started","timestamp":"2026-10-05T10:00:13Z","data":{}}`,
		`{"type":"assistant.turn_start","agentId":"a1","timestamp":"2026-10-05T10:00:13Z","data":{"turnId":"0"}}`,
		// A subagent's command is not a repeat of the main agent's.
		`{"type":"tool.execution_start","agentId":"a1","timestamp":"2026-10-05T10:00:13Z","data":{"turnId":"0","toolCallId":"t6","toolName":"bash","arguments":{"command":"sleep 30"}}}`,
		`{"type":"assistant.turn_end","agentId":"a1","timestamp":"2026-10-05T10:00:14Z","data":{"turnId":"0"}}`,
		`{"type":"subagent.completed","timestamp":"2026-10-05T10:00:14Z","data":{}}`,
		`{"type":"session.model_change","timestamp":"2026-10-05T10:00:15Z","data":{"source":"automatic","cause":"rate_limit_auto_switch","newModel":"m3"}}`,
		// A new prompt starts afresh.
		`{"type":"user.message","timestamp":"2026-10-05T10:00:20Z","data":{"content":"secret again"}}`,
		`{"type":"assistant.turn_start","timestamp":"2026-10-05T10:00:20Z","data":{"turnId":"0"}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:20Z","data":{"turnId":"0","toolCallId":"t8","toolName":"bash","arguments":{"command":"gh run view secret"}}}`,
		`{"type":"assistant.turn_end","timestamp":"2026-10-05T10:00:21Z","data":{"turnId":"0"}}`,
	)
	got := count(t, home, time.Now())
	assertRows(t, rowMap(got.All), map[string]string{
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
	})
	assertExcludes(t, text(got), "secret", "gh run")
}

// Owner prompts over 8 KB and the prompt-size p90 leave out a subagent's task
// and a stall continuation; background shells are those started async.
func TestPromptSizesAndBackgroundShells(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	big := strings.Repeat("secret ", 2000)
	journal(t, home, "p",
		`{"type":"user.message","timestamp":"2026-10-05T10:00:00Z","data":{"content":"`+big+`"}}`,
		`{"type":"user.message","timestamp":"2026-10-05T10:00:01Z","data":{"content":"short"}}`,
		`{"type":"user.message","timestamp":"2026-10-05T10:00:02Z","data":{"content":"`+big+`","source":"uam-stall-retry"}}`,
		`{"type":"user.message","agentId":"a1","timestamp":"2026-10-05T10:00:03Z","data":{"content":"`+big+`"}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:04Z","data":{"toolCallId":"t1","toolName":"bash","arguments":{"command":"npm run dev","mode":"async","detach":true}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:05Z","data":{"toolCallId":"t2","toolName":"bash","arguments":{"command":"npm test","mode":"async"}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:06Z","data":{"toolCallId":"t3","toolName":"bash","arguments":{"command":"ls","mode":"sync"}}}`,
	)
	got := count(t, home, time.Now())
	for _, want := range []Stat{{"work.prompts_over_8kb", "1"}, {"work.prompt_bytes_p90", strconv.Itoa(len(big))}, {"polling.background_shells", "2"}, {"scan.skipped", "0"}, {"shell_programs.npm", "2"}} {
		if !slices.Contains(got.All, want) {
			t.Errorf("missing %v in %v", want, got.All)
		}
	}
	assertExcludes(t, text(got), "secret", "run dev", "npm test")
}

// uam's message that keeps the prompt cache active is no prompt of the owner's
// and its answer no turn: not in the counts, the sizes and the days, nor for
// the pause it ends. What its model call cost counts.
func TestAKeptCacheIsNoPromptAndNoTurn(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	line := func(kind, at, data string) string {
		return `{"type":"` + kind + `","timestamp":"` + at + `","data":` + data + `}`
	}
	usage := func(at, initiator string) string {
		return line("session.usage_record", at, `{"usage":{"model":"m","initiator":"`+initiator+`","inputTokens":1000,"cacheReadTokens":990,"copilotUsage":{"totalNanoAiu":2000000000}}}`)
	}
	journal(t, home, "k",
		line("user.message", "2026-12-24T23:50:00Z", `{"content":"go"}`),
		line("assistant.turn_start", "2026-12-24T23:50:01Z", `{}`),
		usage("2026-12-24T23:50:05Z", "user"),
		line("assistant.turn_end", "2026-12-24T23:50:06Z", `{}`),
		usage("2026-12-24T23:55:00Z", "sub-agent"),
		line("user.message", "2026-12-25T00:15:00Z", `{"content":"UAM kept the cache active","source":"uam-keep-cache"}`),
		line("assistant.turn_start", "2026-12-25T00:15:00Z", `{}`),
		usage("2026-12-25T00:15:01Z", "user"),
		line("assistant.turn_end", "2026-12-25T00:15:30Z", `{}`),
		line("assistant.turn_start", "2026-12-25T00:16:00Z", `{}`),
		usage("2026-12-25T00:16:01Z", "user"),
		line("assistant.turn_end", "2026-12-25T00:16:05Z", `{}`),
	)
	got := count(t, home, time.Now())
	assertRows(t, rowMap(got.All), map[string]string{"work.prompts": "1", "work.prompt_bytes_p90": "2", "activity.stall_retries": "0",
		"work.turns": "2", "turns.completed": "2", "turns.p90_s": "5.0", "friction.turns_unfinished": "0", "main.model_calls_per_prompt_p90": "2",
		"pauses.main_after_subagents_calls": "1", "pauses.main_after_prompt_calls": "0", "activity.owner_prompts": "1", "activity.active_days": "1",
		"tokens.total_calls": "4", "tokens.total_ai_units": "8.00"})
}

// The cost counts: each model's cost and AI units, the main agent's model
// calls per prompt (prompts with none recorded left out),
// and web_fetch failures by class with retries of a blocked host (not one
// that only answered 404). No host or URL reaches the file.
func TestCostCounts(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	usage := func(at, model, initiator string, cost, nano float64) string {
		return fmt.Sprintf(`{"type":"session.usage_record","timestamp":"2026-10-05T10:00:%sZ","data":{"usage":{"model":%q,"initiator":%q,"cost":%g,"copilotUsage":{"totalNanoAiu":%g}}}}`, at, model, initiator, cost, nano)
	}
	fetch := func(at, id, raw, agent string) string {
		return fmt.Sprintf(`{"type":"tool.execution_start","agentId":%q,"timestamp":"2026-10-05T10:00:%sZ","data":{"toolCallId":%q,"toolName":"web_fetch","arguments":{"url":%q}}}`, agent, at, id, raw)
	}
	failed := func(at, id, message string) string {
		return fmt.Sprintf(`{"type":"tool.execution_complete","timestamp":"2026-10-05T10:00:%sZ","data":{"toolCallId":%q,"success":false,"error":{"message":%q}}}`, at, id, message)
	}
	journal(t, home, "a",
		`{"type":"user.message","timestamp":"2026-10-05T10:00:00Z","data":{"content":"p"}}`,
		usage("01", "opus", "user", 10, 3e9),
		fetch("02", "f1", "https://Blocked.test/news", ""),
		failed("03", "f1", "Error: Failed to fetch https://Blocked.test/news - status code 403"),
		usage("04", "opus", "", 10, 2e9),
		fetch("05", "f2", "https://blocked.test/index", ""),
		failed("06", "f2", "Error: Failed to fetch https://blocked.test/index - status code 429"),
		usage("07", "opus", "", 10, 1e9),
		fetch("08", "f3", "https://slow.test/x", "a1"),
		failed("09", "f3", "TimeoutError: The operation was aborted due to timeout"),
		usage("10", "sol", "sub-agent", 1, 0.5e9),
		fetch("10", "f4", "https://docs.test/wrong", ""),
		failed("10", "f4", "Error: Failed to fetch https://docs.test/wrong - status code 404"),
		fetch("10", "f5", "https://docs.test/right", ""),
		`{"type":"user.message","timestamp":"2026-10-05T10:00:11Z","data":{"content":"p2"}}`,
		usage("12", "opus", "user", 10, 1e9),
	)
	journal(t, home, "b",
		`{"type":"user.message","timestamp":"2026-10-05T10:00:00Z","data":{"content":"p"}}`,
		fetch("01", "g1", "https://blocked.test/other", ""),
		failed("02", "g1", "Error: Failed to fetch https://blocked.test/other - status code 403"),
		// No usage recorded (an older CLI): these prompts are left out.
		`{"type":"user.message","timestamp":"2026-10-05T10:00:03Z","data":{"content":"p2"}}`,
	)
	got := count(t, home, time.Now())
	assertRows(t, rowMap(got.All), map[string]string{
		"model_ai_units.opus":                       "7.00",
		"tokens.total_ai_units":                     "7.50",
		"tokens.subagent_ai_units":                  "0.50",
		"main.model_calls":                          "4",
		"main.model_calls_per_prompt_median":        "1",
		"main.model_calls_per_prompt_p90":           "3",
		"main.tool_calls":                           "5",
		"main.tool_calls_pct":                       "83",
		"main_tools.web_fetch":                      "5",
		"web_fetch.calls":                           "6",
		"web_fetch.failed":                          "5",
		"web_fetch.retries_of_blocked_host":         "1",
		"web_fetch.blocked_hosts":                   "2",
		"web_fetch.blocked_hosts_in_2plus_sessions": "1",
		"web_fetch.failure_status_403":              "2",
		"web_fetch.failure_status_429":              "1",
		"web_fetch.failure_timeout":                 "1",
	})
	assertExcludes(t, text(got), "blocked.test")
}

// The main agent's model calls with tools, and those that did nothing but keep
// the todo list, or but read a subagent: a call beside other work, another
// table, a subagent's call and one without a tool are not among them. No query
// reaches the file.
func TestLoneCalls(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	var lines []string
	// step is one model call of agent and the tools it asked for.
	step := func(agent string, tools ...string) {
		event := func(kind, data string) {
			lines = append(lines, fmt.Sprintf(`{"type":%q,"agentId":%q,"timestamp":"2026-10-05T10:00:%02dZ","data":{%s}}`, kind, agent, len(lines), data))
		}
		event("assistant.turn_start", "")
		for _, tool := range tools {
			event("tool.execution_start", `"turnId":"0",`+tool)
		}
		event("assistant.turn_end", "")
	}
	sql := func(query string) string {
		return fmt.Sprintf(`"toolName":"sql","arguments":{"description":"d","query":%q}`, query)
	}
	done := sql("UPDATE todos SET status = 'done' WHERE id = 'secret'; UPDATE todos SET status = 'in_progress' WHERE id = 'b'")
	read, view := `"toolName":"read_agent","arguments":{"agent_id":"secret"}`, `"toolName":"view"`
	step("", done)
	step("", sql("INSERT INTO Todos (id) VALUES ('a')"), sql("INSERT INTO todo_deps VALUES ('b', 'a')"))
	step("", read, read)
	step("", done, view)
	step("", read, view)
	step("", done, read)
	step("", sql("CREATE TABLE my_todos_list (id TEXT)"))
	step("", `"toolName":"sql","arguments":"todos"`)
	step("", `"toolName":"read_agent","mcpServerName":"other"`)
	step("", view)
	step("")
	step("a1", done)
	step("a1", read)
	// The CLI reads the result of a subagent that ended, also in a step: no call of the model's.
	own := `{"type":"tool.execution_start","timestamp":"2026-10-05T10:00:58Z","data":{` + read + `}}`
	step("", done)
	lines = slices.Insert(lines, len(lines)-1, own)
	step("")
	lines = slices.Insert(lines, len(lines)-1, own)
	journal(t, home, "a", lines...)
	got := count(t, home, time.Now())
	assertRows(t, rowMap(got.All), map[string]string{
		"scan.skipped":               "0",
		"main.calls_with_tools":      "11",
		"main.multi_tool_calls_pct":  "45",
		"main.calls_only_todos":      "3",
		"main.calls_only_read_agent": "1",
	})
	assertExcludes(t, text(got), "secret")
}

// Subagents count by kind and by model. A call after a pause counts by who
// paused, and as cold when the prompt cache had lost the context.
func TestSubagentsAndPausesAreCounted(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	started := func(name string) string {
		return `{"type":"subagent.started","timestamp":"2026-10-01T10:00:00Z","data":{"agentName":"` + name + `"}}`
	}
	call := func(at, agent, model string, input, cached int) string {
		initiator := "agent"
		if agent != "" {
			initiator = "sub-agent"
		}
		return fmt.Sprintf(`{"type":"session.usage_record","timestamp":"2026-10-01T%sZ","agentId":%q,"data":{"usage":{"model":%q,"initiator":%q,"inputTokens":%d,"cacheReadTokens":%d,"copilotUsage":{"totalNanoAiu":2000000000}}}}`, at, agent, model, initiator, input, cached)
	}
	write := func(at, agent string) string {
		return `{"type":"tool.execution_start","timestamp":"2026-10-01T` + at + `Z","data":{"toolCallId":"w` + at + `","toolName":"write_agent","arguments":{"agent_id":"` + agent + `"}}}`
	}
	journal(t, home, "a",
		`{"type":"user.message","timestamp":"2026-10-01T10:00:00Z","data":{}}`,
		started("explore"), started("explore"), started("the-owners-own"),
		call("10:00:00", "", "opus", 1000, 0),
		call("10:00:00", "s1", "luna", 1000, 0),
		call("10:00:00", "s2", "opus", 1000, 0),
		// No pause yet. Then the main agent waited for a command, for the
		// subagents below and for the owner.
		call("10:04:00", "", "opus", 1000, 0),
		call("10:10:00", "", "opus", 1200, 1000),
		// Cold: a subagent after a long command, then one that is continued.
		call("10:10:00", "s1", "luna", 1100, 100),
		write("10:20:00", "s1"),
		call("10:20:01", "s1", "luna", 1200, 0),
		write("10:20:00", "unknown"),
		call("10:20:01", "s2", "opus", 1200, 1000),
		call("10:41:00", "", "opus", 1300, 700),
		`{"type":"user.message","timestamp":"2026-10-01T10:50:00Z","data":{}}`,
		call("10:50:01", "", "opus", 1400, 1300),
	)
	got := count(t, home, time.Now())
	assertRows(t, rowMap(got.All), map[string]string{
		"subagent_kinds.explore":                      "2",
		"subagent_kinds.custom":                       "1",
		"subagent_model_calls.luna":                   "3",
		"subagent_model_calls.opus":                   "2",
		"subagent_model_ai_units.luna":                "6.00",
		"model_calls.opus":                            "7",
		"model_ai_units.opus":                         "14.00",
		"pauses.main_after_command_calls":             "1",
		"pauses.main_after_command_cold_calls":        "0",
		"pauses.main_after_subagents_calls":           "1",
		"pauses.main_after_subagents_minutes_median":  "31",
		"pauses.main_after_subagents_cold_calls":      "1",
		"pauses.main_after_subagents_cold_input":      "600",
		"pauses.main_after_prompt_calls":              "1",
		"pauses.main_after_prompt_cold_calls":         "0",
		"pauses.subagent_after_command_calls":         "2",
		"pauses.subagent_after_command_cold_calls":    "1",
		"pauses.subagent_after_command_cold_input":    "1000",
		"pauses.subagent_after_message_calls":         "1",
		"pauses.subagent_after_message_cold_calls":    "1",
		"pauses.subagent_after_message_cold_input":    "1200",
		"pauses.subagent_after_message_cold_ai_units": "2.00",
	})
	assertExcludes(t, text(got), "the-owners-own")
}

func TestPrefixToolSkillAndViewFailureCounts(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	system := `intro <available_skills>\n<skill><name>alpha</name></skill>\n<skill><name>beta</name></skill>\n</available_skills> outro`
	journal(t, home, "a",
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

	got := count(t, home, time.Now())
	assertRows(t, rowMap(got.All), map[string]string{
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
	})
	// No MCP tool or skill name leaves the journals: not in the summary, not in the cache.
	cache, err := os.ReadFile(cacheIn(home))
	noErr(t, err)
	for _, written := range []string{text(got), string(cache)} {
		assertExcludes(t, written, "jira", "secret_tool", "alpha", "beta")
	}
}

func TestReadsOnlyChangedJournals(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	old := journal(t, home, "old",
		`{"type":"user.message","timestamp":"2026-01-01T10:00:00Z","data":{"content":"p"}}`,
		`{"type":"permission.requested","timestamp":"2026-01-01T10:00:01Z","data":{"requestId":"r","permissionRequest":{"fullCommandText":"ls"}}}`,
		`{"type":"tool.execution_start","timestamp":"2026-01-01T10:00:02Z","data":{"toolCallId":"c1","toolName":"bash","arguments":{"command":"ls"}}}`,
		`{"type":"session.usage_record","timestamp":"2026-01-01T10:00:03Z","data":{"usage":{"model":"m","initiator":"user","inputTokens":10,"cost":1}}}`,
	)
	journal(t, home, "older",
		`{"type":"user.message","timestamp":"2025-12-01T10:00:00Z","data":{"content":"p"}}`,
		`{"type":"permission.requested","timestamp":"2025-12-01T10:00:01Z","data":{"requestId":"r","permissionRequest":{"fullCommandText":"ls"}}}`,
		`{"type":"session.usage_record","timestamp":"2025-12-01T10:00:03Z","data":{"usage":{"model":"m","initiator":"user","inputTokens":5,"cost":2}}}`,
	)
	scan := func() map[string]string {
		t.Helper()
		return rowMap(count(t, home, time.Now()).All)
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
	if first["scan.journals"] != "2" || first["scan.journals_read"] != "2" || first["sessions.first"] != "2025-12-01" || first["tokens.total_input"] != "15" {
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
	journal(t, home, "new", `{"type":"user.message","timestamp":"`+time.Now().Add(-time.Hour).UTC().Format(time.RFC3339Nano)+`","data":{"content":"p"}}`)
	for _, read := range []string{"1", "0"} {
		got := count(t, home, time.Now())
		if recent, last := rowMap(got.All), rowMap(got.Recent); recent["scan.journals"] != "3" || recent["scan.journals_read"] != read || recent["work.prompts"] != "3" || last["work.prompts"] != "1" {
			t.Fatalf("with a recent journal = %v, recent %v", recent, last)
		}
	}

	// Counting every journal afresh gives the cached scan's counts.
	cached := scan()
	noErr(t, os.Remove(cacheIn(home)))
	fresh := scan()
	if fresh["scan.journals_read"] != "3" {
		t.Fatalf("without a cache %s journals were read", fresh["scan.journals_read"])
	}
	if a, b := counts(cached), counts(fresh); !maps.Equal(a, b) {
		t.Fatalf("cached counts differ from a fresh scan:\n%v\n%v", a, b)
	}
}

// A cached journal is read again once its earliest recent event leaves the
// recent window.
func TestRecentCacheExpires(t *testing.T) {
	t.Parallel()
	home := t.TempDir()
	now := time.Now()
	edge := now.Add(-recentWindow + 300*time.Millisecond)
	journal(t, home, "edge", `{"type":"user.message","timestamp":"`+edge.UTC().Format(time.RFC3339Nano)+`","data":{"content":"p"}}`,
		`{"type":"user.message","timestamp":"`+now.Add(-time.Hour).UTC().Format(time.RFC3339Nano)+`","data":{"content":"p"}}`)
	for i, want := range [][2]string{{"1", "2"}, {"1", "1"}} {
		if i == 1 {
			now = edge.Add(recentWindow + 10*time.Millisecond)
		}
		got := count(t, home, now)
		if read, prompts := rowMap(got.All)["scan.journals_read"], rowMap(got.Recent)["work.prompts"]; read != want[0] || prompts != want[1] {
			t.Fatalf("scan %d: read %s, recent prompts %q; want %v", i, read, prompts, want)
		}
	}
}
