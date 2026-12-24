package web

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/aiusage-core/adapter/all"
)

// toolRecords writes one tool's records in the tool's own format: head, then
// one line per number. A database is made anew with one row per number.
type toolRecords struct {
	path string
	head string
	line func(n int, at time.Time) string
	db   []string // the tables, when the records are rows and line is an INSERT
	doc  bool     // the lines are the elements of one JSON document
}

func madeUpTools() map[string]toolRecords {
	ms := func(at time.Time) int64 { return at.UnixMilli() }
	stamp := func(at time.Time) string { return at.UTC().Format(time.RFC3339Nano) }
	piLine := func(n int, at time.Time) string {
		return fmt.Sprintf(`{"type":"message","timestamp":%q,"id":"m%d","message":{"role":"assistant","provider":"p","model":"model-pi","timestamp":%d,"usage":{"input":%d,"output":3,"cacheRead":2,"cacheWrite":1,"totalTokens":%d}}}`, stamp(at), n, ms(at), 100+n, 106+n)
	}
	piHead := `{"type":"session","version":3,"timestamp":"2026-10-03T00:00:00Z","id":"s","cwd":"/x"}`
	return map[string]toolRecords{
		"claude-code": {path: ".claude/projects/p/s.jsonl", head: `{"type":"user","message":{"role":"user","content":[]}}`, line: func(n int, at time.Time) string {
			return fmt.Sprintf(`{"type":"assistant","version":"2","timestamp":%q,"sessionId":"s","requestId":"r%d","message":{"id":"m%d","model":"model-claude","usage":{"input_tokens":%d,"output_tokens":7,"cache_read_input_tokens":5}}}`, stamp(at), n, n, 100+n)
		}},
		"codex": {path: ".codex/sessions/s.jsonl", head: `{"type":"turn_context","payload":{"model":"model-codex"}}`, line: func(n int, at time.Time) string {
			return fmt.Sprintf(`{"type":"event_msg","timestamp":%q,"payload":{"type":"token_count","info":{"last_token_usage":{"input_tokens":%d,"cached_input_tokens":60,"output_tokens":9,"total_tokens":%d}}}}`, stamp(at), 100+n, 109+n)
		}},
		"copilot": {path: ".copilot/otel/x.jsonl", head: `{"type":"metric","name":"m","attributes":{}}`, line: func(n int, at time.Time) string {
			return fmt.Sprintf(`{"type":"span","traceId":"t%d","spanId":"s%d","name":"chat x","endTime":[%d,0],"attributes":{"gen_ai.operation.name":"chat","gen_ai.request.model":"model-copilot","gen_ai.conversation.id":"external","gen_ai.usage.input_tokens":%d,"gen_ai.usage.output_tokens":5,"github.copilot.nano_aiu":2000000}}`, n, n, at.Unix(), 100+n)
		}},
		"agy": {path: ".gemini/antigravity-cli/run.jsonl", head: `{"event":"init","conversation_id":"c","init":{"model":"model-agy"}}`, line: func(n int, _ time.Time) string {
			return fmt.Sprintf(`{"event":"result","result":{"conversation_id":"c","status":"SUCCESS","num_turns":%d,"usage":{"input_tokens":%d,"output_tokens":4,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":%d}}}`, n, 100*n, 100*n+4)
		}},
		"dsh": {path: ".dsh/sessions/s/session.jsonl", head: `{"type":"session","version":0,"id":"s","createdAt":1,"cwd":"/x"}`, line: func(n int, at time.Time) string {
			return fmt.Sprintf(`{"type":"assistant/message","seq":%d,"time":%d,"data":{"turn":%d,"step":1,"message":{"role":"assistant","source":{"kind":"model","provider":"p","model":"model-dsh"},"id":"m%d"},"usage":{"inputTokens":%d,"outputTokens":4}}}`, n, ms(at), n, n, 100+n)
		}},
		"reasonix": {path: ".reasonix/stats/2026-10-03.jsonl", line: func(n int, at time.Time) string {
			return fmt.Sprintf(`{"ts":%q,"model":"model-reasonix","source":"cli","prompt":%d,"completion":8,"cache_miss":%d,"total":%d,"requests":1,"usage_source":"executor"}`, stamp(at), 100+n, 100+n, 108+n)
		}},
		"qwen-code": {path: ".qwen/usage/token-usage-2026-10.jsonl", line: func(n int, at time.Time) string {
			return fmt.Sprintf(`{"schemaVersion":1,"id":"id%d","timestamp":%q,"sessionId":"s","model":"model-qwen","source":"main","inputTokens":%d,"outputTokens":2,"cachedTokens":0,"thoughtsTokens":0,"totalTokens":%d}`, n, stamp(at), 100+n, 102+n)
		}},
		"kimi-code": {path: ".kimi-code/sessions/w/session_s/agents/main/wire.jsonl", head: `{"type":"metadata","protocol_version":"1.5","created_at":1}`, line: func(n int, at time.Time) string {
			return fmt.Sprintf(`{"type":"usage.record","time":%d,"model":"model-kimi","usageScope":"turn","usage":{"inputOther":%d,"output":2,"inputCacheRead":0,"inputCacheCreation":0}}`, ms(at), 100+n)
		}},
		"pi":       {path: ".pi/agent/sessions/x/s.jsonl", head: piHead, line: piLine},
		"openclaw": {path: ".openclaw/agents/a/sessions/s.jsonl", head: piHead, line: piLine},
		"cline": {path: ".cline/data/sessions/s/s.messages.json", doc: true, line: func(n int, at time.Time) string {
			return fmt.Sprintf(`{"id":"m%d","role":"assistant","content":[],"ts":%d,"modelInfo":{"id":"model-cline","provider":"p"},"metrics":{"inputTokens":%d,"outputTokens":2,"cacheReadTokens":0,"cacheWriteTokens":0}}`, n, ms(at), 100+n)
		}},
		"opencode": {path: ".local/share/opencode/opencode.db", db: []string{`CREATE TABLE message (id TEXT, session_id TEXT, data TEXT)`}, line: func(n int, at time.Time) string {
			return fmt.Sprintf(`INSERT INTO message VALUES ('m%d','s','{"id":"m%d","role":"assistant","time":{"created":%d,"completed":%d},"sessionID":"s","modelID":"model-opencode","tokens":{"input":%d,"output":6,"total":%d}}')`, n, n, ms(at), ms(at), 100+n, 106+n)
		}},
		"goose": {path: ".local/share/goose/sessions/sessions.db", db: []string{
			`CREATE TABLE sessions (id TEXT PRIMARY KEY, working_dir TEXT, provider_name TEXT)`,
			`CREATE TABLE usage_ledger (id INTEGER PRIMARY KEY, session_id TEXT, created_timestamp INTEGER, model TEXT, input_tokens INTEGER, output_tokens INTEGER, total_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, cost REAL, cost_source TEXT, is_compaction INTEGER DEFAULT 0)`,
		}, line: func(n int, at time.Time) string {
			return fmt.Sprintf(`INSERT INTO usage_ledger (id, session_id, created_timestamp, model, input_tokens, output_tokens, total_tokens) VALUES (%d,'s',%d,'model-goose',%d,3,%d)`, n, at.Unix(), 100+n, 103+n)
		}},
		"hermes": {path: ".hermes/state.db", db: []string{
			`CREATE TABLE sessions (id TEXT PRIMARY KEY, model TEXT, billing_provider TEXT, started_at TEXT, ended_at TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER)`,
		}, line: func(n int, at time.Time) string {
			return fmt.Sprintf(`INSERT INTO sessions VALUES ('s%d','model-hermes','p',%q,%q,%d,4,0,0,0)`, n, stamp(at), stamp(at), 100+n)
		}},
		"crush": {path: ".local/share/crush/x/crush.db", db: []string{
			`CREATE TABLE sessions (id TEXT PRIMARY KEY, parent_session_id TEXT, prompt_tokens INTEGER, completion_tokens INTEGER, cost REAL, created_at INTEGER, updated_at INTEGER)`,
			`CREATE TABLE messages (id TEXT, session_id TEXT, provider TEXT, model TEXT, role TEXT)`,
		}, line: func(n int, at time.Time) string {
			return fmt.Sprintf(`INSERT INTO sessions VALUES ('s%d',NULL,5,5,0.%d5,%d,%d)`, n, n, at.Unix(), at.Unix())
		}},
	}
}

