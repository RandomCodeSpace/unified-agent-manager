package copilot

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Not parallel: it replaces lookupEnv.
func TestListUsageReadsOnlyRecentCounters(t *testing.T) {
	home, old := t.TempDir(), lookupEnv
	lookupEnv = func(name string) (string, bool) { return home, name == "COPILOT_HOME" }
	t.Cleanup(func() { lookupEnv = old })
	file := filepath.Join(home, "session-state", "c1", "events.jsonl")
	mustOK(t, os.MkdirAll(filepath.Dir(file), 0o700))
	mustOK(t, os.WriteFile(file, []byte(strings.Repeat("x", 70000)+"\n"+recordedModelLog+"\n{\"type\":\"session.shutdown\""), 0o600))
	var provider webProvider
	usage, models := provider.ReadListUsage("c1")
	if usage == nil || usage.AIUnits != 3 || len(models) != 2 {
		t.Fatalf("usage = %+v, models = %+v", usage, models)
	}
	tokens, at := provider.ReadUsageRecord("c1")
	if len(tokens) != 2 || tokens[0].Model != "claude-opus-5.5" || tokens[0].Input != 1 || tokens[0].Requests != 2 || *tokens[0].AIUnits != 2.5 || at.IsZero() {
		t.Fatalf("tokens = %+v at %v", tokens, at)
	}
	for _, conv := range []string{"", "..", "../c1", "a/../c1", "unknown"} {
		if usage, models := provider.ReadListUsage(conv); usage != nil || len(models) > 0 {
			t.Fatalf("unexpected usage for %q", conv)
		}
	}
	mustOK(t, os.WriteFile(file, []byte(recordedModelLog+"\n"+strings.Repeat("x", 70000)), 0o600))
	if usage, models := provider.ReadListUsage("c1"); usage != nil || len(models) > 0 {
		t.Fatal("read beyond the journal tail")
	}
}

// A closed conversation's shutdown record has its tokens by model.
func TestUsageRecordReadsTheShutdown(t *testing.T) {
	t.Parallel()
	tokens, at := recordedTokens(decodeEvents(t, `{"type":"session.shutdown","data":{"shutdownType":"routine","totalApiDurationMs":1,"sessionStartTime":1,"codeChanges":{"linesAdded":0,"linesRemoved":0,"filesModified":[]},"modelMetrics":{"gpt-5.5":{"requests":{"count":3},"usage":{"inputTokens":100,"outputTokens":7,"cacheReadTokens":80,"cacheWriteTokens":5,"reasoningTokens":2}}}},"id":"e1","timestamp":"2026-09-24T17:20:27.000Z"}`))
	got := tokens["gpt-5.5"]
	if len(tokens) != 1 || got.Requests.Count != 3 || got.Usage.InputTokens != 100 || got.Usage.CacheReadTokens != 80 || *got.Usage.ReasoningTokens != 2 || at.IsZero() {
		t.Fatalf("tokens = %+v at %v", tokens, at)
	}
	// One model under two providers is one row.
	tokens, _ = recordedTokens(decodeEvents(t, `{"type":"session.usage_checkpoint","data":{"totalNanoAiu":3,"providerModelMetrics":[{"modelId":"m","provider":null,"metrics":{"requests":{"count":2,"cost":0},"totalNanoAiu":2,"usage":{"inputTokens":4,"outputTokens":1,"cacheReadTokens":0,"cacheWriteTokens":0}}},{"modelId":"m","provider":null,"metrics":{"requests":{"count":1,"cost":0},"totalNanoAiu":1,"usage":{"inputTokens":5,"outputTokens":1,"cacheReadTokens":0,"cacheWriteTokens":0,"reasoningTokens":1}}}]},"id":"e2","timestamp":"2026-09-24T17:20:26.100Z"}`))
	if got := tokens["m"]; len(tokens) != 1 || got.Requests.Count != 3 || got.Usage.InputTokens != 9 || *got.TotalNanoAiu != 3 || *got.Usage.ReasoningTokens != 1 {
		t.Fatalf("one model, two providers = %+v", tokens)
	}
}
