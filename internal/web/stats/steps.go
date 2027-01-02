package stats

import (
	"cmp"
	"crypto/sha256"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/go-json-experiment/json/v1"
)

// The kinds of a step beside those of a shell command (shellKinds).
const (
	kindEdit   = "edit"
	kindTodos  = "todos"
	kindSQL    = "sql"
	kindAgents = "agents"
	kindWeb    = "web"
	kindMCP    = "mcp"
	kindShell  = "shell_session"
	kindAsk    = "ask"
	kindUAM    = "uam"
	kindSkill  = "skill"
	// A step that calls no tool, and one whose tools are of more than one kind.
	kindReply = "reply"
	kindMixed = "mixed"
)

// toolKinds are the tools that are not a shell command, by what they do.
var toolKinds = map[string]string{
	"view": kindRead, "read_file": kindRead,
	"rg": kindSearch, "grep": kindSearch, "glob": kindSearch, "semantic_code_search": kindSearch, "lsp": kindSearch, "tool_search_tool": kindSearch, "skill_search": kindSearch,
	"edit": kindEdit, "create": kindEdit, "apply_patch": kindEdit, "create_file": kindEdit, "str_replace_based_edit_tool": kindEdit,
	"task": kindAgents, "read_agent": kindAgents, "write_agent": kindAgents, "list_agents": kindAgents, "stop_agent": kindAgents,
	"read_bash": kindShell, "write_bash": kindShell, "stop_bash": kindShell, "list_bash": kindShell,
	"web_fetch": kindWeb, "web_search": kindWeb, "sql": kindSQL, "ask_user": kindAsk, mcpToolsRow: kindMCP, "skill": kindSkill,
}

// largeOutput is the tool result size, in bytes, the output_kb.results_over_8kb
// count starts above.
const largeOutput = 8 << 10

// longestCommand bounds the time that one shell command counts for: in a longer
// one, the command waited for an answer to its permission request.
const longestCommand = time.Hour

// contextSizes name the input of a model call by its size in tokens.
var contextSizes = []struct {
	name string
	from float64
}{{"over_150k", 150_000}, {"100k_to_150k", 100_000}, {"50k_to_100k", 50_000}, {"under_50k", 0}}

var (
	// shellExitRE is how Copilot ends the result of a shell command.
	shellExitRE = regexp.MustCompile(`with exit code (\d+)>\s*$`)
	// compileErrorRE is a compiler's own message, not a failed test's.
	compileErrorRE = regexp.MustCompile(`error TS\d+|error\[E\d+\]|COMPILATION ERROR|\[build failed\]|declared and not used|imported and not used|(?m)^\S+\.go:\d+:\d+: undefined: |^SyntaxError: `)
	codeFileRE     = regexp.MustCompile(`(?i)\.(?:go|tsx?|jsx?|mjs|cjs|py|rs|java|kt|scala|cs|rb|php|c|cc|cpp|h|hpp|swift|vue|svelte|css|scss|sql|sh|tf|ya?ml)$`)
	patchFileRE    = regexp.MustCompile(`(?m)^\*\*\* (?:Update|Add|Delete) File: (.+?)\s*$`)
	lookWordRE     = regexp.MustCompile(`[A-Za-z_][A-Za-z0-9_.-]{3,}`)
)

// stepSum is how many steps or calls there were, and their AI units.
type stepSum struct {
	Calls int
	Aiu   float64
}

// shellSum is the shell commands of one kind: how many, how many of these
// failed, how long they ran and the size of their results.
type shellSum struct {
	Calls, Failed  int
	Seconds, Bytes float64
}

// lookSum is the steps of an agent that only searched or read. Again are those
// right after another one: of the SameFile, or Independent when nothing that
// they name came from the step before, so that both could be one step.
type lookSum struct {
	Steps, Again, SameFile, Independent int
	IndependentAiu                      float64
}

// StepTally counts what the steps of the agents do. A step is one model call
// and the tools it asked for. The name is exported, or gob leaves it out of the
// cache.
type StepTally struct {
	// Steps are by agent and kind, StepRepeats the steps of the same kind as the
	// one before, and Looks by agent.
	Steps       map[string]stepSum
	StepRepeats map[string]int
	Looks       map[string]lookSum
	// ShellWork is by kind, ShellPrograms by the program's name when it is a
	// known one, and ShellJoined the commands that join two or more.
	ShellWork     map[string]shellSum
	ShellPrograms map[string]int
	ShellJoined   int
	// OutputBytes is the size of the results by tool.
	OutputBytes  map[string]float64
	LargeOutputs int
	// Views are the files read with view, again when this agent had read it and
	// nothing edited it since, and lost when a compaction came between.
	Views, ViewsAgain, ViewsLost int
	// The owner prompts that changed code: all, those with a check after the
	// last edit, and those with no shell command at all after it.
	EditPrompts, EditsChecked, EditsAlone, CompileErrors int
	// Context is the main agent's calls by the size of their input.
	Context    map[string]stepSum
	SubKindAiu map[string]float64
}

