package copilot

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// The payloads below were recorded from Copilot CLI 1.0.88 through SDK
// 1.0.14 on 2026-09-24 (#188), with IDs shortened and unused fields cut.

// recordedQuota is an account.getQuota result. resetDate was a few minutes
// before the call, not a future reset.
const recordedQuota = `{"quotaSnapshots":{
 "premium_interactions":{"entitlementRequests":1500,"isUnlimitedEntitlement":false,"overage":0,"overageAllowedWithExhaustedQuota":false,"remainingPercentage":88,"resetDate":"2026-09-24T17:11:32.998Z","usageAllowedWithExhaustedQuota":false,"usedRequests":180},
 "chat":{"entitlementRequests":0,"isUnlimitedEntitlement":true,"overage":0,"overageAllowedWithExhaustedQuota":false,"remainingPercentage":100,"resetDate":"2026-09-24T17:11:32.998Z","usageAllowedWithExhaustedQuota":false,"usedRequests":0},
 "completions":{"entitlementRequests":-1,"isUnlimitedEntitlement":false,"overage":0,"overageAllowedWithExhaustedQuota":false,"remainingPercentage":100,"usageAllowedWithExhaustedQuota":false,"usedRequests":0}}}`

// recordedModels is part of a models.list result.
const recordedModels = `[
 {"id":"auto","name":"Auto","capabilities":{},"billing":{"discountPercent":10}},
 {"id":"claude-sonnet-5","name":"Claude Sonnet 5","capabilities":{},"policy":{"state":"enabled","terms":""},"modelPickerPriceCategory":"medium"},
 {"id":"claude-haiku-4.5","name":"Claude Haiku 4.5","capabilities":{},"policy":{"state":"enabled","terms":""},"modelPickerPriceCategory":"low"},
 {"id":"future","name":"Future","capabilities":{},"modelPickerPriceCategory":"priceless","billing":{"discountPercent":400}}]`

// recordedTurns are the live events of two turns on claude-haiku-4.5 that
// carry usage. assistant.usage is ephemeral; the checkpoints are recorded.
const recordedTurns = `
{"type":"session.usage_info","ephemeral":true,"data":{"currentTokens":11006,"tokenLimit":128000,"messagesLength":2},"id":"e1","timestamp":"2026-09-24T17:22:54.000Z"}
{"type":"assistant.usage","ephemeral":true,"data":{"model":"claude-haiku-4.5","inputTokens":13336,"cacheReadTokens":0,"cacheWriteTokens":13326,"outputTokens":35,"copilotUsage":{"tokenDetails":[{"batchSize":1000000,"costPerBatch":100000000000,"tokenCount":10,"tokenType":"input"},{"batchSize":1000000,"costPerBatch":125000000000,"tokenCount":13326,"tokenType":"cache_write"},{"batchSize":1000000,"costPerBatch":500000000000,"tokenCount":35,"tokenType":"output"}],"totalNanoAiu":1684250000}},"id":"e2","timestamp":"2026-09-24T17:22:54.100Z"}
{"type":"session.usage_checkpoint","data":{"totalNanoAiu":1684250000,"totalPremiumRequests":0.33},"id":"e3","timestamp":"2026-09-24T17:22:54.200Z"}
{"type":"assistant.usage","ephemeral":true,"agentId":"agent-1","data":{"model":"claude-haiku-4.5","inputTokens":13385,"cacheReadTokens":13326,"cacheWriteTokens":49,"outputTokens":50,"copilotUsage":{"totalNanoAiu":165385000}},"id":"e4","timestamp":"2026-09-24T17:22:56.100Z"}
{"type":"session.usage_checkpoint","data":{"totalNanoAiu":1849635000,"totalPremiumRequests":0.66},"id":"e5","timestamp":"2026-09-24T17:22:56.200Z"}`

// recordedLog is an events.jsonl after the turn and a disconnect: the
// checkpoint and the shutdown carry the session total.
const recordedLog = `
{"type":"user.message","data":{"content":"Reply with the single word OK.","messageId":"u1","delivery":"idle"},"id":"e1","timestamp":"2026-09-24T17:20:25.000Z","parentId":null}
{"type":"assistant.message","data":{"messageId":"m1","content":"OK"},"id":"e2","timestamp":"2026-09-24T17:20:26.000Z","parentId":"e1"}
{"type":"session.usage_checkpoint","data":{"totalNanoAiu":4513400000,"totalPremiumRequests":1},"id":"e3","timestamp":"2026-09-24T17:20:26.100Z","parentId":"e2"}
{"type":"session.shutdown","data":{"shutdownType":"routine","totalNanoAiu":4513400000,"totalApiDurationMs":1200,"sessionStartTime":1790270424965,"codeChanges":{"linesAdded":0,"linesRemoved":0,"filesModified":[]},"modelMetrics":{}},"id":"e4","timestamp":"2026-09-24T17:20:27.000Z","parentId":"e3"}`

