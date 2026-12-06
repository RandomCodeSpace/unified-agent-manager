package web

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"sync"
	"time"
)

// Rows kept in TimeSplit.Tools, longest first.
const timeSplitTools = 64

// timeSplitCacheSize bounds the cached splits; a full cache starts over.
const timeSplitCacheSize = 256

// TimeSplit is GET /api/sessions/{id}/time-split: where a Thread's time went,
// read from its Copilot session journal. Model time is the wall time any model
// call was running (main agent and subagents; parallel calls counted once),
// each call spanning its duration up to its record. Compaction counts as a
// model call: session.usage_record never records it, so its time comes from
// its session.compaction_complete; a journal without usage records has no
// model time, compactions or not. Local time is the wall
// time tools ran, parallel runs counted once, without the time spent waiting
// on the owner and without time a model call was running. Waiting time is
// reported apart and is in neither. Tools that only wrap subagents are left
// out: their model calls already count.
type TimeSplit struct {
	// ModelMS is nil when the journal records no model call durations (CLIs
	// before session.usage_record), compactions or not: their time alone
	// would understate it. ModelCalls counts the compactions too, when
	// ModelMS is set.
	ModelMS    *int64 `json:"model_ms"`
	ModelCalls int    `json:"model_calls"`
	LocalMS    int64  `json:"local_ms"`
	LocalRuns  int    `json:"local_runs"`
	WaitingMS  int64  `json:"waiting_ms"`
	// Waits counts permission requests, ask_user questions and elicitations,
	// answered at once or not.
	Waits int `json:"waits"`
	// Tools is each tool's own run time without waiting, longest first; runs
	// overlapping each other or a model call count in full, so the rows may
	// add up to more than LocalMS.
	Tools []TimeSplitTool `json:"tools"`
	// Tokens totals the token counts the journal's session.usage_record
	// events report, main agent and subagents; nil when none reports any.
	// Tools -> Usage shows them once the native metrics are gone (a closed
	// Thread).
	Tokens *TimeSplitTokens `json:"tokens,omitempty"`
}

// TimeSplitTokens is TimeSplit.Tokens; a field is nil when no record reports
// it. Cache reads are part of the input, reasoning part of the output.
type TimeSplitTokens struct {
	Input     *int64 `json:"input,omitempty"`
	Output    *int64 `json:"output,omitempty"`
	CacheRead *int64 `json:"cache_read,omitempty"`
	Reasoning *int64 `json:"reasoning,omitempty"`
}

// TimeSplitTool is one tool's row in TimeSplit.
type TimeSplitTool struct {
	Name string `json:"name"`
	MS   int64  `json:"ms"`
	Runs int    `json:"runs"`
}

// subagentTools run or talk to subagents; their time is the subagents' own.
var subagentTools = map[string]bool{"task": true, "read_agent": true, "write_agent": true, "list_agents": true}

// waitingTools wait on the owner for their whole run.
var waitingTools = map[string]bool{"ask_user": true}

// TaskTimeSplit reads the split from the Thread's journal; it works for
// closed, settled and archived Threads too. A Thread without a journal yet
// has an empty split.
func (m *Manager) TaskTimeSplit(ctx context.Context, id string) (*TimeSplit, error) {
	s, err := m.lookup(id)
	if err != nil {
		return nil, err
	}
	m.mu.Lock()
	dir := m.sessionStateDirLocked(s)
	m.mu.Unlock()
	if dir == "" {
		return &TimeSplit{Tools: []TimeSplitTool{}}, nil
	}
	split, err := m.timeSplits.read(ctx, filepath.Join(dir, "events.jsonl"))
	if errors.Is(err, fs.ErrNotExist) {
		return &TimeSplit{Tools: []TimeSplitTool{}}, nil
	}
	if err != nil {
		return nil, newError(http.StatusInternalServerError, "the Thread's session journal could not be read")
	}
	return &split, nil
}

func (s *Server) handleTaskTimeSplit(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	respond(w, http.StatusOK)(s.m.TaskTimeSplit(r.Context(), r.PathValue("id")))
}

// timeSplitCache keeps each journal's split until its size or modification
// time changes; journals reach several MB. A journal that grew is folded on
// from where the last read stopped, at its last complete line.
type timeSplitCache struct {
	mu      sync.Mutex
	entries map[string]timeSplitEntry
}

