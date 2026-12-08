package mindmap

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func maskStubDeps(t *testing.T, resolve func() (string, error), run func(context.Context, string, ...string) ([]byte, error)) {
	t.Helper()
	origResolve := maskResolve
	origRun := maskRun
	t.Cleanup(func() {
		maskResolve = origResolve
		maskRun = origRun
	})
	if resolve != nil {
		maskResolve = resolve
	}
	if run != nil {
		maskRun = run
	}
}

func maskFindReportPath(t *testing.T, args []string) string {
	t.Helper()
	for i := 0; i < len(args)-1; i++ {
		if args[i] == "--report-path" {
			return args[i+1]
		}
	}
	t.Fatalf("missing --report-path in args: %v", args)
	return ""
}

func maskBuildSyntheticToken() string {
	const alphabet = "aB1cD2eF3gH4iJ5kL6mN7oP8qR9sT0uVwXyZ"
	var b strings.Builder
	b.WriteString("gh")
	b.WriteString("p_")
	for i := range 36 {
		b.WriteByte(alphabet[(i*7+3)%len(alphabet)])
	}
	return b.String()
}

func TestMaskEmptyInput(t *testing.T) {
	maskStubDeps(t,
		func() (string, error) { return "", errors.New("should not resolve on empty input") },
		func(context.Context, string, ...string) ([]byte, error) {
			t.Fatal("runner should not be called on empty input")
			return nil, nil
		},
	)

	if got, err := Mask(context.Background(), nil); err != nil || got != nil {
		t.Fatalf("Mask(nil) = (%v, %v), want (nil, nil)", got, err)
	}
	if got, err := Mask(context.Background(), []string{}); err != nil || got != nil {
		t.Fatalf("Mask([]) = (%v, %v), want (nil, nil)", got, err)
	}
}

func TestMaskUnavailable(t *testing.T) {
	maskStubDeps(t,
		func() (string, error) { return "", errors.New("not found") },
		func(context.Context, string, ...string) ([]byte, error) {
			t.Fatal("runner should not be called when gitleaks is missing")
			return nil, nil
		},
	)

	if err := MaskAvailable(); err == nil {
		t.Fatal("MaskAvailable() = nil, want error")
	}
	if out, err := Mask(context.Background(), []string{"plain text"}); err == nil || out != nil {
		t.Fatalf("Mask() = (%v, %v), want (nil, error)", out, err)
	}
}

func TestMaskFailClosed(t *testing.T) {
	stubReport := func(content string) func(context.Context, string, ...string) ([]byte, error) {
		return func(_ context.Context, _ string, args ...string) ([]byte, error) {
			reportPath := maskFindReportPath(t, args)
			if err := os.WriteFile(reportPath, []byte(content), 0o600); err != nil {
				return nil, err
			}
			return nil, nil
		}
	}

	cases := []struct {
		name  string
		texts []string
		run   func(context.Context, string, ...string) ([]byte, error)
	}{
		{
			name:  "non-zero exit",
			texts: []string{"hello"},
			run: func(context.Context, string, ...string) ([]byte, error) {
				return []byte("fatal: broken config"), errors.New("exit status 2")
			},
		},
		{
			name:  "missing report file",
			texts: []string{"hello"},
			run: func(context.Context, string, ...string) ([]byte, error) {
				return nil, nil
			},
		},
		{
			name:  "malformed report json",
			texts: []string{"hello"},
			run:   stubReport("{not valid json"),
		},
		{
			name:  "finding filename without txt suffix",
			texts: []string{"hello"},
			run:   stubReport(`[{"File":"0.log","Secret":"hello","RuleID":"test-rule"}]`),
		},
		{
			name:  "finding filename non-numeric",
			texts: []string{"hello"},
			run:   stubReport(`[{"File":"other.txt","Secret":"hello","RuleID":"test-rule"}]`),
		},
		{
			name:  "finding index out of range",
			texts: []string{"hello"},
			run:   stubReport(`[{"File":"5.txt","Secret":"hello","RuleID":"test-rule"}]`),
		},
		{
			name:  "finding with empty secret",
			texts: []string{"hello"},
			run:   stubReport(`[{"File":"0.txt","Secret":"","RuleID":"test-rule"}]`),
		},
		{
			name:  "finding secret absent from text",
			texts: []string{"completely unrelated prompt"},
			run:   stubReport(`[{"File":"0.txt","Secret":"missing-value","RuleID":"test-rule"}]`),
		},
		{
			name:  "partially overlapping findings fail closed",
			texts: []string{"prefix ABCD suffix"},
			run:   stubReport(`[{"File":"0.txt","Secret":"ABC","RuleID":"r1"},{"File":"0.txt","Secret":"BCD","RuleID":"r2"}]`),
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			maskStubDeps(t,
				func() (string, error) { return "/usr/local/bin/gitleaks", nil },
				tc.run,
			)
			out, err := Mask(context.Background(), tc.texts)
			if err == nil {
				t.Fatalf("Mask() succeeded with %v, want error", out)
			}
			if out != nil {
				t.Fatalf("Mask() returned non-nil output on error: %v", out)
			}
		})
	}
}