func decodeEvents(t *testing.T, lines string) []copilot.SessionEvent {
	t.Helper()
	var out []copilot.SessionEvent
	for line := range strings.Lines(strings.TrimSpace(lines)) {
		var ev copilot.SessionEvent
		if err := json.Unmarshal([]byte(line), &ev); err != nil {
			t.Fatalf("decode %s: %v", line, err)
		}
		out = append(out, ev)
	}
	return out
}

func usages(evs []agentapi.Event) []float64 {
	var out []float64
	for _, e := range evs {
		if e.Kind == agentapi.EventUsage {
			out = append(out, e.Usage.AIUnits)
		}
	}
	return out
}

func TestWebQuotaFromAccountGetQuota(t *testing.T) {
	t.Parallel()
	var res rpc.AccountGetQuotaResult
	mustOK(t, json.Unmarshal([]byte(recordedQuota), &res))
	fc := &fakeClient{quota: res.QuotaSnapshots}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	if !p.Capabilities().Usage {
		t.Fatal("Copilot does not advertise the usage capability")
	}
	got, err := p.Quota(context.Background())
	mustOK(t, err)
	reset := time.Date(2026, 9, 24, 17, 11, 32, 998_000_000, time.UTC)
	want := []agentapi.Quota{
		{Type: "chat", Unlimited: true, RemainingPercent: 100, ResetAt: reset},
		{Type: "completions", Unlimited: true, RemainingPercent: 100},
		{Type: "premium_interactions", Used: 180, Entitlement: 1500, RemainingPercent: 88, ResetAt: reset},
	}
	if len(got) != len(want) {
		t.Fatalf("quotas = %+v", got)
	}
	for i := range want {
		if g, w := got[i], want[i]; g.Type != w.Type || g.Used != w.Used || g.Entitlement != w.Entitlement || g.Unlimited != w.Unlimited ||
			g.RemainingPercent != w.RemainingPercent || g.Overage != w.Overage || !g.ResetAt.Equal(w.ResetAt) {
			t.Fatalf("quota %d = %+v, want %+v", i, g, w)
		}
	}

	fc.mu.Lock()
	fc.quotaErr = errors.New("not signed in")
	fc.mu.Unlock()
	if _, err := p.Quota(context.Background()); err == nil || !strings.Contains(err.Error(), "not signed in") {
		t.Fatalf("quota error = %v", err)
	}
}

// quotaCall is an assistant.usage carrying the quota snapshots of its
// response. It is shaped after the SDK schema, not recorded.
const quotaCall = `{"type":"assistant.usage","ephemeral":true,"agentId":"agent-1","data":{"model":"claude-haiku-4.5","quotaSnapshots":{
 "premium_interactions":{"entitlementRequests":1500,"isUnlimitedEntitlement":false,"overage":0,"overageAllowedWithExhaustedQuota":false,"remainingPercentage":86,"resetDate":"2026-10-01T00:00:00Z","usageAllowedWithExhaustedQuota":false,"usedRequests":210},
 "weekly":{"entitlementRequests":0,"isUnlimitedEntitlement":false,"overage":0,"overageAllowedWithExhaustedQuota":false,"remainingPercentage":40,"usageAllowedWithExhaustedQuota":false,"usedRequests":0}}},"id":"e9","timestamp":"2026-09-24T17:40:00.000Z"}`

