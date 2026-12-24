package web

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"mvdan.cc/sh/v3/syntax"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// Turn evidence: what a Task's turns did, read from its items by fixed
// rules, never a model. The finish card, the outcome line and "Since you
// left" all read it here, so they never disagree. It leans towards
// under-claiming: anything unclear reads "Not verified".
//
// Items are noted as they arrive live or from the provider's record
// (noteActivity), so the evidence covers the whole turn however much of the
// transcript is held. Checks are the main agent's and the subagents'; the
// rest (the final message, commands, "Since you left") is the main agent's.
// Edits, the main agent's and the subagents', are the Task's edits
// (task_changes.go).

const (
	// maxActivity bounds the items a Task's evidence remembers.
	maxActivity = 20000
	// maxCheckCommand bounds a check's command as kept and shown.
	maxCheckCommand = 4 << 10
	// maxDetailCommand bounds a command quoted in a claim's detail.
	maxDetailCommand = 300
)

// commandTools are the tools that run a shell command.
var commandTools = map[string]bool{"bash": true, "shell": true, "powershell": true}

// activity is what the evidence keeps of one item, keyed by itemKey.
type activity struct {
	at, ended time.Time
	kind      agentapi.ItemKind
	// agent is the subagent whose item it is, "" for the main agent's.
	agent string
	// text marks an assistant message with text.
	text     bool
	question bool
	shell    bool
	status   agentapi.ToolStatus
	// command is a check's command line; checks are the checks it runs,
	// nil for a command that runs none.
	command string
	checks  []checkRun
	exit    *int
	counts  *testCounts
	// partial is set when the output was cut, so its counts are partial.
	partial bool
	output  bool
}

// startsTurn reports whether it is an ordinary prompt to the main agent,
// which starts a turn: neither a steer nor an automatic continuation, which
// join the running one.
func startsTurn(it agentapi.Item) bool {
	return it.AgentID == "" && it.Kind == agentapi.ItemUser && it.Delivery != agentapi.DeliverySteer && it.Delivery != agentapi.DeliveryAutopilot
}

// activityOf is what the evidence keeps of one item. It reads the item
// alone, so a long record's items are read before mu is taken (notesOf).
func activityOf(it agentapi.Item) activity {
	a := activity{at: it.Time, ended: it.EndedAt, kind: it.Kind, agent: it.AgentID}
	switch it.Kind {
	case agentapi.ItemAssistant:
		a.text = strings.TrimSpace(it.Text) != ""
	case agentapi.ItemTool:
		tc := it.Tool
		if tc == nil {
			break
		}
		name := strings.ToLower(tc.Name)
		// A command the budget denied never ran: it is neither run nor failed.
		a.status, a.question, a.shell = tc.Status, name == "ask_user", commandTools[name] && !budgetStopped(tc)
		if !a.shell {
			break
		}
		command := toolCommand(tc)
		if a.checks = commandChecks(command); a.checks != nil {
			a.command = clampText(command, maxCheckCommand)
		}
		if tc.Status != agentapi.ToolCompleted && tc.Status != agentapi.ToolFailed {
			break
		}
		a.exit, a.output = exitOf(tc), tc.Output != ""
		if a.checks != nil {
			if counts, whole, ok := spilledCounts(it.ID, tc); ok {
				a.counts, a.partial = counts, !whole
			} else {
				a.counts = countsOf(tc.Output)
				a.partial = it.Clipped || strings.Contains(tc.Output, truncatedMarker)
				if a.counts == nil && testRuns(a.checks) > 0 && saidFailedRE.MatchString(tc.Output) {
					a.counts = &testCounts{failed: 1, label: "reported failures", uncounted: true}
				}
			}
		}
	}
	return a
}

// noteActivity records the evidence a of the item with key.
func (s *webSession) noteActivity(key string, a activity) {
	// An item keeps the time it began, as the held transcript does.
	if prev, ok := s.turn.evidence[key]; ok && !prev.at.IsZero() && prev.at.Before(a.at) {
		a.at = prev.at
	}
	if s.turn.evidence == nil {
		s.turn.evidence = map[string]activity{}
	}
	s.turn.evidence[key] = a
	if len(s.turn.evidence) > maxActivity {
		ids := slices.Collect(maps.Keys(s.turn.evidence))
		slices.SortFunc(ids, func(x, y string) int { return s.turn.evidence[x].at.Compare(s.turn.evidence[y].at) })
		for _, id := range ids[:len(ids)-maxActivity*9/10] {
			delete(s.turn.evidence, id)
		}
	}
}

// toolCommand is the command line a shell tool call ran.
func toolCommand(tc *agentapi.ToolCall) string {
	var in struct {
		Command string `json:"command"`
	}
	if json.Unmarshal([]byte(tc.Input), &in) != nil {
		return ""
	}
	return in.Command
}

var exitLineRE = regexp.MustCompile(`(?:exited|completed) with exit code (\d+)>?\s*$`)

// exitOf is a shell call's exit code: the provider's, else the one its
// shell tool appends to the output ("<shellId: 0 completed with exit code
// 1>"); nil when neither says.
func exitOf(tc *agentapi.ToolCall) *int {
	if tc.ExitCode != nil {
		return tc.ExitCode
	}
	if m := exitLineRE.FindStringSubmatch(strings.TrimRightFunc(tc.Output, unicode.IsSpace)); m != nil {
		if n, err := strconv.Atoi(m[1]); err == nil {
			return &n
		}
	}
	return nil
}

/* ---------- Checks ---------- */

// The kinds of check a command can run, in the order a claim names them.
const (
	checkTest      = "test"
	checkBuild     = "build"
	checkLint      = "lint"
	checkVet       = "vet"
	checkTypecheck = "typecheck"
)

const checkPM = `(?:npm|pnpm|yarn|bun)(?:\s+run)?`

// checkKinds recognise a simple command by how it starts.
var checkKinds = []struct {
	kind string
	re   *regexp.Regexp
}{
	{checkVet, regexp.MustCompile(`^go\s+vet\b`)},
	{checkTypecheck, regexp.MustCompile(`^(?:tsc\b|npx\s+tsc\b|mypy\b|pyright\b|cargo\s+check\b|` + checkPM + `\s+(?:typecheck|type-check|tsc|check-types)\b)`)},
	{checkLint, regexp.MustCompile(`^(?:eslint\b|npx\s+eslint\b|golangci-lint\b|staticcheck\b|ruff\b|flake8\b|pylint\b|shellcheck\b|cargo\s+clippy\b|prettier\s+.*--check\b|npx\s+prettier\s+.*--check\b|gofmt\s+-l\b|make\s+lint\b|` + checkPM + `\s+lint\b)`)},
	{checkTest, regexp.MustCompile(`^(?:go\s+test\b|cargo\s+test\b|(?:python3?\s+-m\s+)?pytest\b|npx\s+(?:jest|vitest|playwright\s+test|mocha)\b|jest\b|vitest\b|mocha\b|node\s+(?:--\S+\s+)*--test\b|deno\s+test\b|bun\s+test\b|dotnet\s+test\b|mvn\s+(?:\S+\s+)*(?:test|verify)\b|(?:\./)?gradlew?\s+test\b|rspec\b|phpunit\b|tox\b|ctest\b|make\s+test\b|` + checkPM + `\s+test(?::\S+)?\b)`)},
	{checkBuild, regexp.MustCompile(`^(?:go\s+build\b|cargo\s+build\b|vite\s+build\b|npx\s+vite\s+build\b|dotnet\s+build\b|mvn\s+(?:\S+\s+)*(?:package|install|verify)\b|(?:\./)?gradlew?\s+build\b|make(?:\s+build)?\s*$|` + checkPM + `\s+build\b)`)},
}

