package stats

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"crypto/sha1" // #nosec G505 -- the ledger's key of a record without a message ID, not a secret.
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/RandomCodeSpace/aiusage-core/adapter"
	"github.com/RandomCodeSpace/aiusage-core/adapter/claudecode"
	coremodel "github.com/RandomCodeSpace/aiusage-core/model"
)

// claudeUsage reads Claude Code's transcripts, thousands of files that hold
// gigabytes, as one source. The library's adapter builds every record of every
// file again when one of them changed, and reads them all after a start. This
// one reads only what is new: the ledger ignores a message it has, so a new
// one's records are all in the parts not read yet, and the counts are the same.
// It counts tokens only, the one thing usageOnlyStore keeps, and follows the
// library's rules for a record (TestClaudeUsageMatchesTheLibrary).
type claudeUsage struct {
	adapter.Adapter
	rest func(context.Context)
}

// NewClaudeUsage is the reader of Claude Code's usage. It calls rest between two
// pieces of work, so that a long reading gives way to other work; rest is not nil.
func NewClaudeUsage(rest func(context.Context)) adapter.Adapter {
	return claudeUsage{claudecode.New(), rest}
}

// claudeFile is what the source's checkpoint holds of a transcript. The
// library's own checkpoint has only the first two: such a file is read whole
// once, when it changed.
type claudeFile struct {
	Size    int64 `json:"size"`
	MTimeNS int64 `json:"mtime"`
	// Offset is where the next read begins, and Mark the sum of the bytes
	// just before it, which tells a file that grew from another one.
	Offset int64  `json:"offset,omitempty"`
	Mark   uint64 `json:"mark,omitempty"`
	// Partial is set when the file holds usage that cannot be read.
	Partial bool `json:"partial,omitempty"`
}

func (f claudeFile) same(g claudeFile) bool { return f.Size == g.Size && f.MTimeNS == g.MTimeNS }

var errClaudePartial = fmt.Errorf("claude-code: %w: a transcript holds usage that cannot be read", adapter.ErrSourceFormat)

func (a claudeUsage) Collect(ctx context.Context, src adapter.Source) (adapter.Observation, error) {
	return a.CollectIncremental(ctx, src, nil)
}

func (a claudeUsage) CollectIncremental(ctx context.Context, src adapter.Source, cp *coremodel.SourceCheckpoint) (adapter.Observation, error) {
	var before map[string]claudeFile
	if cp != nil && json.Unmarshal([]byte(cp.State), &before) != nil {
		before = nil
	}
	files, paths, err := claudeTranscripts(ctx, filepath.Join(src.Path, "projects"))
	if err != nil {
		return adapter.Observation{}, err
	}
	changed := len(files) != len(before)
	var partial bool
	var failed error
	found := claudeMessages{winners: map[claudeKey]*claudeRecord{}, latest: map[string]claudeKey{}}
	for _, path := range paths {
		file, last := files[path], before[path]
		if _, known := before[path]; !known || !file.same(last) {
			changed = true
			if err := ctx.Err(); err != nil {
				return adapter.Observation{}, err // nothing kept: the next read finds the same
			}
			a.rest(ctx)
			if last, err = a.readFile(ctx, path, file, last, &found); err != nil {
				// It is read again next time, like a file never seen.
				failed = errors.Join(failed, err)
				delete(files, path)
				continue
			}
		}
		files[path] = last
		partial = partial || last.Partial
	}
	if partial {
		failed = errors.Join(failed, errClaudePartial)
	}
	if !changed && cp != nil {
		return adapter.Observation{}, failed
	}
	state, err := json.Marshal(files)
	if err != nil {
		return adapter.Observation{}, err
	}
	return adapter.Observation{Events: found.events(), Checkpoint: &coremodel.SourceCheckpoint{
		Tool: coremodel.ToolClaudeCode, SourcePath: src.Path, State: string(state)}}, failed
}

// claudeTranscripts is every transcript under dir with its size and time, and
// their paths in the order they are read.
func claudeTranscripts(ctx context.Context, dir string) (map[string]claudeFile, []string, error) {
	files, paths := map[string]claudeFile{}, []string(nil)
	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil // skip what cannot be read, keep walking
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if d.IsDir() || !strings.HasSuffix(d.Name(), ".jsonl") || !adapter.WalkEntryIsFile(d, path) {
			return nil
		}
		if d.Name() == "journal.jsonl" && strings.Contains(filepath.ToSlash(strings.TrimPrefix(path, dir)), "/subagents/workflows/") {
			return nil // a workflow's journal, no transcript
		}
		info, err := os.Stat(path)
		if err != nil {
			return nil // gone since the walk listed it
		}
		files[path] = claudeFile{Size: info.Size(), MTimeNS: info.ModTime().UnixNano()}
		paths = append(paths, path)
		return nil
	})
	return files, paths, err
}