// The CLI answers account.getQuota from the copilot user it read at sign-in
// (CLI 1.0.80 probe, 2026-09-26: one fetch, the same counts for 12 minutes),
// so the quotas a model call reports win until the CLI restarts.
func TestWebQuotaFollowsModelCalls(t *testing.T) {
	t.Parallel()
	var res rpc.AccountGetQuotaResult
	mustOK(t, json.Unmarshal([]byte(recordedQuota), &res))
	h := openWeb(t)
	h.fc.mu.Lock()
	h.fc.quota = res.QuotaSnapshots
	h.fc.mu.Unlock()
	premium := func() agentapi.Quota {
		t.Helper()
		got, err := h.p.Quota(context.Background())
		mustOK(t, err)
		// Only the types account.getQuota reports are shown.
		if len(got) != 3 || got[2].Type != "premium_interactions" {
			t.Fatalf("quotas = %+v", got)
		}
		return got[2]
	}
	if q := premium(); q.Used != 180 || q.RemainingPercent != 88 {
		t.Fatalf("before a call: %+v", q)
	}
	var call copilot.SessionEvent
	mustOK(t, json.Unmarshal([]byte(quotaCall), &call))
	h.fs.onEvent(call)
	if q := premium(); q.Used != 210 || q.Entitlement != 1500 || q.RemainingPercent != 86 || !q.ResetAt.Equal(time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("after a call: %+v", q)
	}
	// A new CLI reads the account again at sign-in.
	h.p.fail(h.fc, "Copilot CLI stopped")
	if q := premium(); q.Used != 180 {
		t.Fatalf("after a restart: %+v", q)
	}
}

// sessionQuota is session.quota.get from CLI 1.0.100 for a Copilot Pro account
// billed by tokens (2026-10-20), trimmed to the fields uam reads.
const sessionQuota = `{"isTbbUser":true,"planTier":"pro","premiumRequestsBillable":false,"snapshots":{
 "premium_interactions":{"entitlementRequests":1500,"hasQuota":true,"isUnlimitedEntitlement":false,"overage":0,"overageAllowedWithExhaustedQuota":false,"remainingPercentage":85.5,"tokenBasedBilling":true,"usageAllowedWithExhaustedQuota":false,"usedRequests":218}}}`

// account.getQuota reports neither the plan nor what a quota counts, so they
// come from an open session's session.quota.get and from model calls.
func TestWebQuotaPlanAndUnit(t *testing.T) {
	t.Parallel()
	var res rpc.AccountGetQuotaResult
	mustOK(t, json.Unmarshal([]byte(recordedQuota), &res))
	h := openWeb(t)
	h.fc.mu.Lock()
	h.fc.quota = res.QuotaSnapshots
	h.fc.mu.Unlock()
	quotas := func() []agentapi.Quota {
		t.Helper()
		got, err := h.p.Quota(context.Background())
		if err != nil || len(got) != 3 {
			t.Fatalf("quotas = %+v, %v", got, err)
		}
		return got
	}
	// A failed session read leaves both unknown.
	if q := quotas()[2]; q.Unit != "" || q.Plan != "" {
		t.Fatalf("before the session answered: %+v", q)
	}
	var info rpc.SessionQuotaGetResult
	mustOK(t, json.Unmarshal([]byte(sessionQuota), &info))
	h.fs.mu.Lock()
	h.fs.quotaInfo = &info
	h.fs.mu.Unlock()
	got := quotas()
	if q := got[2]; q.Unit != agentapi.QuotaUnitCredits || q.Plan != "pro" || q.Used != 180 {
		t.Fatalf("premium after the session answered: %+v", q)
	}
	if q := got[0]; q.Type != "chat" || q.Unit != "" || q.Plan != "pro" {
		t.Fatalf("chat after the session answered: %+v", q)
	}
	// A model call's own snapshot says how it was billed.
	var call copilot.SessionEvent
	mustOK(t, json.Unmarshal([]byte(strings.Replace(quotaCall, `"usedRequests":210}`, `"usedRequests":210,"tokenBasedBilling":false}`, 1)), &call))
	h.fs.mu.Lock()
	h.fs.quotaInfo = nil
	h.fs.mu.Unlock()
	h.fs.onEvent(call)
	if q := quotas()[2]; q.Unit != agentapi.QuotaUnitRequests || q.Plan != "pro" || q.Used != 210 {
		t.Fatalf("after a call billed by requests: %+v", q)
	}
	// A new CLI may be signed in to another account.
	h.p.fail(h.fc, "Copilot CLI stopped")
	if q := quotas()[2]; q.Unit != "" || q.Plan != "" {
		t.Fatalf("after a restart: %+v", q)
	}
}

