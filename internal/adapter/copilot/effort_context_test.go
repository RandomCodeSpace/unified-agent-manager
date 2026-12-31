package copilot

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

func option[T any](v T) *T { return &v }

func TestWebEffortContextCatalogAndCreate(t *testing.T) {
	t.Parallel()
	fc := &fakeClient{models: []rpc.Model{
		{ID: "auto", SupportedReasoningEfforts: []string{"high"}},
		{ID: "tiered", SupportedReasoningEfforts: []string{"low", "high"}, DefaultReasoningEffort: option("high"),
			Capabilities: rpc.ModelCapabilities{Limits: &rpc.ModelCapabilitiesLimits{MaxPromptTokens: option(int64(999))}},
			Billing:      &rpc.ModelBilling{TokenPrices: &rpc.ModelBillingTokenPrices{MaxPromptTokens: option(int64(272)), LongContext: &rpc.ModelBillingTokenPricesLongContext{MaxPromptTokens: option(int64(922))}}}},
		// A default that is not one of its efforts is none.
		{ID: "unknown", SupportedContextTiers: []string{"long_context"}, DefaultReasoningEffort: option("medium")},
	}}
	p := newWebProvider(func() (sdkClient, error) { return fc, nil }, time.Hour)
	t.Cleanup(func() { _ = p.Shutdown(context.Background()) })
	models, err := p.Models(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !p.Capabilities().ContextSize || len(models[0].Efforts) != 0 || len(models[0].ContextSizes) != 0 || len(models[2].ContextSizes) != 0 {
		t.Fatalf("catalog = %+v", models)
	}
	mo := models[1]
	if strings.Join(mo.Efforts, ",") != "low,high" || len(mo.ContextSizes) != 2 || mo.ContextSizes[0].Tokens != 272 || mo.ContextSizes[1].Tokens != 922 {
		t.Fatalf("tiered = %+v", mo)
	}
	if mo.DefaultEffort != "high" || models[0].DefaultEffort != "" || models[2].DefaultEffort != "" {
		t.Fatalf("default efforts = %q, %q, %q", models[0].DefaultEffort, mo.DefaultEffort, models[2].DefaultEffort)
	}
	ctx := context.Background()
	if _, err := p.Open(ctx, agentapi.OpenRequest{SessionID: "new", Model: "tiered", Effort: "high", ContextSize: "long_context", Events: &recSink{}}); err != nil {
		t.Fatal(err)
	}
	if cfg := fc.create[0]; cfg.Inference.ReasoningEffort != "high" || cfg.Inference.ContextTier != "long_context" {
		t.Fatalf("create = %+v", cfg)
	}
	if _, err := p.Open(ctx, agentapi.OpenRequest{ConversationID: "old", Model: "ignored", Effort: "ignored", ContextSize: "ignored", Events: &recSink{}}); err != nil {
		t.Fatal(err)
	}
	if cfg := fc.resume[0]; cfg.Model != "" || cfg.Inference.ReasoningEffort != "" || cfg.Inference.ContextTier != "" {
		t.Fatalf("resume overrides selection: %+v", cfg)
	}
}

func TestWebEffortContextSwitchResults(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name       string
		result     *rpc.ModelSwitchToResult
		resetErr   error
		effort     string
		size       string
		wantErr    bool
		wantClosed bool
	}{
		{name: "effort and tier", effort: "high", size: "long_context"},
		{name: "reset default", size: "default"},
		{name: "cancelled", size: "default", result: &rpc.ModelSwitchToResult{Status: option("cancelled")}, wantErr: true},
		{name: "needs consent", size: "default", result: &rpc.ModelSwitchToResult{Status: option("confirmation_required")}, wantErr: true},
		{name: "deferred", size: "default", result: &rpc.ModelSwitchToResult{Status: option("applied"), Deferred: option(true)}, wantErr: true, wantClosed: true},
		{name: "unknown status", size: "default", result: &rpc.ModelSwitchToResult{Status: option("future")}, wantErr: true, wantClosed: true},
		{name: "wrong tier", effort: "high", size: "long_context", result: &rpc.ModelSwitchToResult{Status: option("applied"), ModelState: &rpc.CurrentModel{ReasoningEffort: option("high"), ContextTier: option(rpc.ContextTier("default"))}}, wantErr: true, wantClosed: true},
		{name: "missing tier confirmation", size: "long_context", result: &rpc.ModelSwitchToResult{Status: option("applied")}, wantErr: true, wantClosed: true},
		{name: "partial reset", size: "default", resetErr: errors.New("reset failed"), wantErr: true, wantClosed: true},
		{name: "persistence failure", size: "default", result: &rpc.ModelSwitchToResult{Status: option("applied"), PersistenceError: option("disk full")}, wantErr: true, wantClosed: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := openWeb(t)
			h.fs.modelResult, h.fs.effortErr = tc.result, tc.resetErr
			err := h.conv.SetModel(context.Background(), "target", tc.effort, tc.size)
			if (err != nil) != tc.wantErr {
				t.Fatalf("switch = %v", err)
			}
			req := h.fs.modelRequests[0]
			if req.ModelID != "target" || req.ContextTier == nil || string(*req.ContextTier) != tc.size || req.RunCompactionPreflight == nil || !*req.RunCompactionPreflight || req.CompactionDecision != nil {
				t.Fatalf("switch request = %+v", req)
			}
			if tc.effort != "" && (req.ReasoningEffort == nil || *req.ReasoningEffort != tc.effort) {
				t.Fatalf("effort omitted: %+v", req)
			}
			if tc.effort == "" && req.ReasoningEffort != nil {
				t.Fatal("empty effort must use the reset RPC")
			}
			if !tc.wantErr && tc.effort == "" && h.fs.effortResets != 1 {
				t.Fatal("default did not explicitly reset effort")
			}
			if h.fs.disconnected != tc.wantClosed {
				t.Fatalf("disconnected = %v", h.fs.disconnected)
			}
			if tc.wantClosed {
				if err := h.conv.Send(context.Background(), agentapi.Prompt{Text: "must not send"}); !errors.Is(err, agentapi.ErrClosed) {
					t.Fatalf("send after uncertain selection = %v", err)
				}
				found := false
				for _, ev := range h.sink.all() {
					found = found || ev.Kind == agentapi.EventExit
				}
				if !found {
					t.Fatal("uncertain selection did not notify manager")
				}
			}
		})
	}
}