const (
	// claudeLineLimit is the longest record read. The library ends a file
	// there, so what follows such a record is not counted.
	claudeLineLimit = 8 << 20
	// claudePiece is how much of a file is read before a rest.
	claudePiece = 8 << 20
	// claudeMarkSize is how many bytes before Offset are summed in Mark.
	claudeMarkSize = 4 << 10
)

// readFile adds the usage records of the transcript at path to found and
// returns what to keep of the file, whose size and time are now. It reads on
// from the last place when the file only grew since, else from the start.
func (a claudeUsage) readFile(ctx context.Context, path string, now, last claudeFile, found *claudeMessages) (claudeFile, error) {
	f, err := os.Open(path) // #nosec G304 -- a transcript found under the owner's Claude Code folder, opened read-only.
	if err != nil {
		return claudeFile{}, fmt.Errorf("claude-code: %w", err)
	}
	defer func() { _ = f.Close() }()
	if last.Offset > 0 && now.Size > last.Size && claudeMark(f, last.Offset) == last.Mark {
		now.Offset, now.Partial = last.Offset, last.Partial
	}
	if _, err := f.Seek(now.Offset, io.SeekStart); err != nil {
		return claudeFile{}, fmt.Errorf("claude-code: %w", err)
	}
	r := bufio.NewReaderSize(f, 256<<10)
	session := strings.TrimSuffix(filepath.Base(path), ".jsonl")
	known, empty, rested := now.Offset > 0, true, now.Offset
	var long []byte
	for {
		line, err := r.ReadSlice('\n')
		if err == bufio.ErrBufferFull {
			if long = append(long, line...); len(long) <= claudeLineLimit {
				continue
			}
			now.Partial, known = true, true
			break
		}
		if err != nil && err != io.EOF {
			return claudeFile{}, fmt.Errorf("claude-code: %w", err)
		}
		size := len(long) + len(line)
		if len(long) > 0 {
			line = append(long, line...)
			long = line[:0]
		}
		if size > claudeLineLimit {
			now.Partial, known = true, true
			break
		}
		ended := err == nil
		// A last line that is not whole yet is not a record.
		if line = bytes.TrimSpace(line); len(line) > 0 && (ended || json.Valid(line)) {
			empty = false
			known = known || claudeRecordKnown(line)
			// Most lines hold no usage: they are not decoded.
			if bytes.Contains(line, claudeUsageMark) || bytes.Contains(line, claudeAssistantMark) {
				record, ok, err := parseClaudeRecord(line, path, session)
				now.Partial = now.Partial || err != nil
				if ok {
					known = true
					found.add(record)
				}
			}
		}
		if !ended {
			// It is read again once the file grows. The ledger ignores a
			// record it has.
			break
		}
		if now.Offset += int64(size); now.Offset-rested > claudePiece {
			a.rest(ctx)
			rested = now.Offset
		}
	}
	if !known {
		// No record of a kind known yet: read it whole when it changes.
		now.Partial, now.Offset = !empty, 0
	}
	if now.Offset > 0 {
		now.Mark = claudeMark(f, now.Offset)
	}
	return now, nil
}

// claudeMark sums the bytes of f just before offset, 0 when they cannot be
// read, which no sum is.
func claudeMark(f *os.File, offset int64) uint64 {
	b := make([]byte, min(offset, claudeMarkSize))
	if _, err := f.ReadAt(b, offset-int64(len(b))); err != nil {
		return 0
	}
	h := fnv.New64a()
	_, _ = h.Write(b)
	return max(h.Sum64(), 1)
}

var (
	claudeUsageMark     = []byte(`"usage":{`)
	claudeAssistantMark = []byte(`"assistant"`)
)

// claudeRecordKnown reports whether line is a record of a kind transcripts
// have, so that a file of another format is not taken for one without usage.
func claudeRecordKnown(line []byte) bool {
	var record struct {
		Type string `json:"type"`
	}
	if json.Unmarshal(line, &record) != nil {
		return false
	}
	switch record.Type {
	case "assistant", "user", "system", "progress", "summary", "file-history-snapshot", "queue-operation":
		return true
	}
	return false
}