func TestWebModelsCostTierAndDiscount(t *testing.T) {
	t.Parallel()
	var models []rpc.Model
	mustOK(t, json.Unmarshal([]byte(recordedModels), &models))
	fc := &fakeClient{models: models}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	got, err := p.Models(context.Background())
	mustOK(t, err)
	var summary []string
	for _, mo := range got {
		summary = append(summary, mo.ID+":"+mo.CostTier+":"+strings.Repeat("%", mo.DiscountPercent/10))
	}
	// Discounts and tiers outside the SDK's ranges are dropped.
	if want := "auto::%|claude-sonnet-5:medium:|claude-haiku-4.5:low:|future::"; strings.Join(summary, "|") != want {
		t.Fatalf("models = %s, want %s", strings.Join(summary, "|"), want)
	}
	if got[0].DiscountPercent != 10 {
		t.Fatalf("auto discount = %d", got[0].DiscountPercent)
	}
}

func TestWebUsageSumsCallsAndFollowsCheckpoints(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	for _, e := range decodeEvents(t, recordedTurns) {
		h.fs.onEvent(e)
	}
	// A call without a cost changes nothing.
	h.fs.onEvent(ev("e6", &rpc.AssistantUsageData{Model: "claude-haiku-4.5"}))
	// The subagent's call counts; a checkpoint equal to the sum is not
	// reported again.
	if got := usages(h.sink.all()); len(got) != 2 || got[0] != 1.68425 || got[1] != 1.849635 {
		t.Fatalf("usage events = %v", got)
	}
	// The CLI's total wins over the sum of calls it had not seen.
	h.fs.onEvent(ev("e7", &rpc.AssistantUsageData{Model: "m", CopilotUsage: &rpc.AssistantUsageCopilotUsage{TotalNanoAiu: 1e9}}))
	h.fs.onEvent(ev("e8", &rpc.SessionUsageCheckpointData{TotalNanoAiu: 2.5e9}))
	if got := usages(h.sink.all()); len(got) != 4 || got[2] != 2.849635 || got[3] != 2.5 {
		t.Fatalf("usage events = %v", got)
	}
}

func TestWebHistoryUsageFromRecordedTotal(t *testing.T) {
	t.Parallel()
	if got := history(decodeEvents(t, recordedLog)).Usage; got == nil || got.AIUnits != 4.5134 {
		t.Fatalf("recorded usage = %+v", got)
	}
	// assistant.usage is ephemeral: a log with only it records no total.
	if got := history(decodeEvents(t, recordedTurns)[:2]).Usage; got != nil {
		t.Fatalf("usage from ephemeral calls = %+v", got)
	}

	h := openWeb(t)
	h.fs.events = decodeEvents(t, recordedLog)
	recorded, err := h.conv.History(context.Background())
	mustOK(t, err)
	if recorded.Usage == nil || recorded.Usage.AIUnits != 4.5134 {
		t.Fatalf("History usage = %+v", recorded.Usage)
	}
	if got := usages(h.sink.all()); len(got) != 0 {
		t.Fatalf("History emitted usage %v", got)
	}
	// The next call continues from the recorded total.
	h.fs.onEvent(ev("e9", &rpc.AssistantUsageData{Model: "m", CopilotUsage: &rpc.AssistantUsageCopilotUsage{TotalNanoAiu: 1e9}}))
	if got := usages(h.sink.all()); len(got) != 1 || got[0] != 5.5134 {
		t.Fatalf("usage after reopen = %v", got)
	}
}

// lastModels is the use by model of the latest model usage event, by model.
func lastModels(t *testing.T, evs []agentapi.Event) []agentapi.ModelUsage {
	t.Helper()
	for i := len(evs) - 1; i >= 0; i-- {
		if evs[i].Kind == agentapi.EventModelUsage {
			return sortedModels(evs[i].Models)
		}
	}
	t.Fatal("no model usage event")
	return nil
}

func sortedModels(models []agentapi.ModelUsage) []agentapi.ModelUsage {
	out := slices.Clone(models)
	slices.SortFunc(out, func(a, b agentapi.ModelUsage) int { return strings.Compare(a.Model, b.Model) })
	return out
}

func modelEvents(evs []agentapi.Event) int {
	n := 0
	for _, e := range evs {
		if e.Kind == agentapi.EventModelUsage {
			n++
		}
	}
	return n
}

