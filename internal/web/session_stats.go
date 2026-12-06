package web

import (
	"bufio"
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/gob"
	"encoding/json"
	"errors"
	"io"
	"maps"
	"math"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// sessionStatsFile holds the last scan as key=value lines, beside the store.
const sessionStatsFile = "session-stats.txt"

// sessionStatsCacheFile holds each journal's counts beside the store, so a
// scan reads only the journals that changed. Like the journals it is local to
// this machine: it holds tool and model names and hashes, and no other text.
const sessionStatsCacheFile = "session-stats.cache"

// sessionStatsFresh is how long a scan is served before opening the page
// starts the next one.
const sessionStatsFresh = time.Hour

// Rows kept from the per-tool failure and per-model tallies; the rest are
// left out of the summary. Tool calls list every tool.
const (
	sessionStatsTopFailures = 5
	sessionStatsTopModels   = 5
)

// mcpToolsRow counts the calls of every MCP server's tools as one tool, so
// the summary names no server's tool.
const mcpToolsRow = "mcp_tools"

// sessionStatsRecent is the window of SessionStats.Recent.
const sessionStatsRecent = 7 * 24 * time.Hour

// stallRetrySource marks uam's continuation of a stalled request on its user
// message in the journal (the Copilot adapter's stallSource).
const stallRetrySource = "uam-stall-retry"

// largePrompt is the owner prompt size, in bytes, the work.prompts_over_8kb
// count starts above: the Copilot adapter's tool output cap.
const largePrompt = 8 << 10

// shellPoll matches a shell command that waits: a sleep, or a while/until loop.
var shellPoll = regexp.MustCompile(`(?s)\bsleep\b|\b(while|until)\b.*\bdo\b`)

// SessionStat is one key=value line. Keys are "<group>.<name>".
type SessionStat struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

// SessionStats is GET /api/session-stats: counts over every Copilot session
// journal on this server, uam's own counts and its configuration. Recent is the
// journal counts again over the events of the last 7 days. It holds no prompt,
// reply, command or tool output text.
//
// It is the last scan as stored. Scanning says a scan is running in the
// background and the counts will change; Error is why the last one failed.
type SessionStats struct {
	Path     string        `json:"path"`
	Stats    []SessionStat `json:"stats"`
	Recent   []SessionStat `json:"recent"`
	Scanning bool          `json:"scanning"`
	Error    string        `json:"error,omitempty"`
}

// journalEvent is the part of an events.jsonl line the counts read. Command
// texts are only hashed in memory; no text read here reaches the summary.
type journalEvent struct {
	Type      string `json:"type"`
	Timestamp string `json:"timestamp"`
	AgentID   string `json:"agentId"`
	Data      struct {
		ToolCallID string          `json:"toolCallId"`
		ToolName   string          `json:"toolName"`
		Arguments  json.RawMessage `json:"arguments"`
		// Content is a user.message's prompt; only its size is kept.
		Content json.RawMessage `json:"content"`
		Success *bool           `json:"success"`
		Result  json.RawMessage `json:"result"`
		Reason  string          `json:"reason"`
		Error   struct {
			Message string `json:"message"`
			// Code is raw: only a failed view's is read, as text.
			Code json.RawMessage `json:"code"`
		} `json:"error"`
		// MCPServerName is set on an MCP server's tool call. Name is a
		// skill.invoked's skill, Surface and Tools a session.tool_baseline's:
		// raw, because other events use these names for other shapes.
		MCPServerName     string          `json:"mcpServerName"`
		Name              json.RawMessage `json:"name"`
		Surface           json.RawMessage `json:"surface"`
		Tools             json.RawMessage `json:"tools"`
		ErrorType         string          `json:"errorType"`
		RequestID         string          `json:"requestId"`
		Source            string          `json:"source"`
		Cause             string          `json:"cause"`
		PermissionRequest struct {
			FullCommandText         string `json:"fullCommandText"`
			Intention               string `json:"intention"`
			CanOfferSessionApproval bool   `json:"canOfferSessionApproval"`
		} `json:"permissionRequest"`
		Usage struct {
			Model              string  `json:"model"`
			Initiator          string  `json:"initiator"`
			InputTokens        float64 `json:"inputTokens"`
			OutputTokens       float64 `json:"outputTokens"`
			CacheReadTokens    float64 `json:"cacheReadTokens"`
			CacheWriteTokens   float64 `json:"cacheWriteTokens"`
			ReasoningTokens    float64 `json:"reasoningTokens"`
			Cost               float64 `json:"cost"`
			TimeToFirstTokenMs float64 `json:"timeToFirstTokenMs"`
			NumToolCalls       float64 `json:"numToolCalls"`
			ToolTokenCount     float64 `json:"toolTokenCount"`
			AvailableToolCount float64 `json:"availableToolCount"`
			CopilotUsage       struct {
				TotalNanoAiu float64 `json:"totalNanoAiu"`
			} `json:"copilotUsage"`
		} `json:"usage"`
	} `json:"data"`
}

// usageSum totals the session.usage_record calls of one initiator.
type usageSum struct {
	Calls                                                      int
	Input, Output, CacheRead, CacheWrite, Reasoning, Cost, Aiu float64
}

// modelSpend is one model's calls' cost units and AI units.
type modelSpend struct{ Cost, Aiu float64 }

// fetchStatus is a failed web_fetch's class: its HTTP status, a refusal by
// uam's fuse, a timeout, or other.
var fetchStatus = regexp.MustCompile(`status code (\d{3})\b`)

type sessionTally struct {
	Sessions, WithPrompts, Skipped       int
	First, Last                          string
	Events, Tools, Failures, Permissions map[string]int
	Errors, Aborts                       map[string]int

	// Permission requests: wait seconds, how many could offer session
	// approval or had an intention, and repeats of a command already asked
	// in the same session; commands counts each command hash over all.
	Waits                       []float64
	Offers, Intentions, Repeats int
	Commands                    map[[32]byte]int
	// Shell calls, those that wait (shellPoll), and repeats of the same
	// command in one turn: from a prompt to its reply, not one model step.
	Shells, Polls, SameInTurn int
	// Shell calls started in the background (mode async, detached or not).
	BackgroundShells int
	// Each owner prompt's size in bytes.
	PromptBytes []float64
	// Completed turns: seconds, tool calls, and how many ran no tool;
	// promptTurns is the main turns of each owner prompt.
	TurnSecs, TurnTools, PromptTurns []float64
	NoTools                          int
	Usage                            map[string]*usageSum
	Ttfb                             []float64
	// The main agent's (not a subagent's) model calls: per owner prompt,
	// those that asked for tools, and those that asked for two or more at
	// once; its tool calls by tool; each model's spend.
	MainPerPrompt            []float64
	MainWithTools, MainMulti int
	MainTools                map[string]int
	Spend                    map[string]*modelSpend
	// web_fetch: calls, failures by class, fetches of a host already
	// blocked (blockedFetch) in the same session, and each blocked host's
	// session count.
	Fetches, FetchRetries         int
	FetchFailures                 map[string]int
	FetchFailedHosts              map[[32]byte]int
	Models, ModelChanges          map[string]int
	RateSwitches, Prompts, Stalls int
	Days                          map[string]bool
	// The fixed part of a model call, the main agent's and a subagent's
	// apart: each call's tool definition tokens and tool count, and the
	// input tokens of each session's and each subagent's first call.
	MainToolTokens, SubToolTokens, MainToolCount, SubToolCount, MainFirstInput, SubFirstInput []float64
	// Each system message's size in characters, its skills list's size, and
	// how many skills that list describes.
	SystemChars, SkillsListChars, SkillsDescribed []float64
	// Tool baselines: how many, those of a session with tool search on, and
	// each one's tools and deferred tools. UamListed is uam's own tools a
	// baseline listed, so one never called still gets a row.
	Baselines, SearchBaselines    int
	BaselineTools, BaselineDefers []float64
	UamListed                     map[string]bool
	// Loads of each skill by the hash of its name: only how many names is
	// reported. ViewFailures is failed view calls by class.
	SkillLoads   map[[32]byte]int
	ViewFailures map[string]int
}

// journalScan is one journal's state while it is read.
type journalScan struct {
	tools    map[string]string
	asked    map[string]time.Time
	commands map[[32]byte]bool
	// turns is each agent's open model step ("" the main agent); turnsSince
	// counts the main steps since the last owner prompt, -1 before the
	// first. shell holds each agent's shell commands since its last prompt.
	turns      map[string]*openTurn
	turnsSince int
	shell      map[string]map[[32]byte]bool
	// mainSince counts the main agent's model calls since the last owner
	// prompt, -1 before the first. fetchHost is each web_fetch call's host,
	// failedHosts the hosts whose fetch failed in this session.
	mainSince   int
	fetchHost   map[string]string
	failedHosts map[string]bool
	// called is the agents ("" the main one) whose first model call is counted.
	called map[string]bool
}

type openTurn struct {
	at    time.Time
	tools int
}

func newSessionTally() sessionTally {
	return sessionTally{Events: map[string]int{}, Tools: map[string]int{}, Failures: map[string]int{}, Permissions: map[string]int{}, Errors: map[string]int{}, Aborts: map[string]int{},
		Commands: map[[32]byte]int{}, Usage: map[string]*usageSum{}, Models: map[string]int{}, ModelChanges: map[string]int{}, Days: map[string]bool{},
		MainTools: map[string]int{}, Spend: map[string]*modelSpend{}, FetchFailures: map[string]int{}, FetchFailedHosts: map[[32]byte]int{},
		UamListed: map[string]bool{}, SkillLoads: map[[32]byte]int{}, ViewFailures: map[string]int{}}
}

// statsScan is the one session-stats scan that may run in the background,
// and why the last one failed.
type statsScan struct {
	mu      sync.Mutex
	running bool
	failed  string
}

// cachedJournal is one journal's counts and the size and modification time
// (nanoseconds) it had when they were counted.
type cachedJournal struct {
	Size, Modified int64
	Tally          sessionTally
	// Recent is the journal's counts at or after Since. They hold for a
	// later window start up to RecentFirst, its earliest event counted.
	Recent             *sessionTally
	Since, RecentFirst time.Time
}

// statsCacheShape names the tally a cache file holds: its fields, and a
// number to raise when a count changes meaning without a field changing. A
// file of another shape is ignored, so every journal is counted again.
var statsCacheShape = func() string {
	shape := "1"
	for _, f := range reflect.VisibleFields(reflect.TypeFor[sessionTally]()) {
		shape += " " + f.Name + ":" + f.Type.String()
	}
	return shape
}()

type statsCache struct {
	Shape    string
	Journals map[string]cachedJournal
}

// loadStatsCache is the cached counts by journal path, none when the file is
// missing, unreadable or of another shape.
func loadStatsCache(path string) map[string]cachedJournal {
	f, err := os.Open(path) // #nosec G304 -- uam's own file beside its store.
	if err != nil {
		return nil
	}
	defer func() { _ = f.Close() }()
	var c statsCache
	if gob.NewDecoder(bufio.NewReader(f)).Decode(&c) != nil || c.Shape != statsCacheShape {
		return nil
	}
	return c.Journals
}

// LastSessionStats is GET /api/session-stats: the last scan as stored. When
// there is none, it is older than sessionStatsFresh or rescan is set, it
// starts a scan in the background unless one is running; Scanning says one
// is. Opening the page inside that hour reads no journal.
func (m *Manager) LastSessionStats(rescan bool, extra ...SessionStat) SessionStats {
	s := &m.statsScan
	s.mu.Lock()
	defer s.mu.Unlock()
	// Under the lock: a scan that has ended has written its file.
	out, ok := readSessionStats(filepath.Join(filepath.Dir(m.store.Path()), sessionStatsFile))
	var at time.Time
	for _, stat := range out.Stats {
		if stat.Key == "scan.at" {
			at, _ = time.Parse(time.RFC3339, stat.Value)
		}
	}
	if (rescan || !ok || m.now().Sub(at) >= sessionStatsFresh) && !s.running {
		m.mu.Lock()
		if s.running = !m.closed; s.running {
			m.wg.Add(1)
		}
		m.mu.Unlock()
		if s.running {
			s.failed = ""
			go func() {
				defer log.Recover("session stats scan")
				defer m.wg.Done()
				err := errors.New("the scan stopped")
				defer func() {
					s.mu.Lock()
					defer s.mu.Unlock()
					s.running = false
					if err != nil {
						s.failed = err.Error()
					}
				}()
				_, err = m.SessionStats(m.ctx, extra...)
			}()
		}
	}
	out.Scanning, out.Error = s.running, s.failed
	return out
}

// readSessionStats reads a scan back from its file; ok is false when there
// is none.
func readSessionStats(path string) (SessionStats, bool) {
	out := SessionStats{Path: path, Stats: []SessionStat{}, Recent: []SessionStat{}}
	data, err := os.ReadFile(path) // #nosec G304 -- uam's own file beside its store.
	if err != nil {
		return out, false
	}
	for line := range strings.Lines(string(data)) {
		key, value, ok := strings.Cut(strings.TrimSuffix(line, "\n"), "=")
		if !ok {
			continue
		}
		if recent, ok := strings.CutPrefix(key, "7d."); ok {
			out.Recent = append(out.Recent, SessionStat{recent, value})
		} else {
			out.Stats = append(out.Stats, SessionStat{key, value})
		}
	}
	return out, len(out.Stats) > 0
}

// SessionStats counts every session journal under COPILOT_HOME, adds uam's own
// counts and configuration (extra first among them), writes the summary to
// sessionStatsFile, the recent counts after it as "7d."-prefixed lines, and
// returns it as stored. It reads only the journals that changed since the
// last scan or have events in the recent window, whose counts move with the
// clock; the others' counts come from sessionStatsCacheFile.
func (m *Manager) SessionStats(ctx context.Context, extra ...SessionStat) (SessionStats, error) {
	scope, err := m.configurationScope("")
	if err != nil {
		return SessionStats{}, err
	}
	journals, _ := filepath.Glob(filepath.Join(scope.base, "session-state", "*", "events.jsonl"))
	dir := filepath.Dir(m.store.Path())
	now := time.Now()
	since := now.Add(-sessionStatsRecent)
	cached := loadStatsCache(filepath.Join(dir, sessionStatsCacheFile))
	kept := statsCache{Shape: statsCacheShape, Journals: make(map[string]cachedJournal, len(journals))}
	t, recent := newSessionTally(), newSessionTally()
	read := 0
	for _, path := range journals {
		if err := ctx.Err(); err != nil {
			return SessionStats{}, err
		}
		// The size before the read: a journal that grows meanwhile is read again next time.
		info, statErr := os.Stat(path)
		entry, unchanged := cached[path], false
		if statErr == nil && entry.Size == info.Size() && entry.Modified == info.ModTime().UnixNano() {
			if last, err := time.Parse(time.RFC3339Nano, entry.Tally.Last); err == nil && last.Before(since) {
				unchanged = true
			} else if entry.Recent != nil && !since.Before(entry.Since) && !since.After(entry.RecentFirst) {
				// No event left the window since it was counted.
				unchanged = true
				recent.merge(entry.Recent)
			}
		}
		if !unchanged {
			late := newSessionTally()
			entry = cachedJournal{Tally: newSessionTally(), Recent: &late, Since: since}
			entry.RecentFirst = entry.Tally.scan(path, &late, since)
			recent.merge(&late)
			read++
		}
		t.merge(&entry.Tally)
		if statErr == nil {
			entry.Size, entry.Modified = info.Size(), info.ModTime().UnixNano()
			kept.Journals[path] = entry
		}
	}
	stats := slices.Insert(t.stats(now), 2, SessionStat{"scan.journals", strconv.Itoa(len(journals))}, SessionStat{"scan.journals_read", strconv.Itoa(read)})
	stats = append(stats, m.uamStats()...)
	stats = append(append(stats, extra...), m.configStats()...)
	stats = append(stats, m.skillStats(scope)...)
	var b strings.Builder
	write := func(prefix string, list []SessionStat) {
		for _, s := range list {
			b.WriteString(prefix)
			b.WriteString(s.Key)
			b.WriteByte('=')
			b.WriteString(s.Value)
			b.WriteByte('\n')
		}
	}
	write("", stats)
	write("7d.", slices.DeleteFunc(recent.stats(now), func(s SessionStat) bool { return strings.HasPrefix(s.Key, "scan.") }))
	path := filepath.Join(dir, sessionStatsFile)
	if err := writeFileAtomic(path, ".session-stats-*", []byte(b.String())); err != nil {
		return SessionStats{}, err
	}
	var cache bytes.Buffer
	if err := gob.NewEncoder(&cache).Encode(kept); err != nil {
		return SessionStats{}, err
	}
	if err := writeFileAtomic(filepath.Join(dir, sessionStatsCacheFile), ".session-stats-cache-*", cache.Bytes()); err != nil {
		return SessionStats{}, err
	}
	out, _ := readSessionStats(path)
	return out, nil
}

// skillStats counts the skills Copilot lists on this server now, and those
// switched on; none when it cannot list them.
func (m *Manager) skillStats(scope configurationScope) []SessionStat {
	provider, skillDirs, projectPaths := m.configurationDiscoverer(scope)
	if provider == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(m.ctx, 15*time.Second)
	defer cancel()
	catalog, err := provider.DiscoverSkills(ctx, projectPaths, skillDirs)
	if err != nil {
		return nil
	}
	enabled := 0
	for _, d := range catalog.Definitions {
		enabled += b2i(d.Enabled == nil || *d.Enabled)
	}
	return []SessionStat{{"config.skills_installed", strconv.Itoa(len(catalog.Definitions))}, {"config.skills_enabled", strconv.Itoa(enabled)}}
}

// merge adds o's counts to t: numbers add, lists append and maps merge by
// key, so the tallies of each journal add up to the tally of them all. First
// and Last keep the earliest and the latest.
func (t *sessionTally) merge(o *sessionTally) {
	first, last := t.First, t.Last
	mergeCounts(reflect.ValueOf(t).Elem(), reflect.ValueOf(o).Elem())
	t.First, t.Last = cmp.Or(first, o.First), max(last, o.Last)
	if o.First != "" {
		t.First = min(t.First, o.First)
	}
}

func mergeCounts(dst, src reflect.Value) {
	switch dst.Kind() {
	case reflect.Int:
		dst.SetInt(dst.Int() + src.Int())
	case reflect.Float64:
		dst.SetFloat(dst.Float() + src.Float())
	case reflect.Bool:
		dst.SetBool(dst.Bool() || src.Bool())
	case reflect.Slice:
		dst.Set(reflect.AppendSlice(dst, src))
	case reflect.Pointer:
		if src.IsNil() {
			return
		}
		if dst.IsNil() {
			dst.Set(reflect.New(dst.Type().Elem()))
		}
		mergeCounts(dst.Elem(), src.Elem())
	case reflect.Struct:
		for i := range dst.NumField() {
			mergeCounts(dst.Field(i), src.Field(i))
		}
	case reflect.Map:
		if dst.IsNil() {
			dst.Set(reflect.MakeMap(dst.Type()))
		}
		for iter := src.MapRange(); iter.Next(); {
			sum := reflect.New(dst.Type().Elem()).Elem()
			if cur := dst.MapIndex(iter.Key()); cur.IsValid() {
				sum.Set(cur)
			}
			mergeCounts(sum, iter.Value())
			dst.SetMapIndex(iter.Key(), sum)
		}
	}
}

// journalCount is one tally's state while a journal is read; seen is whether
// the journal counts as one of its sessions.
type journalCount struct {
	t              *sessionTally
	js             *journalScan
	seen, prompted bool
}

func newJournalCount(t *sessionTally, seen bool) *journalCount {
	return &journalCount{t: t, seen: seen, js: &journalScan{tools: map[string]string{}, asked: map[string]time.Time{}, commands: map[[32]byte]bool{}, turns: map[string]*openTurn{}, turnsSince: -1, shell: map[string]map[[32]byte]bool{},
		mainSince: -1, fetchHost: map[string]string{}, failedHosts: map[string]bool{}, called: map[string]bool{}}}
}

func (c *journalCount) add(e *journalEvent) {
	c.seen = true
	c.prompted = c.t.add(e, c.js) || c.prompted
}

func (c *journalCount) done() {
	if !c.seen {
		return
	}
	c.t.Sessions++
	c.t.WithPrompts += b2i(c.prompted)
	if c.js.turnsSince >= 0 {
		c.t.PromptTurns = append(c.t.PromptTurns, float64(c.js.turnsSince))
	}
	if c.js.mainSince > 0 {
		c.t.MainPerPrompt = append(c.t.MainPerPrompt, float64(c.js.mainSince))
	}
	for host := range c.js.failedHosts {
		c.t.FetchFailedHosts[sha256.Sum256([]byte(host))]++
	}
}

// scan counts one journal into t, and its events at or after since into
// recent, which counts it as a session only when one of them is. It returns
// the earliest of those events' times, zero when there is none.
func (t *sessionTally) scan(path string, recent *sessionTally, since time.Time) (first time.Time) {
	f, err := os.Open(path) // #nosec G304 -- a journal under the service's own COPILOT_HOME.
	if err != nil {
		t.Skipped++
		return
	}
	defer func() { _ = f.Close() }()
	all, last := newJournalCount(t, true), newJournalCount(recent, false)
	r := bufio.NewReader(f)
	for {
		line, err := r.ReadBytes('\n')
		if line = bytes.TrimSpace(line); len(line) > 0 {
			var e journalEvent
			if json.Unmarshal(line, &e) != nil {
				t.Skipped++
			} else {
				all.add(&e)
				if at, err := time.Parse(time.RFC3339Nano, e.Timestamp); err == nil && !at.Before(since) {
					last.add(&e)
					if first.IsZero() || at.Before(first) {
						first = at
					}
				}
			}
		}
		if err != nil {
			if !errors.Is(err, io.EOF) {
				t.Skipped++
			}
			break
		}
	}
	all.done()
	last.done()
	return first
}

// add counts one event; it reports whether the event is a user prompt.
func (t *sessionTally) add(e *journalEvent, js *journalScan) bool {
	t.Events[e.Type]++
	if e.Timestamp != "" {
		if t.First == "" || e.Timestamp < t.First {
			t.First = e.Timestamp
		}
		t.Last = max(t.Last, e.Timestamp)
	}
	at, _ := time.Parse(time.RFC3339Nano, e.Timestamp)
	switch e.Type {
	case "tool.execution_start":
		if e.Data.MCPServerName != "" {
			e.Data.ToolName = mcpToolsRow
		}
		js.tools[e.Data.ToolCallID] = e.Data.ToolName
		t.Tools[e.Data.ToolName]++
		if turn := js.turns[e.AgentID]; turn != nil {
			turn.tools++
		}
		if e.AgentID == "" {
			t.MainTools[e.Data.ToolName]++
		}
		if e.Data.ToolName == "web_fetch" {
			t.addFetch(e, js)
		}
		if e.Data.ToolName == "bash" || e.Data.ToolName == "shell" {
			seen := js.shell[e.AgentID]
			if seen == nil {
				seen = map[[32]byte]bool{}
				js.shell[e.AgentID] = seen
			}
			t.addShell(e.Data.Arguments, seen)
		}
	case "tool.execution_complete":
		if e.Data.Success != nil && !*e.Data.Success {
			t.Failures[cmp.Or(js.tools[e.Data.ToolCallID], "unknown")]++
			if js.tools[e.Data.ToolCallID] == "view" {
				t.ViewFailures[viewFailureClass(rawText(e.Data.Error.Code), e.Data.Error.Message)]++
			}
			if host, ok := js.fetchHost[e.Data.ToolCallID]; ok {
				class := fetchFailureClass(e.Data.Error.Message)
				t.FetchFailures[class]++
				if host != "" && blockedFetch[class] {
					js.failedHosts[host] = true
				}
			}
		}
	case "permission.requested":
		p := e.Data.PermissionRequest
		js.asked[e.Data.RequestID] = at
		t.Offers += b2i(p.CanOfferSessionApproval)
		t.Intentions += b2i(strings.TrimSpace(p.Intention) != "")
		if p.FullCommandText != "" {
			h := sha256.Sum256([]byte(p.FullCommandText))
			t.Commands[h]++
			t.Repeats += b2i(js.commands[h])
			js.commands[h] = true
		}
	case "permission.completed":
		var result struct {
			Kind string `json:"kind"`
		}
		_ = json.Unmarshal(e.Data.Result, &result)
		t.Permissions[cmp.Or(result.Kind, "unknown")]++
		if asked, ok := js.asked[e.Data.RequestID]; ok {
			delete(js.asked, e.Data.RequestID)
			if !asked.IsZero() && !at.IsZero() {
				t.Waits = append(t.Waits, max(at.Sub(asked).Seconds(), 0))
			}
		}
	case "assistant.turn_start":
		js.turns[e.AgentID] = &openTurn{at: at}
		if e.AgentID == "" && js.turnsSince >= 0 {
			js.turnsSince++
		}
	case "assistant.turn_end":
		if turn := js.turns[e.AgentID]; turn != nil {
			delete(js.turns, e.AgentID)
			t.TurnTools = append(t.TurnTools, float64(turn.tools))
			t.NoTools += b2i(turn.tools == 0)
			if !turn.at.IsZero() && !at.IsZero() {
				t.TurnSecs = append(t.TurnSecs, max(at.Sub(turn.at).Seconds(), 0))
			}
		}
	case "session.usage_record":
		t.addUsage(e, js)
	case "skill.invoked":
		t.SkillLoads[sha256.Sum256(e.Data.Name)]++
	case "session.tool_baseline":
		t.addBaseline(e)
	case "system.message":
		text := rawText(e.Data.Content)
		t.SystemChars = append(t.SystemChars, float64(len(text)))
		if start, end := strings.Index(text, "<available_skills>"), strings.Index(text, "</available_skills>"); start >= 0 && end > start {
			t.SkillsListChars = append(t.SkillsListChars, float64(end-start))
			t.SkillsDescribed = append(t.SkillsDescribed, float64(strings.Count(text[start:end], "<skill>")))
		}
	case "session.model_change":
		t.ModelChanges[cmp.Or(e.Data.Source, "unknown")]++
		t.RateSwitches += b2i(e.Data.Cause == "rate_limit_auto_switch")
	case "session.error":
		t.Errors[cmp.Or(e.Data.ErrorType, "unknown")]++
	case "abort":
		t.Aborts[cmp.Or(e.Data.Reason, "unknown")]++
	case "user.message":
		t.Stalls += b2i(e.Data.Source == stallRetrySource)
		if e.Data.Source != stallRetrySource {
			delete(js.shell, e.AgentID)
		}
		// The owner's prompts: neither a subagent's task nor uam's
		// continuation of a stalled request.
		if e.AgentID == "" && e.Data.Source != stallRetrySource {
			t.Prompts++
			var text string
			_ = json.Unmarshal(e.Data.Content, &text)
			t.PromptBytes = append(t.PromptBytes, float64(len(text)))
			t.Days[e.Timestamp[:min(len(e.Timestamp), 10)]] = true
			if js.turnsSince >= 0 {
				t.PromptTurns = append(t.PromptTurns, float64(js.turnsSince))
			}
			js.turnsSince = 0
			// Every prompt makes a model call: none means the journal
			// recorded no usage (an older CLI), not a free prompt.
			if js.mainSince > 0 {
				t.MainPerPrompt = append(t.MainPerPrompt, float64(js.mainSince))
			}
			js.mainSince = 0
		}
		return true
	}
	return false
}

// addShell counts a shell call that waits, and one whose command is in seen,
// the agent's commands since its prompt.
func (t *sessionTally) addShell(raw json.RawMessage, seen map[[32]byte]bool) {
	t.Shells++
	var args struct {
		Command string `json:"command"`
		Mode    string `json:"mode"`
	}
	if json.Unmarshal(raw, &args) != nil {
		return
	}
	t.BackgroundShells += b2i(args.Mode == "async")
	if args.Command == "" {
		return
	}
	t.Polls += b2i(shellPoll.MatchString(args.Command))
	h := sha256.Sum256([]byte(args.Command))
	t.SameInTurn += b2i(seen[h])
	seen[h] = true
}

// addFetch counts a web_fetch call, and one of a host that already failed in
// this session. The host is kept in memory only, never in the summary.
func (t *sessionTally) addFetch(e *journalEvent, js *journalScan) {
	t.Fetches++
	var args struct {
		URL string `json:"url"`
	}
	host := ""
	if json.Unmarshal(e.Data.Arguments, &args) == nil {
		if u, err := url.Parse(args.URL); err == nil {
			host = strings.ToLower(u.Host)
		}
	}
	js.fetchHost[e.Data.ToolCallID] = host
	t.FetchRetries += b2i(host != "" && js.failedHosts[host])
}

// blockedFetch are the failure classes that say a host is unreachable from
// here, not that a URL was wrong: those the fuse blocks, and timeouts.
var blockedFetch = map[string]bool{"status_401": true, "status_403": true, "status_407": true, "status_451": true, "refused_by_fuse": true, "timeout": true}

// fetchFailureClass names a failed web_fetch by its error message.
func fetchFailureClass(message string) string {
	switch {
	case strings.Contains(message, "uam fuse:"):
		return "refused_by_fuse"
	case fetchStatus.MatchString(message):
		return "status_" + fetchStatus.FindStringSubmatch(message)[1]
	case strings.Contains(strings.ToLower(message), "timeout") || strings.Contains(strings.ToLower(message), "timed out"):
		return "timeout"
	}
	return "other"
}

// rawText is raw as a JSON string, "" when it is anything else.
func rawText(raw json.RawMessage) string {
	var text string
	_ = json.Unmarshal(raw, &text)
	return text
}

// addBaseline counts the tools a session listed for the model: how many, how
// many it held back for tool search, and uam's own by name.
func (t *sessionTally) addBaseline(e *journalEvent) {
	var tools []struct {
		Name     string `json:"name"`
		Deferred bool   `json:"deferred"`
	}
	if json.Unmarshal(e.Data.Tools, &tools) != nil {
		return
	}
	deferred := 0
	for _, tool := range tools {
		deferred += b2i(tool.Deferred)
		if strings.HasPrefix(tool.Name, "uam") {
			t.UamListed[tool.Name] = true
		}
	}
	t.Baselines++
	t.SearchBaselines += b2i(strings.Contains(rawText(e.Data.Surface), ":search:"))
	t.BaselineTools = append(t.BaselineTools, float64(len(tools)))
	t.BaselineDefers = append(t.BaselineDefers, float64(deferred))
}

// viewFailureClass names a failed view by its error: the CLI's code when the
// call never ran, else what its message says was wrong with the path.
func viewFailureClass(code, message string) string {
	message = strings.ToLower(message)
	has := func(parts ...string) bool {
		return slices.ContainsFunc(parts, func(part string) bool { return strings.Contains(message, part) })
	}
	switch {
	case code == "interrupted" || code == "denied" || code == "rejected":
		return code
	case has("does not exist", "no such file", "not found"):
		return "not_found"
	case has("directory"):
		return "directory"
	case has("too large", "too big", "exceeds"):
		return "too_large"
	case has("range", "line number"):
		return "bad_range"
	case has("permission", "not allowed", "outside"):
		return "not_allowed"
	}
	return "other"
}

// addUsage adds one model call to the total and to its initiator's sums,
// and a main agent's call to its counts.
func (t *sessionTally) addUsage(e *journalEvent, js *journalScan) {
	u := e.Data.Usage
	tokens, count, first := &t.MainToolTokens, &t.MainToolCount, &t.MainFirstInput
	agent := ""
	if u.Initiator == "sub-agent" {
		tokens, count, first, agent = &t.SubToolTokens, &t.SubToolCount, &t.SubFirstInput, cmp.Or(e.AgentID, "subagent")
	} else {
		if js.mainSince >= 0 {
			js.mainSince++
		}
		t.MainWithTools += b2i(u.NumToolCalls >= 1)
		t.MainMulti += b2i(u.NumToolCalls >= 2)
	}
	// A record without a tool count is an older CLI's: it says nothing here.
	if u.AvailableToolCount > 0 {
		*tokens, *count = append(*tokens, u.ToolTokenCount), append(*count, u.AvailableToolCount)
	}
	if !js.called[agent] {
		js.called[agent] = true
		*first = append(*first, u.InputTokens)
	}
	model := cmp.Or(u.Model, "unknown")
	spend := t.Spend[model]
	if spend == nil {
		spend = &modelSpend{}
		t.Spend[model] = spend
	}
	spend.Cost += u.Cost
	spend.Aiu += u.CopilotUsage.TotalNanoAiu / 1e9
	group := map[string]string{"user": "user", "sub-agent": "subagent"}[u.Initiator]
	for _, g := range []string{"total", cmp.Or(group, "other")} {
		sum := t.Usage[g]
		if sum == nil {
			sum = &usageSum{}
			t.Usage[g] = sum
		}
		sum.Calls++
		sum.Input += u.InputTokens
		sum.Output += u.OutputTokens
		sum.CacheRead += u.CacheReadTokens
		sum.CacheWrite += u.CacheWriteTokens
		sum.Reasoning += u.ReasoningTokens
		sum.Cost += u.Cost
		sum.Aiu += u.CopilotUsage.TotalNanoAiu / 1e9
	}
	t.Models[cmp.Or(u.Model, "unknown")]++
	if u.TimeToFirstTokenMs > 0 {
		t.Ttfb = append(t.Ttfb, u.TimeToFirstTokenMs)
	}
}

func (t *sessionTally) stats(now time.Time) []SessionStat {
	var out []SessionStat
	add := func(key string, n int) { out = append(out, SessionStat{key, strconv.Itoa(n)}) }
	addF := func(key string, v float64, prec int) {
		out = append(out, SessionStat{key, strconv.FormatFloat(v, 'f', prec, 64)})
	}
	day := func(ts string) string { return ts[:min(len(ts), 10)] }
	out = append(out, SessionStat{"scan.at", now.UTC().Format(time.RFC3339)})
	add("scan.skipped", t.Skipped)
	add("sessions.total", t.Sessions)
	add("sessions.with_prompts", t.WithPrompts)
	out = append(out, SessionStat{"sessions.first", day(t.First)}, SessionStat{"sessions.last", day(t.Last)})
	add("sessions.resumes", t.Events["session.resume"])
	add("work.prompts", t.Events["user.message"])
	over := 0
	for _, n := range t.PromptBytes {
		over += b2i(n > largePrompt)
	}
	add("work.prompts_over_8kb", over)
	addF("work.prompt_bytes_p90", quantile(t.PromptBytes, 0.9), 0)
	add("work.turns", t.Events["assistant.turn_start"])
	add("work.tool_calls", t.Events["tool.execution_start"])
	add("work.subagents", t.Events["subagent.started"])
	add("work.skills", t.Events["skill.invoked"])
	add("work.compactions", t.Events["session.compaction_complete"])
	add("work.model_changes", t.Events["session.model_change"])
	add("work.mode_changes", t.Events["session.mode_changed"])
	add("friction.turns_unfinished", max(0, t.Events["assistant.turn_start"]-t.Events["assistant.turn_end"]))
	add("friction.tool_failures", sum(t.Failures))
	add("friction.tool_failure_pct", pct(sum(t.Failures), t.Events["tool.execution_start"]))
	add("friction.permission_prompts", t.Events["permission.requested"])
	add("friction.session_errors", sum(t.Errors))
	// The same errors by kind: a fixed list, so no journal text names a row.
	kinds := map[agentapi.ErrorKind]int{}
	for category, n := range t.Errors {
		kinds[agentapi.ErrorKindOf(category)] += n
	}
	for _, kind := range agentapi.ErrorKinds {
		add("friction.session_errors_"+string(kind), kinds[kind])
	}
	for _, kv := range ranked(t.Aborts, 0) {
		add("aborts."+kv.k, kv.n)
	}
	for _, kv := range ranked(t.Errors, 0) {
		add("errors."+kv.k, kv.n)
	}
	for _, kv := range ranked(t.Permissions, 0) {
		add("permissions."+kv.k, kv.n)
	}
	tools := maps.Clone(t.Tools)
	for name := range t.UamListed {
		if _, called := tools[name]; !called {
			tools[name] = 0
		}
	}
	for _, kv := range ranked(tools, 0) {
		add("tools."+kv.k, kv.n)
	}
	for _, kv := range ranked(t.Failures, sessionStatsTopFailures) {
		add("tool_failures."+kv.k, kv.n)
	}

	requests := t.Events["permission.requested"]
	addF("approvals.wait_median_s", quantile(t.Waits, 0.5), 1)
	addF("approvals.wait_p90_s", quantile(t.Waits, 0.9), 1)
	addF("approvals.wait_total_s", fsum(t.Waits), 0)
	add("approvals.session_offer_pct", pct(t.Offers, requests))
	add("approvals.with_intention_pct", pct(t.Intentions, requests))
	add("approvals.repeats", t.Repeats)
	add("approvals.repeat_pct", pct(t.Repeats, requests))
	asked3 := 0
	for _, n := range t.Commands {
		asked3 += b2i(n >= 3)
	}
	add("approvals.commands_asked_3x", asked3)

	add("polling.shell_calls", t.Shells)
	add("polling.sleep_or_loop", t.Polls)
	add("polling.sleep_or_loop_pct", pct(t.Polls, t.Shells))
	add("polling.same_command_in_prompt", t.SameInTurn)
	add("polling.background_shells", t.BackgroundShells)

	add("turns.completed", len(t.TurnSecs))
	addF("turns.median_s", quantile(t.TurnSecs, 0.5), 1)
	addF("turns.p90_s", quantile(t.TurnSecs, 0.9), 1)
	addF("turns.tool_calls_median", quantile(t.TurnTools, 0.5), 0)
	add("turns.no_tools_pct", pct(t.NoTools, len(t.TurnTools)))
	addF("turns.per_prompt_median", quantile(t.PromptTurns, 0.5), 0)

	for _, g := range []string{"total", "user", "subagent", "other"} {
		u := t.Usage[g]
		if u == nil {
			u = &usageSum{}
		}
		add("tokens."+g+"_calls", u.Calls)
		addF("tokens."+g+"_input", u.Input, 0)
		addF("tokens."+g+"_output", u.Output, 0)
		addF("tokens."+g+"_cache_read", u.CacheRead, 0)
		addF("tokens."+g+"_cache_write", u.CacheWrite, 0)
		addF("tokens."+g+"_reasoning", u.Reasoning, 0)
		addF("tokens."+g+"_cost", u.Cost, 2)
		addF("tokens."+g+"_ai_units", u.Aiu, 2)
	}
	addF("models.ttfb_median_ms", quantile(t.Ttfb, 0.5), 0)
	addF("models.ttfb_p90_ms", quantile(t.Ttfb, 0.9), 0)
	add("models.rate_limit_switches", t.RateSwitches)
	for _, kv := range ranked(t.Models, sessionStatsTopModels) {
		add("model_calls."+kv.k, kv.n)
	}
	spend := func(model string) modelSpend {
		if s := t.Spend[model]; s != nil {
			return *s
		}
		return modelSpend{}
	}
	for _, kv := range ranked(t.Models, sessionStatsTopModels) {
		addF("model_cost."+kv.k, spend(kv.k).Cost, 2)
	}
	for _, kv := range ranked(t.Models, sessionStatsTopModels) {
		addF("model_ai_units."+kv.k, spend(kv.k).Aiu, 2)
	}

	mainCalls := t.Usage["user"].callsOrZero() + t.Usage["other"].callsOrZero()
	add("main.model_calls", mainCalls)
	addF("main.model_calls_per_prompt_median", quantile(t.MainPerPrompt, 0.5), 0)
	addF("main.model_calls_per_prompt_p90", quantile(t.MainPerPrompt, 0.9), 0)
	add("main.calls_with_tools", t.MainWithTools)
	add("main.multi_tool_calls_pct", pct(t.MainMulti, t.MainWithTools))
	add("main.tool_calls", sum(t.MainTools))
	add("main.tool_calls_pct", pct(sum(t.MainTools), t.Events["tool.execution_start"]))
	for _, kv := range ranked(t.MainTools, 0) {
		add("main_tools."+kv.k, kv.n)
	}

	add("web_fetch.calls", t.Fetches)
	add("web_fetch.failed", sum(t.FetchFailures))
	add("web_fetch.failed_pct", pct(sum(t.FetchFailures), t.Fetches))
	add("web_fetch.retries_of_blocked_host", t.FetchRetries)
	add("web_fetch.blocked_hosts", len(t.FetchFailedHosts))
	multi := 0
	for _, n := range t.FetchFailedHosts {
		multi += b2i(n >= 2)
	}
	add("web_fetch.blocked_hosts_in_2plus_sessions", multi)
	for _, kv := range ranked(t.FetchFailures, 0) {
		add("web_fetch.failure_"+kv.k, kv.n)
	}
	for _, kv := range ranked(t.ModelChanges, 0) {
		add("model_changes."+kv.k, kv.n)
	}

	add("activity.owner_prompts", t.Prompts)
	add("activity.active_days", len(t.Days))
	addF("activity.sessions_per_day", ratio(t.WithPrompts, len(t.Days)), 1)
	addF("activity.prompts_per_day", ratio(t.Prompts, len(t.Days)), 1)
	add("activity.subagents_started", t.Events["subagent.started"])
	add("activity.subagents_completed", t.Events["subagent.completed"])
	add("activity.subagents_failed", t.Events["subagent.failed"])
	addF("activity.compactions_per_session", ratio(t.Events["session.compaction_complete"], t.WithPrompts), 2)
	add("activity.stall_retries", t.Stalls)

	for _, who := range []struct {
		name                 string
		tokens, count, first []float64
	}{{"main", t.MainToolTokens, t.MainToolCount, t.MainFirstInput}, {"subagent", t.SubToolTokens, t.SubToolCount, t.SubFirstInput}} {
		addF("prefix."+who.name+"_tool_tokens_median", quantile(who.tokens, 0.5), 0)
		addF("prefix."+who.name+"_tools_median", quantile(who.count, 0.5), 0)
		addF("prefix."+who.name+"_first_call_input_median", quantile(who.first, 0.5), 0)
	}
	addF("prefix.system_message_chars_median", quantile(t.SystemChars, 0.5), 0)
	addF("prefix.skills_list_chars_median", quantile(t.SkillsListChars, 0.5), 0)
	addF("prefix.skills_described_median", quantile(t.SkillsDescribed, 0.5), 0)
	add("prefix.tool_baselines", t.Baselines)
	add("prefix.tool_search_baselines", t.SearchBaselines)
	addF("prefix.tools_listed_median", quantile(t.BaselineTools, 0.5), 0)
	addF("prefix.tools_deferred_median", quantile(t.BaselineDefers, 0.5), 0)
	add("skills.loads", sum(t.SkillLoads))
	add("skills.loaded_distinct", len(t.SkillLoads))
	for _, kv := range ranked(t.ViewFailures, 0) {
		add("view_failures."+kv.k, kv.n)
	}
	return out
}

func (u *usageSum) callsOrZero() int {
	if u == nil {
		return 0
	}
	return u.Calls
}

// pct is n of total in whole percent, 0 for no total.
func pct(n, total int) int {
	if total == 0 {
		return 0
	}
	return n * 100 / total
}

func ratio(n, d int) float64 {
	if d == 0 {
		return 0
	}
	return float64(n) / float64(d)
}

// quantile is the nearest-rank q quantile of xs, 0 for none.
func quantile(xs []float64, q float64) float64 {
	if len(xs) == 0 {
		return 0
	}
	s := slices.Sorted(slices.Values(xs))
	return s[max(int(math.Ceil(q*float64(len(s))))-1, 0)]
}

func fsum(xs []float64) float64 {
	n := 0.0
	for _, x := range xs {
		n += x
	}
	return n
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

type tallyRow struct {
	k string
	n int
}

// ranked is counts biggest first (name breaks ties), at most limit of them (0: all).
func ranked(counts map[string]int, limit int) []tallyRow {
	rows := make([]tallyRow, 0, len(counts))
	for k, n := range counts {
		rows = append(rows, tallyRow{strings.NewReplacer("=", "_", "\n", "_").Replace(k), n})
	}
	slices.SortFunc(rows, func(a, b tallyRow) int { return cmp.Or(b.n-a.n, strings.Compare(a.k, b.k)) })
	if limit > 0 && len(rows) > limit {
		rows = rows[:limit]
	}
	return rows
}

func sum[K comparable](counts map[K]int) int {
	n := 0
	for _, v := range counts {
		n += v
	}
	return n
}

func (s *Server) handleSessionStats(w http.ResponseWriter, r *http.Request) {
	extra := []SessionStat{{"config.uam_version", cmp.Or(s.version, "unknown")}}
	if s.connections != nil {
		extra = append(extra, SessionStat{"config.connected_instances", strconv.Itoa(len(s.connections.List()))})
	}
	writeJSON(w, http.StatusOK, s.m.LastSessionStats(r.URL.Query().Get("scan") == "1", extra...))
}