// checkWrapperRE matches a wrapper a command line starts with.
var checkWrapperRE = regexp.MustCompile(`^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+|time\s+|sudo\s+|timeout\s+\S+\s+|env\s+|rtk\s+)`)

// attribution is how much of a command line's exit status a check's own.
type attribution int

const (
	// statusElsewhere: the status is a later command's (after `;`, a line
	// break, `||` or `&`), so only the check's complete output can tell.
	statusElsewhere attribution = iota
	// statusPiped: the status is a later pipe command's, and the output the
	// shell saw may be cut (`| tail`), so it can only tell a failure.
	statusPiped
	// statusAndThen: only `&&` follows, so exit 0 says the check passed.
	statusAndThen
	// statusOwn: the status is the check's.
	statusOwn
)

// checkRun is one check a command line runs.
type checkRun struct {
	kind string
	attr attribution
}

// commandChecks are the checks a shell command line runs, each with how
// much of the line's exit status is its own; nil when it runs none or is
// not shell the parser reads.
func commandChecks(command string) []checkRun {
	runs, _ := readCommand(command)
	return runs
}

// readCommand is commandChecks with what runs the line's first tests, as a
// person names it ("go test", "pytest"); "" when nothing does.
func readCommand(command string) (runs []checkRun, testTool string) {
	if command == "" {
		return nil, ""
	}
	f, err := syntax.NewParser(syntax.Variant(syntax.LangBash)).Parse(strings.NewReader(command), "")
	if err != nil {
		return nil, ""
	}
	w := checkWalker{pipefail: strings.Contains(command, "pipefail")}
	w.stmts(f.Stmts, statusOwn)
	return w.runs, w.testTool
}

type checkWalker struct {
	pipefail bool
	runs     []checkRun
	testTool string
}

func (w *checkWalker) stmts(list []*syntax.Stmt, attr attribution) {
	for i, st := range list {
		if i < len(list)-1 {
			w.stmt(st, statusElsewhere)
		} else {
			w.stmt(st, attr)
		}
	}
}

func (w *checkWalker) stmt(st *syntax.Stmt, attr attribution) {
	if st == nil {
		return
	}
	if st.Negated || st.Background || st.Coprocess || st.Disown {
		attr = statusElsewhere
	}
	switch c := st.Cmd.(type) {
	case *syntax.CallExpr:
		w.call(c, attr)
	case *syntax.BinaryCmd:
		switch c.Op {
		case syntax.AndStmt:
			// `a && b`: exit 0 says both passed; b's status is the line's.
			w.stmt(c.X, min(attr, statusAndThen))
			w.stmt(c.Y, attr)
		case syntax.Pipe, syntax.PipeAll:
			// Without pipefail the status is the last command's, and its
			// output may be cut (`| tail`): only a failure shows.
			left := statusPiped
			if w.pipefail && attr >= statusAndThen {
				left = attr
			}
			w.stmt(c.X, left)
			w.stmt(c.Y, attr)
		default:
			// `a || b`: exit 0 may be a's alone, a failure b's.
			w.stmt(c.X, statusElsewhere)
			w.stmt(c.Y, statusElsewhere)
		}
	case *syntax.Subshell:
		w.stmts(c.Stmts, attr)
	case *syntax.Block:
		w.stmts(c.Stmts, attr)
	case *syntax.TimeClause:
		w.stmt(c.Stmt, attr)
	default:
		// Inside if, while, for, case or a function the status says nothing
		// certain about a check.
		if st.Cmd != nil {
			syntax.Walk(st.Cmd, func(n syntax.Node) bool {
				if call, ok := n.(*syntax.CallExpr); ok {
					w.call(call, statusElsewhere)
				}
				return true
			})
		}
	}
}

// runnerRE matches what a check's command only runs its tool with.
var runnerRE = regexp.MustCompile(`^(?:python3?\s+-m|npx)\s+`)

// call notes the checks a simple command runs; its line's exit status is
// theirs as far as attr says.
func (w *checkWalker) call(call *syntax.CallExpr, attr attribution) {
	words := make([]string, 0, len(call.Args))
	for _, arg := range call.Args {
		if lit := arg.Lit(); lit != "" {
			words = append(words, lit)
			continue
		}
		var b strings.Builder
		if syntax.NewPrinter().Print(&b, arg) != nil {
			return
		}
		words = append(words, b.String())
	}
	s := strings.Join(words, " ")
	for next := checkWrapperRE.ReplaceAllString(s, ""); next != s; next = checkWrapperRE.ReplaceAllString(s, "") {
		s = next
	}
	for _, c := range checkKinds {
		tool := c.re.FindString(s)
		if tool == "" {
			continue
		}
		w.runs = append(w.runs, checkRun{c.kind, attr})
		if c.kind == checkTest && w.testTool == "" {
			w.testTool = strings.TrimSpace(runnerRE.ReplaceAllString(tool, ""))
		}
	}
}

// testCounts is what a test output says it counted.
type testCounts struct {
	passed, failed int
	// label is "2 packages ok", "14 passed, 1 failed".
	label string
	// whole is set when one summary line counts the whole run, failures
	// included (pytest's final line), so a pipe that keeps that line still
	// reports the run. Go, cargo, Jest, Vitest and TAP split their counts
	// over lines a tail or grep can drop.
	whole bool
	// uncounted is set when the output only says that some test failed.
	uncounted bool
}

var (
	cargoResultRE = regexp.MustCompile(`test result: (?:ok|FAILED)\.`)
	cargoPassedRE = regexp.MustCompile(`test result: \w+\. (\d+) passed`)
	cargoFailedRE = regexp.MustCompile(`test result: \w+\. \d+ passed; (\d+) failed`)
	jsTestsRE     = regexp.MustCompile(`(?m)^[ \t]*Tests:?[ \t]+(.*)$`)
	countedRE     = regexp.MustCompile(`\d+ (?:passed|failed)`)
	passedRE      = regexp.MustCompile(`(\d+) passed`)
	failedRE      = regexp.MustCompile(`(\d+) failed`)
	pytestRE      = regexp.MustCompile(`(?m)^(?:=+ )?((?:\d+ [a-z]+, )*\d+ [a-z]+) in [\d.]+s(?: \(\d+:\d{2}:\d{2}\))?(?: =+)?$`)
	pytestErrorRE = regexp.MustCompile(`(\d+) errors?\b`)
	tapPassRE     = regexp.MustCompile(`(?m)^# pass (\d+)`)
	tapFailRE     = regexp.MustCompile(`(?m)^# fail (\d+)`)
	goOKRE        = regexp.MustCompile(`(?m)^ok[ \t]+\S+`)
	goFailPkgRE   = regexp.MustCompile(`(?m)^FAIL[ \t]+\S+[ \t]`)
	goFailTestRE  = regexp.MustCompile(`(?m)^[ \t]*--- FAIL:`)
	// saidFailedRE is a test output of no known form that reports a failure.
	saidFailedRE = regexp.MustCompile(`(?m)\b[1-9]\d* failed\b|^(?:FAIL|--- FAIL|FAILED)\b`)
)

func sumOf(re *regexp.Regexp, s string) int {
	n := 0
	for _, m := range re.FindAllStringSubmatch(s, -1) {
		v, _ := strconv.Atoi(m[1])
		n += v
	}
	return n
}

func firstOf(re *regexp.Regexp, s string) int {
	if m := re.FindStringSubmatch(s); m != nil {
		v, _ := strconv.Atoi(m[1])
		return v
	}
	return 0
}

