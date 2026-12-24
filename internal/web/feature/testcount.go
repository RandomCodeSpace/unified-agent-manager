package feature

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
)

// TestCounts is what a test output says it counted.
type TestCounts struct {
	Passed, Failed int
	// Label is "2 packages ok", "14 passed, 1 failed".
	Label string
	// Whole is set when one summary line counts the whole run, failures
	// included (pytest's final line), so a pipe that keeps that line still
	// reports the run. Go, cargo, Jest, Vitest and TAP split their counts
	// over lines a tail or grep can drop.
	Whole bool
	// Uncounted is set when the output only says that some test failed.
	Uncounted bool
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
)

// CountTests reads the counts of Go, Jest, Vitest, pytest, cargo and TAP
// (node --test) outputs; nil when nothing is recognisable.
func CountTests(output string) *TestCounts {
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
		c.Whole = true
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
		parts = append(parts, fmt.Sprintf("%d %s ok", ok, Plural(ok, "package", "packages")))
	}
	if failedPkgs > 0 {
		parts = append(parts, fmt.Sprintf("%d %s failed", failedPkgs, Plural(failedPkgs, "package", "packages")))
	}
	if failedTests > 0 {
		parts = append(parts, fmt.Sprintf("%d %s failed", failedTests, Plural(failedTests, "test", "tests")))
	}
	return &TestCounts{Passed: ok, Failed: failedPkgs + failedTests, Label: strings.Join(parts, ", ")}
}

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

func passFail(passed, failed int) *TestCounts {
	label := fmt.Sprintf("%d passed", passed)
	if failed > 0 {
		label += fmt.Sprintf(", %d failed", failed)
	}
	return &TestCounts{Passed: passed, Failed: failed, Label: label}
}
