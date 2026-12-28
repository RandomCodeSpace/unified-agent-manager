package web

import (
	"context"
	"database/sql"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"syscall"
	"testing"
	"time"

	"github.com/RandomCodeSpace/aiusage-core/adapter"
	"github.com/RandomCodeSpace/aiusage-core/adapter/all"
	"github.com/RandomCodeSpace/aiusage-core/adapter/claudecode"
	"github.com/RandomCodeSpace/aiusage-core/adapter/codex"
	"github.com/RandomCodeSpace/aiusage-core/collect"
	coremodel "github.com/RandomCodeSpace/aiusage-core/model"
	corestore "github.com/RandomCodeSpace/aiusage-core/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/atomicfile"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

func harnessTestManager(t *testing.T, now time.Time) (*Manager, *corestore.Ledger) {
	t.Helper()
	m := NewManager(openTestStore(t), nil)
	m.now = func() time.Time { return now }
	m.usageHome = t.TempDir()
	noErr(t, m.loadTokenLedger())
	ledger, err := m.prepareHarnessUsage()
	if err != nil || ledger == nil {
		t.Fatalf("prepare: %v", err)
	}
	t.Cleanup(func() { _ = ledger.Close(); m.cancel() })
	return m, ledger
}

func harnessTestEvent(tool, session, key string, at time.Time, input, output int64) coremodel.UsageEvent {
	return coremodel.UsageEvent{Tool: tool, Model: "test-model", SessionID: session, DedupKey: key,
		EventTime: at, ObservedTime: at, InputTokens: input, OutputTokens: output, TotalTokens: input + output, Kind: coremodel.KindUsage}
}

func TestHarnessUsageOwnershipPersistenceAndPrivacy(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 10, 3, 12, 0, 0, 0, time.Local)
	m, ledger := harnessTestManager(t, now)
	m.recordTokensLocked("copilot", agentapi.TokenUsage{Model: "test-model", Time: now, Input: 100, Output: 20})
	noErr(t, m.recordCopilotUsageSession("uam-session", true))
	// Before adoption, this was an external session: that history must survive.
	m.now = func() time.Time { return now.Add(time.Minute) }
	noErr(t, m.recordCopilotUsageSession("adopted-session", true))
	m.now = func() time.Time { return now.Add(2 * time.Minute) }
	events := []coremodel.UsageEvent{
		harnessTestEvent("copilot", "uam-session", "owned", now.Add(time.Second), 100, 20),
		harnessTestEvent("copilot", "old-session", "legacy", now.Add(-time.Second), 100, 20),
		harnessTestEvent("copilot", "external-session", "external", now.Add(time.Second), 10, 2),
		harnessTestEvent("copilot", "adopted-session", "before-adoption", now.Add(30*time.Second), 10, 2),
		harnessTestEvent("copilot", "adopted-session", "after-adoption", now.Add(90*time.Second), 100, 20),
		harnessTestEvent("copilot", "unknown-session", "ambiguous", now.Add(time.Second), 100, 20),
	}
	events[2].Raw, events[2].Project = `{"prompt":"PRIVATE-CANARY"}`, "/PRIVATE-CANARY"
	batch := func() corestore.ObservationBatch {
		return corestore.ObservationBatch{
			Events:       slices.Clone(events),
			Activity:     []coremodel.ActivityEvent{{Tool: "copilot", Name: "PRIVATE-CANARY"}},
			TurnContexts: []coremodel.TurnContext{{}}, CodeChanges: []coremodel.CodeChange{{}},
		}
	}
	usageStore := usageOnlyStore{Ledger: ledger, m: m}
	results, err := usageStore.ApplyBatches(context.Background(), []corestore.ObservationBatch{batch()})
	noErr(t, err)
	noErr(t, results[0].Err)
	_, err = usageStore.ApplyBatch(context.Background(), batch())
	noErr(t, err)
	noErr(t, m.refreshHarnessUsage(context.Background(), ledger.Reader, false))
	got := m.TokenUsage()
	if got.Periods["today"].Total.Total != 144 || got.Collection.Status != "partial" {
		t.Fatalf("SDK + external only: %+v", got)
	}
	rows, err := ledger.ListEvents(context.Background(), corestore.Filter{}, corestore.WithRaw())
	if err != nil || len(rows) != 2 {
		t.Fatalf("stored rows: %d, %v", len(rows), err)
	}
	for _, row := range rows {
		if row.Raw != "" || row.Project != "" {
			t.Fatal("usage stored raw content or a path")
		}
	}
	noErr(t, m.flush())
	noErr(t, ledger.Close())
	again := NewManager(m.store, nil)
	again.now = m.now
	again.usageHome = m.usageHome
	noErr(t, again.loadTokenLedger())
	if len(again.tokens.CopilotSessions) != 2 || !again.tokens.CopilotSince.Equal(now) {
		t.Fatal("ownership or cutoff lost")
	}
	next, err := again.prepareHarnessUsage()
	if err != nil || next == nil {
		t.Fatalf("reopen: %v", err)
	}
	defer func() {
		if err := next.Close(); err != nil {
			t.Error(err)
		}
	}()
	noErr(t, again.refreshHarnessUsage(context.Background(), next.Reader, false))
	if !reflect.DeepEqual(got.Periods, again.TokenUsage().Periods) {
		t.Fatal("restart changed counts")
	}
	db, err := sql.Open("sqlite", "file:"+filepath.Join(filepath.Dir(m.store.Path()), "web-token-usage.db")+"?mode=ro")
	noErr(t, err)
	defer func() {
		if err := db.Close(); err != nil {
			t.Error(err)
		}
	}()
	for _, table := range []string{"activity_events", "usage_turn_context", "code_changes"} {
		var n int
		if err := db.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&n); err != nil || n != 0 {
			t.Fatalf("%s: %d, %v", table, n, err)
		}
	}
}