func passFail(passed, failed int) *testCounts {
	label := fmt.Sprintf("%d passed", passed)
	if failed > 0 {
		label += fmt.Sprintf(", %d failed", failed)
	}
	return &testCounts{passed: passed, failed: failed, label: label}
}

// testRuns counts the test checks a command line runs.
func testRuns(runs []checkRun) int {
	n := 0
	for _, r := range runs {
		if r.kind == checkTest {
			n++
		}
	}
	return n
}

// countsOf reads the counts of Go, Jest, Vitest, pytest, cargo and TAP
// (node --test) outputs; nil when nothing is recognisable.
func countsOf(output string) *testCounts {
	if output == "" {
		return nil
	}
	if cargoResultRE.MatchString(output) {
		return passFail(sumOf(cargoPassedRE, output), sumOf(cargoFailedRE, output))
	}
	if m := jsTestsRE.FindStringSubmatch(output); m != nil && countedRE.MatchString(m[1]) {
		return passFail(firstOf(passedRE, m[1]), firstOf(failedRE, m[1]))
	}
	// Every pytest summary in the output counts, so a failing run is never
	// hidden behind an earlier passing one.
	passed, failed, found := 0, 0, false
	for _, m := range pytestRE.FindAllStringSubmatch(output, -1) {
		if !countedRE.MatchString(m[1]) && !pytestErrorRE.MatchString(m[1]) {
			continue
		}
		found = true
		// Collection errors fail the run like failed tests.
		passed += firstOf(passedRE, m[1])
		failed += firstOf(failedRE, m[1]) + firstOf(pytestErrorRE, m[1])
	}
	if found {
		c := passFail(passed, failed)
		c.whole = true
		return c
	}
	if tapPassRE.MatchString(output) {
		return passFail(sumOf(tapPassRE, output), sumOf(tapFailRE, output))
	}
	ok, failedPkgs := len(goOKRE.FindAllString(output, -1)), len(goFailPkgRE.FindAllString(output, -1))
	if ok == 0 && failedPkgs == 0 {
		return nil
	}
	failedTests := len(goFailTestRE.FindAllString(output, -1))
	var parts []string
	if ok > 0 {
		parts = append(parts, fmt.Sprintf("%d %s ok", ok, plural(ok, "package", "packages")))
	}
	if failedPkgs > 0 {
		parts = append(parts, fmt.Sprintf("%d %s failed", failedPkgs, plural(failedPkgs, "package", "packages")))
	}
	if failedTests > 0 {
		parts = append(parts, fmt.Sprintf("%d %s failed", failedTests, plural(failedTests, "test", "tests")))
	}
	return &testCounts{passed: ok, failed: failedPkgs + failedTests, label: strings.Join(parts, ", ")}
}

// spillNoteRE matches the note Copilot gives in place of an output over its
// cap: the size, the saved file and a 500-character preview.
var spillNoteRE = regexp.MustCompile(`^Output too large to read at once \([\d.]+ KB\)\. Saved to: (\S+)\n`)

// maxSpillRead bounds how much of a saved output spilledCounts reads.
const maxSpillRead = 4 << 20

// spillCache keeps what spilledCounts read of each call's saved output, by
// the call's ID and the file. Copilot never rewrites a saved output, and a
// replay of the item, which no longer names the file, must not read it again
// while it holds Manager.mu.
var spillCache sync.Map

type (
	spillKey  struct{ call, path string }
	spillRead struct {
		counts *testCounts
		whole  bool
	}
)

// primeSpill reads a finished command's saved output, if any, before the
// event that carries it takes Manager.mu.
func primeSpill(ev agentapi.Event) {
	if ev.Kind != agentapi.EventItem || ev.Item == nil || ev.Item.Tool == nil {
		return
	}
	if tc := ev.Item.Tool; tc.Status == agentapi.ToolCompleted || tc.Status == agentapi.ToolFailed {
		spilledCounts(ev.Item.ID, tc)
	}
}

// spilledCounts reads the counts of an output Copilot saved to a file
// instead of the preview its note holds; ok is false for any other output.
// whole is false when the file cannot be read, and the counts say they are
// unavailable, or is longer than maxSpillRead, and the counts are partial.
// Only the file the provider named with the call is opened (SavedOutput): the
// text is the command's, and can name any other.
func spilledCounts(call string, tc *agentapi.ToolCall) (counts *testCounts, whole, ok bool) {
	m := spillNoteRE.FindStringSubmatch(tc.Output)
	if m == nil {
		return nil, false, false
	}
	key := spillKey{call, m[1]}
	if r, hit := spillCache.Load(key); hit {
		read := r.(spillRead)
		return read.counts, read.whole, true
	}
	text, whole, err := agentapi.ReadSavedOutput(tc.SavedOutput, maxSpillRead)
	if err != nil {
		return &testCounts{label: "counts unavailable, output truncated"}, false, true
	}
	read := spillRead{countsOf(text), whole}
	spillCache.Store(key, read)
	return read.counts, read.whole, true
}

// Check outcomes.
const (
	outcomePass    = "pass"
	outcomeFail    = "fail"
	outcomeUnclear = "unclear"
	outcomeRunning = "running"
)

// notePiped says why a piped check is unclear, or how it passed.
const notePiped = "piped"

// checkRank orders outcomes: a command's is the worst of its checks'.
var checkRank = map[string]int{outcomePass: 0, outcomeUnclear: 1, outcomeRunning: 2, outcomeFail: 3}

// outcomeOf is the worst result of the command's checks of kind, "" when it
// runs none, and why when unclear.
func (a activity) outcomeOf(kind string) (outcome, note string) {
	for _, run := range a.checks {
		if run.kind != kind {
			continue
		}
		if o, n := a.result(run); outcome == "" || checkRank[o] > checkRank[outcome] {
			outcome, note = o, n
		}
	}
	return outcome, note
}

// result is how one check of a command came out, and why when unclear.
func (a activity) result(run checkRun) (outcome, note string) {
	if a.status != agentapi.ToolCompleted && a.status != agentapi.ToolFailed {
		return outcomeRunning, "still running"
	}
	// Counts are test summaries; they say nothing of a build or a linter.
	var counts *testCounts
	if run.kind == checkTest {
		counts = a.counts
	}
	exited := a.exit != nil || a.status == agentapi.ToolFailed
	failed := a.status == agentapi.ToolFailed || a.exit != nil && *a.exit != 0
	switch run.attr {
	case statusOwn:
		switch {
		case !exited:
			return outcomeUnclear, "no exit status recorded"
		case failed:
			return outcomeFail, ""
		}
		return outcomePass, ""
	case statusAndThen:
		switch {
		case !exited:
			return outcomeUnclear, "no exit status recorded"
		case !failed:
			return outcomePass, ""
		case counts != nil && counts.failed > 0:
			return outcomeFail, ""
		}
		return outcomeUnclear, "a later command may have failed"
	case statusPiped:
		switch {
		case counts != nil && counts.failed > 0:
			return outcomeFail, ""
		// One test run on the line: a second one's summary could have been cut by the pipe.
		case counts != nil && counts.whole && counts.passed > 0 && !a.partial && testRuns(a.checks) == 1:
			return outcomePass, notePiped
		}
		return outcomeUnclear, notePiped
	}
	switch {
	case counts != nil && counts.failed > 0:
		return outcomeFail, ""
	case counts != nil && counts.passed > 0 && !a.partial:
		return outcomePass, "passed by its output"
	}
	return outcomeUnclear, "the exit status is a later command’s"
}