// write puts the records of nums in place of what the tool had, last changed
// at changed.
func (r toolRecords) write(t *testing.T, home string, nums []int, base, changed time.Time) {
	t.Helper()
	path := filepath.Join(home, filepath.FromSlash(r.path))
	noErr(t, os.MkdirAll(filepath.Dir(path), 0o700))
	var lines []string
	if r.head != "" {
		lines = append(lines, r.head)
	}
	for _, n := range nums {
		lines = append(lines, r.line(n, base.Add(time.Duration(n)*time.Minute)))
	}
	switch {
	case r.db != nil:
		_ = os.Remove(path)
		db, err := sql.Open("sqlite", path)
		noErr(t, err)
		for _, stmt := range append(slices.Clone(r.db), lines...) {
			_, err := db.Exec(stmt)
			noErr(t, err)
		}
		noErr(t, db.Close())
	case r.doc:
		noErr(t, os.WriteFile(path, []byte(`{"version":1,"sessionId":"s","messages":[`+strings.Join(lines, ",")+`]}`), 0o600))
	default:
		noErr(t, os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o600))
	}
	noErr(t, os.Chtimes(path, changed, changed))
}

// withoutToolRoots keeps discovery inside the test's home.
func withoutToolRoots(t *testing.T) {
	t.Helper()
	for _, name := range []string{"CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_OTEL_FILE_EXPORTER_PATH", "OPENCODE_DATA_DIR", "XDG_DATA_HOME", "HERMES_HOME", "CLINE_DIR", "CLINE_DATA_DIR", "CLINE_SESSION_DATA_DIR", "CLINE_DB_DATA_DIR",
		"CRUSH_GLOBAL_DATA", "DSH_HOME", "GOOSE_PATH_ROOT", "KIMI_CODE_HOME", "KIMI_CODE_DATA_DIR", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "OPENCLAW_STATE_DIR", "OPENCLAW_HOME", "OPENCLAW_AGENT_DIR", "OPENCLAW_CONFIG_PATH", "OPENCLAW_PROFILE",
		"QWEN_RUNTIME_DIR", "QWEN_HOME", "REASONIX_STATE_HOME", "REASONIX_HOME"} {
		t.Setenv(name, "")
		noErr(t, os.Unsetenv(name))
	}
}