func TestHarnessUsageCostsAndCache(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 10, 3, 12, 0, 0, 0, time.Local)
	m, ledger := harnessTestManager(t, now)
	claude := harnessTestEvent("claude-code", "s", "claude", now, 400_000, 100_000)
	claude.CacheReadTokens, claude.CacheCreationTokens, claude.TotalTokens = 500_000, 100_000, 1_100_000
	open := harnessTestEvent("opencode", "s", "open", now, 10, 2)
	open.ReasoningTokens, open.TotalTokens = 3, 15
	crush := harnessTestEvent("crush", "s", "cost-only", now, 0, 0)
	crush.Model, crush.CostMicroUSD = "", new(int64(500_000))
	if _, err := (usageOnlyStore{Ledger: ledger, m: m}).ApplyBatch(context.Background(), corestore.ObservationBatch{Events: []coremodel.UsageEvent{claude, open, crush}}); err != nil {
		t.Fatal(err)
	}
	noErr(t, m.refreshHarnessUsage(context.Background(), ledger.Reader, false))
	m.settings.TokenPrices = map[string]map[string]store.WebTokenPrice{"claude-code": {"test-model": {Input: new(2.0), Output: new(10.0), CacheRead: new(0.0)}}}
	p := m.TokenUsage().Periods["today"]
	if p.Total.Total != 1_100_015 || p.Total.Input != 1_000_010 || p.Total.Output != 100_005 || p.CostUSD == nil || *p.CostUSD != 2.5 || p.UnpricedModels != 1 {
		t.Fatalf("normalized costs: %+v", p)
	}
	if p.Models[0].CostUSD == nil || *p.Models[0].CostUSD != 2 {
		t.Fatalf("free cache: %+v", p.Models[0])
	}
	delete(m.settings.TokenPrices, "claude-code")
	p = m.TokenUsage().Periods["today"]
	if p.CostUSD == nil || *p.CostUSD != 0.5 || p.UnpricedModels != 2 {
		t.Fatalf("removed override and retained source cost: %+v", p)
	}
}