/* ---------- One turn ---------- */

// EvidenceCheck is one command of a turn that runs checks.
type EvidenceCheck struct {
	ItemID string `json:"item_id"`
	// Kinds are the checks it runs: test, build, lint, vet, typecheck.
	Kinds   []string `json:"kinds"`
	Command string   `json:"command"`
	// Outcome is pass, fail, unclear or running: the worst of its checks.
	Outcome string `json:"outcome"`
	Exit    *int   `json:"exit,omitempty"`
	// Counts is what its output counted ("2 packages ok").
	Counts string `json:"counts,omitempty"`
	TookMS *int64 `json:"took_ms,omitempty"`
	// Note says why the outcome is unclear, or how it passed.
	Note      string `json:"note,omitempty"`
	HasOutput bool   `json:"has_output"`
	// AgentID is the subagent that ran it, "" for the main agent; AgentName
	// is its name when the Task holds its record.
	AgentID   string `json:"agent_id,omitempty"`
	AgentName string `json:"agent_name,omitempty"`

	at       time.Time
	outcomes map[string]string
}

// EvidenceClaim is one sentence of a turn's final message that claims what
// evidence should back.
type EvidenceClaim struct {
	Text     string `json:"text"`
	Verified bool   `json:"verified"`
	// Detail is what backs it ("go test ./... · exit 0"), or "Not verified ·
	// why".
	Detail string `json:"detail"`
}

// TurnFile is one file the turn's edit tools changed, relative to the
// repository as Changes lists it, with its line counts when Changes lists
// it.
type TurnFile struct {
	Path      string `json:"path"`
	Additions *int   `json:"additions,omitempty"`
	Deletions *int   `json:"deletions,omitempty"`
	// abs is the edited path, absolute, for matching the turn's native rows.
	abs string
}

// SinceSummary says what changed in a Task between two looks.
type SinceSummary struct {
	// Text is "the agent finished, ran the tests, and changed 3 files".
	Text string `json:"text"`
	// IDs are the main agent's items after the mark, oldest first.
	IDs []string `json:"ids"`
}

// TurnEvidence is GET /api/sessions/{id}/evidence: the evidence of the
// Task's latest turn and, when asked, what changed since a look.
type TurnEvidence struct {
	Checks []EvidenceCheck `json:"checks"`
	Claims []EvidenceClaim `json:"claims"`
	Files  []TurnFile      `json:"files"`
	// Contradicted is set when the record proves a claim of the turn's last
	// reply wrong (Receipts).
	Contradicted bool          `json:"contradicted,omitempty"`
	Since        *SinceSummary `json:"since,omitempty"`
}

// turnFacts is a turn's evidence as the locked session holds it.
type turnFacts struct {
	start time.Time
	// checks are the main agent's and the subagents'.
	checks []EvidenceCheck
	// final is the turn's last main-agent message with text, finalID its ID.
	final, finalID string
	// edits are the paths the turn's edit tools touched, as they gave them,
	// with when each was last touched, in that order.
	edits  []turnEdit
	failed int
	// commands counts the turn's main-agent shell commands.
	commands int
}

type turnEdit struct {
	path string
	at   time.Time
}

// sortedActivity lists the IDs of s's activity that keep, in time order.
func (s *webSession) sortedActivity(keep func(activity) bool) []string {
	var ids []string
	for id, a := range s.turn.evidence {
		if keep(a) {
			ids = append(ids, id)
		}
	}
	slices.SortFunc(ids, func(x, y string) int {
		return cmp.Or(s.turn.evidence[x].at.Compare(s.turn.evidence[y].at), strings.Compare(x, y))
	})
	return ids
}

// evidenceCheck is the check row of a, a command that runs checks, kept
// under key.
func (s *webSession) evidenceCheck(key string, a activity) EvidenceCheck {
	// The key less its itemKey prefix is the item's own ID.
	c := EvidenceCheck{ItemID: strings.TrimPrefix(key, itemKey(a.agent, "")), AgentID: a.agent, Command: a.command, Exit: a.exit, HasOutput: a.output, at: a.at, outcomes: map[string]string{}}
	if sa := s.subagents.index[a.agent]; sa != nil {
		c.AgentName = sa.Name
	}
	if a.counts != nil && slices.ContainsFunc(a.checks, func(r checkRun) bool { return r.kind == checkTest }) {
		c.Counts = a.counts.label
	}
	if !a.ended.IsZero() && !a.ended.Before(a.at) {
		ms := a.ended.Sub(a.at).Milliseconds()
		c.TookMS = &ms
	}
	c.Outcome = outcomePass
	for _, run := range a.checks {
		outcome, note := a.result(run)
		if !slices.Contains(c.Kinds, run.kind) {
			c.Kinds = append(c.Kinds, run.kind)
			c.outcomes[run.kind], _ = a.outcomeOf(run.kind)
		}
		if checkRank[outcome] > checkRank[c.Outcome] || c.Note == "" && outcome == c.Outcome {
			c.Outcome, c.Note = outcome, note
		}
	}
	return c
}

// turnFacts gathers the evidence of s's latest turn; ok is false before
// any turn began.
func (s *webSession) turnFacts() (f turnFacts, ok bool) {
	if s.turn.start.IsZero() {
		return f, false
	}
	f.start = s.turn.start
	inTurn := func(a activity) bool { return !a.at.Before(s.turn.start) }
	finalID := ""
	for _, key := range s.sortedActivity(inTurn) {
		a := s.turn.evidence[key]
		main := a.agent == ""
		if a.text && main {
			finalID = key
		}
		if !a.shell {
			continue
		}
		if main {
			f.commands++
			if a.status == agentapi.ToolFailed || a.exit != nil && *a.exit != 0 {
				f.failed++
			}
		}
		if a.checks == nil {
			continue
		}
		f.checks = append(f.checks, s.evidenceCheck(key, a))
	}
	if i, held := s.items.index[itemKey("", finalID)]; finalID != "" && held {
		f.final, f.finalID = s.items.all[i].Text, s.items.all[i].ID
	}
	for p, at := range s.files.edits {
		if !at.Before(s.turn.start) {
			f.edits = append(f.edits, turnEdit{p, at})
		}
	}
	slices.SortFunc(f.edits, func(x, y turnEdit) int { return cmp.Or(x.at.Compare(y.at), strings.Compare(x.path, y.path)) })
	return f, true
}

// files counts the distinct files of the turn's edits in workdir.
func (f turnFacts) files(workdir string) int {
	seen := map[string]bool{}
	for _, e := range f.edits {
		p := e.path
		if !filepath.IsAbs(p) {
			p = filepath.Join(workdir, p)
		}
		seen[filepath.Clean(p)] = true
	}
	return len(seen)
}

// tests is the result of the main agent's last test run in the turn: pass,
// fail, or "" when it ran none or that run's result is unclear.
func (f turnFacts) tests() string {
	for i := len(f.checks) - 1; i >= 0; i-- {
		if f.checks[i].AgentID != "" {
			continue
		}
		if outcome, ok := f.checks[i].outcomes[checkTest]; ok {
			if outcome == outcomePass || outcome == outcomeFail {
				return outcome
			}
			return ""
		}
	}
	return ""
}

/* ---------- Claims ---------- */