// uam's readers show the totals the library's do, for every tool, while its
// records come, stay, grow, are cut, replaced and removed, and after a restart.
func TestHarnessTotalsAreTheLibrarys(t *testing.T) {
	withoutToolRoots(t)
	base := time.Now().Add(-6 * time.Hour) // Antigravity's counters have no time of their own
	mine, myLedger := harnessTestManager(t, base)
	library, itsLedger := harnessTestManager(t, base)
	home := mine.usageHome
	library.usageHome = home
	library.harness.adapters = all.Default()
	now := func() time.Time { return base.Add(6 * time.Hour) }
	mine.now, library.now = now, now

	tools := madeUpTools()
	noErr(t, os.MkdirAll(filepath.Join(home, ".local/share/crush"), 0o700))
	noErr(t, os.WriteFile(filepath.Join(home, ".local/share/crush/projects.json"), fmt.Appendf(nil, `{"projects":[{"path":%q,"data_dir":%q}]}`, home, filepath.Join(home, ".local/share/crush/x")), 0o600))
	// What uam does not open at all: an export from before its boundary, and
	// a session's journal.
	before := tools["copilot"]
	before.path = ".copilot/otel/before.jsonl"
	before.write(t, home, []int{-300, -200}, base, base.Add(-2*time.Hour))
	noErr(t, os.MkdirAll(filepath.Join(home, ".copilot/session-state/s"), 0o700))
	noErr(t, os.WriteFile(filepath.Join(home, ".copilot/session-state/s/events.jsonl"), []byte(`{"type":"skill.invoked","id":"1","data":{"name":"x"}}`), 0o600))

	step := 0
	var last map[string]TokenPeriod
	check := func(what string, moves bool) {
		t.Helper()
		mine.readHarnessUsage(myLedger)
		library.readHarnessUsage(itsLedger)
		got, want := mine.TokenUsage(), library.TokenUsage()
		if !reflect.DeepEqual(got.Periods, want.Periods) || got.Collection.Status != want.Collection.Status {
			t.Errorf("%s: %s %+v\nthe library: %s %+v", what, got.Collection.Status, got.Periods["lifetime"], want.Collection.Status, want.Periods["lifetime"])
		}
		if moves == reflect.DeepEqual(got.Periods, last) {
			t.Errorf("%s: totals moved = %t", what, !moves)
		}
		last = got.Periods
	}
	write := func(nums ...int) {
		step++
		for _, r := range tools {
			r.write(t, home, nums, base, base.Add(time.Duration(step)*time.Minute+5*time.Hour))
		}
	}
	write(1, 2, 3)
	check("first", true)
	seen := map[string]bool{}
	for _, m := range last["lifetime"].Models {
		if m.Total > 0 || m.CostUSD != nil {
			seen[m.Provider] = true
		}
	}
	for id := range tools {
		if !seen[id] {
			t.Errorf("the made-up records of %s count nothing", id)
		}
	}
	check("nothing changed", false)
	write(1, 2, 3, 4, 5)
	check("grown", true)
	write(1, 2)
	check("cut", true) // a running counter that fell starts again
	write(6, 7, 8, 9)
	check("replaced", true)
	mine.harness.adapters = mine.harnessAdapters()
	library.harness.adapters = all.Default()
	check("restarted", false)
	for _, r := range tools {
		noErr(t, os.Remove(filepath.Join(home, filepath.FromSlash(r.path))))
	}
	check("removed", false)
	write(10, 11)
	check("new again", true)
	noErr(t, os.WriteFile(filepath.Join(home, ".claude/projects/p/other.jsonl"), []byte(`{"kind":"x"}`+"\n"), 0o600))
	for range 2 {
		if check("another format", false); last == nil || mine.TokenUsage().Collection.Status != "partial" {
			t.Error("a file of another format is not reported")
		}
	}
}
