package stats

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/RandomCodeSpace/aiusage-core/adapter"
	"github.com/RandomCodeSpace/aiusage-core/adapter/claudecode"
	"github.com/RandomCodeSpace/aiusage-core/collect"
	coremodel "github.com/RandomCodeSpace/aiusage-core/model"
	corestore "github.com/RandomCodeSpace/aiusage-core/store"
)

// noRest is a reading that nothing else waits for.
func noRest(context.Context) {}

func transcriptLine(n int, at time.Time) string {
	return fmt.Sprintf(`{"type":"assistant","version":"2","timestamp":%q,"sessionId":"s","requestId":"r%d","message":{"id":"m%d","model":"model-claude","usage":{"input_tokens":%d,"output_tokens":7,"cache_read_input_tokens":5}}}`, at.UTC().Format(time.RFC3339Nano), n, n, 100+n)
}

// writeTranscript puts the records of nums in place of what the transcript under
// dir had, last changed at changed, and returns its path.
func writeTranscript(t *testing.T, dir string, nums []int, base, changed time.Time) string {
	t.Helper()
	path := filepath.Join(dir, "projects", "p", "s.jsonl")
	noErr(t, os.MkdirAll(filepath.Dir(path), 0o700))
	lines := []string{`{"type":"user","message":{"role":"user","content":[]}}`}
	for _, n := range nums {
		lines = append(lines, transcriptLine(n, base.Add(time.Duration(n)*time.Minute)))
	}
	noErr(t, os.WriteFile(path, []byte(strings.Join(lines, "\n")+"\n"), 0o600))
	noErr(t, os.Chtimes(path, changed, changed))
	return path
}

// fixtureReader reads one source and goes on from its checkpoint.
type fixtureReader struct {
	adapter.Adapter
	source adapter.Source
}

func (f fixtureReader) Discover(context.Context, adapter.DiscoverConfig) ([]adapter.Source, error) {
	return []adapter.Source{f.source}, nil
}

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
			readers := []adapter.Adapter{NewClaudeUsage(noRest), claudecode.New()}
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
					readers = []adapter.Adapter{NewClaudeUsage(noRest), claudecode.New()}
					if cp, err := ledgers[1].Checkpoint(context.Background(), src.Tool, src.Path); err == nil && cp != nil {
						_, err = ledgers[0].ApplyEvents(context.Background(), nil, cp)
						noErr(t, err)
					}
				}
				for i, reader := range readers {
					_, err := collect.RunOnce(context.Background(), adapter.NewRegistry(fixtureReader{reader, src}), ledgers[i], adapter.DiscoverConfig{}, collect.WithoutRaw())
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
	dir := t.TempDir()
	base := time.Date(2026, 10, 3, 6, 0, 0, 0, time.UTC)
	src := adapter.Source{Tool: coremodel.ToolClaudeCode, Path: dir}
	var cp *coremodel.SourceCheckpoint
	read := func(what string, want ...string) {
		t.Helper()
		obs, err := NewClaudeUsage(noRest).(adapter.Incremental).CollectIncremental(context.Background(), src, cp)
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
	var path string
	write := func(minute int, nums ...int) {
		path = writeTranscript(t, dir, nums, base, base.Add(time.Duration(minute)*time.Minute))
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
	noErr(t, os.Remove(path))
	read("removed")
	read("unchanged")
}

// A pass that ends early or cannot open a file keeps nothing of what it did not
// read, and a checkpoint of another kind means a reading from the start.
func TestClaudeUsageReadsAgainWhatFailed(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	base := time.Date(2026, 10, 3, 6, 0, 0, 0, time.UTC)
	writeTranscript(t, dir, []int{1}, base, base)
	src := adapter.Source{Tool: coremodel.ToolClaudeCode, Path: dir}
	reader := NewClaudeUsage(noRest).(adapter.Incremental)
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
	noErr(t, os.WriteFile(locked, []byte(transcriptLine(2, base)+"\n"), 0o000))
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
	long := func(size int) string {
		return transcriptLine(1, time.Now()) + "\n" + `{"type":"user","x":"` + strings.Repeat("x", size) + "\"}\n" + transcriptLine(2, time.Now()) + "\n"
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
		reader := NewClaudeUsage(noRest).(adapter.Incremental)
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