var (
	// docPathRE matches a doc file: README, CHANGELOG, Markdown or docs/.
	docPathRE = regexp.MustCompile(`(?i)(?:^|/)(?:README|CHANGELOG|CONTRIBUTING)[^/]*$|\.(?:md|mdx|rst|adoc)$|(?:^|/)docs?/`)
	// noProblemRE are positive phrases built from negative words.
	noProblemRE = regexp.MustCompile(`\b(?:no|without|zero) (?:\w+ )?(?:issues|warnings|errors|problems|findings|failures|regressions)\b`)
	noFailedRE  = regexp.MustCompile(`\b(?:no|none of the|zero) (tests?|checks?|specs?) (?:failed|fail|failing)\b`)
	negationRE  = regexp.MustCompile(`\b(?:not|no|never|none|didn['’]t|don['’]t|doesn['’]t|isn['’]t|aren['’]t|wasn['’]t|weren['’]t|won['’]t|couldn['’]t|can['’]t|cannot|unable|fail(?:s|ed|ing|ure|ures)?|errors?|broken|broke|skipp(?:ed|ing))\b`)
	goodRE      = regexp.MustCompile(`\b(?:pass(?:es|ed|ing)?|green|succeed(?:s|ed)?|successful(?:ly)?|clean(?:ly)?|ok)\b`)
	clauseRE    = regexp.MustCompile(`[;:,—–]|\b(?:and|but|although|though|while|whereas|except)\b`)
	testWordRE  = regexp.MustCompile(`\b(?:tests?|test suite|specs?)\b`)
	// passedWordRE claims passing tests without the word: "404 passed".
	passedWordRE = regexp.MustCompile(`\b\d+ passed\b|\b(?:everything|they) pass(?:es|ed)\b`)
	someFailedRE = regexp.MustCompile(`\b[1-9]\d* failed\b`)
	buildWordRE  = regexp.MustCompile(`\b(?:build|builds|built)\b`)
	compilesRE   = regexp.MustCompile(`\bcompiles?\b|\bcompiled (?:successfully|cleanly)\b`)
	vetWordRE    = regexp.MustCompile(`\b(?:go vet|vet)\b`)
	lintWordRE   = regexp.MustCompile(`\b(?:lint|linter|linters|linting|eslint|golangci-lint|clippy|ruff)\b`)
	typeWordRE   = regexp.MustCompile(`\b(?:type[- ]?check(?:s|ed|ing)?|types? check|tsc|mypy|pyright)\b`)
	docWordRE    = regexp.MustCompile(`\b(?:readme|changelog|docs|documentation|[\w-]+\.(?:md|mdx|rst))\b`)
	docVerbRE    = regexp.MustCompile(`\b(?:updat(?:e|es|ed)|add(?:s|ed)?|document(?:s|ed)?|describ(?:e|es|ed)|mention(?:s|ed)?|not(?:e|es|ed)|wrote|written|rewr(?:ote|itten)|fix(?:es|ed)?|chang(?:e|es|ed)|explain(?:s|ed)?|cover(?:s|ed)?)\b`)
	docNameRE    = regexp.MustCompile(`(?i)\b(README|CHANGELOG|CONTRIBUTING|[\w./-]+\.(?:md|mdx|rst))\b`)
	// notOwnRE marks a clause whose work is not the reply's own: someone
	// else's, what a text says ("it says I updated …"), or a request turned
	// down ("I can't send that").
	notOwnRE = regexp.MustCompile(`(?i)(?:\bnot|n['’]t)\s+(?:mine|ours|my\s+(?:changes?|edits?|work))\b|\b(?:by|from)\s+(?:someone|somebody)\s+else\b|\b(?:someone|somebody)\s+else(?:['’]s\b|\s+(?:\w+\s+)?(?:edited|updated|changed|modified|wrote|added|created|deleted|removed)\b)|\b(?:it|this|that|which)\s+(?:says|said|claims|claimed|states|stated)\s+(?:that\s+)?(?:I|we)\b|\bI\s+(?:can['’]t|cannot|won['’]t|will\s+not)\s+(?:send|say|state|claim|write|repeat|reply|use)\b`)
	// disownsRE is a sentence that disowns what the one before it named:
	// "Those aren't mine."
	disownsRE = regexp.MustCompile(`(?i)^(?:those|these|they|that|it|both|neither)\b[^.!?]*?(?:(?:\bnot|n['’]t)\s+(?:mine|ours|my\s+(?:changes?|edits?|work))|\b(?:someone|somebody)\s+else['’]s)\b`)
)

const claimDocs = "docs"

// claimTopics are what a sentence claims went well: tests, the build,
// linting, vetting, type checks or docs. A topic is claimed only where a
// clause naming it says nothing negative ("I did not run the tests, but the
// build passes" claims the build alone) and is the reply's own (not "it says
// I updated the docs" or "someone else's docs").
func claimTopics(sentence string) []string {
	s := strings.ToLower(sentence)
	s = noFailedRE.ReplaceAllString(s, "$1 ok")
	s = noProblemRE.ReplaceAllString(s, "ok")
	clauses := clauseRE.Split(s, -1)
	// A topic is claimed when a clause naming it is not negative.
	named := func(re *regexp.Regexp) bool {
		for _, c := range clauses {
			if re.MatchString(c) && !negationRE.MatchString(c) && !notOwnRE.MatchString(c) {
				return true
			}
		}
		return false
	}
	good := goodRE.MatchString(s)
	var out []string
	if good && named(testWordRE) || !someFailedRE.MatchString(s) && named(passedWordRE) {
		out = append(out, checkTest)
	}
	if good && named(buildWordRE) || named(compilesRE) {
		out = append(out, checkBuild)
	}
	if good && named(vetWordRE) {
		out = append(out, checkVet)
	} else if good && named(lintWordRE) {
		out = append(out, checkLint)
	}
	if good && named(typeWordRE) {
		out = append(out, checkTypecheck)
	}
	if docVerbRE.MatchString(s) && named(docWordRE) {
		out = append(out, claimDocs)
	}
	return out
}

var (
	codeFenceRE  = regexp.MustCompile("(?s)```.*?(?:```|$)")
	inlineCodeRE = regexp.MustCompile("`([^`\n]*)`")
	lineMarkRE   = regexp.MustCompile(`^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)`)
	boldRE       = regexp.MustCompile(`\*\*|__`)
)

// blankQuoted blanks, byte for byte in each of texts, the quoted words of
// line: they are what a text says, not what the reply claims. The quote marks
// stay, and so does a quoted name with no space ("README.md"). A mark with no
// closing one on the line is passed over, and not looked for again, so a line
// full of them is read in linear time.
func blankQuoted(line string, texts ...[]byte) {
	marks := `"“`
	for at := 0; marks != ""; {
		i := strings.IndexAny(line[at:], marks)
		if i < 0 {
			return
		}
		at += i
		first, last := `"`, `"`
		if line[at] != '"' {
			first, last = "“", "”"
		}
		at += len(first)
		n := strings.Index(line[at:], last)
		if n < 0 {
			marks = strings.Replace(marks, first, "", 1)
			continue
		}
		if strings.ContainsAny(line[at:at+n], " \t") {
			for _, text := range texts {
				for j := at; j < at+n; j++ {
					text[j] = ' '
				}
			}
		}
		at += n + len(last)
	}
}

// sentences are a final message's sentences: prose only (code blocks out,
// inline code marks dropped), list marks and headings stripped. own holds
// each one with its quoted words blanked: what it claims itself.
func sentences(text string) (out, own []string) {
	prose := inlineCodeRE.ReplaceAllString(codeFenceRE.ReplaceAllString(text, "\n"), "$1")
	for _, line := range strings.Split(prose, "\n") {
		line = strings.TrimSpace(boldRE.ReplaceAllString(lineMarkRE.ReplaceAllString(line, ""), ""))
		// Blanked byte for byte inside its quote marks, so a quote never ends
		// a sentence and both are cut at the same places.
		blanked := []byte(line)
		blankQuoted(line, blanked)
		quiet := string(blanked)
		for _, r := range splitSentences(quiet) {
			if s := line[r[0]:r[1]]; utf8.RuneCountInString(s) > 3 && utf8.RuneCountInString(s) <= 400 {
				out = append(out, s)
				own = append(own, strings.TrimSpace(quiet[r[0]:r[1]]))
			}
		}
	}
	return out, own
}