func TestWebUsageCountsEachModel(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	for _, e := range decodeEvents(t, recordedTurns) {
		h.fs.onEvent(e)
	}
	// The main agent's and the subagent's calls on one model add up.
	if got := lastModels(t, h.sink.all()); !slices.Equal(got, []agentapi.ModelUsage{{Model: "claude-haiku-4.5", AIUnits: 1.849635, Requests: 2}}) {
		t.Fatalf("models = %+v", got)
	}
	// A call without a cost sends no usage, but its model's calls change.
	n := len(usages(h.sink.all()))
	h.fs.onEvent(ev("e6", &rpc.AssistantUsageData{Model: "claude-haiku-4.5"}))
	h.fs.onEvent(ev("e7", &rpc.AssistantUsageData{Model: "ollama/qwen3"}))
	h.fs.onEvent(ev("e7b", &rpc.AssistantUsageData{Model: "ollama/qwen3"}))
	if got := len(usages(h.sink.all())); got != n {
		t.Fatalf("calls without a cost sent usage: %d events", got)
	}
	if got := lastModels(t, h.sink.all()); !slices.Equal(got, []agentapi.ModelUsage{{Model: "claude-haiku-4.5", AIUnits: 1.849635, Requests: 3}, {Model: "ollama/qwen3", Requests: 2}}) {
		t.Fatalf("models = %+v", got)
	}
	// A checkpoint's per-model accounting replaces the calls counted.
	id, other := "gpt-5.5", "claude-haiku-4.5"
	units, calls := 3e9, int64(4)
	h.fs.onEvent(ev("e8", &rpc.SessionUsageCheckpointData{TotalNanoAiu: 4e9, ProviderModelMetrics: []rpc.UsageMetricsProviderModelMetric{
		{ModelID: &id, Metrics: rpc.UsageMetricsModelMetric{TotalNanoAiu: &units, Requests: rpc.UsageMetricsModelMetricRequests{Count: calls}}},
		{ModelID: &other, Metrics: rpc.UsageMetricsModelMetric{Requests: rpc.UsageMetricsModelMetricRequests{Count: 1}}},
		{Metrics: rpc.UsageMetricsModelMetric{TotalNanoAiu: &units}},
	}}))
	if got := lastModels(t, h.sink.all()); !slices.Equal(got, []agentapi.ModelUsage{{Model: "claude-haiku-4.5", Requests: 1}, {Model: "gpt-5.5", AIUnits: 3, Requests: 4}}) {
		t.Fatalf("models after a checkpoint = %+v", got)
	}
	// A checkpoint without models keeps them and sends nothing new.
	n = modelEvents(h.sink.all())
	h.fs.onEvent(ev("e8b", &rpc.SessionUsageCheckpointData{TotalNanoAiu: 4e9}))
	if got := modelEvents(h.sink.all()); got != n {
		t.Fatalf("a checkpoint without models sent %d model events", got-n)
	}
	// So does a shutdown's, also without a total.
	h.fs.onEvent(ev("e9", &rpc.SessionShutdownData{ModelMetrics: map[string]rpc.ShutdownModelMetric{
		"gpt-5.5": {TotalNanoAiu: &units, Requests: rpc.ShutdownModelMetricRequests{Count: &calls}},
	}}))
	if got := lastModels(t, h.sink.all()); !slices.Equal(got, []agentapi.ModelUsage{{Model: "gpt-5.5", AIUnits: 3, Requests: 4}}) {
		t.Fatalf("models after the shutdown = %+v", got)
	}
	// A call that names no model counts in the total only.
	n = modelEvents(h.sink.all())
	h.fs.onEvent(ev("e10", &rpc.AssistantUsageData{CopilotUsage: &rpc.AssistantUsageCopilotUsage{TotalNanoAiu: 1e9}}))
	if got := modelEvents(h.sink.all()); got != n {
		t.Fatalf("a call without a model sent %d model events", got-n)
	}
	// A shutdown's provider accounting wins over its model metrics.
	total := 5e9
	h.fs.onEvent(ev("e11", &rpc.SessionShutdownData{TotalNanoAiu: &total,
		ProviderModelMetrics: []rpc.UsageMetricsProviderModelMetric{{ModelID: &other, Metrics: rpc.UsageMetricsModelMetric{TotalNanoAiu: &total, Requests: rpc.UsageMetricsModelMetricRequests{Count: 2}}}},
		ModelMetrics:         map[string]rpc.ShutdownModelMetric{"gpt-5.5": {TotalNanoAiu: &units}},
	}))
	if got := lastModels(t, h.sink.all()); !slices.Equal(got, []agentapi.ModelUsage{{Model: "claude-haiku-4.5", AIUnits: 5, Requests: 2}}) {
		t.Fatalf("models after a shutdown with provider accounting = %+v", got)
	}
}