func newStepTally() StepTally {
	return StepTally{Steps: map[string]stepSum{}, StepRepeats: map[string]int{}, Looks: map[string]lookSum{}, ShellWork: map[string]shellSum{}, ShellPrograms: map[string]int{},
		OutputBytes: map[string]float64{}, Context: map[string]stepSum{}, SubKindAiu: map[string]float64{}}
}

// stepWork is what an open step does: its kinds, its cost, and the words its
// tools were given with the results they gave.
type stepWork struct {
	kinds []string
	aiu   float64
	asked strings.Builder
	gave  strings.Builder
	// lostFetches is how many of its fetches gave nothing.
	lostFetches int
}

// stepScan is the state of the steps while a journal is read.
type stepScan struct {
	// before is each agent's last step since its last prompt.
	before map[string]*openTurn
	calls  map[string]*openCall
	// kinds is each subagent's kind. viewed is the files each agent read:
	// whether a compaction came since.
	kinds  map[string]string
	viewed map[string]map[[32]byte]bool
	// What came after the last edit of code since the owner's prompt.
	edited, checked, ran bool
	// fetched is what the session fetched from the web.
	fetched map[[32]byte]bool
}

func newStepScan() stepScan {
	return stepScan{before: map[string]*openTurn{}, calls: map[string]*openCall{}, kinds: map[string]string{}, viewed: map[string]map[[32]byte]bool{}, fetched: map[[32]byte]bool{}}
}

// openCall is a tool call that runs; shell is its kind when it is a command.
type openCall struct {
	tool, shell string
	at          time.Time
	step        *openTurn
}

// compacted notes that agent's context lost the files it read.
func (s *stepScan) compacted(agent string) {
	for file := range s.viewed[agent] {
		s.viewed[agent][file] = true
	}
}

// toolArguments are the parts of a tool's arguments that say what it does.
type toolArguments struct {
	Command string          `json:"command"`
	Path    string          `json:"path"`
	Query   string          `json:"query"`
	Pattern string          `json:"pattern"`
	Glob    string          `json:"glob"`
	Paths   json.RawMessage `json:"paths"`
}

// addToolWork counts what a tool call does, and notes it for its step.
func (t *tally) addToolWork(e *journalEvent, js *journalScan) {
	var args toolArguments
	_ = json.Unmarshal(e.Data.Arguments, &args)
	at, _ := time.Parse(time.RFC3339Nano, e.Timestamp)
	call := &openCall{tool: e.Data.ToolName, at: at}
	js.calls[e.Data.ToolCallID] = call
	kind := toolKinds[e.Data.ToolName]
	switch {
	case e.Data.ToolName == "bash" || e.Data.ToolName == "shell" || e.Data.ToolName == "powershell":
		work := readShell(args.Command)
		kind, call.shell = work.kind, work.kind
		for _, name := range work.programs {
			t.ShellPrograms[name]++
		}
		t.ShellJoined += b2i(work.commands > 1)
		js.ran = true
		js.checked = js.checked || kind == kindTest || kind == kindBuild || kind == kindLint
	case kind == kindSQL && todoTable.MatchString(args.Query):
		kind = kindTodos
	case kind == kindEdit:
		t.addEdit(e, args.Path, js)
	case e.Data.ToolName == "view" && args.Path != "":
		t.addView(e.AgentID, args.Path, js)
	case kind == "" && (strings.HasPrefix(e.Data.ToolName, "uam") || strings.HasPrefix(e.Data.ToolName, "board_")):
		kind = kindUAM
	}
	// Without a turnId the CLI made the call itself, as in addToolStart.
	if turn := js.turns[e.AgentID]; turn != nil && e.Data.TurnID != "" {
		call.step = turn
		turn.kinds = append(turn.kinds, cmp.Or(kind, kindOther))
		for _, text := range []string{args.Command, args.Path, args.Pattern, args.Glob, string(args.Paths)} {
			turn.asked.WriteString(text + "\n")
		}
	}
}