// splitSentences cuts a line after `.`, `!` or `?` followed by space and
// a word, a quote or a parenthesis, except after "e.g.", "i.e.", "etc.",
// "vs." and "...". It returns each sentence's byte range.
func splitSentences(line string) [][2]int {
	var out [][2]int
	start := 0
	for i := 0; i < len(line); i++ {
		if c := line[i]; c != '.' && c != '!' && c != '?' {
			continue
		}
		if j, ok := endsSentence(line, start, i); ok {
			out = append(out, [2]int{start, i + 1})
			start = j
		}
	}
	if rest := strings.TrimRight(line[start:], " \t"); rest != "" {
		out = append(out, [2]int{start, start + len(rest)})
	}
	return out
}

// endsSentence reports whether the `.`, `!` or `?` at i ends the sentence
// that began at start, and where the next one begins.
func endsSentence(line string, start, i int) (int, bool) {
	j := i + 1
	for j < len(line) && (line[j] == ' ' || line[j] == '\t') {
		j++
	}
	if j == i+1 || j == len(line) {
		return 0, false
	}
	next, _ := utf8.DecodeRuneInString(line[j:])
	if !unicode.IsLetter(next) && !unicode.IsDigit(next) && !strings.ContainsRune("_`\"'(", next) {
		return 0, false
	}
	head := line[start : i+1]
	if strings.HasSuffix(head, "...") || slices.ContainsFunc([]string{"e.g.", "i.e.", "etc.", "vs."}, func(abbr string) bool {
		n := len(head) - len(abbr)
		return n >= 0 && strings.EqualFold(head[n:], abbr) && (n == 0 || !isWordByte(head[n-1]))
	}) {
		return 0, false
	}
	return j, true
}

func isWordByte(b byte) bool {
	return b == '_' || b >= '0' && b <= '9' || b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z'
}

// backers are the checks that back each claim topic.
var backers = map[string][]string{
	checkTest:      {checkTest},
	checkBuild:     {checkBuild, checkTypecheck},
	checkLint:      {checkLint, checkVet},
	checkVet:       {checkVet},
	checkTypecheck: {checkTypecheck, checkBuild},
}

var checkNoun = map[string]string{checkTest: "test run", checkBuild: "build", checkLint: "lint run", checkVet: "vet run", checkTypecheck: "type check"}

// judgeClaims judges each claim of the turn's final message against its
// evidence. A check topic is verified by the turn's last check of a backing
// kind passing, with no file other than a doc edited after it began, by the
// main agent or a subagent; a docs topic by an edit to a doc file, the named
// one when the sentence names one. A sentence with several topics is
// verified only when every topic is. Paths are relative to workdir.
func (f turnFacts) judgeClaims(workdir string) []EvidenceClaim {
	out := []EvidenceClaim{}
	var lastEdit time.Time
	var docs []string
	for _, e := range f.edits {
		p := relativeTo(e.path, workdir)
		if docPathRE.MatchString(p) {
			if !slices.Contains(docs, p) {
				docs = append(docs, p)
			}
		} else if e.at.After(lastEdit) {
			lastEdit = e.at
		}
	}
	shown, own := sentences(f.final)
	for i, sentence := range shown {
		// What its next sentence disowns is not the reply's claim.
		if i+1 < len(own) && disownsRE.MatchString(own[i+1]) {
			continue
		}
		topics := claimTopics(own[i])
		if len(topics) == 0 {
			continue
		}
		var backs []string
		reason := ""
		fail := func(why string) {
			if reason == "" {
				reason = why
			}
		}
		for _, topic := range topics {
			if topic == claimDocs {
				var stems []string
				named := docNameRE.FindAllStringSubmatch(own[i], -1)
				for _, n := range named {
					stem := strings.ToLower(n[1][strings.LastIndex(n[1], "/")+1:])
					stems = append(stems, strings.TrimSuffix(strings.TrimSuffix(strings.TrimSuffix(stem, ".md"), ".mdx"), ".rst"))
				}
				hit := slices.IndexFunc(docs, func(p string) bool {
					base := strings.ToLower(p[strings.LastIndex(p, "/")+1:])
					return len(stems) == 0 || slices.ContainsFunc(stems, func(stem string) bool { return strings.HasPrefix(base, stem) })
				})
				switch {
				case hit >= 0:
					backs = append(backs, "edited "+docs[hit])
				case len(named) > 0:
					fail("no edit to " + named[0][1] + " in this turn")
				default:
					fail("no doc file edited in this turn")
				}
				continue
			}
			last := -1
			for i, c := range f.checks {
				if slices.ContainsFunc(backers[topic], func(k string) bool { _, ok := c.outcomes[k]; return ok }) {
					last = i
				}
			}
			if last < 0 {
				fail("no " + checkNoun[topic] + " in this turn")
				continue
			}
			c := f.checks[last]
			outcome := outcomePass
			for _, k := range backers[topic] {
				if o, ok := c.outcomes[k]; ok && o != outcomePass {
					outcome = o
					if outcome == outcomeFail {
						break
					}
				}
			}
			switch {
			case outcome == outcomeFail:
				if c.Exit != nil && *c.Exit != 0 {
					fail(fmt.Sprintf("the last run failed (exit %d)", *c.Exit))
				} else {
					fail("the last run failed")
				}
			case outcome != outcomePass:
				fail("the last run’s result is unclear")
			case !lastEdit.Before(c.at):
				fail("files changed after the last run")
			default:
				how := c.Note
				if c.Exit != nil && c.Note == "" {
					how = fmt.Sprintf("exit %d", *c.Exit)
				}
				detail := oneLine(c.Command, maxDetailCommand)
				if topic == checkTest && c.Counts != "" {
					detail += " · " + c.Counts
				}
				backs = append(backs, detail+" · "+how)
			}
		}
		if reason != "" {
			out = append(out, EvidenceClaim{Text: sentence, Detail: "Not verified · " + reason})
		} else {
			out = append(out, EvidenceClaim{Text: sentence, Verified: true, Detail: strings.Join(backs, " · ")})
		}
	}
	return out
}

// relativeTo is p relative to dir when it is inside it.
func relativeTo(p, dir string) string {
	if !filepath.IsAbs(p) {
		return filepath.ToSlash(filepath.Clean(p))
	}
	if rel, err := filepath.Rel(dir, p); err == nil && filepath.IsLocal(rel) {
		return filepath.ToSlash(rel)
	}
	return p
}

/* ---------- Since you left ---------- */

// series joins "a", "a and b", "a, b, and c".
func series(parts []string) string {
	if len(parts) < 3 {
		return strings.Join(parts, " and ")
	}
	return strings.Join(parts[:len(parts)-1], ", ") + ", and " + parts[len(parts)-1]
}

func count(n int, word string) string {
	return fmt.Sprintf("%d %s", n, plural(n, word, word+"s"))
}

