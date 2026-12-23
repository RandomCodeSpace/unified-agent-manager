package web

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/aiusage-core/adapter"
	"github.com/RandomCodeSpace/aiusage-core/adapter/all"
	"github.com/RandomCodeSpace/aiusage-core/adapter/claudecode"
	"github.com/RandomCodeSpace/aiusage-core/collect"
	coremodel "github.com/RandomCodeSpace/aiusage-core/model"
	corestore "github.com/RandomCodeSpace/aiusage-core/store"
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

// fixtureReader is a fixtureHarness that goes on from its checkpoint.
type fixtureReader struct{ fixtureHarness }

func (f fixtureReader) CollectIncremental(ctx context.Context, src adapter.Source, cp *coremodel.SourceCheckpoint) (adapter.Observation, error) {
	return f.Adapter.(adapter.Incremental).CollectIncremental(ctx, src, cp)
}

// madeUpTranscripts keeps some transcripts that change as Claude Code's do,
// and as no one should.
type madeUpTranscripts struct {
	t     *testing.T
	r     *rand.Rand
	dir   string
	base  time.Time
	step  int
	made  int
	files map[string][]string
	lines []string // of any file, for a copy in another one
}

func (f *madeUpTranscripts) record() string {
	// New messages all the time, most of them in more than one record.
	f.made++
	n, id := f.r.IntN(1000), f.made/3+f.r.IntN(4)
	at := f.base.Add(time.Duration(n) * time.Second).Format(time.RFC3339Nano)
	usage := fmt.Sprintf(`{"input_tokens":%d,"output_tokens":%d,"cache_creation_input_tokens":%d,"cache_read_input_tokens":3,"output_tokens_details":{"thinking_tokens":2}}`, f.r.IntN(5), f.r.IntN(900), f.r.IntN(3))
	message := fmt.Sprintf(`{"id":"m%d","model":"model-%d","role":"assistant","content":[{"type":"text","text":"x"}],"usage":%s}`, id, id%3, usage)
	switch f.r.IntN(30) {
	case 0:
		return fmt.Sprintf(`{"type":"user","version":"2","timestamp":%q,"message":{"role":"user","content":[{"type":"text","text":"say \"usage\":{ and \"assistant\""}]}}`, at)
	case 1:
		return fmt.Sprintf(`{"type":"assistant","version":"2","timestamp":%q,"message":{"id":"m%d","model":"<synthetic>","usage":%s}}`, at, id, usage)
	case 2: // no message ID: each counts
		return fmt.Sprintf(`{"timestamp":%q,"sessionId":"s","n":%d,"message":{"model":"old","usage":%s}}`, at, n, usage)
	case 3: // a null where none may be
		return fmt.Sprintf(`{"type":"assistant","version":"2","cwd":null,"timestamp":%q,"message":%s}`, at, message)
	case 4: // usage that cannot be read
		return fmt.Sprintf(`{"type":"assistant","version":"2","timestamp":%q,"message":{"id":"m%d","model":"x","usage":{"input_tokens":"many","output_tokens":1}}}`, at, id)
	case 5:
		return fmt.Sprintf(`{"type":"assistant","version":"2","timestamp":%q,"message":{"id":"m%d","model":"x","content":"text","usage":%s}}`, at, id, usage)
	case 6:
		return `{"type":"assistant","broken`
	case 7:
		return fmt.Sprintf(`{"type":"progress","timestamp":%q,"data":{"message":%s}}`, at, message)
	case 8:
		return fmt.Sprintf(`{"type":"assistant","version":"2","message":%s}`, message)
	case 9:
		return fmt.Sprintf(`{"type":"assistant","timestamp":7,"message":%s}`, message)
	case 10:
		return fmt.Sprintf(`{"type":"assistant","version":7,"timestamp":%q,"message":%s}`, at, message)
	case 11:
		return `{"type":"custom-title","title":"x"}`
	case 12:
		return ""
	case 13:
		if len(f.lines) > 0 { // a fork copies what another file has
			return f.lines[len(f.lines)-1-f.r.IntN(min(len(f.lines), 20))]
		}
	case 14: // usage where no usage is
		return fmt.Sprintf(`{"type":"user","version":"2","timestamp":%q,"message":%s}`, at, message)
	case 15:
		return fmt.Sprintf(`{"type":"assistant","version":"2","timestamp":%q,"message":{"model":"x","usage":%s}}`, at, usage)
	case 16:
		return fmt.Sprintf(`{"type":"assistant","timestamp":%q,"message":{"id":"m%d","model":"x","usage":{"output_tokens":4}}}`, at, id)
	case 17:
		return fmt.Sprintf(`{"type":"assistant","version":"2","timestamp":"yesterday","message":%s}`, message)
	case 18:
		return fmt.Sprintf(`{"type":"assistant","version":"2","timestamp":%q}`, at)
	}
	extra := []string{"", `,"isSidechain":true`, `,"costUSD":0.5`, `,"isSidechain":true,"sessionId":"side"`}[f.r.IntN(4)]
	line := fmt.Sprintf(`{"type":"assistant","version":"2","timestamp":%q,"requestId":"r%d"%s,"message":%s}`, at, f.r.IntN(2), extra, message)
	if f.r.IntN(8) == 0 {
		line = strings.Replace(line, `"output_tokens"`, `"speed":"fast","service_tier":7,"output_tokens"`, 1)
	}
	f.lines = append(f.lines, line)
	return line
}

