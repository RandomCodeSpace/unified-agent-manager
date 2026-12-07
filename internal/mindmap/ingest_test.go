package mindmap

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestOpenIsOwnerOnly(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "mindmap")
	s := must(Open(dir))
	defer func() { _ = s.Close() }()
	if p := must(os.Stat(dir)).Mode().Perm(); p != 0o700 {
		t.Fatalf("dir %o", p)
	}
	if p := must(os.Stat(filepath.Join(dir, "mindmap.db"))).Mode().Perm(); p != 0o600 {
		t.Fatalf("db %o", p)
	}
	if m := scalar[string](t, s, "pragma journal_mode"); m != "wal" {
		t.Fatal(m)
	}
}

func TestIngestStoresOnceAndDedupesText(t *testing.T) {
	h := setup(t)
	ts := time.Date(2026, 12, 1, 9, 30, 0, 0, time.FixedZone("x", 3600))
	a := Prompt{ID: "copilot:1", ThreadID: "T1", ThreadTitle: "Demo thread", Project: "demo", Agent: "copilot", TS: ts,
		Text: "Keep the build fast", Context: strings.Repeat("x", tailChars) + "the end"}
	if n := must(h.s.Ingest(context.Background(), []Prompt{a})); n != 1 {
		t.Fatal(n)
	}
	if n := must(h.s.Ingest(context.Background(), []Prompt{a})); n != 0 { // idempotent
		t.Fatal(n)
	}
	dup := Prompt{ID: "copilot:2", ThreadID: "T2", Agent: "copilot", TS: ts, Text: "  keep the BUILD   fast "}
	fresh := Prompt{ID: "copilot:3", ThreadID: "T2", Agent: "copilot", TS: ts, Text: "Another thought entirely"}
	if n := must(h.s.Ingest(context.Background(), []Prompt{dup, fresh, fresh})); n != 1 {
		t.Fatal("the same text must count once:", n)
	}
	known := must(h.s.Known([]string{"copilot:1", "copilot:2", "copilot:3", "copilot:4"}))
	if !known["copilot:1"] || !known["copilot:2"] || !known["copilot:3"] || known["copilot:4"] {
		t.Fatal(known)
	}
	if v := scalar[string](t, h.s, "select ts from prompts where id = 'copilot:1'"); v != "2026-12-01T08:30:00Z" {
		t.Fatal(v)
	}
	if v := scalar[string](t, h.s, "select context from prompts where id = 'copilot:1'"); len([]rune(v)) != tailChars || !strings.HasSuffix(v, "the end") {
		t.Fatal("context not cut to its tail")
	}
	if scalar[*string](t, h.s, "select project from prompts where id = 'copilot:3'") != nil {
		t.Fatal("empty project stored")
	}
	if n := must(h.s.Pending()); n != 2 {
		t.Fatal(n)
	}
}
