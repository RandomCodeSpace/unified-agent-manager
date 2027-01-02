package stats

import (
	"cmp"
	"crypto/sha256"
	"net/url"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/go-json-experiment/json/v1"
)

// mcpToolsRow counts the calls of every MCP server's tools as one tool, so
// the summary names no server's tool.
const mcpToolsRow = "mcp_tools"

// stallRetrySource marks uam's continuation of a stalled request on its user
// message in the journal (the Copilot adapter's stallSource).
const stallRetrySource = "uam-stall-retry"

// keepCacheSource marks uam's message that keeps the prompt cache active (the
// adapter's keepSource).
const keepCacheSource = "uam-keep-cache"

// ShellPoll matches a shell command that waits: a sleep, or a while/until loop.
var ShellPoll = regexp.MustCompile(`(?s)\bsleep\b|\b(while|until)\b.*\bdo\b`)

// todoTable matches a query of the session's todo list (the Copilot adapter's
// taskSystem).
var todoTable = regexp.MustCompile(`(?i)\btodo(s|_deps)\b`)

// journalEvent is the part of an events.jsonl line the counts read. Command
// texts are only hashed in memory; no text read here reaches the summary.
type journalEvent struct {
	Type      string `json:"type"`
	Timestamp string `json:"timestamp"`
	AgentID   string `json:"agentId"`
	Data      struct {
		ToolCallID string          `json:"toolCallId"`
		TurnID     string          `json:"turnId"`
		ToolName   string          `json:"toolName"`
		Arguments  json.RawMessage `json:"arguments"`
		// Content is a user.message's prompt; only its size is kept.
		Content json.RawMessage `json:"content"`
		Success *bool           `json:"success"`
		Result  json.RawMessage `json:"result"`
		Reason  string          `json:"reason"`
		Error   struct {
			Message string `json:"message"`
			// Code is raw: only a failed view's or web_fetch's is read, as text.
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
		AgentName         string          `json:"agentName"`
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
			TimeToFirstTokenMs float64 `json:"timeToFirstTokenMs"`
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
	Calls                                                int
	Input, Output, CacheRead, CacheWrite, Reasoning, Aiu float64
}

// modelSpend is what one model's calls cost.
type modelSpend struct{ Aiu float64 }

// cachePause is how long an agent has to rest before a call counts as one after a
// pause: no provider drops a prompt cache sooner.
const cachePause = 5 * time.Minute

// pauseSum is the model calls after a pause: how long each pause was, and those
// calls that found their context gone from the prompt cache, with the input that
// was charged again and the AI units of these calls.
type pauseSum struct {
	Minutes            []float64
	Cold               int
	ColdInput, ColdAiu float64
}

// lastCall is an agent's last model call and what came after it: a prompt or a
// message to that agent, and for the main agent a subagent that worked.
type lastCall struct {
	at                  time.Time
	input               float64
	prompted, subagents bool
}

// fetchStatus is the HTTP status in the error of a failed web_fetch.
var fetchStatus = regexp.MustCompile(`status code (\d{3})\b`)

type tally struct {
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
	// Shell calls, those that wait (ShellPoll), and repeats of the same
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
	// Those whose only tool calls kept the todo list, or read a subagent.
	MainOnlyTodos, MainOnlyReads int
	Spend                        map[string]*modelSpend
	// The subagents' model calls and spend by model, and how many started of
	// each kind.
	SubModels, SubKinds map[string]int
	SubSpend            map[string]*modelSpend
	// The model calls after a pause, by who paused and why (addPause).
	Pauses map[string]*pauseSum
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
	StepTally
	NetTally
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
	// last is the last model call of each agent, "" the main one.
	last map[string]*lastCall
	// keep is the main agent's last message when that is uam's to keep the
	// prompt cache active: whether its answer is to come, or runs now.
	keep keepStep
	stepScan
}

type keepStep uint8

const (
	keepNone keepStep = iota
	keepSent
	keepAnswer
)

// keeps reports whether e is uam's message that keeps the prompt cache active,
// or the start or end of its answer: no prompt and no turn of anyone's. The
// tokens and the cost of that model call count as any other's.
func (js *journalScan) keeps(e *journalEvent) bool {
	if e.AgentID != "" {
		return false
	}
	was := js.keep
	switch e.Type {
	case "user.message":
		js.keep = keepNone
		if e.Data.Source == keepCacheSource {
			js.keep = keepSent
		}
		return js.keep == keepSent
	case "assistant.turn_start":
		js.keep = keepNone
		if was == keepSent {
			js.keep = keepAnswer
		}
		return was == keepSent
	case "assistant.turn_end":
		js.keep = keepNone
		return was == keepAnswer
	}
	return false
}

// openTurn is a model step: how many tools it called, and how many of these
// calls kept the todo list or read a subagent.
type openTurn struct {
	at                  time.Time
	tools, todos, reads int
	stepWork
}

func newTally() tally {
	return tally{StepTally: newStepTally(), NetTally: newNetTally(), Events: map[string]int{}, Tools: map[string]int{}, Failures: map[string]int{}, Permissions: map[string]int{}, Errors: map[string]int{}, Aborts: map[string]int{},
		Commands: map[[32]byte]int{}, Usage: map[string]*usageSum{}, Models: map[string]int{}, ModelChanges: map[string]int{}, Days: map[string]bool{},
		MainTools: map[string]int{}, Spend: map[string]*modelSpend{}, SubModels: map[string]int{}, SubKinds: map[string]int{}, SubSpend: map[string]*modelSpend{}, Pauses: map[string]*pauseSum{}, FetchFailures: map[string]int{}, FetchFailedHosts: map[[32]byte]int{},
		UamListed: map[string]bool{}, SkillLoads: map[[32]byte]int{}, ViewFailures: map[string]int{}}
}

// merge adds o's counts to t: numbers add, lists append and maps merge by
// key, so the tallies of each journal add up to the tally of them all. First
// and Last keep the earliest and the latest.
func (t *tally) merge(o *tally) {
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

// add counts one event; it reports whether the event is a user prompt.
func (t *tally) add(e *journalEvent, js *journalScan) bool {
	if js.keeps(e) {
		return false
	}
	t.Events[e.Type]++
	if e.Timestamp != "" {
		if t.First == "" || e.Timestamp < t.First {
			t.First = e.Timestamp
		}
		t.Last = max(t.Last, e.Timestamp)
	}
	at, _ := time.Parse(time.RFC3339Nano, e.Timestamp)
	switch e.Type {
	case "subagent.started":
		kind := subagentKind(e.Data.AgentName)
		t.SubKinds[kind]++
		js.kinds[e.AgentID] = kind
	case "tool.execution_start":
		t.addToolStart(e, js)
	case "tool.execution_complete":
		t.addToolResult(e, js, at)
		if e.Data.Success != nil && !*e.Data.Success {
			t.addToolFailure(e, js)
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
			t.addStep(e.AgentID, turn, js)
			t.TurnTools = append(t.TurnTools, float64(turn.tools))
			t.NoTools += b2i(turn.tools == 0)
			if e.AgentID == "" && turn.tools > 0 {
				t.MainWithTools++
				t.MainMulti += b2i(turn.tools >= 2)
				t.MainOnlyTodos += b2i(turn.todos == turn.tools)
				t.MainOnlyReads += b2i(turn.reads == turn.tools)
			}
			if !turn.at.IsZero() && !at.IsZero() {
				t.TurnSecs = append(t.TurnSecs, max(at.Sub(turn.at).Seconds(), 0))
			}
		}
	case "session.usage_record":
		t.addUsage(e, js)
	case "session.compaction_complete":
		js.compacted(e.AgentID)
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
		t.addPrompt(e, js)
		return true
	}
	return false
}

func (t *tally) addToolStart(e *journalEvent, js *journalScan) {
	if e.Data.MCPServerName != "" {
		e.Data.ToolName = mcpToolsRow
	}
	js.tools[e.Data.ToolCallID] = e.Data.ToolName
	t.addToolWork(e, js)
	t.Tools[e.Data.ToolName]++
	// Without a turnId the CLI made the call itself: it reads the result of a
	// subagent that ended.
	if turn := js.turns[e.AgentID]; turn != nil && e.Data.TurnID != "" {
		turn.tools++
		turn.todos += b2i(e.Data.ToolName == "sql" && keepsTodos(e.Data.Arguments))
		turn.reads += b2i(e.Data.ToolName == "read_agent")
	}
	if e.AgentID == "" {
		t.MainTools[e.Data.ToolName]++
	}
	if e.Data.ToolName == "web_fetch" {
		t.addFetch(e, js)
	}
	if e.Data.ToolName == "write_agent" {
		var args struct {
			AgentID string `json:"agent_id"`
		}
		if json.Unmarshal(e.Data.Arguments, &args) == nil && js.last[args.AgentID] != nil {
			js.last[args.AgentID].prompted = true
		}
	}
	if e.Data.ToolName == "bash" || e.Data.ToolName == "shell" {
		seen := js.shell[e.AgentID]
		if seen == nil {
			seen = map[[32]byte]bool{}
			js.shell[e.AgentID] = seen
		}
		t.addShell(e.Data.Arguments, seen)
	}
}

// keepsTodos reports whether an sql call's query names a table of the todo list.
func keepsTodos(raw json.RawMessage) bool {
	var args struct {
		Query string `json:"query"`
	}
	return json.Unmarshal(raw, &args) == nil && todoTable.MatchString(args.Query)
}

func (t *tally) addToolFailure(e *journalEvent, js *journalScan) {
	t.Failures[cmp.Or(js.tools[e.Data.ToolCallID], "unknown")]++
	if js.tools[e.Data.ToolCallID] == "view" {
		t.ViewFailures[viewFailureClass(rawText(e.Data.Error.Code), e.Data.Error.Message)]++
	}
	if host, ok := js.fetchHost[e.Data.ToolCallID]; ok {
		class := fetchFailureClass(rawText(e.Data.Error.Code), e.Data.Error.Message)
		t.FetchFailures[class]++
		if host != "" && blockedFetch[class] {
			js.failedHosts[host] = true
		}
	}
}

// addPrompt counts a user message: the owner's prompt, a subagent's task or
// uam's continuation of a stalled request.
func (t *tally) addPrompt(e *journalEvent, js *journalScan) {
	t.Stalls += b2i(e.Data.Source == stallRetrySource)
	if e.Data.Source != stallRetrySource {
		delete(js.shell, e.AgentID)
		delete(js.before, e.AgentID)
	}
	// The owner's prompts: neither a subagent's task nor uam's
	// continuation of a stalled request.
	if e.AgentID == "" && e.Data.Source != stallRetrySource {
		t.Prompts++
		t.endEdits(js)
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
		if last := js.last[""]; last != nil {
			last.prompted = true
		}
	}
}

// addShell counts a shell call that waits, and one whose command is in seen,
// the agent's commands since its prompt.
func (t *tally) addShell(raw json.RawMessage, seen map[[32]byte]bool) {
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
	t.Polls += b2i(ShellPoll.MatchString(args.Command))
	h := sha256.Sum256([]byte(args.Command))
	t.SameInTurn += b2i(seen[h])
	seen[h] = true
}

// addFetch counts a web_fetch call, and one of a host that already failed in
// this session. The host is kept in memory only, never in the summary.
func (t *tally) addFetch(e *journalEvent, js *journalScan) {
	t.Fetches++
	t.addFetchStart(e.Data.Arguments, js)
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
// here, not that a URL was wrong.
var blockedFetch = map[string]bool{"status_401": true, "status_403": true, "status_407": true, "status_451": true, "timeout": true, "no_answer": true}

// noAnswerRE matches a fetch that got no status: the connection failed, as when
// a firewall drops it or a proxy changes the certificate.
var noAnswerRE = regexp.MustCompile(`(?i)fetch failed|failed to fetch|econn|enotfound|eai_again|certificate|socket|network|proxy|tls|ssl`)

// fetchFailureClass names a failed web_fetch by its error code and message.
func fetchFailureClass(code, message string) string {
	lower := strings.ToLower(message)
	switch {
	case code == "rejected" || code == "denied" || code == "interrupted":
		return "not_run"
	case fetchStatus.MatchString(message):
		return "status_" + fetchStatus.FindStringSubmatch(message)[1]
	case strings.Contains(lower, "timeout") || strings.Contains(lower, "timed out"):
		return "timeout"
	case strings.Contains(lower, "validation error") || strings.Contains(lower, "not supported") || strings.Contains(lower, "blocked address"):
		return "bad_address"
	case noAnswerRE.MatchString(message):
		return "no_answer"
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
func (t *tally) addBaseline(e *journalEvent) {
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

// addSpend adds one call of model, and what it cost.
func addSpend(calls map[string]int, spend map[string]*modelSpend, model string, aiu float64) {
	calls[model]++
	if spend[model] == nil {
		spend[model] = &modelSpend{}
	}
	spend[model].Aiu += aiu
}

// subagentKind is a subagent's kind: the name of one that comes with Copilot, or
// "custom", because the owner's own names stay out of the stats.
func subagentKind(name string) string {
	switch name {
	case "code-review", "explore", "general-purpose", "research", "search-subagent", "task":
		return name
	}
	return "custom"
}

// pauses are the names of the pauses that the rows show.
var pauses = []string{"main_after_prompt", "main_after_subagents", "main_after_command", "subagent_after_message", "subagent_after_command"}

// addPause counts a call of agent after a pause since last. The cache was gone
// when it held less than four fifths of the context that both calls have: the
// first part, tools and system text, is often still there from other threads.
func (t *tally) addPause(agent string, last *lastCall, at time.Time, input, cached, aiu float64) {
	name := "main_after_command"
	switch {
	case agent != "" && last.prompted:
		name = "subagent_after_message"
	case agent != "":
		name = "subagent_after_command"
	case last.prompted:
		name = "main_after_prompt"
	case last.subagents:
		name = "main_after_subagents"
	}
	p := t.Pauses[name]
	if p == nil {
		p = &pauseSum{}
		t.Pauses[name] = p
	}
	p.Minutes = append(p.Minutes, at.Sub(last.at).Minutes())
	if cached < min(input, last.input)*0.8 {
		p.Cold++
		p.ColdInput += input - cached
		p.ColdAiu += aiu
	}
}

// addUsage adds one model call to the total and to its initiator's sums,
// and a main agent's call to its counts.
func (t *tally) addUsage(e *journalEvent, js *journalScan) {
	u := e.Data.Usage
	tokens, count, first := &t.MainToolTokens, &t.MainToolCount, &t.MainFirstInput
	agent := ""
	if u.Initiator == "sub-agent" {
		tokens, count, first, agent = &t.SubToolTokens, &t.SubToolCount, &t.SubFirstInput, cmp.Or(e.AgentID, "subagent")
	} else {
		if js.mainSince >= 0 && js.keep == keepNone {
			js.mainSince++
		}
	}
	// A record without a tool count is an older CLI's: it says nothing here.
	if u.AvailableToolCount > 0 {
		*tokens, *count = append(*tokens, u.ToolTokenCount), append(*count, u.AvailableToolCount)
	}
	model, aiu := cmp.Or(u.Model, "unknown"), u.CopilotUsage.TotalNanoAiu/1e9
	at, _ := time.Parse(time.RFC3339Nano, e.Timestamp)
	if last := js.last[agent]; last == nil {
		*first = append(*first, u.InputTokens)
	} else if at.Sub(last.at) >= cachePause {
		t.addPause(agent, last, at, u.InputTokens, u.CacheReadTokens, aiu)
	}
	js.last[agent] = &lastCall{at: at, input: u.InputTokens}
	if main := js.last[""]; agent != "" && main != nil {
		main.subagents = true
	}
	addSpend(t.Models, t.Spend, model, aiu)
	t.addStepCost(e.AgentID, u.Initiator == "sub-agent", u.InputTokens, aiu, js)
	if u.Initiator == "sub-agent" {
		addSpend(t.SubModels, t.SubSpend, model, aiu)
	}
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
		sum.Aiu += aiu
	}
	if u.TimeToFirstTokenMs > 0 {
		t.Ttfb = append(t.Ttfb, u.TimeToFirstTokenMs)
	}
}
