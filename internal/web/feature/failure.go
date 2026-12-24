package feature

import "regexp"

// Failure is what a command or a job failed on, as its output shows it.
type Failure struct {
	// Kind is tests, build, lint, typecheck, timeout, infra or auth, "" when nothing is
	// recognised.
	Kind string
	// Tests are the failed ones of the kind tests.
	Tests int
}

// Label names the kind for the page, such as "Tests failed".
func (f Failure) Label() string { return failureLabels[f.Kind] }

// FailureOf reads the end of an output.
func FailureOf(output string) Failure {
	// The patterns read each line as the command printed it.
	output = runnerStampRE.ReplaceAllString(output, "")
	if n := failedTests(output); n > 0 {
		return Failure{Kind: "tests", Tests: n}
	}
	for _, k := range failureKinds {
		if k.re.MatchString(output) {
			return Failure{Kind: k.kind}
		}
	}
	return Failure{}
}

// failureKinds are tried in order after failed tests; the first match
// names the failure.
var failureKinds = []struct {
	kind string
	re   *regexp.Regexp
}{
	{"infra", regexp.MustCompile(`(?i)exit code 137|no space left on device|pull access denied|job failed \(system failure\)`)},
	{"auth", regexp.MustCompile(`(?i)\b401 unauthorized|\b403 forbidden|authentication (?:failed|required)|HTTP Basic: Access denied|permission denied \(publickey\)|could not read username`)},
	{"timeout", regexp.MustCompile(`(?i)execution took longer than|job timed out|panic: test timed out`)},
	{"lint", regexp.MustCompile(`(?i)\b(?:golangci-lint|eslint|stylelint|ruff|flake8|pylint|rubocop|shellcheck|hadolint|markdownlint)\b`)},
	{"typecheck", regexp.MustCompile(`\berror TS\d+:`)},
	{"build", regexp.MustCompile(`(?i)build failed|compilation failed|could not compile|BUILD FAILURE|\berror\[E\d+\]|cannot find symbol|\.go:\d+:\d+: |npm ERR!|make: \*\*\* .*Error \d+`)},
}

var failureLabels = map[string]string{
	"tests": "Tests failed", "build": "Build failed", "lint": "Lint failed", "typecheck": "Type check failed",
	"timeout": "Timed out", "infra": "Runner failure", "auth": "Auth failed",
}

// goTopFailRE counts failed Go tests, not their failed subtests.
var goTopFailRE = regexp.MustCompile(`(?m)^--- FAIL: `)

// failedTests counts failed tests: Go's top-level --- FAIL lines, else
// the failed count of Jest, Vitest, pytest, cargo or TAP output. A Go
// package that failed to build or timed out counts none. A runner that printed the
// log of another one gave its lines a second stamp.
func failedTests(tail string) int {
	tail = runnerStampRE.ReplaceAllString(tail, "")
	if n := len(goTopFailRE.FindAllString(tail, -1)); n > 0 || goFailPkgRE.MatchString(tail) {
		return n
	}
	if c := CountTests(tail); c != nil {
		return c.Failed
	}
	return 0
}

// runnerStampRE is the timestamp and stream mark a runner may put
// before each log line ("2026-12-15T04:37:35.635651Z 01O ").
var runnerStampRE = regexp.MustCompile(`(?m)^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z [0-9a-f]{2}[OE][+ ]?`)