func (f *madeUpTranscripts) save(name string, end string) {
	path := filepath.Join(f.dir, "projects", name)
	noErr(f.t, os.MkdirAll(filepath.Dir(path), 0o700))
	noErr(f.t, os.WriteFile(path, []byte(strings.Join(f.files[name], "\n")+end), 0o600))
	at := f.base.Add(time.Duration(f.step) * time.Second)
	noErr(f.t, os.Chtimes(path, at, at))
}

// change does one thing to one of the files.
func (f *madeUpTranscripts) change() {
	names := []string{"p/a.jsonl", "p/a/subagents/one.jsonl", "p/b.jsonl", "q/c.jsonl", "q/other.jsonl", "p/a/subagents/workflows/w/journal.jsonl"}
	name := names[f.r.IntN(len(names))]
	f.step++
	add := func(n int) {
		for range n {
			f.files[name] = append(f.files[name], f.record())
		}
	}
	switch what := f.r.IntN(12); {
	case what == 0:
		_ = os.Remove(filepath.Join(f.dir, "projects", name))
		delete(f.files, name)
	case what == 1 && len(f.files[name]) > 2:
		f.files[name] = f.files[name][:len(f.files[name])/2]
		f.save(name, "\n")
	case what == 2: // another file, longer or shorter
		f.files[name] = nil
		add(1 + f.r.IntN(30))
		f.save(name, "\n")
	case what == 3 && len(f.files[name]) > 0: // half written, then whole
		line := f.record()
		f.files[name] = append(f.files[name], line[:len(line)/2])
		f.save(name, "")
		f.files[name][len(f.files[name])-1] = line
	case what == 4: // whole, with no line end yet
		add(1)
		f.save(name, "")
	default:
		add(1 + f.r.IntN(6))
		f.save(name, "\n")
	}
}