func TestHarnessUsageTerminalHandoff(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 10, 3, 12, 0, 0, 0, time.Local)
	m, ledger := harnessTestManager(t, now)
	for _, step := range []struct {
		minute int
		active bool
	}{{0, true}, {2, false}, {4, true}, {6, false}} {
		m.now = func() time.Time { return now.Add(time.Duration(step.minute) * time.Minute) }
		noErr(t, m.recordCopilotUsageSession("shared-session", step.active))
	}
	// Parent and subagent SDK usage is already included in the daily ledger.
	m.recordTokensLocked("copilot", agentapi.TokenUsage{Model: "test-model", Input: 20})
	var events []coremodel.UsageEvent
	for _, minute := range []int{1, 3, 5, 7} {
		events = append(events, harnessTestEvent("copilot", "shared-session", fmt.Sprint(minute), now.Add(time.Duration(minute)*time.Minute), 10, 0))
	}
	for range 2 {
		if _, err := (usageOnlyStore{Ledger: ledger, m: m}).ApplyBatch(context.Background(), corestore.ObservationBatch{Events: slices.Clone(events)}); err != nil {
			t.Fatal(err)
		}
	}
	noErr(t, m.refreshHarnessUsage(context.Background(), ledger.Reader, false))
	if got := m.TokenUsage(); got.Periods["today"].Total.Total != 40 || got.Collection.Status != "ready" {
		t.Fatalf("terminal handoff: %+v", got)
	}
	again := NewManager(m.store, nil)
	noErr(t, again.loadTokenLedger())
	if len(again.tokens.CopilotSessions["shared-session"]) != 2 || again.copilotOwnedAtLocked("shared-session", now.Add(7*time.Minute)) || !again.copilotOwnedAtLocked("shared-session", now.Add(time.Minute)) {
		t.Fatal("ownership intervals did not survive restart")
	}
}

func TestHarnessUsageFailedOwnershipDoesNotHideTerminalUsage(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 10, 3, 12, 0, 0, 0, time.Local)
	m, ledger := harnessTestManager(t, now)
	repair := atomicfile.FailWrites(m.tokenLedgerPath(), syscall.EIO)
	t.Cleanup(repair)
	if err := m.recordCopilotUsageSession("failed-session", true); err == nil {
		t.Fatal("ownership accepted failed persistence")
	}
	if m.copilotOwnedAtLocked("failed-session", now.Add(time.Second)) {
		t.Fatal("failed start retained ownership")
	}
	repair()
	noErr(t, m.flush())
	if _, err := (usageOnlyStore{Ledger: ledger, m: m}).ApplyBatch(context.Background(), corestore.ObservationBatch{Events: []coremodel.UsageEvent{harnessTestEvent("copilot", "failed-session", "terminal", now.Add(time.Second), 10, 0)}}); err != nil {
		t.Fatal(err)
	}
	noErr(t, m.refreshHarnessUsage(context.Background(), ledger.Reader, false))
	if got := m.TokenUsage().Periods["today"].Total.Total; got != 10 {
		t.Fatalf("terminal tokens after failed ownership: %d", got)
	}
	again := NewManager(m.store, nil)
	noErr(t, again.loadTokenLedger())
	if len(again.tokens.CopilotSessions) != 0 {
		t.Fatal("failed ownership persisted after recovery")
	}
}

// The marker for incomplete coverage must be on the disk before its rows are.
func TestHarnessUsageStoresNothingWithoutItsMarker(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 10, 3, 12, 0, 0, 0, time.Local)
	m, ledger := harnessTestManager(t, now)
	t.Cleanup(atomicfile.FailWrites(m.tokenLedgerPath(), syscall.EIO))
	usageStore := usageOnlyStore{Ledger: ledger, m: m}
	batch := corestore.ObservationBatch{Events: []coremodel.UsageEvent{
		harnessTestEvent("copilot", "external-session", "external", now.Add(time.Second), 10, 0),
		harnessTestEvent("copilot", "unknown-session", "ambiguous", now.Add(time.Second), 10, 0),
	}}
	if _, err := usageStore.ApplyBatch(context.Background(), batch); err == nil {
		t.Error("one batch was stored without the marker")
	}
	if _, err := usageStore.ApplyBatches(context.Background(), []corestore.ObservationBatch{batch}); err == nil {
		t.Error("a group was stored without the marker")
	}
	if rows, err := ledger.ListEvents(context.Background(), corestore.Filter{}); err != nil || len(rows) != 0 {
		t.Errorf("stored rows: %d, %v", len(rows), err)
	}
}

// Discovery is pinned to fixture sources so tests never consult real HOME or
// configured harness roots. Parsing/checkpoints remain the library's code.
type fixtureHarness struct {
	adapter.Adapter
	source adapter.Source
}

