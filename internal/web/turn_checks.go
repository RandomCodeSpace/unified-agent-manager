package web

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"mvdan.cc/sh/v3/syntax"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/feature"
)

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
		parts = append(parts, fmt.Sprintf("%d %s ok", ok, feature.Plural(ok, "package", "packages")))
	}
	if failedPkgs > 0 {
		parts = append(parts, fmt.Sprintf("%d %s failed", failedPkgs, feature.Plural(failedPkgs, "package", "packages")))
	}
	if failedTests > 0 {
		parts = append(parts, fmt.Sprintf("%d %s failed", failedTests, feature.Plural(failedTests, "test", "tests")))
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
// replay of the item no longer names the file.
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
	if ev.Kind == agentapi.EventItem && ev.Item != nil {
		readSpill(*ev.Item)
	}
}

// readSpill reads the output that Copilot saved to a file for the finished
// command it, for spilledCounts. Only the file the provider named with the call
// is opened (SavedOutput): the text is the command's, and can name any other.
// The caller does not hold Manager.mu.
func readSpill(it agentapi.Item) {
	tc := it.Tool
	if tc == nil || tc.Status != agentapi.ToolCompleted && tc.Status != agentapi.ToolFailed {
		return
	}
	m := spillNoteRE.FindStringSubmatch(tc.Output)
	if m == nil {
		return
	}
	key := spillKey{it.ID, m[1]}
	if _, hit := spillCache.Load(key); hit {
		return
	}
	if text, whole, err := agentapi.ReadSavedOutput(tc.SavedOutput, maxSpillRead); err == nil {
		spillCache.Store(key, spillRead{countsOf(text), whole})
	}
}

// spilledCounts is the counts of an output Copilot saved to a file instead of
// the preview its note holds, as readSpill read them; ok is false for any other
// output. whole is false when the file was not read, and the counts say they
// are unavailable, or is longer than maxSpillRead, and the counts are partial.
func spilledCounts(call string, tc *agentapi.ToolCall) (counts *testCounts, whole, ok bool) {
	m := spillNoteRE.FindStringSubmatch(tc.Output)
	if m == nil {
		return nil, false, false
	}
	if r, hit := spillCache.Load(spillKey{call, m[1]}); hit {
		read := r.(spillRead)
		return read.counts, read.whole, true
	}
	return &testCounts{label: "counts unavailable, output truncated"}, false, true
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