// addEdit notes the files an edit changes.
func (t *tally) addEdit(e *journalEvent, path string, js *journalScan) {
	files := []string{path}
	if e.Data.ToolName == "apply_patch" {
		files = nil
		for _, m := range patchFileRE.FindAllStringSubmatch(rawText(e.Data.Arguments), -1) {
			files = append(files, m[1])
		}
	}
	for _, file := range files {
		for _, seen := range js.viewed {
			delete(seen, sha256.Sum256([]byte(file)))
		}
		if codeFileRE.MatchString(file) {
			js.edited, js.checked, js.ran = true, false, false
		}
	}
}

// addView counts a file that agent reads, and one that it has read already.
func (t *tally) addView(agent, path string, js *journalScan) {
	t.Views++
	file := sha256.Sum256([]byte(path))
	seen := js.viewed[agent]
	if seen == nil {
		seen = map[[32]byte]bool{}
		js.viewed[agent] = seen
	}
	if lost, again := seen[file]; again {
		t.ViewsAgain++
		t.ViewsLost += b2i(lost)
	}
	seen[file] = false
}

// endEdits counts the owner's prompt that ends here when it changed code.
func (t *tally) endEdits(js *journalScan) {
	if js.edited {
		t.EditPrompts++
		t.EditsChecked += b2i(js.checked)
		t.EditsAlone += b2i(!js.ran)
	}
	js.edited, js.checked, js.ran = false, false, false
}

// addToolResult counts the result of a tool call that ended at at.
func (t *tally) addToolResult(e *journalEvent, js *journalScan, at time.Time) {
	call := js.calls[e.Data.ToolCallID]
	if call == nil {
		return
	}
	delete(js.calls, e.Data.ToolCallID)
	var result struct {
		Content string `json:"content"`
	}
	_ = json.Unmarshal(e.Data.Result, &result)
	size := len(result.Content)
	t.OutputBytes[call.tool] += float64(size)
	t.LargeOutputs += b2i(size > largeOutput)
	if call.step != nil {
		call.step.gave.WriteString(result.Content + "\n")
	}
	failed := e.Data.Success != nil && !*e.Data.Success
	if call.tool == "web_fetch" {
		t.addFetchResult(call, result.Content, failed)
	}
	if call.shell == "" {
		return
	}
	t.addShellNet(call.shell, result.Content)
	sum := t.ShellWork[call.shell]
	sum.Calls++
	sum.Bytes += float64(size)
	exit := shellExitRE.FindStringSubmatch(result.Content[max(0, size-200):])
	sum.Failed += b2i(exit != nil && exit[1] != "0" || failed)
	if !call.at.IsZero() && at.After(call.at) {
		sum.Seconds += min(at.Sub(call.at), longestCommand).Seconds()
	}
	t.ShellWork[call.shell] = sum
	if call.shell == kindTest || call.shell == kindBuild || call.shell == kindLint {
		t.CompileErrors += b2i(compileErrorRE.MatchString(result.Content))
	}
}

// addStepCost adds a model call to the open step of agent, and to the sizes of
// the main agent's context or the cost of a subagent's kind.
func (t *tally) addStepCost(agent string, subagent bool, input, aiu float64, js *journalScan) {
	if turn := js.turns[agent]; turn != nil {
		turn.aiu += aiu
	}
	if subagent {
		t.SubKindAiu[cmp.Or(js.kinds[agent], "unknown")] += aiu
		return
	}
	for _, size := range contextSizes {
		if input >= size.from {
			sum := t.Context[size.name]
			sum.Calls++
			sum.Aiu += aiu
			t.Context[size.name] = sum
			return
		}
	}
}

// kind is what the step did: the kind of all its tools, or mixed.
func (w *stepWork) kind() string {
	if len(w.kinds) == 0 {
		return kindReply
	}
	if slices.ContainsFunc(w.kinds, func(k string) bool { return k != w.kinds[0] }) {
		return kindMixed
	}
	return w.kinds[0]
}

// looks reports whether the step only searched or read.
func (w *stepWork) looks() bool {
	return len(w.kinds) > 0 && !slices.ContainsFunc(w.kinds, func(k string) bool { return k != kindRead && k != kindSearch && k != kindGitRead })
}

// addStep counts a step of agent that ended.
func (t *tally) addStep(agent string, step *openTurn, js *journalScan) {
	who := "main"
	if agent != "" {
		who = "subagent"
	}
	kind := step.kind()
	sum := t.Steps[who+"_"+kind]
	sum.Calls++
	sum.Aiu += step.aiu
	t.Steps[who+"_"+kind] = sum
	before := js.before[agent]
	js.before[agent] = step
	t.addLostFetches(before, step)
	if before != nil {
		t.StepRepeats[kind] += b2i(before.kind() == kind)
	}
	if !step.looks() {
		return
	}
	look := t.Looks[who]
	look.Steps++
	if before != nil && before.looks() {
		look.Again++
		switch lookAfter(before, step) {
		case lookSameFile:
			look.SameFile++
		case lookIndependent:
			look.Independent++
			look.IndependentAiu += step.aiu
		}
	}
	t.Looks[who] = look
}