// recordedModelLog is an events.jsonl whose checkpoint has per-model
// accounting, followed by one without and a shutdown with no total.
const recordedModelLog = `
{"type":"user.message","data":{"content":"Hi","messageId":"u1","delivery":"idle"},"id":"e1","timestamp":"2026-09-24T17:20:25.000Z","parentId":null}
{"type":"session.usage_checkpoint","data":{"totalNanoAiu":3000000000,"providerModelMetrics":[{"modelId":"claude-opus-5.5","provider":null,"metrics":{"requests":{"count":2,"cost":0},"totalNanoAiu":2500000000,"usage":{"inputTokens":1,"outputTokens":1,"cacheReadTokens":0,"cacheWriteTokens":0}}},{"modelId":"gpt-5.5","provider":null,"metrics":{"requests":{"count":1,"cost":0},"totalNanoAiu":500000000,"usage":{"inputTokens":1,"outputTokens":1,"cacheReadTokens":0,"cacheWriteTokens":0}}}]},"id":"e2","timestamp":"2026-09-24T17:20:26.100Z","parentId":"e1"}
{"type":"session.usage_checkpoint","data":{"totalNanoAiu":3000000000},"id":"e3","timestamp":"2026-09-24T17:20:26.200Z","parentId":"e2"}`

func TestWebHistoryUsageModelsFromRecordedCheckpoint(t *testing.T) {
	t.Parallel()
	want := []agentapi.ModelUsage{{Model: "claude-opus-5.5", AIUnits: 2.5, Requests: 2}, {Model: "gpt-5.5", AIUnits: 0.5, Requests: 1}}
	// A later checkpoint without models keeps the earlier ones.
	if got := sortedModels(history(decodeEvents(t, recordedModelLog)).Models); !slices.Equal(got, want) {
		t.Fatalf("recorded models = %+v", got)
	}
	// A log without per-model accounting records none.
	if got := history(decodeEvents(t, recordedLog)).Models; got != nil {
		t.Fatalf("recorded models = %+v", got)
	}
	// A shutdown without a total still records its models.
	noTotal := decodeEvents(t, `{"type":"session.shutdown","data":{"shutdownType":"routine","totalApiDurationMs":1,"sessionStartTime":1,"codeChanges":{"linesAdded":0,"linesRemoved":0,"filesModified":[]},"modelMetrics":{"gpt-5.5":{"requests":{"count":3},"usage":{"inputTokens":1,"outputTokens":1,"cacheReadTokens":0,"cacheWriteTokens":0}}}},"id":"e1","timestamp":"2026-09-24T17:20:27.000Z"}`)
	if h := history(noTotal); h.Usage != nil || !slices.Equal(h.Models, []agentapi.ModelUsage{{Model: "gpt-5.5", Requests: 3}}) {
		t.Fatalf("shutdown without a total = %+v %+v", h.Usage, h.Models)
	}

	h := openWeb(t)
	h.fs.events = decodeEvents(t, recordedModelLog)
	recorded, err := h.conv.History(context.Background())
	mustOK(t, err)
	if got := sortedModels(recorded.Models); !slices.Equal(got, want) {
		t.Fatalf("History models = %+v", got)
	}
	// The next call adds to the recorded models.
	h.fs.onEvent(ev("e9", &rpc.AssistantUsageData{Model: "gpt-5.5", CopilotUsage: &rpc.AssistantUsageCopilotUsage{TotalNanoAiu: 1e9}}))
	if got := lastModels(t, h.sink.all()); !slices.Equal(got, []agentapi.ModelUsage{{Model: "claude-opus-5.5", AIUnits: 2.5, Requests: 2}, {Model: "gpt-5.5", AIUnits: 1.5, Requests: 2}}) {
		t.Fatalf("models after reopen = %+v", got)
	}
}

