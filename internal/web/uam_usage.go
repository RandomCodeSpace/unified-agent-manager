package web

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// How many rows a usage answer holds, the most expensive first.
const (
	uamUsageModels = 20
	uamUsageAgents = 20
)

type uamModelUsage struct {
	Model      string   `json:"model"`
	Requests   int64    `json:"requests"`
	Credits    *float64 `json:"credits,omitempty"`
	Input      int64    `json:"input"`
	CacheRead  int64    `json:"cache_read"`
	CacheWrite int64    `json:"cache_write"`
	Output     int64    `json:"output"`
	Reasoning  *int64   `json:"reasoning,omitempty"`
}

func uamModelRows(models []agentapi.UsageMetricModel) []uamModelUsage {
	rows := make([]uamModelUsage, 0, len(models))
	for _, u := range models {
		rows = append(rows, uamModelUsage{u.Model, u.Requests, u.AIUnits, u.Input, u.CacheRead, u.CacheWrite, u.Output, u.Reasoning})
	}
	slices.SortStableFunc(rows, func(a, b uamModelUsage) int { return cmp.Compare(b.Input+b.Output, a.Input+a.Output) })
	return rows[:min(len(rows), uamUsageModels)]
}

// uamUsage answers with the figures of Context and usage for one Thread, or of
// the Usage window for all Threads. Those have no names, paths or text, so each
// Thread may read them.
func (m *Manager) uamUsage(ctx context.Context, id, agentID string, raw json.RawMessage) (string, error) {
	var args struct {
		ID     string `json:"id"`
		Period string `json:"period"`
	}
	if err := uamDecode(raw, &args); err != nil {
		return "", err
	}
	if args.Period != "" {
		if args.ID != "" {
			return "", errors.New("give id or period, not both")
		}
		return m.uamPeriodUsage(ctx, id, args.Period)
	}
	target := cmp.Or(args.ID, id)
	check := func() (*webSession, error) {
		caller, err := m.uamCallerLocked(ctx, id)
		if err != nil || target == id {
			return caller, err
		}
		return m.uamUsageTargetLocked(caller, agentID, target)
	}
	m.mu.Lock()
	s, err := check()
	var record agentapi.UsageRecordReader
	conv := ""
	if err == nil {
		conv = s.convID
		record, _ = m.providers[s.provider].(agentapi.UsageRecordReader)
	}
	m.mu.Unlock()
	if err != nil {
		return "", err
	}
	out := map[string]any{}
	if live, err := m.TaskUsageMetrics(ctx, target); err == nil {
		out["live"], out["models"] = true, uamModelRows(live.Models)
		out["prompts"], out["model_time_seconds"] = live.UserRequests, live.APIDurationMS/1000
		out["subagents"], out["subagents_more"] = uamAgentRows(live.Agents), max(0, len(live.Agents)-uamUsageAgents)
	} else if record != nil && conv != "" {
		if models, at := record.ReadUsageRecord(conv); models != nil {
			out["models"], out["recorded_at"] = uamModelRows(models), at.UTC().Format(time.RFC3339)
		}
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if s, err = check(); err != nil {
		return "", err
	}
	v := m.summaryLocked(s)
	out["id"], out["name"], out["state"] = v.ID, firstNonEmpty(v.Name, v.Title, "New thread"), v.State
	out["model"], out["effort"], out["context"], out["budget"] = v.Model, v.Effort, v.Context, v.Budget
	if v.Usage != nil {
		out["credits"] = v.Usage.AIUnits
	}
	if out["models"] == nil {
		// Only the credits and requests by model outlive the conversation then.
		out["models_used"], out["tokens_unknown"] = v.ModelsUsed, true
	}
	return uamJSON(out)
}

// uamUsageTargetLocked also admits a Thread that the owner tagged: they name it
// to have something said about it. The caller holds mu.
func (m *Manager) uamUsageTargetLocked(caller *webSession, agentID, id string) (*webSession, error) {
	if s := m.sessions[id]; s != nil && !s.removed && agentID == "" && slices.Contains(caller.peers.tagged, id) {
		return s, nil
	}
	return m.uamTargetLocked(caller, agentID, id)
}

func uamAgentRows(agents []agentapi.UsageMetricAgent) []map[string]any {
	agents = slices.Clone(agents)
	slices.SortStableFunc(agents, func(a, b agentapi.UsageMetricAgent) int { return cmp.Compare(b.AIUnits, a.AIUnits) })
	rows := []map[string]any{}
	for _, a := range agents[:min(len(agents), uamUsageAgents)] {
		var tokens int64
		models := make([]string, 0, len(a.Models))
		for _, u := range a.Models {
			tokens += u.Input + u.Output
			models = append(models, u.Model)
		}
		rows = append(rows, map[string]any{"name": firstNonEmpty(a.DisplayName, a.Name, a.ID), "credits": a.AIUnits, "tokens": tokens, "models": models})
	}
	return rows
}

func (m *Manager) uamPeriodUsage(ctx context.Context, id, period string) (string, error) {
	m.mu.Lock()
	_, err := m.uamCallerLocked(ctx, id)
	m.mu.Unlock()
	if err != nil {
		return "", err
	}
	m.requestHarnessUsage()
	report := m.TokenUsage()
	p, ok := report.Periods[period]
	if !ok {
		return "", errors.New("period must be today, 7d, 30d or lifetime")
	}
	more := max(0, len(p.Models)-uamUsageModels)
	p.Models = p.Models[:len(p.Models)-more]
	return uamJSON(map[string]any{"period": period, "since": report.Since, "usage": p, "models_more": more})
}