type timeSplitEntry struct {
	info  os.FileInfo
	split TimeSplit
	// fold holds the journal's complete lines up to offset; it is never
	// changed once cached.
	fold   splitFold
	offset int64
}

func (c *timeSplitCache) read(ctx context.Context, path string) (TimeSplit, error) {
	f, err := os.Open(path) // #nosec G304 -- a journal under the service's own COPILOT_HOME.
	if err != nil {
		return TimeSplit{}, err
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil {
		return TimeSplit{}, err
	}
	c.mu.Lock()
	e, ok := c.entries[path]
	c.mu.Unlock()
	if ok && e.info.Size() == info.Size() && e.info.ModTime().Equal(info.ModTime()) {
		return e.split, nil
	}
	fold, offset := newSplitFold(), int64(0)
	if ok && os.SameFile(e.info, info) && info.Size() > e.info.Size() {
		if _, err := f.Seek(e.offset, io.SeekStart); err != nil {
			return TimeSplit{}, err
		}
		fold, offset = e.fold.clone(), e.offset
	}
	n, rest, err := fold.read(ctx, io.LimitReader(f, info.Size()-offset))
	if err != nil {
		return TimeSplit{}, err
	}
	entry := timeSplitEntry{info: info, fold: fold, offset: offset + n}
	last := fold.clone()
	last.addLine(rest)
	last.end(last.last)
	entry.split = last.split()
	c.mu.Lock()
	if c.entries == nil || len(c.entries) >= timeSplitCacheSize {
		c.entries = map[string]timeSplitEntry{}
	}
	c.entries[path] = entry
	c.mu.Unlock()
	return entry.split, nil
}

// splitEvent is the part of an events.jsonl line the split reads.
type splitEvent struct {
	Type      string `json:"type"`
	Timestamp string `json:"timestamp"`
	AgentID   string `json:"agentId"`
	Data      struct {
		ToolCallID string `json:"toolCallId"`
		ToolName   string `json:"toolName"`
		RequestID  string `json:"requestId"`
		Usage      struct {
			Duration        *float64 `json:"duration"`
			InputTokens     *float64 `json:"inputTokens"`
			OutputTokens    *float64 `json:"outputTokens"`
			CacheReadTokens *float64 `json:"cacheReadTokens"`
			ReasoningTokens *float64 `json:"reasoningTokens"`
		} `json:"usage"`
		// Of session.compaction_complete: absent when nothing was compacted,
		// so no model was called. StatusCode is a failed call's.
		CompactionTokensUsed *struct {
			Duration *float64 `json:"duration"`
		} `json:"compactionTokensUsed"`
		StatusCode *int64 `json:"statusCode"`
	} `json:"data"`
}

// span is [from, to) in Unix milliseconds.
type span struct{ from, to int64 }

type toolRun struct {
	name string
	span
}

// asked is an owner request waiting since from; agent is "" for the main
// agent's.
type asked struct {
	agent string
	from  int64
}

type splitFold struct {
	model, waits []span
	runs         []toolRun
	modelCalls   int
	compactions  int // compactions that called a model
	waitCount    int
	recorded     bool
	tokens       TimeSplitTokens
	open         map[[2]string]toolRun // running tools by agent and call
	asking       map[string]asked      // owner requests by request ID
	compacting   int64                 // the running compaction's start, 0 for none
	last         int64                 // the latest event's time
}

// readTimeSplit folds one journal. Lines that do not parse are skipped.
// Open runs and requests end at session.shutdown and abort, a subagent's
// also at its subagent.completed or subagent.failed (a stopped subagent
// records no completion for its running tool); at a
// session.resume (a CLI that stopped without shutting down) they end at the
// last event the old CLI wrote, so the time it was down never counts; at the
// journal's end they end at its last event.
func readTimeSplit(ctx context.Context, r io.Reader) (TimeSplit, error) {
	f := newSplitFold()
	_, rest, err := f.read(ctx, r)
	if err != nil {
		return TimeSplit{}, err
	}
	f.addLine(rest)
	f.end(f.last)
	return f.split(), nil
}

func newSplitFold() splitFold {
	return splitFold{open: map[[2]string]toolRun{}, asking: map[string]asked{}}
}

// read folds r's newline-terminated lines and returns the bytes they took
// and the unterminated line after them, which it leaves to the caller.
func (f *splitFold) read(ctx context.Context, r io.Reader) (int64, []byte, error) {
	br := bufio.NewReader(r)
	var n int64
	for lines := 0; ; lines++ {
		if lines%4096 == 0 {
			if err := ctx.Err(); err != nil {
				return 0, nil, err
			}
		}
		line, err := br.ReadBytes('\n')
		if errors.Is(err, io.EOF) {
			return n, line, nil
		}
		if err != nil {
			return 0, nil, err
		}
		n += int64(len(line))
		f.addLine(line)
	}
}

// addLine folds one line; a line that does not parse is skipped.
func (f *splitFold) addLine(line []byte) {
	if line = bytes.TrimSpace(line); len(line) > 0 {
		var e splitEvent
		if json.Unmarshal(line, &e) == nil {
			f.add(&e)
		}
	}
}

// clone is a copy that shares nothing f could see changed.
func (f *splitFold) clone() splitFold {
	c := *f
	c.model, c.waits, c.runs = slices.Clip(f.model), slices.Clip(f.waits), slices.Clip(f.runs)
	c.open, c.asking = maps.Clone(f.open), maps.Clone(f.asking)
	c.tokens = TimeSplitTokens{Input: snapshotValue(f.tokens.Input), Output: snapshotValue(f.tokens.Output), CacheRead: snapshotValue(f.tokens.CacheRead), Reasoning: snapshotValue(f.tokens.Reasoning)}
	return c
}

func (f *splitFold) add(e *splitEvent) {
	t, err := time.Parse(time.RFC3339Nano, e.Timestamp)
	if err != nil {
		return
	}
	at := t.UnixMilli()
	prev := f.last
	f.last = max(f.last, at)
	d := &e.Data
	switch e.Type {
	case "session.usage_record":
		f.recorded = true
		if d.Usage.Duration != nil && *d.Usage.Duration >= 0 {
			f.modelCalls++
			f.model = append(f.model, span{at - int64(*d.Usage.Duration), at})
		}
		addTokens(&f.tokens.Input, d.Usage.InputTokens)
		addTokens(&f.tokens.Output, d.Usage.OutputTokens)
		addTokens(&f.tokens.CacheRead, d.Usage.CacheReadTokens)
		addTokens(&f.tokens.Reasoning, d.Usage.ReasoningTokens)
	case "session.compaction_start":
		f.compacting = at
	case "session.compaction_complete":
		// A compaction that called no model (nothing to compact) adds
		// nothing; one that did spans its duration from its start, which
		// automatic compaction reports long before its end (it runs beside
		// the turn and completes with it), else up to here; without a
		// duration, from its start to here.
		from, to := f.compacting, at
		f.compacting = 0
		if d.CompactionTokensUsed == nil && d.StatusCode == nil {
			break
		}
		f.compactions++
		if u := d.CompactionTokensUsed; u != nil && u.Duration != nil && *u.Duration >= 0 {
			if from > 0 {
				to = min(from+int64(*u.Duration), at)
			} else {
				from = at - int64(*u.Duration)
			}
		}
		if from > 0 {
			f.model = append(f.model, span{from, to})
		}
	case "tool.execution_start":
		if !subagentTools[d.ToolName] {
			f.open[[2]string{e.AgentID, d.ToolCallID}] = toolRun{d.ToolName, span{at, at}}
		}
	case "tool.execution_complete":
		key := [2]string{e.AgentID, d.ToolCallID}
		if run, ok := f.open[key]; ok {
			delete(f.open, key)
			f.finish(run, at)
		}
	case "permission.requested", "elicitation.requested":
		f.asking[d.RequestID] = asked{e.AgentID, at}
	case "permission.completed", "elicitation.completed":
		if a, ok := f.asking[d.RequestID]; ok {
			delete(f.asking, d.RequestID)
			f.wait(a.from, at)
		}
	case "subagent.completed", "subagent.failed":
		if e.AgentID != "" {
			f.endAgent(e.AgentID, at)
		}
	case "session.shutdown", "abort":
		f.end(at)
	case "session.resume":
		f.end(prev)
		f.compacting = 0 // the stopped CLI's compaction never completes
	}
}

// end closes every open tool run and wait at at.
func (f *splitFold) end(at int64) {
	for key, run := range f.open {
		delete(f.open, key)
		f.finish(run, at)
	}
	for id, a := range f.asking {
		delete(f.asking, id)
		f.wait(a.from, at)
	}
}

// endAgent closes one subagent's open tool runs and waits at at.
func (f *splitFold) endAgent(agent string, at int64) {
	for key, run := range f.open {
		if key[0] == agent {
			delete(f.open, key)
			f.finish(run, at)
		}
	}
	for id, a := range f.asking {
		if a.agent == agent {
			delete(f.asking, id)
			f.wait(a.from, at)
		}
	}
}

func (f *splitFold) finish(run toolRun, at int64) {
	run.to = max(run.from, at)
	if waitingTools[run.name] {
		f.wait(run.from, run.to)
		return
	}
	f.runs = append(f.runs, run)
}

// addTokens adds a record's count to sum, starting it at the first record
// that reports one.
func addTokens(sum **int64, n *float64) {
	if n == nil || *n < 0 {
		return
	}
	if *sum == nil {
		*sum = new(int64)
	}
	**sum += int64(*n)
}

func (f *splitFold) wait(from, to int64) {
	f.waitCount++
	if to > from {
		f.waits = append(f.waits, span{from, to})
	}
}

func (f *splitFold) split() TimeSplit {
	out := TimeSplit{ModelCalls: f.modelCalls, LocalRuns: len(f.runs), Waits: f.waitCount, Tools: []TimeSplitTool{}}
	// Compaction time is model time, out of local time, recorded or not.
	model, waits := spanUnion(f.model), spanUnion(f.waits)
	if f.recorded {
		total := spanLength(model)
		out.ModelMS, out.ModelCalls = &total, out.ModelCalls+f.compactions
	}
	out.WaitingMS = spanLength(waits)
	if f.tokens != (TimeSplitTokens{}) {
		out.Tokens = &f.tokens
	}
	all := make([]span, 0, len(f.runs))
	byTool := map[string]*TimeSplitTool{}
	for _, run := range f.runs {
		all = append(all, run.span)
		row := byTool[run.name]
		if row == nil {
			row = &TimeSplitTool{Name: clipRunes(run.name, 128)}
			byTool[run.name] = row
		}
		row.Runs++
		row.MS += run.to - run.from - spanOverlap(run.span, waits)
	}
	out.LocalMS = spanLength(spanMinus(spanMinus(spanUnion(all), waits), model))
	for _, row := range byTool {
		out.Tools = append(out.Tools, *row)
	}
	slices.SortFunc(out.Tools, func(a, b TimeSplitTool) int {
		return cmp.Or(cmp.Compare(b.MS, a.MS), cmp.Compare(b.Runs, a.Runs), cmp.Compare(a.Name, b.Name))
	})
	if len(out.Tools) > timeSplitTools {
		out.Tools = out.Tools[:timeSplitTools]
	}
	return out
}

// spanUnion merges spans into sorted, disjoint, non-empty spans.
func spanUnion(spans []span) []span {
	in := slices.Clone(spans)
	slices.SortFunc(in, func(a, b span) int { return cmp.Compare(a.from, b.from) })
	var out []span
	for _, s := range in {
		if s.to <= s.from {
			continue
		}
		if n := len(out); n > 0 && s.from <= out[n-1].to {
			out[n-1].to = max(out[n-1].to, s.to)
			continue
		}
		out = append(out, s)
	}
	return out
}

// spanMinus is a without b; both are unions.
func spanMinus(a, b []span) []span {
	var out []span
	j := 0
	for _, s := range a {
		for j < len(b) && b[j].to <= s.from {
			j++
		}
		from := s.from
		for k := j; k < len(b) && b[k].from < s.to; k++ {
			if b[k].from > from {
				out = append(out, span{from, b[k].from})
			}
			from = max(from, b[k].to)
		}
		if from < s.to {
			out = append(out, span{from, s.to})
		}
	}
	return out
}

// spanOverlap is how much of s the union b covers.
func spanOverlap(s span, b []span) int64 {
	var n int64
	for k := sort.Search(len(b), func(i int) bool { return b[i].to > s.from }); k < len(b) && b[k].from < s.to; k++ {
		n += min(s.to, b[k].to) - max(s.from, b[k].from)
	}
	return n
}

func spanLength(spans []span) int64 {
	var n int64
	for _, s := range spans {
		n += s.to - s.from
	}
	return n
}