// A call that came before the record was read, as of work that goes on by
// itself after a reopen, comes on top of the total from before it, once. A
// total from after it may have it, and is not added to. Nor is one when the
// time of either is not known.
func TestWebHistoryAddsLiveCallsToAnEarlierTotal(t *testing.T) {
	t.Parallel()
	recordedAt := decodeEvents(t, recordedModelLog)[2].Timestamp
	later := recordedAt.Add(time.Second)
	kept := []agentapi.ModelUsage{{Model: "claude-opus-5.5", AIUnits: 2.5, Requests: 2}, {Model: "gpt-5.5", AIUnits: 0.5, Requests: 1}}
	for name, tc := range map[string]struct {
		untimed    bool // the record has no times
		call, next time.Time
		units      float64
		models     []agentapi.ModelUsage
	}{
		"before the call":                 {false, later, later, 4, []agentapi.ModelUsage{{Model: "claude-opus-5.5", AIUnits: 2.5, Requests: 2}, {Model: "free", Requests: 1}, {Model: "gpt-5.5", AIUnits: 1.5, Requests: 2}}},
		"after the call":                  {false, recordedAt.Add(-time.Minute), later, 3, kept},
		"without a time":                  {true, later, later, 3, kept},
		"and a call without a time":       {false, time.Time{}, time.Time{}, 3, kept},
		"and a first call without a time": {false, time.Time{}, later, 3, kept},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			h := openWeb(t)
			h.fs.events = decodeEvents(t, recordedModelLog)
			for i := range h.fs.events {
				if tc.untimed {
					h.fs.events[i].Timestamp = time.Time{}
				}
			}
			h.fs.onEvent(copilot.SessionEvent{ID: "c1", Timestamp: tc.call, Data: &rpc.AssistantUsageData{Model: "gpt-5.5", CopilotUsage: &rpc.AssistantUsageCopilotUsage{TotalNanoAiu: 1e9}}})
			h.fs.onEvent(copilot.SessionEvent{ID: "c2", Timestamp: tc.next, Data: &rpc.AssistantUsageData{Model: "free"}})
			for range 2 { // a second read adds nothing
				recorded, err := h.conv.History(context.Background())
				mustOK(t, err)
				if recorded.Usage == nil || recorded.Usage.AIUnits != tc.units || !slices.Equal(sortedModels(recorded.Models), tc.models) {
					t.Fatalf("History = %+v %+v, want %v %+v", recorded.Usage, sortedModels(recorded.Models), tc.units, tc.models)
				}
			}
			// The CLI's next total wins.
			h.fs.onEvent(ev("e9", &rpc.SessionUsageCheckpointData{TotalNanoAiu: 4.5e9}))
			if got := usages(h.sink.all()); got[len(got)-1] != 4.5 {
				t.Fatalf("usage events = %v", got)
			}
		})
	}
}

// Live calls on models without AI units are kept when a record with the
// same zero total is read.
func TestWebHistoryKeepsLiveModelsAtTheSameTotal(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.onEvent(ev("e1", &rpc.AssistantUsageData{Model: "ollama/qwen3"}))
	h.fs.events = decodeEvents(t, `{"type":"session.usage_checkpoint","data":{"totalNanoAiu":0,"providerModelMetrics":[{"modelId":"other","provider":null,"metrics":{"requests":{"count":1,"cost":0},"usage":{"inputTokens":1,"outputTokens":1,"cacheReadTokens":0,"cacheWriteTokens":0}}}]},"id":"e2","timestamp":"2026-09-24T17:20:26.100Z"}`)
	recorded, err := h.conv.History(context.Background())
	mustOK(t, err)
	if !slices.Equal(recorded.Models, []agentapi.ModelUsage{{Model: "ollama/qwen3", Requests: 1}}) || recorded.Usage == nil || recorded.Usage.AIUnits != 0 {
		t.Fatalf("History = %+v %+v", recorded.Models, recorded.Usage)
	}
	if got := usages(h.sink.all()); len(got) != 0 {
		t.Fatalf("a call without a cost sent usage %v", got)
	}
}

// recordedPrices is part of a models.list result with its token prices.
const recordedPrices = `[
 {"id":"auto","name":"Auto","capabilities":{},"billing":{"discountPercent":10}},
 {"id":"claude-sonnet-5","name":"Claude Sonnet 5","capabilities":{},"billing":{"tokenPrices":{"batchSize":1000000,"cachePrice":20,"cacheReadPrice":20,"cacheWrite1hPrice":400,"cacheWritePrice":250,"contextMax":200000,"inputPrice":200,"longContext":{"cachePrice":20,"cacheReadPrice":20,"cacheWrite1hPrice":400,"cacheWritePrice":250,"contextMax":936000,"inputPrice":200,"maxPromptTokens":936000,"outputPrice":1000},"maxPromptTokens":200000,"outputPrice":1000}}},
 {"id":"gpt-5-mini","name":"GPT-5 mini","capabilities":{},"billing":{"tokenPrices":{"batchSize":1000000,"cachePrice":2.5,"cacheReadPrice":2.5,"cacheWritePrice":0,"inputPrice":25,"outputPrice":200}}}]`