// A switch the provider holds for compaction says why in plain words and
// what to do, never the raw status. The advice also holds when a reopen
// applies a selection saved while the conversation was closed: /compact
// runs on the previous model.
func TestWebModelSwitchNeedingCompactionSaysWhy(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.modelResult = &rpc.ModelSwitchToResult{Status: option("confirmation_required")}
	err := h.conv.SetModel(context.Background(), "target", "", "default")
	if err == nil || strings.Contains(err.Error(), "confirmation_required") || !strings.Contains(err.Error(), "context") ||
		!strings.Contains(err.Error(), "with the previous model selected, run /compact") {
		t.Fatalf("switch = %v", err)
	}
	if h.fs.disconnected {
		t.Fatal("a refused switch closed the conversation")
	}
}

func TestWebContextAndCompactionEvents(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	h.fs.onEvent(agentEv("sub", "child", &rpc.SessionUsageInfoData{CurrentTokens: 8, TokenLimit: 20}))
	h.fs.onEvent(ev("invalid", &rpc.SessionUsageInfoData{CurrentTokens: -1, TokenLimit: 20}))
	if len(h.sink.all()) != 0 {
		t.Fatal("subagent or invalid context entered main meter")
	}
	h.fs.onEvent(ev("usage", &rpc.SessionUsageInfoData{CurrentTokens: 25, TokenLimit: 20}))
	if e := h.sink.last(); e.Kind != agentapi.EventContext || e.Context.Used != 25 || e.Context.Limit != 20 {
		t.Fatalf("context event = %+v", e)
	}
	trigger := rpc.CompactionTriggerThreshold
	removed := int64(12345)
	events := []copilot.SessionEvent{
		ev("start", &rpc.SessionCompactionStartData{Trigger: &trigger}),
		ev("compact", &rpc.SessionCompactionCompleteData{Success: true, Trigger: &trigger, TokensRemoved: &removed}),
		ev("bare", &rpc.SessionCompactionCompleteData{Success: true}),
		ev("failed", &rpc.SessionCompactionCompleteData{Success: false, Error: option("provider failed")}),
		ev("truncate", &rpc.SessionTruncationData{MessagesRemovedDuringTruncation: 2, TokensRemovedDuringTruncation: 600}),
	}
	for _, e := range events {
		h.fs.onEvent(e)
	}
	var compacting []bool
	for _, e := range h.sink.all() {
		if e.Kind == agentapi.EventCompaction {
			compacting = append(compacting, e.Compacting)
		}
	}
	if !slices.Equal(compacting, []bool{true, false, false, false}) {
		t.Fatalf("compaction events = %v", compacting)
	}
	h.fs.onEvent(agentEv("substart", "child", &rpc.SessionCompactionStartData{}))
	if e := h.sink.last(); e.Kind == agentapi.EventCompaction {
		t.Fatal("subagent compaction reported as the Task's")
	}
	notice := notices(h.sink.all())
	want := []string{"compact|Compacted the conversation · freed 12,345 tokens.", "bare|Compacted the conversation.", "failed|Compacting the conversation failed: provider failed"}
	if len(notice) != 4 || !slices.Equal(notice[:3], want) || !strings.Contains(notice[3], "600") {
		t.Fatalf("notices = %q", notice)
	}
	h.fs.events = events
	hist, err := h.conv.History(context.Background())
	if err != nil || len(hist.Items) != 4 {
		t.Fatalf("history = %+v, %v", hist, err)
	}
	for _, it := range hist.Items {
		if it.Kind != agentapi.ItemNotice {
			t.Fatalf("history item = %+v", it)
		}
	}
}