func (f fixtureHarness) Discover(context.Context, adapter.DiscoverConfig) ([]adapter.Source, error) {
	return []adapter.Source{f.source}, nil
}

func TestHarnessUsageCollectsMultipleHarnesses(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 10, 3, 12, 0, 0, 0, time.Local)
	m, ledger := harnessTestManager(t, now)
	var fixtures []adapter.Adapter
	for _, f := range []struct {
		a    adapter.Adapter
		text string
	}{
		{codex.New(), `{"type":"turn_context","payload":{"model":"shared-model"}}` + "\n" + fmt.Sprintf(`{"type":"event_msg","timestamp":%q,"payload":{"type":"token_count","info":{"total_token_usage":{"input_tokens":1000,"cached_input_tokens":600,"output_tokens":100,"total_tokens":1100}}}}`, now.Format(time.RFC3339))},
		{claudecode.New(), fmt.Sprintf(`{"timestamp":%q,"sessionId":"s","requestId":"r1","message":{"id":"m1","model":"shared-model","usage":{"input_tokens":400,"output_tokens":100,"cache_read_input_tokens":600}}}`, now.Format(time.RFC3339))},
	} {
		root := t.TempDir()
		path := filepath.Join(root, "fixture.jsonl")
		if f.a.ID() == "claude-code" {
			noErr(t, os.Mkdir(filepath.Join(root, "projects"), 0700))
			path = filepath.Join(root, "projects", "fixture.jsonl")
		}
		noErr(t, os.WriteFile(path, []byte(f.text+"\n"), 0600))
		sourcePath := path
		if f.a.ID() == "claude-code" {
			sourcePath = root
		}
		fixtures = append(fixtures, fixtureHarness{f.a, adapter.Source{Tool: f.a.ID(), Class: coremodel.EventLevel, Path: sourcePath}})
	}
	for range 2 {
		stats, err := collect.RunOnce(context.Background(), adapter.NewRegistry(fixtures...), usageOnlyStore{Ledger: ledger, m: m}, adapter.DiscoverConfig{}, collect.WithoutRaw())
		if err != nil || len(stats.Errors) != 0 {
			t.Fatalf("collect: %+v, %v", stats, err)
		}
	}
	noErr(t, m.refreshHarnessUsage(context.Background(), ledger.Reader, false))
	p := m.TokenUsage().Periods["today"]
	if len(p.Models) != 2 || p.Total.Total != 2200 || p.Total.Input != 2000 || p.Total.CacheRead != 1200 {
		t.Fatalf("parsed and deduplicated: %+v", p)
	}
}

func TestHarnessUsageCalendarWindows(t *testing.T) {
	loc, err := time.LoadLocation("America/New_York")
	noErr(t, err)
	old := time.Local
	time.Local = loc
	t.Cleanup(func() { time.Local = old })
	now := time.Date(2026, 11, 1, 12, 0, 0, 0, loc) // 25-hour DST fallback day.
	m, ledger := harnessTestManager(t, now)
	start := time.Date(2026, 11, 1, 0, 0, 0, 0, loc)
	var events []coremodel.UsageEvent
	for i, at := range []time.Time{start.Add(-time.Nanosecond), start, start.Add(24 * time.Hour), start.AddDate(0, 0, 1), start.AddDate(0, 0, -6), start.AddDate(0, 0, -7), start.AddDate(0, 0, -29), start.AddDate(0, 0, -30)} {
		events = append(events, harnessTestEvent("codex", "s", fmt.Sprint(i), at, 1, 0))
	}
	if _, err := ledger.InsertEvents(context.Background(), events); err != nil {
		t.Fatal(err)
	}
	noErr(t, m.refreshHarnessUsage(context.Background(), ledger.Reader, false))
	for period, want := range map[string]int64{"today": 2, "7d": 4, "30d": 6, "lifetime": 7} {
		if got := m.TokenUsage().Periods[period].Total.Total; got != want {
			t.Fatalf("%s: %d != %d", period, got, want)
		}
	}
	m.now = func() time.Time { return now.AddDate(0, 0, 1) }
	if got := m.TokenUsage(); got.Collection.Status != "partial" || got.Periods["today"].Total.Total != 0 {
		t.Fatal("stale yesterday cache claimed to be today's data")
	}
}