// claudeValue tells an absent field from an explicit null.
type claudeValue[T any] struct {
	set, null bool
	v         T
}

func (n *claudeValue[T]) UnmarshalJSON(b []byte) error {
	if n.set = true; string(b) == "null" {
		n.null = true
		return nil
	}
	return json.Unmarshal(b, &n.v)
}

// claudeDetail is an optional field: a value of another kind leaves it empty
// and never costs the record.
type claudeDetail[T any] struct{ v T }

func (d *claudeDetail[T]) UnmarshalJSON(b []byte) error {
	var v T
	if json.Unmarshal(b, &v) == nil {
		d.v = v
	}
	return nil
}

// claudeLine is the part of a transcript record that counts, of an assistant's
// message at the top or of an agent's progress under data. Its fields have the
// kinds the library asks for, since a record with another kind is not counted;
// content is checked for the same reason and nothing of it is kept.
type claudeLine struct {
	Type      string               `json:"type"`
	Timestamp *string              `json:"timestamp"`
	CWD       claudeValue[string]  `json:"cwd"`
	SessionID claudeValue[string]  `json:"sessionId"`
	RequestID claudeValue[string]  `json:"requestId"`
	Sidechain *bool                `json:"isSidechain"`
	APIError  claudeValue[bool]    `json:"isApiErrorMessage"`
	Version   claudeValue[string]  `json:"version"`
	CostUSD   claudeValue[float64] `json:"costUSD"`
	Message   *claudeMessage       `json:"message"`
	Data      *claudeProgress      `json:"data"`
}

type claudeProgress struct {
	Message *claudeMessage `json:"message"`
}

type claudeMessage struct {
	ID      claudeValue[string] `json:"id"`
	Model   claudeValue[string] `json:"model"`
	Usage   *claudeCounts       `json:"usage"`
	Content []struct {
		Type  string `json:"type"`
		ID    string `json:"id"`
		Name  string `json:"name"`
		Input struct {
			Skill string `json:"skill"`
		} `json:"input"`
	} `json:"content"`
}

type claudeCounts struct {
	Input       *int64               `json:"input_tokens"`
	Output      *int64               `json:"output_tokens"`
	CacheWrite  claudeValue[int64]   `json:"cache_creation_input_tokens"`
	CacheRead   claudeValue[int64]   `json:"cache_read_input_tokens"`
	Speed       claudeValue[string]  `json:"speed"`
	ServiceTier claudeDetail[string] `json:"service_tier"`
	Details     claudeDetail[struct {
		Thinking int64 `json:"thinking_tokens"`
	}] `json:"output_tokens_details"`
}

type claudeKey struct{ message, request string }

// claudeRecord is one usage record. One answer is written as several records
// of the same message, and the best of them counts.
type claudeRecord struct {
	event     coremodel.UsageEvent
	sidechain bool
	cost      float64
	speed     bool
}

// better reports whether r counts instead of old: the main conversation's
// before a sidechain's, then more tokens, a higher cost, a known speed.
func (r *claudeRecord) better(old *claudeRecord) bool {
	if r.sidechain != old.sidechain {
		return old.sidechain
	}
	if c := cmp.Or(cmp.Compare(r.event.TotalTokens, old.event.TotalTokens), cmp.Compare(r.cost, old.cost)); c != 0 {
		return c > 0
	}
	return r.speed && !old.speed
}