// A compaction that reports the conversation's size after it moves the
// context reading at once; one that reports none, a failed one and a
// subagent's keep the last reading until the next usage report.
func TestWebCompactionUpdatesTheContextReading(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	reading := func() agentapi.Context {
		t.Helper()
		var last *agentapi.Context
		for _, e := range h.sink.all() {
			if e.Kind == agentapi.EventContext {
				last = e.Context
			}
		}
		if last == nil {
			t.Fatal("no context reading")
		}
		return *last
	}
	h.fs.onEvent(ev("usage", &rpc.SessionUsageInfoData{CurrentTokens: 76400, TokenLimit: 128000}))
	for i, done := range []*rpc.SessionCompactionCompleteData{
		{Success: true},
		{Success: false, Error: option("provider failed"), PostCompactionTokens: option(int64(100))},
	} {
		h.fs.onEvent(ev(fmt.Sprintf("start%d", i), &rpc.SessionCompactionStartData{}))
		h.fs.onEvent(ev(fmt.Sprintf("done%d", i), done))
		if got := reading(); got.Used != 76400 || got.Limit != 128000 {
			t.Fatalf("after compaction %d the reading = %+v, want the last one", i, got)
		}
	}
	h.fs.onEvent(agentEv("substart", "child", &rpc.SessionCompactionStartData{}))
	h.fs.onEvent(agentEv("subdone", "child", &rpc.SessionCompactionCompleteData{Success: true, PostCompactionTokens: option(int64(5))}))
	if got := reading(); got.Used != 76400 {
		t.Fatalf("a subagent's compaction moved the reading to %+v", got)
	}
	h.fs.onEvent(ev("start", &rpc.SessionCompactionStartData{}))
	h.fs.onEvent(ev("done", &rpc.SessionCompactionCompleteData{Success: true, PostCompactionTokens: option(int64(16413))}))
	if got := reading(); got.Used != 16413 || got.Limit != 128000 {
		t.Fatalf("after the compaction the reading = %+v, want 16413 of 128000", got)
	}
}