type lookRelation uint8

const (
	lookFollows lookRelation = iota
	lookSameFile
	lookIndependent
)

// lookAfter says how a step that looks relates to the one before. It follows
// when a word it names is new and stands in what the step before gave. That can
// be by chance, so the independent steps are the least there are.
func lookAfter(before, step *openTurn) lookRelation {
	known := map[string]bool{}
	for _, word := range lookWordRE.FindAllString(before.asked.String(), -1) {
		known[word] = true
	}
	gave, same, fresh := before.gave.String(), false, false
	for _, word := range lookWordRE.FindAllString(step.asked.String(), -1) {
		if known[word] {
			same = same || strings.Contains(word, ".")
			continue
		}
		fresh = true
		if strings.Contains(gave, word) {
			return lookFollows
		}
	}
	if same || !fresh {
		return lookSameFile
	}
	return lookIndependent
}

// shownPrograms and shownOutputs bound the rows of the programs and of the
// tools with the largest results.
const (
	shownPrograms = 15
	shownOutputs  = 8
	shownRepeats  = 10
)

// stepRows adds what the steps and the shell commands do. A kind without a
// count has no row.
func (t *tally) stepRows(out *rows) {
	steps, shell := map[string]int{}, map[string]int{}
	for name, s := range t.Steps {
		steps[name] = s.Calls
	}
	for kind, s := range t.ShellWork {
		shell[kind] = s.Calls
	}
	order := ranked(steps, 0)
	out.counts("steps.", order)
	for _, kv := range order {
		out.some("step_ai_units."+kv.k, int(t.Steps[kv.k].Aiu+0.5))
	}
	out.counts("step_repeats.", ranked(t.StepRepeats, shownRepeats))
	for _, who := range []string{"main", "subagent"} {
		look := t.Looks[who]
		out.add("looks."+who+"_steps", look.Steps)
		out.add("looks."+who+"_after_look", look.Again)
		out.add("looks."+who+"_same_file", look.SameFile)
		out.add("looks."+who+"_independent", look.Independent)
		out.addF("looks."+who+"_independent_ai_units", look.IndependentAiu, 0)
	}

	order = ranked(shell, 0)
	out.counts("shell.", order)
	for _, kv := range order {
		out.some("shell_failed."+kv.k, t.ShellWork[kv.k].Failed)
	}
	for _, kv := range order {
		out.some("shell_minutes."+kv.k, int(t.ShellWork[kv.k].Seconds/60+0.5))
	}
	for _, kv := range order {
		out.some("shell_output_kb."+kv.k, int(t.ShellWork[kv.k].Bytes/1024+0.5))
	}
	out.add("shell_programs.joined_commands", t.ShellJoined)
	out.counts("shell_programs.", ranked(t.ShellPrograms, shownPrograms))

	sizes := map[string]int{}
	for tool, bytes := range t.OutputBytes {
		sizes[tool] = int(bytes/1024 + 0.5)
	}
	out.add("output_kb.results_over_8kb", t.LargeOutputs)
	out.counts("output_kb.", ranked(sizes, shownOutputs))
	out.add("reads.views", t.Views)
	out.add("reads.views_again", t.ViewsAgain)
	out.add("reads.views_again_after_compaction", t.ViewsLost)
	out.add("edits.prompts", t.EditPrompts)
	out.add("edits.prompts_checked_after", t.EditsChecked)
	out.add("edits.prompts_no_command_after", t.EditsAlone)
	out.add("edits.compile_errors", t.CompileErrors)
	for _, size := range slices.Backward(contextSizes) {
		out.add("context.main_calls_"+size.name, t.Context[size.name].Calls)
	}
	for _, size := range slices.Backward(contextSizes) {
		out.addF("context.main_ai_units_"+size.name, t.Context[size.name].Aiu, 0)
	}
	for _, kind := range slices.Sorted(maps.Keys(t.SubKindAiu)) {
		out.addText("subagent_kind_ai_units."+kind, strconv.FormatFloat(t.SubKindAiu[kind], 'f', 0, 64))
	}
}

// counts adds a row for each of list that has a count.
func (r *rows) counts(prefix string, list []tallyRow) {
	for _, kv := range list {
		r.some(prefix+kv.k, kv.n)
	}
}

// some adds the row when it has a count.
func (r *rows) some(key string, n int) {
	if n > 0 {
		r.add(key, n)
	}
}
