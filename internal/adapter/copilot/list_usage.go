package copilot

import (
	"bytes"
	"cmp"
	"encoding/json"
	"os"
	"path/filepath"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// ReadListUsage recovers counters for Threads saved before the list cache.
// Checkpoints are cumulative, so we only need one near the end. Never start
// the CLI, read a whole history or return the text of an event.
func (*webProvider) ReadListUsage(conv string) (*agentapi.Usage, []agentapi.ModelUsage) {
	events := recentCheckpoints(conv)
	var usage *agentapi.Usage
	if total, _, ok := recordedTotal(events); ok {
		usage = &agentapi.Usage{AIUnits: total / nanoPerUnit}
	}
	models, _ := recordedModelUse(events)
	return usage, modelUsage(models)
}

// ReadUsageRecord reads the tokens by model of the latest checkpoint or
// shutdown that has them, from the same few events as ReadListUsage.
func (*webProvider) ReadUsageRecord(conv string) ([]agentapi.UsageMetricModel, time.Time) {
	metrics, at := recordedTokens(recentCheckpoints(conv))
	budget, truncated := maxUsageRows, false
	models, err := usageModels(metrics, &budget, &truncated)
	if err != nil || len(models) == 0 {
		return nil, time.Time{}
	}
	return models, at
}

func recordedTokens(events []copilot.SessionEvent) (metrics map[string]rpc.UsageMetricsModelMetric, at time.Time) {
	for _, event := range events {
		found := map[string]rpc.UsageMetricsModelMetric{}
		add := func(rows []rpc.UsageMetricsProviderModelMetric) {
			for _, row := range rows {
				if row.ModelID == nil {
					continue
				}
				// Providers can report one model twice.
				m, twice := found[*row.ModelID]
				if !twice {
					found[*row.ModelID] = row.Metrics
					continue
				}
				m.Requests.Count += row.Metrics.Requests.Count
				m.Usage.InputTokens += row.Metrics.Usage.InputTokens
				m.Usage.OutputTokens += row.Metrics.Usage.OutputTokens
				m.Usage.CacheReadTokens += row.Metrics.Usage.CacheReadTokens
				m.Usage.CacheWriteTokens += row.Metrics.Usage.CacheWriteTokens
				m.Usage.ReasoningTokens = addCounts(m.Usage.ReasoningTokens, row.Metrics.Usage.ReasoningTokens)
				m.TotalNanoAiu = addCounts(m.TotalNanoAiu, row.Metrics.TotalNanoAiu)
				found[*row.ModelID] = m
			}
		}
		switch d := event.Data.(type) {
		case *rpc.SessionUsageCheckpointData:
			add(d.ProviderModelMetrics)
		case *rpc.SessionShutdownData:
			add(d.ProviderModelMetrics)
			if len(found) > 0 {
				break
			}
			for model, m := range d.ModelMetrics {
				row := rpc.UsageMetricsModelMetric{TotalNanoAiu: m.TotalNanoAiu, Usage: rpc.UsageMetricsModelMetricUsage(m.Usage)}
				if m.Requests.Count != nil {
					row.Requests.Count = *m.Requests.Count
				}
				found[model] = row
			}
		}
		if len(found) > 0 {
			metrics, at = found, event.Timestamp
		}
	}
	return metrics, at
}

// addCounts adds two optional counters; an unknown one adds nothing.
func addCounts[T int64 | float64](a, b *T) *T {
	if a == nil || b == nil {
		return cmp.Or(a, b)
	}
	return new(*a + *b)
}

// recentCheckpoints are the accounting events in the last part of conv's
// journal, oldest first.
func recentCheckpoints(conv string) []copilot.SessionEvent {
	settings, err := copilotSettings()
	if err != nil || !filepath.IsLocal(conv) || conv == "." || conv != filepath.Base(conv) {
		return nil
	}
	root, err := os.OpenRoot(filepath.Join(filepath.Dir(settings), "session-state"))
	if err != nil {
		return nil
	}
	defer func() { _ = root.Close() }()
	path := filepath.Join(conv, "events.jsonl")
	info, err := root.Lstat(path)
	if err != nil || !info.Mode().IsRegular() {
		return nil
	}
	file, err := root.Open(path)
	if err != nil {
		return nil
	}
	defer func() { _ = file.Close() }()
	const tailBytes = 64 << 10
	offset := max(0, info.Size()-tailBytes)
	data := make([]byte, info.Size()-offset)
	if _, err := file.ReadAt(data, offset); err != nil {
		return nil
	}
	if offset > 0 {
		_, data, _ = bytes.Cut(data, []byte{'\n'})
	}
	var events []copilot.SessionEvent
	for line := range bytes.Lines(data) {
		if !bytes.Contains(line, []byte("session.usage_checkpoint")) && !bytes.Contains(line, []byte("session.shutdown")) {
			continue
		}
		var event copilot.SessionEvent
		if json.Unmarshal(line, &event) == nil {
			events = append(events, event)
		}
	}
	return events
}