func TestWebModelPrices(t *testing.T) {
	t.Parallel()
	var models []rpc.Model
	mustOK(t, json.Unmarshal([]byte(recordedPrices), &models))
	fc := &fakeClient{models: models}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	got, err := p.Models(context.Background())
	mustOK(t, err)
	want := []string{
		`{"id":"auto","name":"Fusion","efforts":[],"context_sizes":[],"discount_percent":10}`,
		`{"id":"claude-sonnet-5","name":"Claude Sonnet 5","efforts":[],"context_sizes":[{"id":"default","tokens":200000},{"id":"long_context","tokens":936000}],` +
			`"prices":{"batch_size":1000000,"input":200,"output":1000,"cache_read":20,"cache_write":250,"max_prompt_tokens":200000,` +
			`"long_context":{"input":200,"output":1000,"cache_read":20,"cache_write":250,"max_prompt_tokens":936000}}}`,
		`{"id":"gpt-5-mini","name":"GPT-5 mini","efforts":[],"context_sizes":[],"prices":{"batch_size":1000000,"input":25,"output":200,"cache_read":2.5,"cache_write":0}}`,
	}
	for i, mo := range got {
		data, err := json.Marshal(mo)
		mustOK(t, err)
		if string(data) != want[i] {
			t.Fatalf("model %d =\n%s\nwant\n%s", i, data, want[i])
		}
	}
}

func TestWebContextCarriesTheCachedShare(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	var expiries []time.Time
	contexts := func() []agentapi.Context {
		var out []agentapi.Context
		expiries = nil
		for _, e := range h.sink.all() {
			if e.Kind == agentapi.EventContext {
				c := *e.Context
				// Compared apart, below.
				expiries, c.CacheExpiresAt = append(expiries, c.CacheExpiresAt), time.Time{}
				out = append(out, c)
			}
		}
		return out
	}
	// A call before any context report sends nothing; the next report
	// carries it.
	h.fs.onEvent(ev("early", &rpc.AssistantUsageData{Model: "m", InputTokens: option(int64(9))}))
	for _, e := range decodeEvents(t, recordedTurns) {
		h.fs.onEvent(e)
	}
	// Each report says when the cache of the latest main-agent call expires:
	// these calls report none, so their time plus the assumed lifetime.
	if contexts(); len(expiries) != 2 || !expiries[0].Equal(time.Unix(100, 0).Add(cacheTTL)) || !expiries[1].After(expiries[0]) {
		t.Fatalf("cache expiries = %v", expiries)
	}
	// The subagent's call does not describe the main context.
	want := []agentapi.Context{{Used: 11006, Limit: 128000, Prompt: 9}, {Used: 11006, Limit: 128000, Prompt: 13336}}
	if got := contexts(); len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
		t.Fatalf("contexts = %+v", got)
	}
	h.fs.onEvent(ev("i2", &rpc.SessionUsageInfoData{CurrentTokens: 11084, TokenLimit: 128000}))
	h.fs.onEvent(ev("u2", &rpc.AssistantUsageData{Model: "m", InputTokens: option(int64(13385)), CacheReadTokens: option(int64(13326)), CacheWriteTokens: option(int64(49))}))
	if got := contexts(); len(got) != 4 || got[2] != (agentapi.Context{Used: 11084, Limit: 128000, Prompt: 13336}) ||
		got[3] != (agentapi.Context{Used: 11084, Limit: 128000, Prompt: 13385, Cached: 13326}) {
		t.Fatalf("contexts = %+v", got)
	}
	// After a switch the old limit is not sent again with a new call.
	mustOK(t, h.conv.SetModel(context.Background(), "other", "", "default"))
	h.fs.onEvent(ev("u3", &rpc.AssistantUsageData{Model: "other", InputTokens: option(int64(100))}))
	h.fs.onEvent(ev("i3", &rpc.SessionUsageInfoData{CurrentTokens: 90, TokenLimit: 64000}))
	if got := contexts(); len(got) != 5 || got[4] != (agentapi.Context{Used: 90, Limit: 64000, Prompt: 100}) {
		t.Fatalf("contexts after a switch = %+v", got)
	}
}
