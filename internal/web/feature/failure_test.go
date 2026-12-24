package feature

import "testing"

func TestFailureOf(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, tail, kind string
		tests            int
	}{
		{"go tests", "=== RUN   TestA\n--- FAIL: TestA (0.00s)\n    --- FAIL: TestA/sub (0.00s)\n--- FAIL: TestB (0.01s)\nFAIL\nFAIL\texample.com/pkg\t0.2s\n", "tests", 2},
		{"vitest", " Test Files  1 failed (1)\n      Tests  1 failed | 12 passed (13)\n", "tests", 1},
		{"pytest", "==== 1 failed, 4 passed in 0.31s ====\n", "tests", 1},
		{"go build", "# example.com/pkg\npkg/a.go:12:3: undefined: foo\nFAIL\texample.com/pkg [build failed]\n", "build", 0},
		{"go timeout", "panic: test timed out after 10m0s\nrunning tests:\n\tTestSlow (10m0s)\nFAIL\texample.com/pkg\t600.1s\n", "timeout", 0},
		{"runner timeout", "ERROR: Job failed: execution took longer than 1h0m0s seconds\n", "timeout", 0},
		{"oom", "Killed\nERROR: Job failed: exit code 137\n", "infra", 0},
		{"disk", "write /builds/x: no space left on device\n", "infra", 0},
		{"image", "Error response from daemon: pull access denied for private/image\n", "infra", 0},
		{"evicted", `ERROR: Job failed (system failure): pod "runner-7k2-build" was evicted`, "infra", 0},
		{"auth", "remote: HTTP Basic: Access denied\nfatal: Authentication failed for 'https://gitlab.example.com/x.git/'\n", "auth", 0},
		{"lint", "$ golangci-lint run ./...\npkg/a.go:3:1: exported func Foo should have comment (revive)\n", "lint", 0},
		{"typecheck", "src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\n", "typecheck", 0},
		{"unknown", "something odd happened\nERROR: Job failed: exit code 1\n", "", 0},
		// Runners that stamp each line put a timestamp and a stream mark before it.
		{"stamped go tests", "2026-12-15T05:13:32.905536Z 01O --- FAIL: TestGreet (0.00s)\n2026-12-15T05:13:32.905537Z 01O --- FAIL: TestFarewell (0.00s)\n2026-12-15T05:13:32.905538Z 01O FAIL\n2026-12-15T05:13:33.333453Z 00O ERROR: Job failed: exit code 1\n", "tests", 2},
		{"stamped pytest", "2026-12-15T05:13:32.905536Z 01E+==== 1 failed, 4 passed in 0.31s ====\n", "tests", 1},
		{"stamped by two runners", "2026-12-15T05:13:32.905536Z 01O 2026-12-15T05:13:32.805536Z 01O --- FAIL: TestGreet (0.00s)\n", "tests", 1},
		{"a date is not a runner stamp", "2026-12-15 --- FAIL: TestA (0.00s)\n", "", 0},
	} {
		if got := FailureOf(tc.tail); got != (Failure{Kind: tc.kind, Tests: tc.tests}) {
			t.Errorf("%s: %+v, want %q %d", tc.name, got, tc.kind, tc.tests)
		}
	}
}

func TestFailureLabel(t *testing.T) {
	t.Parallel()
	for kind, want := range map[string]string{"tests": "Tests failed", "infra": "Runner failure", "": "", "other": ""} {
		if got := (Failure{Kind: kind}).Label(); got != want {
			t.Errorf("%q = %q, want %q", kind, got, want)
		}
	}
}