func TestMaskStubbedSuccessAndUnchanged(t *testing.T) {
	synA := "SYNTH_" + strings.Repeat("a", 12)
	synB := "SYNTH_" + strings.Repeat("b", 12)

	t.Run("texts without secrets returned unchanged", func(t *testing.T) {
		var tmpDir string
		maskStubDeps(t,
			func() (string, error) { return "/usr/local/bin/gitleaks", nil },
			func(_ context.Context, _ string, args ...string) ([]byte, error) {
				reportPath := maskFindReportPath(t, args)
				tmpDir = filepath.Dir(reportPath)
				if info, err := os.Stat(tmpDir); err != nil || info.Mode().Perm() != 0o700 {
					t.Errorf("temp dir perm = %v (err=%v), want 0700", info, err)
				}
				srcFile := filepath.Join(tmpDir, "in", "0.txt")
				if info, err := os.Stat(srcFile); err != nil || info.Mode().Perm() != 0o600 {
					t.Errorf("temp input file perm = %v (err=%v), want 0600", info, err)
				}
				return nil, os.WriteFile(reportPath, []byte("[]"), 0o600)
			},
		)
		in := []string{"first plain prompt", "", "second plain prompt"}
		got, err := Mask(context.Background(), in)
		if err != nil {
			t.Fatalf("Mask(): %v", err)
		}
		if _, err := os.Stat(tmpDir); !os.IsNotExist(err) {
			t.Fatalf("temp dir %s was not removed after Mask()", tmpDir)
		}
		if !slices.Equal(got, in) {
			t.Fatalf("got %v, want %v", got, in)
		}
		// Returned slice must not alias the caller's slice.
		got[0] = "mutated"
		if in[0] != "first plain prompt" {
			t.Fatal("Mask mutated input slice")
		}
	})

	t.Run("replaces secrets including duplicate findings", func(t *testing.T) {
		findings := []maskFinding{
			{File: filepath.Join("/tmp/in", "0.txt"), Secret: synA, RuleID: "synthetic-a"},
			{File: filepath.Join("/tmp/in", "0.txt"), Secret: synA, RuleID: "synthetic-a"},
			{File: filepath.Join("/tmp/in", "2.txt"), Secret: synB, RuleID: "synthetic-b"},
		}
		payload, err := json.Marshal(findings)
		if err != nil {
			t.Fatal(err)
		}
		maskStubDeps(t,
			func() (string, error) { return "/usr/local/bin/gitleaks", nil },
			func(_ context.Context, _ string, args ...string) ([]byte, error) {
				reportPath := maskFindReportPath(t, args)
				return nil, os.WriteFile(reportPath, payload, 0o600)
			},
		)

		in := []string{
			"first=" + synA + " again=" + synA,
			"clean prompt with no secrets",
			"other=" + synB,
		}
		got, err := Mask(context.Background(), in)
		if err != nil {
			t.Fatalf("Mask(): %v", err)
		}
		want := []string{
			"first=[secret:synthetic-a] again=[secret:synthetic-a]",
			"clean prompt with no secrets",
			"other=[secret:synthetic-b]",
		}
		if !slices.Equal(got, want) {
			t.Fatalf("got %v, want %v", got, want)
		}
	})
}

func TestMaskRealGitleaks(t *testing.T) {
	if err := MaskAvailable(); err != nil {
		t.Skipf("gitleaks not installed: %v", err)
	}

	tok := maskBuildSyntheticToken()
	in := []string{
		"use token " + tok + " and repeat " + tok + " here",
		"ordinary prompt with nothing sensitive",
		"",
	}
	got, err := Mask(context.Background(), in)
	if err != nil {
		t.Fatalf("Mask(): %v", err)
	}
	if len(got) != len(in) {
		t.Fatalf("len(got) = %d, want %d", len(got), len(in))
	}
	if strings.Contains(got[0], tok) {
		t.Fatalf("secret was not masked: %q", got[0])
	}
	if !strings.HasPrefix(got[0], "use token [secret:") || !strings.HasSuffix(got[0], "] here") {
		t.Fatalf("unexpected masked output: %q", got[0])
	}
	if strings.Count(got[0], "[secret:") != 2 {
		t.Fatalf("expected both occurrences masked, got %q", got[0])
	}
	if got[1] != in[1] || got[2] != in[2] {
		t.Fatalf("non-secret entries changed: got %q and %q", got[1], got[2])
	}
}

func TestFindProgramFallsBackToPath(t *testing.T) {
	dir := t.TempDir()
	want := filepath.Join(dir, "uam-mindmap-test-tool")
	if err := os.WriteFile(want, []byte("#!/bin/sh\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir)
	if got, err := findProgram("uam-mindmap-test-tool"); err != nil || got != want {
		t.Fatalf("findProgram = %q, %v; want %q", got, err, want)
	}
	if _, err := findProgram("uam-mindmap-missing-tool"); err == nil {
		t.Fatal("a program in neither place must not resolve")
	}
}