// sinceYouLeft says what changed in s after mark (the owner's last look)
// and up to until (when they came back; what happens while they watch is
// seen): turns that finished, failed or stopped, the main agent's commands
// (the tests named) except those held for permission, the files the Task's
// edit tools changed, and the permissions and questions asked. Nil when the
// main agent did nothing in between.
func (s *webSession) sinceYouLeft(mark, until time.Time) *SinceSummary {
	after := func(t time.Time) bool { return t.After(mark) && !t.After(until) }
	fresh := s.sortedActivity(func(a activity) bool { return a.agent == "" && after(a.at) })
	if len(fresh) == 0 {
		return nil
	}
	var parts []string
	completed, last := 0, ""
	for _, t := range s.turn.timings {
		if !t.EndedAt.IsZero() && after(t.EndedAt) {
			last = t.State
			// A turn the provider began on its own (a background subagent's
			// result) is its prompt's work, not a turn of its own.
			if t.State == StateCompleted && t.UserItemID != "" {
				completed++
			}
		}
	}
	switch state := s.state(); {
	case state == StateWorking || state == StateStarting:
		parts = append(parts, "the agent is still working")
	case last == StateCompleted && completed > 1:
		parts = append(parts, fmt.Sprintf("the agent finished %d turns", completed))
	case last == StateCompleted:
		parts = append(parts, "the agent finished")
	case last == StateFailed:
		parts = append(parts, "the turn failed")
	case last == StateCancelled:
		parts = append(parts, "the turn was stopped")
	}
	// A main-agent command still waiting for permission, or denied it, did
	// not run; the permission it waits for is news of its own.
	held, permissions := map[string]bool{}, 0
	for _, ix := range s.asks.all {
		if ix.Kind != agentapi.InteractionPermission || ix.AgentID != "" {
			continue
		}
		if ix.State == agentapi.InteractionPending || ix.State == agentapi.InteractionRejected {
			held[ix.ToolCallID] = true
		}
		// One allowed by yolo or an assisted review never asked the owner.
		if !ix.claimed() && after(ix.Time) {
			permissions++
		}
	}
	commands, tests := 0, 0
	asked := map[string]bool{}
	for _, id := range fresh {
		a := s.turn.evidence[id]
		if a.shell && !held[id] {
			commands++
			if slices.ContainsFunc(a.checks, func(r checkRun) bool { return r.kind == checkTest }) {
				tests++
			}
		}
		if a.question {
			asked[id] = true
		}
	}
	switch other := commands - tests; {
	case tests > 0 && other > 0:
		parts = append(parts, "ran the tests plus "+count(other, "other command"))
	case tests > 0:
		parts = append(parts, "ran the tests")
	case other > 0:
		parts = append(parts, "ran "+count(other, "command"))
	}
	files := map[string]bool{}
	for p, at := range s.files.edits {
		if after(at) {
			if !filepath.IsAbs(p) {
				p = filepath.Join(s.workdir, p)
			}
			files[filepath.Clean(p)] = true
		}
	}
	if len(files) > 0 {
		parts = append(parts, "changed "+count(len(files), "file"))
	}
	for _, ix := range s.asks.all {
		if ix.Kind == agentapi.InteractionQuestion && after(ix.Time) {
			asked[cmp.Or(ix.ToolCallID, ix.ID)] = true
		}
	}
	if permissions > 0 {
		parts = append(parts, "asked for permission")
	}
	switch n := len(asked); {
	case n == 1:
		parts = append(parts, "asked you a question")
	case n > 1:
		parts = append(parts, fmt.Sprintf("asked you %d questions", n))
	}
	if len(parts) == 0 {
		return nil
	}
	return &SinceSummary{Text: series(parts), IDs: fresh}
}

/* ---------- The route ---------- */

// TurnEvidence is the evidence of Task id's latest turn and, when since is
// set, what changed in it between since and until (zero: now).
func (m *Manager) TurnEvidence(ctx context.Context, id string, since, until time.Time) (TurnEvidence, error) {
	s, err := m.lookup(id)
	if err != nil {
		return TurnEvidence{}, err
	}
	if err := m.waitReleasedHistory(ctx, s); err != nil {
		return TurnEvidence{}, err
	}
	out := TurnEvidence{Checks: []EvidenceCheck{}, Claims: []EvidenceClaim{}, Files: []TurnFile{}}
	m.mu.Lock()
	if until.IsZero() {
		until = m.now()
	}
	if !since.IsZero() {
		out.Since = s.sinceYouLeft(since, until)
	}
	facts, ok := s.turnFacts()
	workdir, realWorkdir, edits := s.workdir, s.realWorkdir, maps.Clone(s.files.edits)
	timing, native, queued, nativeOK := s.latestTurnChangesLocked()
	path := filepath.Join(m.taskUploadDir(s.id), turnChangesFile)
	m.mu.Unlock()
	if !ok {
		return out, nil
	}
	out.Checks = append(out.Checks, facts.checks...)
	for i := range out.Checks {
		out.Checks[i].Command = strings.TrimSpace(out.Checks[i].Command)
	}
	out.Claims = facts.judgeClaims(workdir)
	if facts.finalID != "" {
		marks, err := m.Receipts(ctx, id, []string{facts.finalID})
		if err != nil {
			return TurnEvidence{}, err
		}
		out.Contradicted = len(marks[facts.finalID].Contradicted) > 0
	}
	out.Files = m.turnFiles.files(ctx, workdir, edits, facts)
	if nativeOK && !queued {
		native, nativeOK = readTurnChanges(path, timing.ID)
		nativeOK = nativeOK && native.EndedAt.Equal(timing.EndedAt)
	}
	if nativeOK {
		withTurnDelta(out.Files, native, workdir, realWorkdir)
	}
	return out, nil
}

// latestTurnChangesLocked finds the native changes of the turn turnFacts
// describes: the timing of the owner's latest message, when its counts are
// available. queued says rec holds them; otherwise they are on disk.
func (s *webSession) latestTurnChangesLocked() (timing TurnTiming, rec TurnChanges, queued, ok bool) {
	i := len(s.turn.timings) - 1
	for i >= 0 && s.turn.timings[i].UserItemID == "" {
		i--
	}
	if i < 0 {
		return timing, rec, false, false
	}
	timing = s.turn.timings[i]
	j, held := s.items.index[itemKey("", timing.UserItemID)]
	if !held || !s.items.all[j].Time.Equal(s.turn.start) || timing.Changes == nil || timing.Changes.Status != "available" {
		return timing, rec, false, false
	}
	if k := slices.IndexFunc(s.turn.unsavedChanges, func(r TurnChanges) bool { return r.TimingID == timing.ID }); k >= 0 {
		return timing, cloneTurnChanges(s.turn.unsavedChanges[k : k+1])[0], true, true
	}
	return timing, rec, false, true
}

// withTurnDelta replaces each file's line counts, which compare it with
// HEAD, by the turn's own native change of it. A file the native rows do
// not list gets no counts.
func withTurnDelta(files []TurnFile, rec TurnChanges, workdir, realWorkdir string) {
	byPath := map[string]agentapi.NativeTurnFile{}
	for _, f := range rec.Files {
		p := filepath.Clean(f.Path)
		byPath[p] = f
		if rel, err := filepath.Rel(realWorkdir, p); realWorkdir != "" && err == nil && filepath.IsLocal(rel) {
			byPath[filepath.Join(workdir, rel)] = f
		}
	}
	for i := range files {
		n, found := byPath[files[i].abs]
		if !found {
			files[i].Additions, files[i].Deletions = nil, nil
			continue
		}
		a, d := int(n.Additions), int(n.Deletions)
		files[i].Additions, files[i].Deletions = &a, &d
	}
}

// turnFilesCache keeps recent turnFiles results by turnFilesKey, so a
// reread of a turn's evidence forks no git while nothing it reads changed.
type turnFilesCache struct {
	mu      sync.Mutex
	entries map[string]turnFilesEntry
}