// Automatic compaction lets the turn go on and completes only with it: the
// main agent's first progress during it marks it as in the background, not
// holding the conversation, until it completes or the turn ends. A
// compaction with no main-agent progress (/compact) holds it throughout.
func TestWebCompactionInTheBackground(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	_ = h.conv.Send(context.Background(), agentapi.Prompt{Text: "hi"})
	h.fs.onEvent(phaseEv("s1", "", 100, &rpc.AssistantTurnStartData{TurnID: "0"}))
	compaction := func() []string {
		var out []string
		for _, e := range h.sink.all() {
			if e.Kind == agentapi.EventCompaction {
				switch {
				case e.Compacting:
					out = append(out, "holds")
				case e.CompactingBackground:
					out = append(out, "background")
				case e.Compacted:
					// A completion that succeeded, with its summary when reported.
					out = append(out, "compacted"+e.CompactionSummary)
				default:
					out = append(out, "ended")
				}
			}
		}
		return out
	}
	expect := func(what string, want ...string) {
		t.Helper()
		if got := compaction(); !slices.Equal(got, want) {
			t.Fatalf("%s: compaction events = %v, want %v", what, got, want)
		}
	}
	threshold, manual := rpc.CompactionTriggerThreshold, rpc.CompactionTriggerManual
	h.fs.onEvent(phaseEv("k1", "", 101, &rpc.SessionCompactionStartData{Trigger: &threshold}))
	// A subagent's progress, or a tool ending, is not the main agent going on.
	h.fs.onEvent(phaseEv("sm", "child", 102, &rpc.AssistantMessageData{MessageID: "sub", Content: "sub"}))
	h.fs.onEvent(phaseEv("tc", "", 102, &rpc.ToolExecutionCompleteData{ToolCallID: "c0", Success: true}))
	expect("before progress", "holds")
	h.fs.onEvent(phaseEv("m1", "", 103, &rpc.AssistantMessageData{MessageID: "m1", Content: "Reading the files."}))
	h.fs.onEvent(phaseEv("t1", "", 104, &rpc.ToolExecutionStartData{ToolCallID: "c1", ToolName: "view"}))
	h.fs.onEvent(phaseEv("s2", "", 105, &rpc.AssistantTurnStartData{TurnID: "1"}))
	expect("after progress", "holds", "background")
	h.fs.onEvent(phaseEv("k2", "", 106, &rpc.SessionCompactionCompleteData{Success: true, Trigger: &threshold}))
	expect("after completion", "holds", "background", "compacted")

	// One with no progress until it completes holds the conversation.
	h.fs.onEvent(phaseEv("k3", "", 107, &rpc.SessionCompactionStartData{Trigger: &threshold}))
	h.fs.onEvent(phaseEv("k4", "", 108, &rpc.SessionCompactionCompleteData{Success: true, Trigger: &threshold}))
	h.fs.onEvent(phaseEv("t2", "", 109, &rpc.ToolExecutionStartData{ToolCallID: "c2", ToolName: "view"}))
	expect("blocking in the turn", "holds", "background", "compacted", "holds", "compacted")

	// The turn's end ends one in the background whose end never came.
	h.fs.onEvent(phaseEv("k5", "", 110, &rpc.SessionCompactionStartData{Trigger: &threshold}))
	h.fs.onEvent(phaseEv("s3", "", 111, &rpc.AssistantTurnStartData{TurnID: "2"}))
	endTurn(t, h, 112)
	expect("at the turn's end", "holds", "background", "compacted", "holds", "compacted", "holds", "background", "ended")

	// /compact between turns holds it until it completes.
	h.fs.onEvent(phaseEv("k6", "", 120, &rpc.SessionCompactionStartData{Trigger: &manual}))
	h.fs.onEvent(phaseEv("k7", "", 125, &rpc.SessionCompactionCompleteData{Success: true, Trigger: &manual, SummaryContent: option(": kept")}))
	expect("manual", "holds", "background", "compacted", "holds", "compacted", "holds", "background", "ended", "holds", "compacted: kept")
	h.fs.onEvent(phaseEv("k8", "", 126, &rpc.SessionCompactionStartData{Trigger: &manual}))
	h.fs.onEvent(phaseEv("k9", "", 127, &rpc.SessionCompactionCompleteData{Success: false, SummaryContent: option("partial")}))
	expect("failed", "holds", "background", "compacted", "holds", "compacted", "holds", "background", "ended", "holds", "compacted: kept", "holds", "ended")
}

func TestWebSubagentModelEffortEventsAndHistory(t *testing.T) {
	t.Parallel()
	h := openWeb(t)
	events := []copilot.SessionEvent{
		agentEv("configured", "child", &rpc.SubagentConfiguredData{Model: "resolved", ReasoningEffort: option("high")}),
		agentEv("started", "child", &rpc.SubagentStartedData{ToolCallID: "tool", AgentName: "explore", Model: option("initial")}),
		agentEv("done", "child", &rpc.SubagentCompletedData{ToolCallID: "tool"}),
		agentEv("late", "child", &rpc.SubagentConfiguredData{Model: "late"}),
	}
	for _, e := range events {
		h.fs.onEvent(e)
	}
	var sa *agentapi.Subagent
	for _, e := range h.sink.all() {
		if e.Kind == agentapi.EventSubagent {
			sa = e.Subagent
		}
	}
	if sa == nil || sa.Model != "resolved" || sa.Effort != "high" || sa.Name != "explore" || sa.Status != agentapi.SubagentCompleted {
		t.Fatalf("subagent = %+v", sa)
	}
	h.fs.events = events
	hist, err := h.conv.History(context.Background())
	if err != nil || len(hist.Subagents) != 1 || hist.Subagents[0].Model != "resolved" || hist.Subagents[0].Effort != "high" {
		t.Fatalf("history = %+v, %v", hist, err)
	}
	h.fs.onEvent(agentEv("start2", "child2", &rpc.SubagentStartedData{ToolCallID: "tool2", Model: option("second")}))
	h.fs.onEvent(agentEv("cfg2", "child2", &rpc.SubagentConfiguredData{Model: "second", ReasoningEffort: option("low")}))
	h.fs.onEvent(agentEv("reset2", "child2", &rpc.SubagentConfiguredData{Model: "second"}))
	if sa := h.sink.last().Subagent; sa.Model != "second" || sa.Effort != "" {
		t.Fatalf("reset subagent = %+v", sa)
	}
}