// parseClaudeRecord decodes one line. ok is false for one that counts nothing,
// and an error means that it should have counted.
func parseClaudeRecord(line []byte, path, session string) (r claudeRecord, ok bool, err error) {
	unreadable := func(what string) (claudeRecord, bool, error) {
		return claudeRecord{}, false, fmt.Errorf("%w: %s", adapter.ErrSourceFormat, what)
	}
	var l claudeLine
	if err := json.Unmarshal(line, &l); err != nil {
		// A record with a version has these fields for sure. The decoder can
		// have stopped before it.
		var v struct {
			Version string `json:"version"`
		}
		var field, version *json.UnmarshalTypeError
		if errors.As(json.Unmarshal(line, &v), &version) && version.Field == "version" {
			return unreadable("version")
		}
		if errors.As(err, &field) && field.Field == "timestamp" || v.Version == "" {
			return claudeRecord{}, false, nil
		}
		return unreadable("record")
	}
	msg, direct := l.Message, l.Data == nil || l.Data.Message == nil
	if msg == nil && !direct {
		msg = l.Data.Message
	}
	if l.Version.v != "" && direct && (l.Type == "assistant" || msg != nil && msg.Usage != nil) {
		switch {
		case l.Type != "assistant" || msg == nil:
			return unreadable("message")
		case strings.TrimSpace(msg.Model.v) == claudeSynthetic:
			return claudeRecord{}, false, nil
		case strings.TrimSpace(msg.ID.v) == "" || strings.TrimSpace(msg.Model.v) == "" || msg.Usage == nil || msg.Usage.Input == nil || msg.Usage.Output == nil:
			return unreadable("usage")
		}
	}
	if msg == nil || msg.Usage == nil {
		return claudeRecord{}, false, nil
	}
	u, model := msg.Usage, strings.TrimSpace(msg.Model.v)
	null := l.CWD.null || l.SessionID.null || l.RequestID.null || l.APIError.null || l.Version.null || l.CostUSD.null ||
		msg.ID.null || msg.Model.null || u.Speed.null || u.CacheWrite.null || u.CacheRead.null
	if null || model == "" || model == claudeSynthetic || l.Timestamp == nil {
		return claudeRecord{}, false, nil
	}
	at, err := time.Parse(time.RFC3339Nano, strings.TrimSpace(*l.Timestamp))
	if err != nil || at.IsZero() {
		return claudeRecord{}, false, nil
	}
	if u.Speed.v == "fast" {
		model += "-fast"
	}
	if strings.TrimSpace(l.SessionID.v) != "" {
		session = l.SessionID.v
	}
	count := func(n *int64) int64 {
		if n == nil {
			return 0
		}
		return adapter.NonNeg(*n)
	}
	e := coremodel.UsageEvent{Tool: coremodel.ToolClaudeCode, Model: model, Provider: coremodel.ProviderAnthropic, ServiceTier: strings.TrimSpace(u.ServiceTier.v),
		SessionID: session, EventTime: at.UTC(), InputTokens: count(u.Input), OutputTokens: count(u.Output), CacheCreationTokens: count(&u.CacheWrite.v), CacheReadTokens: count(&u.CacheRead.v),
		ReasoningTokens: count(&u.Details.v.Thinking), RequestID: l.RequestID.v, MessageID: msg.ID.v, SourcePath: path, Kind: coremodel.KindUsage}
	e.TotalTokens = e.InputTokens + e.OutputTokens + e.CacheCreationTokens + e.CacheReadTokens // output has the reasoning
	e.DedupKey = e.Tool + "|" + e.MessageID
	if e.MessageID == "" {
		e.DedupKey = fmt.Sprintf("%s|%s|%x", e.Tool, path, sha1.Sum(line)) // #nosec G401 -- the key stored records have, not a secret.
	}
	return claudeRecord{event: e, sidechain: l.Sidechain != nil && *l.Sidechain, cost: l.CostUSD.v, speed: u.Speed.set}, true, nil
}

// claudeSynthetic is the model of a message Claude Code wrote itself.
const claudeSynthetic = "<synthetic>"

// claudeMessages keeps the best record of each message. A sidechain repeats a
// message, maybe under another request.
type claudeMessages struct {
	winners map[claudeKey]*claudeRecord
	latest  map[string]claudeKey // message to its last key
	order   []claudeKey
	unnamed []coremodel.UsageEvent // records without a message ID
}

func (m *claudeMessages) add(r claudeRecord) {
	id := r.event.MessageID
	if id == "" {
		m.unnamed = append(m.unnamed, r.event)
		return
	}
	key := claudeKey{id, r.event.RequestID}
	old := m.winners[key]
	if old == nil {
		if last := m.winners[m.latest[id]]; last != nil && (last.sidechain || r.sidechain) {
			key, old = m.latest[id], last
		}
	}
	switch {
	case old == nil:
		m.winners[key], m.latest[id] = &r, key
		m.order = append(m.order, key)
	case r.better(old):
		*old = r
	}
}

func (m *claudeMessages) events() []coremodel.UsageEvent {
	out := make([]coremodel.UsageEvent, 0, len(m.order)+len(m.unnamed))
	for _, key := range m.order {
		out = append(out, m.winners[key].event)
	}
	return append(out, m.unnamed...)
}