// Whatever happens to the transcripts, uam's reader and the library's leave
// the same records in the ledger.
func TestClaudeUsageMatchesTheLibrary(t *testing.T) {
	t.Parallel()
	for seed := range uint64(6) {
		t.Run(fmt.Sprint(seed), func(t *testing.T) {
			t.Parallel()
			f := &madeUpTranscripts{t: t, r: rand.New(rand.NewPCG(seed, 1)), dir: t.TempDir(), base: time.Date(2026, 10, 3, 6, 0, 0, 0, time.UTC), files: map[string][]string{}} // #nosec G404 -- made-up records.
			noErr(t, os.MkdirAll(filepath.Join(f.dir, "projects"), 0o700))
			src := adapter.Source{Tool: coremodel.ToolClaudeCode, Class: coremodel.EventLevel, Path: f.dir}
			readers := []adapter.Adapter{newClaudeUsage(&harnessPace{}), claudecode.New()}
			ledgers := make([]*corestore.Ledger, 2)
			for i := range ledgers {
				l, err := corestore.Open(filepath.Join(t.TempDir(), "l.db"))
				noErr(t, err)
				defer func() { _ = l.Close() }()
				ledgers[i] = l
			}
			rows := func(l *corestore.Ledger) []string {
				events, err := l.ListEvents(context.Background(), corestore.Filter{})
				noErr(t, err)
				var out []string
				for _, e := range events {
					e.ID, e.ObservedTime, e.Raw, e.Project = 0, time.Time{}, "", ""
					out = append(out, fmt.Sprintf("%+v", e))
				}
				slices.Sort(out)
				return out
			}
			for pass := range 25 {
				for range 1 + f.r.IntN(4) {
					f.change()
				}
				if pass == 12 { // a restart, and a checkpoint the library wrote
					readers = []adapter.Adapter{newClaudeUsage(&harnessPace{}), claudecode.New()}
					if cp, err := ledgers[1].Checkpoint(context.Background(), src.Tool, src.Path); err == nil && cp != nil {
						_, err = ledgers[0].ApplyEvents(context.Background(), nil, cp)
						noErr(t, err)
					}
				}
				for i, reader := range readers {
					_, err := collect.RunOnce(context.Background(), adapter.NewRegistry(fixtureReader{fixtureHarness{reader, src}}), ledgers[i], adapter.DiscoverConfig{}, collect.WithoutRaw())
					noErr(t, err)
				}
				if got, want := rows(ledgers[0]), rows(ledgers[1]); !slices.Equal(got, want) {
					t.Fatalf("pass %d: %d records, the library has %d; first difference:\n%s", pass, len(got), len(want), firstDifference(got, want))
				}
			}
		})
	}
}

func firstDifference(a, b []string) string {
	for i := range max(len(a), len(b)) {
		if i >= len(a) || i >= len(b) || a[i] != b[i] {
			return strings.Join(slices.Concat(a[min(i, len(a)):min(i+1, len(a))], b[min(i, len(b)):min(i+1, len(b))]), "\n")
		}
	}
	return ""
}

// Only what is new is read: nothing of an unchanged file, the end of one that
// grew, and all of one that is another file now.
func TestClaudeUsageReadsOnlyWhatIsNew(t *testing.T) {
	t.Parallel()
	dir, made := t.TempDir(), madeUpTools()["claude-code"]
	made.path = strings.TrimPrefix(made.path, ".claude/")
	base := time.Date(2026, 10, 3, 6, 0, 0, 0, time.UTC)
	src := adapter.Source{Tool: coremodel.ToolClaudeCode, Path: dir}
	var cp *coremodel.SourceCheckpoint
	read := func(what string, want ...string) {
		t.Helper()
		obs, err := newClaudeUsage(&harnessPace{}).(adapter.Incremental).CollectIncremental(context.Background(), src, cp)
		noErr(t, err)
		var got []string
		for _, e := range obs.Events {
			got = append(got, e.MessageID)
		}
		if !slices.Equal(got, want) {
			t.Fatalf("%s: read %q, want %q", what, got, want)
		}
		if (obs.Checkpoint == nil) != (what == "unchanged") {
			t.Fatalf("%s: checkpoint %+v", what, obs.Checkpoint)
		}
		cp = cmp.Or(obs.Checkpoint, cp)
	}
	write := func(minute int, nums ...int) {
		made.write(t, dir, nums, base, base.Add(time.Duration(minute)*time.Minute))
	}
	write(1, 1, 2)
	read("first", "m1", "m2")
	read("unchanged")
	write(2, 1, 2, 3)
	read("grown", "m3")
	write(3, 1)
	read("cut", "m1")
	write(4, 4, 5, 6)
	read("replaced by a longer file", "m4", "m5", "m6")
	write(5, 4, 5, 7)
	read("the same size", "m4", "m5", "m7")
	noErr(t, os.Remove(filepath.Join(dir, filepath.FromSlash(made.path))))
	read("removed")
	read("unchanged")
}