// passCounter stands in for every harness: a collection pass discovers once.
type passCounter struct {
	adapter.Adapter
	passes chan<- struct{}
}

func (passCounter) ID() string { return "counter" }

func (p passCounter) Discover(context.Context, adapter.DiscoverConfig) ([]adapter.Source, error) {
	p.passes <- struct{}{}
	return nil, nil
}

func startHarnessCollector(t *testing.T, m *Manager, ledger *corestore.Ledger) <-chan struct{} {
	t.Helper()
	passes := make(chan struct{}, 8)
	m.harness.adapters = adapter.NewRegistry(passCounter{passes: passes})
	m.wg.Add(1)
	go m.harnessUsageLoop(ledger)
	t.Cleanup(func() { m.cancel(); m.wg.Wait() })
	return passes
}

func expectHarnessPass(t *testing.T, passes <-chan struct{}, want bool) {
	t.Helper()
	wait := 100 * time.Millisecond
	if want {
		wait = 10 * time.Second
	}
	select {
	case <-passes:
		if !want {
			t.Fatal("unexpected collection pass")
		}
	case <-time.After(wait):
		if want {
			t.Fatal("no collection pass")
		}
	}
}

// withHarnessIntervals shortens the collector's cadence for a test. The
// collector spaces passes by at least a second however short the view interval.
func withHarnessIntervals(t *testing.T, background, view time.Duration) {
	oldBackground, oldView := harnessUsageInterval, harnessUsageViewInterval
	harnessUsageInterval, harnessUsageViewInterval = background, view
	t.Cleanup(func() { harnessUsageInterval, harnessUsageViewInterval = oldBackground, oldView })
}

// A pass can re-read a harness's whole history, so without a reader the
// collector stays idle; reads start one, at most once per view interval.
func TestHarnessUsageCollectsWhenRead(t *testing.T) {
	withHarnessIntervals(t, time.Hour, time.Second)
	m, ledger := harnessTestManager(t, time.Now())
	passes := startHarnessCollector(t, m, ledger)
	expectHarnessPass(t, passes, true) // at startup
	started := time.Now()
	m.requestHarnessUsage()
	m.requestHarnessUsage()
	expectHarnessPass(t, passes, true) // both reads, in one pass
	if waited := time.Since(started); waited < harnessUsageViewInterval/2 {
		t.Fatalf("a read started a pass %v after the last one", waited)
	}
	expectHarnessPass(t, passes, false)
}

func TestHarnessUsageCollectsInBackground(t *testing.T) {
	withHarnessIntervals(t, 10*time.Millisecond, time.Millisecond)
	m, ledger := harnessTestManager(t, time.Now())
	passes := startHarnessCollector(t, m, ledger)
	for range 3 {
		expectHarnessPass(t, passes, true)
	}
}

// A start within a day of the last pass reads nothing: it shows that pass's
// totals with their time, until someone reads them.
func TestHarnessUsageShowsTheLastPassAfterAStart(t *testing.T) {
	now := time.Now()
	m, ledger := harnessTestManager(t, now.Add(-time.Hour))
	_, err := ledger.InsertEvents(context.Background(), []coremodel.UsageEvent{harnessTestEvent("codex", "s", "1", now.AddDate(0, 0, -2), 10, 2)})
	noErr(t, err)
	noErr(t, m.refreshHarnessUsage(context.Background(), ledger.Reader, true))
	want := m.TokenUsage()
	noErr(t, m.flush())
	noErr(t, ledger.Close())

	again := NewManager(m.store, nil)
	again.now = func() time.Time { return now }
	again.usageHome = m.usageHome
	noErr(t, again.loadTokenLedger())
	next, err := again.prepareHarnessUsage()
	noErr(t, err)
	passes := startHarnessCollector(t, again, next)
	waitUntil(t, "the last totals", func() bool { return again.TokenUsage().Collection.Status != "starting" })
	got := again.TokenUsage()
	if !got.Collection.UpdatedAt.Equal(now.Add(-time.Hour)) || got.Collection.Status != "partial" || got.Periods["lifetime"].Total.Total != 12 || !reflect.DeepEqual(got.Periods["lifetime"], want.Periods["lifetime"]) {
		t.Fatalf("after the start: %+v %+v", got.Collection, got.Periods["lifetime"])
	}
	expectHarnessPass(t, passes, false)
	again.requestHarnessUsage()
	expectHarnessPass(t, passes, true)
	waitUntil(t, "the new time", func() bool {
		c := again.TokenUsage().Collection
		return c.UpdatedAt.Equal(now) && c.Status == "ready"
	})
}

