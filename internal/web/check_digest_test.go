package web

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

// A digest carries the exit code, the counts and the first failing lines
// of each kind of check output, and nothing for output that says nothing.
func TestCheckDigestOf(t *testing.T) {
	t.Parallel()
	one := 1
	noise := strings.Repeat("=== RUN   TestFine\n--- PASS: TestFine (0.00s)\n", 400)
	for name, tc := range map[string]struct {
		output string
		exit   *int
		want   string
	}{
		"go test": {
			output: noise + "--- FAIL: TestA (0.00s)\n    a_test.go:12: got 1, want 2\n    a_test.go:13: again\n--- PASS: TestB (0.00s)\nFAIL\nFAIL\texample.com/a\t0.1s\nok  \texample.com/b\t0.2s\nFAIL\n",
			exit:   &one,
			want:   "exit code: 1\ncounts: 1 package ok, 1 package failed, 1 test failed\nfirst failing lines (2 matched):\n--- FAIL: TestA (0.00s)\n    a_test.go:12: got 1, want 2\n    a_test.go:13: again\nFAIL example.com/a 0.1s",
		},
		// The shell tool's own last line gives the exit code when the provider does not.
		"go build": {
			output: "# example.com/a\n./a.go:7:2: undefined: missing\n<shellId: 0 completed with exit code 2>",
			want:   "exit code: 2\nfailed on: build failed\nfirst failing lines (1 matched):\n./a.go:7:2: undefined: missing",
		},
		"vitest": {
			output: "\x1b[31m FAIL \x1b[0m src/a.test.ts > adds\nAssertionError: expected 1 to be 2\n Test Files  1 failed (1)\n      Tests  1 failed | 3 passed (4)\n",
			exit:   &one,
			want:   "exit code: 1\ncounts: 3 passed, 1 failed\nfirst failing lines (1 matched):\n FAIL  src/a.test.ts > adds",
		},
		"playwright": {
			output: "Running 2 tests using 1 worker\n  1) [chromium] › a.spec.ts:3:1 › opens ─────\n    Error: expect(received).toBe(expected)\n  1 failed\n  1 passed (2.0s)\n",
			exit:   &one,
			want:   "exit code: 1\nfirst failing lines (1 matched):\n  1) [chromium] › a.spec.ts:3:1 › opens ─────\n    Error: expect(received).toBe(expected)\n  1 failed\n  1 passed (2.0s)",
		},
		"go test -v": {
			output: "=== RUN   TestFine\n    fine_test.go:3: all good\n--- PASS: TestFine (0.00s)\n=== RUN   TestA\n    a_test.go:12: got 1, want 2\n--- FAIL: TestA (0.00s)\nFAIL\nFAIL\texample.com/a\t0.1s\n",
			exit:   &one,
			want:   "exit code: 1\ncounts: 1 package failed, 1 test failed\nfirst failing lines (2 matched):\n    a_test.go:12: got 1, want 2\n--- FAIL: TestA (0.00s)\nFAIL example.com/a 0.1s",
		},
		"passed": {output: noise + "ok  \texample.com/a\t0.1s\n", exit: new(int), want: "exit code: 0\ncounts: 1 package ok"},
		"silent": {output: "nothing to see\n"},
	} {
		got := checkDigestOf(tc.output, tc.exit)
		if _, body, _ := strings.Cut(got, "\n"); body != tc.want || (got != "") != (tc.want != "") {
			t.Errorf("%s: digest = %q, want body %q", name, got, tc.want)
		}
	}
	// A digest stays short however many failures there are.
	many := checkDigestOf(strings.Repeat("--- FAIL: Test"+strings.Repeat("x", 400)+" (0.00s)\n", 500), &one)
	if lines := strings.Count(many, "\n"); lines != digestLines+2 || len(many) > 3<<10 || !strings.Contains(many, "(500 matched)") {
		t.Fatalf("digest of 500 failures: %d lines, %d bytes", lines, len(many))
	}
}

// The digest is off until Settings turns it on, then applies at once to
// the shell commands that run a check and to nothing else.
func TestCheckDigestSetting(t *testing.T) {
	t.Parallel()
	st := openTestStore(t)
	prov := agenttest.NewProvider("fake", allCaps)
	m := startManager(t, st, prov)
	_, conv := createSession(t, m, prov)
	digest := func(tool, command string) string {
		t.Helper()
		return conv.Request().Hooks.Digest(t.Context(), agentapi.ToolUse{Tool: tool, Args: map[string]any{"command": command}}, new(int), func() string { return goOK })
	}
	if got := digest("bash", "go test ./..."); m.Settings().CheckDigest || got != "" {
		t.Fatalf("default = %v, digest %q", m.Settings().CheckDigest, got)
	}
	srv, err := NewServer(ServerConfig{Manager: m, Token: testToken, Version: "test"})
	noErr(t, err)
	t.Cleanup(srv.Close)
	ts := &testServer{srv: srv, m: m}
	patch := func(body string, want int) string {
		t.Helper()
		w := ts.do(http.MethodPatch, "/api/settings", body, withCookie(ts))
		if w.Code != want {
			t.Fatalf("PATCH %s = %d %s, want %d", body, w.Code, w.Body, want)
		}
		return strings.TrimSpace(w.Body.String())
	}
	for _, body := range []string{`{"check_digest":null}`, `{"check_digest":"true"}`} {
		if got := patch(body, http.StatusBadRequest); !strings.Contains(got, "check_digest must be true or false") {
			t.Fatalf("PATCH %s = %s", body, got)
		}
	}
	if got := patch(`{"check_digest":false}`, http.StatusOK); strings.Contains(got, "check_digest") {
		t.Fatalf("PATCH check_digest false = %s", got)
	}
	if got := patch(`{"check_digest":true}`, http.StatusOK); !strings.Contains(got, `"check_digest":true`) {
		t.Fatalf("PATCH check_digest true = %s", got)
	}
	if cfg, err := st.Load(); err != nil || !cfg.WebSettings.CheckDigest {
		t.Fatalf("turned on: stored %v, %v", cfg.WebSettings.CheckDigest, err)
	}
	// The open Thread gets it without reopening.
	if got := digest("bash", "go test ./... 2>&1 | tail -5"); !strings.HasSuffix(got, "exit code: 0\ncounts: 1 package ok") {
		t.Fatalf("on: digest = %q", got)
	}
	if got := digest("bash", "cat big.log") + digest("view", "go test ./..."); got != "" {
		t.Fatalf("a command that runs no check, or another tool, got a digest: %q", got)
	}
	noErr(t, m.Shutdown(context.Background()))
	if !startManager(t, st, agenttest.NewProvider("fake", allCaps)).Settings().CheckDigest {
		t.Fatal("the setting was lost across a restart")
	}
}