// A pass that ends early or cannot open a file keeps nothing of what it did not
// read, and a checkpoint of another kind means a reading from the start.
func TestClaudeUsageReadsAgainWhatFailed(t *testing.T) {
	t.Parallel()
	dir, made := t.TempDir(), madeUpTools()["claude-code"]
	made.path = strings.TrimPrefix(made.path, ".claude/")
	base := time.Date(2026, 10, 3, 6, 0, 0, 0, time.UTC)
	made.write(t, dir, []int{1}, base, base)
	src := adapter.Source{Tool: coremodel.ToolClaudeCode, Path: dir}
	reader := newClaudeUsage(&harnessPace{}).(adapter.Incremental)
	ended, end := context.WithCancel(context.Background())
	end()
	if obs, err := reader.CollectIncremental(ended, src, nil); err == nil || obs.Checkpoint != nil {
		t.Fatalf("a pass that ended: %+v, %v", obs, err)
	}
	obs, err := reader.CollectIncremental(context.Background(), src, &coremodel.SourceCheckpoint{State: "[]"})
	if err != nil || len(obs.Events) != 1 || obs.Checkpoint == nil {
		t.Fatalf("another checkpoint: %+v, %v", obs, err)
	}
	if os.Geteuid() == 0 {
		t.Skip("root opens every file")
	}
	locked := filepath.Join(dir, "projects", "p", "locked.jsonl")
	noErr(t, os.WriteFile(locked, []byte(made.line(2, base)+"\n"), 0o000))
	obs, err = reader.CollectIncremental(context.Background(), src, obs.Checkpoint)
	if err == nil || len(obs.Events) != 0 {
		t.Fatalf("a locked file: %+v, %v", obs, err)
	}
	noErr(t, os.Chmod(locked, 0o600))
	if obs, err = reader.CollectIncremental(context.Background(), src, obs.Checkpoint); err != nil || len(obs.Events) != 1 {
		t.Fatalf("no longer locked: %+v, %v", obs, err)
	}
}

// A record longer than the library reads ends the file there, and a file of
// another format counts nothing: both are reported at every pass, not read
// again.
func TestClaudeUsageReportsWhatItCannotRead(t *testing.T) {
	t.Parallel()
	line := madeUpTools()["claude-code"].line
	long := func(size int) string {
		return line(1, time.Now()) + "\n" + `{"type":"user","x":"` + strings.Repeat("x", size) + "\"}\n" + line(2, time.Now()) + "\n"
	}
	for what, content := range map[string]string{
		"too long":       long(claudeLineLimit),
		"much too long":  long(claudeLineLimit + 1<<20),
		"another format": `{"kind":"x"}` + "\n",
	} {
		dir := t.TempDir()
		noErr(t, os.MkdirAll(filepath.Join(dir, "projects"), 0o700))
		path := filepath.Join(dir, "projects", "s.jsonl")
		noErr(t, os.WriteFile(path, []byte(content), 0o600))
		src := adapter.Source{Tool: coremodel.ToolClaudeCode, Path: dir}
		want, wantErr := claudecode.New().Collect(context.Background(), src)
		reader := newClaudeUsage(&harnessPace{}).(adapter.Incremental)
		got, err := reader.CollectIncremental(context.Background(), src, nil)
		if len(got.Events) != len(want.Events) || err == nil || wantErr == nil || got.Checkpoint == nil {
			t.Fatalf("%s: %d events, %v; the library %d, %v", what, len(got.Events), err, len(want.Events), wantErr)
		}
		noErr(t, os.WriteFile(path, []byte(content), 0o600))
		var files map[string]claudeFile
		noErr(t, json.Unmarshal([]byte(got.Checkpoint.State), &files))
		noErr(t, os.Chtimes(path, time.Unix(0, files[path].MTimeNS), time.Unix(0, files[path].MTimeNS)))
		again, err := reader.CollectIncremental(context.Background(), src, got.Checkpoint)
		if err == nil || len(again.Events) != 0 || again.Checkpoint != nil {
			t.Fatalf("%s, unchanged: %d events, %v, checkpoint %v", what, len(again.Events), err, again.Checkpoint)
		}
	}
}