// The periods move with the day; the time stays that of the pass.
func TestHarnessUsagePeriodsMoveWithoutAPass(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 10, 3, 12, 0, 0, 0, time.Local)
	m, ledger := harnessTestManager(t, now)
	_, err := ledger.InsertEvents(context.Background(), []coremodel.UsageEvent{harnessTestEvent("codex", "s", "1", now, 10, 2)})
	noErr(t, err)
	noErr(t, m.refreshHarnessUsage(context.Background(), ledger.Reader, false))
	m.now = func() time.Time { return now.AddDate(0, 0, 1) }
	noErr(t, m.showHarnessUsage(context.Background(), ledger.Reader))
	got := m.TokenUsage()
	if got.Periods["today"].Total.Total != 0 || got.Periods["7d"].Total.Total != 12 || got.Collection.Status != "ready" || !got.Collection.UpdatedAt.Equal(now) {
		t.Fatalf("the next day: %+v %+v", got.Collection, got.Periods)
	}
}

func TestHarnessUsageNewDayStartsNoPass(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 10, 3, 23, 59, 59, int(950*time.Millisecond), time.Local)
	m, ledger := harnessTestManager(t, now)
	m.tokens.HarnessRead = now.Add(-time.Hour)
	passes := startHarnessCollector(t, m, ledger)
	waitUntil(t, "the last totals", func() bool { return m.TokenUsage().Collection.Status == "ready" })
	expectHarnessPass(t, passes, false)
}

func TestHarnessPaceRestsAfterWork(t *testing.T) {
	t.Parallel()
	pace := &harnessPace{}
	rested := func(worked time.Duration, ctx context.Context) time.Duration {
		pace.since = time.Now().Add(-worked)
		started := time.Now()
		pace.rest(ctx)
		return time.Since(started)
	}
	if d := rested(80*time.Millisecond, context.Background()); d < 80*time.Millisecond {
		t.Errorf("rested %v after 80 ms of work", d)
	}
	if d := rested(0, context.Background()); d > 50*time.Millisecond {
		t.Errorf("rested %v after no work", d)
	}
	ended, end := context.WithCancel(context.Background())
	end()
	if d := rested(time.Hour, ended); d > 500*time.Millisecond {
		t.Errorf("rested %v while the service ends", d)
	}
}

func TestTokenReadsRequestHarnessUsage(t *testing.T) {
	t.Parallel()
	ts := newTestServer(t, ServerConfig{})
	ts.m.harness = &harnessUsage{wake: make(chan struct{}, 1)}
	auth := ts.login(t, "127.0.0.1:8260")
	for _, path := range []string{"/api/usage/tokens", "/api/usage/prices"} {
		if w := ts.do(http.MethodGet, path, "", auth); w.Code != http.StatusOK {
			t.Fatalf("%s = %d", path, w.Code)
		}
		select {
		case <-ts.m.harness.wake:
		default:
			t.Fatalf("%s did not request a collection pass", path)
		}
	}
}

// The incomplete-collection warning names the failed steps and tools, never
// the rest of an error, which may hold a local path.
func TestHarnessUsageFailuresNameStepsWithoutPaths(t *testing.T) {
	t.Parallel()
	got := harnessUsageFailures([]string{
		"collect copilot /home/owner/.copilot/session-state/a/events.jsonl: parse: bad line",
		"insert events claude-code /home/owner/.claude/projects/p/s.jsonl: database is locked",
		"collect copilot /home/owner/.copilot/session-state/b/events.jsonl: open: permission denied",
		"discover codex: read /home/owner/.codex: permission denied",
		"price sync: no price table",
		"snapshot codex quota-key: refused",
		"rollup: rebuild failed",
		"/home/owner/unexpected: odd",
	}, all.Default())
	want := []string{"collect copilot", "insert events claude-code", "discover codex", "price sync", "snapshot codex", "rollup", "unknown"}
	if !slices.Equal(got, want) {
		t.Fatalf("failures = %q, want %q", got, want)
	}
}