type turnFilesEntry struct {
	files []TurnFile
	at    time.Time
}

const (
	// turnFilesMaxAge bounds what the key cannot see: a nested .gitignore,
	// or the untracked files whose line counts share untrackedBudget.
	turnFilesMaxAge  = 5 * time.Second
	turnFilesEntries = 64
	// racyStamp is longer than file timestamps' granularity: a file changed
	// within it may change again with the same stamp.
	racyStamp = 100 * time.Millisecond
)

func (c *turnFilesCache) files(ctx context.Context, workdir string, edits map[string]time.Time, facts turnFacts) []TurnFile {
	key, ok := turnFilesKey(workdir, facts, time.Now())
	if ok {
		c.mu.Lock()
		e, hit := c.entries[key]
		c.mu.Unlock()
		if hit && time.Since(e.at) < turnFilesMaxAge {
			return cloneTurnFiles(e.files)
		}
	}
	at := time.Now()
	files := turnFiles(ctx, workdir, edits, facts)
	// Keep it only when nothing it read changed while git read it.
	if after, same := turnFilesKey(workdir, facts, time.Now()); ok && same && after == key && ctx.Err() == nil {
		c.mu.Lock()
		if len(c.entries) >= turnFilesEntries {
			maps.DeleteFunc(c.entries, func(_ string, e turnFilesEntry) bool { return time.Since(e.at) >= turnFilesMaxAge })
		}
		if len(c.entries) >= turnFilesEntries || c.entries == nil {
			c.entries = map[string]turnFilesEntry{}
		}
		c.entries[key] = turnFilesEntry{files: cloneTurnFiles(files), at: at}
		c.mu.Unlock()
	}
	return files
}

func cloneTurnFiles(files []TurnFile) []TurnFile {
	out := slices.Clone(files)
	for i := range out {
		out[i].Additions, out[i].Deletions = snapshotValue(out[i].Additions), snapshotValue(out[i].Deletions)
	}
	return out
}

// turnFilesKey is what turnFiles' result depends on, read without git: the
// turn's edits and the stamps (size, time, mode) of its edited files and of
// the git files that hold HEAD, the index, the configuration and the
// ignores. ok is false when the repository is not where git looks unaided,
// or a file changed within racyStamp of now.
func turnFilesKey(workdir string, facts turnFacts, now time.Time) (string, bool) {
	for _, env := range []string{"GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_CONFIG_PARAMETERS"} {
		if os.Getenv(env) != "" {
			return "", false
		}
	}
	top, gitdir, common, ok := gitDirs(workdir)
	if !ok {
		return "", false
	}
	var b strings.Builder
	fmt.Fprintf(&b, "%s\x00%d\x00", workdir, facts.start.UnixNano())
	stamp := func(p string) bool {
		fi, err := os.Stat(p) // #nosec G703 -- read-only stat of the session's own git metadata and edited files to build a cache key.
		if err != nil {
			fmt.Fprintf(&b, "%s\x00-\x00", p)
			return true
		}
		fmt.Fprintf(&b, "%s\x00%d\x00%d\x00%d\x00", p, fi.Size(), fi.ModTime().UnixNano(), fi.Mode())
		return now.Sub(fi.ModTime()) >= racyStamp
	}
	files := []string{filepath.Join(gitdir, "HEAD"), filepath.Join(gitdir, "index"), filepath.Join(gitdir, "config.worktree"), filepath.Join(common, "config"), filepath.Join(common, "packed-refs"),
		filepath.Join(common, "reftable", "tables.list"), filepath.Join(common, "info", "exclude"), filepath.Join(top, ".gitignore")}
	if head, err := os.ReadFile(files[0]); err == nil {
		if ref, symbolic := strings.CutPrefix(strings.TrimSpace(string(head)), "ref: "); symbolic && filepath.IsLocal(ref) {
			files = append(files, filepath.Join(common, ref))
		}
	}
	for _, e := range facts.edits {
		p := e.path
		if !filepath.IsAbs(p) {
			p = filepath.Join(workdir, p)
		}
		fmt.Fprintf(&b, "%s\x00%d\x00", e.path, e.at.UnixNano())
		files = append(files, p)
	}
	for _, p := range files {
		if !stamp(p) {
			return "", false
		}
	}
	return b.String(), true
}

// gitDirs finds the repository holding dir as git does unaided: the work
// tree's top, its git directory and their common one.
func gitDirs(dir string) (top, gitdir, common string, ok bool) {
	for dir = filepath.Clean(dir); ; dir = filepath.Dir(dir) {
		dotgit := filepath.Join(dir, ".git")
		fi, err := os.Stat(dotgit)
		if err == nil {
			gitdir = dotgit
			if !fi.IsDir() {
				raw, err := os.ReadFile(dotgit)
				link, linked := strings.CutPrefix(strings.TrimSpace(string(raw)), "gitdir: ")
				if err != nil || !linked {
					return "", "", "", false
				}
				if gitdir = link; !filepath.IsAbs(link) {
					gitdir = filepath.Join(dir, link)
				}
			}
			common = gitdir
			if raw, err := os.ReadFile(filepath.Join(gitdir, "commondir")); err == nil { // #nosec G304 G703 -- git worktree's own commondir file inside the session's repository.
				if common = strings.TrimSpace(string(raw)); !filepath.IsAbs(common) {
					common = filepath.Join(gitdir, common)
				}
			}
			return dir, gitdir, common, true
		}
		if filepath.Dir(dir) == dir {
			return "", "", "", false
		}
	}
}

// turnFiles lists the turn's edited files as Changes names them, relative
// to the repository, with the line counts of those it lists; relative to
// workdir without git.
func turnFiles(ctx context.Context, workdir string, edits map[string]time.Time, facts turnFacts) []TurnFile {
	l, err := listTaskChanges(ctx, workdir, edits, nil, facts.start, time.Time{})
	listed := map[string]ChangedFile{}
	for _, f := range l.turn {
		listed[f.Path] = f
	}
	name := func(p string) string { return relativeTo(p, workdir) }
	if err == nil && l.repo != nil {
		inRepo := newRepoPaths(l.repo.top, workdir)
		name = func(p string) string {
			names := append(inRepo.written(p), filepath.Clean(p))
			for _, rel := range names {
				if _, ok := listed[rel]; ok {
					return rel
				}
			}
			return names[0]
		}
	}
	out := []TurnFile{}
	seen := map[string]bool{}
	for _, e := range facts.edits {
		rel := name(e.path)
		if seen[rel] {
			continue
		}
		seen[rel] = true
		f := TurnFile{Path: rel, abs: filepath.Clean(e.path)}
		if !filepath.IsAbs(e.path) {
			f.abs = filepath.Join(workdir, e.path)
		}
		if c, ok := listed[rel]; ok {
			f.Additions, f.Deletions = &c.Additions, &c.Deletions
		}
		out = append(out, f)
	}
	return out
}

func (s *Server) handleTurnEvidence(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	var since, until time.Time
	for _, p := range []struct {
		name string
		at   *time.Time
	}{{"since", &since}, {"until", &until}} {
		if v := q.Get(p.name); v != "" {
			t, err := time.Parse(time.RFC3339Nano, v)
			if err != nil {
				writeError(w, http.StatusBadRequest, p.name+" must be an RFC 3339 time")
				return
			}
			*p.at = t
		}
	}
	respond(w, http.StatusOK)(s.m.TurnEvidence(r.Context(), r.PathValue("id"), since, until))
}
