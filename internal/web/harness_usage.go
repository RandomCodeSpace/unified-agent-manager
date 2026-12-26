package web

import (
	"context"
	"encoding/hex"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/RandomCodeSpace/aiusage-core/adapter"
	"github.com/RandomCodeSpace/aiusage-core/collect"
	coremodel "github.com/RandomCodeSpace/aiusage-core/model"
	corestore "github.com/RandomCodeSpace/aiusage-core/store"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// HarnessCollection describes the last local-file collection, independently
// of the live SDK counters. A successful scan does not imply complete history.
type HarnessCollection struct {
	Status       string    `json:"status"`
	UpdatedAt    time.Time `json:"updated_at,omitzero"`
	CopilotSince time.Time `json:"copilot_since"`
}

type copilotOwnership struct {
	Start time.Time `json:"start"`
	End   time.Time `json:"end,omitzero"`
}

type harnessUsage struct {
	collection HarnessCollection
	today      string
	periods    map[string][]corestore.Bucket
	adapters   *adapter.Registry
	wake       chan struct{} // a reader of the totals asks for a fresh pass
	pace       *harnessPace
}

// Only a page shows the totals, and no limit or alert uses them, so a pass
// runs when someone reads them, at most once per harnessUsageViewInterval.
// Without a reader one still runs every harnessUsageInterval: a tool deletes
// its old records, and uam forgets which Copilot sessions were its own
// (copilotOwnershipKeep).
var (
	harnessUsageInterval     = 24 * time.Hour
	harnessUsageViewInterval = time.Minute
)

// harnessPace lets a long reading give way to the Threads and the pages: after
// each piece of work, a file or a few megabytes of one, it rests as long as
// the piece took, up to a second. A pass with little to read never rests. Only
// the collector uses it.
type harnessPace struct{ since time.Time }

func (p *harnessPace) start() { p.since = time.Now() }

func (p *harnessPace) rest(ctx context.Context) {
	worked := time.Since(p.since)
	if p.since.IsZero() || worked < 50*time.Millisecond {
		return
	}
	sleepCtx(ctx, min(worked, time.Second))
	p.start()
}

// sleepCtx waits for d and reports whether ctx is still open.
func sleepCtx(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}

func (m *Manager) prepareHarnessUsage() (*corestore.Ledger, error) {
	if m.usageHome == "" {
		return nil, nil
	}
	m.harness = &harnessUsage{collection: HarnessCollection{Status: "starting", CopilotSince: m.now()}, wake: make(chan struct{}, 1), pace: &harnessPace{}}
	m.harness.adapters = m.harnessAdapters()
	if m.tokens.CopilotSince.IsZero() {
		// Legacy daily totals have no call identities. Import external Copilot
		// only after this durable boundary, while preserving those totals.
		m.tokens.CopilotSince = m.now()
		m.tokens.Version = 2
		m.tokens.revision++
	}
	if m.tokens.CopilotSessions == nil {
		m.tokens.CopilotSessions = map[string][]copilotOwnership{}
	}
	// A crash leaves no trustworthy release time. Keep that interval bounded
	// at recovery and report incomplete coverage instead of inventing counts.
	for id, intervals := range m.tokens.CopilotSessions {
		for i := range intervals {
			if intervals[i].End.IsZero() {
				intervals[i].End = m.now()
				m.tokens.CopilotUnattributed = true
				m.tokens.revision++
			}
		}
		m.tokens.CopilotSessions[id] = intervals
	}
	m.pruneCopilotOwnership()
	m.harness.collection.CopilotSince = m.tokens.CopilotSince
	m.persistMu.Lock()
	err := m.flushTokenLedger()
	m.persistMu.Unlock()
	if err != nil {
		return nil, err
	}
	// Ownership is recorded before inference, including utility sessions, and
	// retained after a Task is deleted. SDK and OTEL never own the same call.
	if p, ok := m.providers["copilot"].(agentapi.UsageSessionRecorder); ok {
		p.SetUsageSessionRecorder(m.recordCopilotUsageSession)
	}
	ledger, err := corestore.Open(filepath.Join(filepath.Dir(m.store.Path()), "web-token-usage.db"))
	if err != nil {
		m.harness.collection.Status = "unavailable"
		log.Warn("open harness usage failed", "error", err)
		return nil, nil // SDK usage and ownership remain available for recovery.
	}
	return ledger, nil
}

// copilotOwnershipKeep is how long the ownership of a released Copilot session
// is kept. Every session uam starts adds to it, so without a limit the ledger,
// which is rewritten whole on each activation, only grows.
const copilotOwnershipKeep = 30 * 24 * time.Hour

// pruneCopilotOwnership drops the ownership that ended more than
// copilotOwnershipKeep ago and moves CopilotPruned to that boundary. A usage
// file is read whole again whenever it changes, and a call that old can then
// no longer be told from an external one, so usageOnlyStore imports nothing
// from before the boundary: it was imported, or owned, when it was first read.
// It runs at start, before the collector, once every interval has its end.
func (m *Manager) pruneCopilotOwnership() {
	boundary := m.now().Add(-copilotOwnershipKeep)
	for id, intervals := range m.tokens.CopilotSessions {
		kept := slices.DeleteFunc(slices.Clone(intervals), func(o copilotOwnership) bool {
			return !o.End.IsZero() && o.End.Before(boundary)
		})
		if len(kept) == len(intervals) {
			continue
		}
		if len(kept) == 0 {
			delete(m.tokens.CopilotSessions, id)
		} else {
			m.tokens.CopilotSessions[id] = kept
		}
		if boundary.After(m.tokens.CopilotPruned) {
			m.tokens.CopilotPruned = boundary
		}
		m.tokens.revision++
	}
}

func (m *Manager) recordCopilotUsageSession(id string, active bool) error {
	if strings.TrimSpace(id) == "" {
		return fmt.Errorf("record Copilot usage ownership: empty session ID")
	}
	m.persistMu.Lock()
	defer m.persistMu.Unlock()
	m.mu.Lock()
	intervals := m.tokens.CopilotSessions[id]
	previous := slices.Clone(intervals)
	open := len(intervals) > 0 && intervals[len(intervals)-1].End.IsZero()
	if active && !open {
		m.tokens.CopilotSessions[id] = append(intervals, copilotOwnership{Start: m.now()})
		m.tokens.revision++
	} else if !active && open {
		intervals[len(intervals)-1].End = m.now()
		m.tokens.revision++
	}
	m.mu.Unlock()
	err := m.flushTokenLedger()
	if err != nil && active && !open {
		// Inference is refused when activation cannot be saved. Do not let
		// the regular flush later persist an owner that never started.
		m.mu.Lock()
		if len(previous) == 0 {
			delete(m.tokens.CopilotSessions, id)
		} else {
			m.tokens.CopilotSessions[id] = previous
		}
		m.tokens.revision++
		m.mu.Unlock()
	}
	return err
}

// usageOnlyStore retains core's transaction/checkpoint machinery while omitting
// activity and content unrelated to usage. Copilot sessions owned by UAM keep
// their SDK counts, including BYOK selection IDs and background calls.
type usageOnlyStore struct {
	*corestore.Ledger
	m *Manager
}

// Checkpoint is read before each source: there a long pass gives way.
func (s usageOnlyStore) Checkpoint(ctx context.Context, tool, path string) (*coremodel.SourceCheckpoint, error) {
	s.m.harness.pace.rest(ctx)
	return s.Ledger.Checkpoint(ctx, tool, path)
}

func (s usageOnlyStore) ApplyBatch(ctx context.Context, b corestore.ObservationBatch) (corestore.Applied, error) {
	if err := s.usageOnly(&b); err != nil {
		return corestore.Applied{}, err
	}
	return s.Ledger.ApplyBatch(ctx, b)
}

// ApplyBatches is ApplyBatch for several sources. The collector prefers it, and
// the ledger's own would store what usageOnly drops.
func (s usageOnlyStore) ApplyBatches(ctx context.Context, batches []corestore.ObservationBatch) ([]corestore.BatchResult, error) {
	for i := range batches {
		if err := s.usageOnly(&batches[i]); err != nil {
			return nil, err
		}
	}
	return s.Ledger.ApplyBatches(ctx, batches)
}

// usageOnly drops from b what uam does not store.
func (s usageOnlyStore) usageOnly(b *corestore.ObservationBatch) error {
	for i := range b.Events {
		b.Events[i].Raw, b.Events[i].Project = "", ""
	}
	// Only Copilot's calls can be uam's own. The others need no lock.
	if slices.ContainsFunc(b.Events, func(e coremodel.UsageEvent) bool { return e.Tool == coremodel.ToolCopilot }) {
		var err error
		if b.Events, err = s.externalCalls(b.Events); err != nil {
			return err
		}
	}
	b.Activity, b.TurnContexts, b.CodeChanges = nil, nil, nil
	return nil
}

// externalCalls drops from events the Copilot calls that uam counts itself.
func (s usageOnlyStore) externalCalls(all []coremodel.UsageEvent) ([]coremodel.UsageEvent, error) {
	// An activation is provisional until its file write succeeds. Serialize
	// classification with that write/rollback, using the persistence lock order.
	s.m.persistMu.Lock()
	defer s.m.persistMu.Unlock()
	s.m.mu.Lock()
	events := all[:0]
	for _, event := range all {
		if event.Tool == coremodel.ToolCopilot {
			// Before CopilotPruned the owners are no longer known.
			if event.EventTime.Before(s.m.copilotUsageSinceLocked()) {
				continue
			}
			if s.m.copilotOwnedAtLocked(event.SessionID, event.EventTime) {
				continue
			}
			// The adapter may substitute a trace ID when no conversation ID
			// exists. Such a record cannot safely be classified as external.
			_, traceErr := hex.DecodeString(event.SessionID)
			if event.SessionID == "" || event.SessionID == "unknown-session" || (len(event.SessionID) == 32 && traceErr == nil) {
				if !s.m.tokens.CopilotUnattributed {
					s.m.tokens.CopilotUnattributed = true
					s.m.tokens.revision++
				}
				continue
			}
		}
		events = append(events, event)
	}
	s.m.mu.Unlock()
	// Save an incomplete-coverage marker before advancing its source checkpoint.
	return events, s.m.flushTokenLedger()
}

func (m *Manager) copilotOwnedAtLocked(id string, at time.Time) bool {
	for _, interval := range m.tokens.CopilotSessions[id] {
		if !at.Before(interval.Start) && (interval.End.IsZero() || at.Before(interval.End)) {
			return true
		}
	}
	return false
}

func (m *Manager) harnessUsageLoop(ledger *corestore.Ledger) {
	defer m.wg.Done()
	// A timed-out Shutdown must not close an active reader.
	defer func() {
		if err := ledger.Close(); err != nil {
			log.Warn("close harness usage ledger failed", "error", err)
		}
	}()
	// The collector runs again after a panic; the ledger closes once, at the end.
	log.Supervise(m.ctx, "harness usage loop", func() { m.collectHarnessUsage(ledger) }, &m.mu)
}

// collectHarnessUsage shows the totals of the last pass, whose time is saved,
// and runs the next ones until the service ends.
func (m *Manager) collectHarnessUsage(ledger *corestore.Ledger) {
	show := func() {
		if err := m.showHarnessUsage(m.ctx, ledger.Reader); err != nil && m.ctx.Err() == nil {
			log.Warn("summarize harness usage failed", "error", err)
		}
	}
	m.mu.Lock()
	read := m.tokens.HarnessRead
	m.mu.Unlock()
	if !read.IsZero() {
		show()
	}
	var started time.Time
	for {
		now := m.now().Local()
		due := min(read.Add(harnessUsageInterval).Sub(now), harnessUsageInterval)
		// The periods move with the day, without a pass.
		midnight := time.Date(now.Year(), now.Month(), now.Day()+1, 0, 0, 0, 0, now.Location()).Sub(now)
		timer := time.NewTimer(min(due, midnight))
		select {
		case <-m.ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
			if midnight < due {
				show()
				continue
			}
		case <-m.harness.wake:
			timer.Stop()
			if !sleepCtx(m.ctx, time.Until(started.Add(harnessUsageViewInterval))) {
				return
			}
		}
		select {
		case <-m.harness.wake: // the same pass answers it
		default:
		}
		started = time.Now()
		m.readHarnessUsage(ledger)
		read = m.now()
	}
}

// readHarnessUsage is one pass over the local tools' records.
func (m *Manager) readHarnessUsage(ledger *corestore.Ledger) {
	m.harness.pace.start()
	stats, err := collect.RunOnce(m.ctx, m.harness.adapters, usageOnlyStore{Ledger: ledger, m: m}, adapter.DiscoverConfig{Home: m.usageHome}, collect.WithoutRaw())
	if m.ctx.Err() != nil {
		return
	}
	failed := err != nil || len(stats.Errors) > 0
	if err := m.refreshHarnessUsage(m.ctx, ledger.Reader, failed); err != nil {
		m.mu.Lock()
		m.harness.collection.Status = "partial"
		m.mu.Unlock()
		if m.causes.changed("harness totals", err.Error()) {
			log.Warn("summarize harness usage failed", "error", err)
		}
	} else if m.causes.changed("harness totals", "") {
		log.Info("harness usage is summarized again")
	}
	if !failed {
		if m.causes.changed("harness", "") {
			log.Info("harness usage collection is complete again")
		}
		return
	}
	failing := harnessUsageFailures(stats.Errors, m.harness.adapters)
	slices.Sort(failing)
	if m.causes.changed("harness", fmt.Sprint(err != nil, failing)) {
		// Source errors may contain local paths. Keep the browser's status
		// small and never copy source payloads into its response; the log
		// names the failed steps and tools only.
		log.Warn("harness usage collection incomplete", "sources", stats.Sources, "failed", stats.SourcesFailed, "errors", len(stats.Errors),
			"failing", failing)
	}
}

// requestHarnessUsage asks for a fresh pass because someone reads the totals.
// It never blocks; the collector spaces the passes it starts.
func (m *Manager) requestHarnessUsage() {
	if m.harness == nil {
		return
	}
	select {
	case m.harness.wake <- struct{}{}:
	default:
	}
}

// refreshHarnessUsage saves that a pass ended now and shows its totals.
func (m *Manager) refreshHarnessUsage(ctx context.Context, reader *corestore.Reader, partial bool) error {
	m.mu.Lock()
	m.tokens.HarnessRead, m.tokens.HarnessPartial = m.now(), partial
	m.tokens.revision++
	m.flushLaterLocked()
	m.mu.Unlock()
	return m.showHarnessUsage(ctx, reader)
}

// showHarnessUsage sums what the ledger holds for the periods as of today.
func (m *Manager) showHarnessUsage(ctx context.Context, reader *corestore.Reader) error {
	now := m.now().Local()
	midnight := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location())
	periods := make(map[string][]corestore.Bucket, 4)
	for period, since := range map[string]time.Time{"today": midnight, "7d": midnight.AddDate(0, 0, -6), "30d": midnight.AddDate(0, 0, -29), "lifetime": {}} {
		summary, err := reader.Summarize(ctx, corestore.Filter{Since: since, Until: midnight.AddDate(0, 0, 1), GroupBy: []string{"tool", "model"}})
		if err != nil {
			return err
		}
		periods[period] = summary.Buckets
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.harness.periods, m.harness.today = periods, dayOf(now)
	m.harness.collection.UpdatedAt = m.tokens.HarnessRead
	m.harness.collection.Status = "ready"
	if m.tokens.HarnessPartial || m.tokens.CopilotUnattributed {
		m.harness.collection.Status = "partial"
	}
	return nil
}

func harnessModel(value string) string {
	if value = strings.TrimSpace(displaytext.Sanitize(value)); value != "" {
		return value
	}
	return "Unknown model"
}

type harnessCost struct {
	counts   TokenCounts
	reported float64
	priced   int64
	unpriced int64
	costOnly float64
}

func (m *Manager) mergeHarnessTokensLocked(period, today string, models map[string]ModelTokens, p *TokenPeriod) map[string]harnessCost {
	costs := map[string]harnessCost{}
	if m.harness == nil || (m.harness.today != today && period != "lifetime") {
		return costs // A previous-day cache must not masquerade as Today.
	}
	for _, b := range m.harness.periods[period] {
		harness, name := b.Keys["tool"], harnessModel(b.Keys["model"])
		counts := TokenCounts{Input: b.Input + b.CacheRead + b.CacheCreation, Output: b.Output, CacheRead: b.CacheRead, CacheWrite: b.CacheCreation, Total: b.Total}
		if coremodel.ReasoningModeFor(harness) == coremodel.ReasoningAdditive {
			counts.Output += b.Reasoning
		}
		key := harness + "\x00" + name
		row := models[key]
		row.Provider, row.Model = harness, name
		row.add(counts)
		models[key] = row
		p.Total.add(counts)
		c := costs[key]
		c.counts.add(counts)
		c.reported += float64(b.CostMicroUSD) / 1e6
		c.priced += b.Events - b.UnpricedEvents
		c.unpriced += b.UnpricedEvents
		if counts.Total == 0 && counts.Input == 0 && counts.Output == 0 {
			c.costOnly += float64(b.CostMicroUSD) / 1e6
		}
		costs[key] = c
	}
	return costs
}

func (m *Manager) modelTokenCostLocked(row ModelTokens, core harnessCost) (*float64, bool) {
	if rates := m.tokenPriceLocked(row.Provider, row.Model).Rates; rates != nil && row.Total > 0 {
		cost := tokenCost(row.TokenCounts, rates)
		*cost += core.costOnly
		return cost, false
	}
	// Preserve source-reported costs, including cost-only harnesses. A missing
	// model price is unknown, never a claim that its requests were free.
	partial := core.unpriced > 0 || row.Total != core.counts.Total
	if core.priced > 0 {
		cost := core.reported
		return &cost, partial
	}
	return nil, false
}

// harnessUsageSteps are the words the collector's errors begin with, before
// the tool they name.
var harnessUsageSteps = map[string]bool{"collect": true, "discover": true, "insert": true, "events": true, "snapshot": true, "price": true, "sync": true, "rollup": true}

// harnessUsageFailures names each failed collector step by the leading words
// of its error that are a step or a known tool, such as "collect copilot".
// It stops at the first other word, since the rest may hold a local path.
func harnessUsageFailures(errs []string, tools *adapter.Registry) []string {
	var out []string
	for _, e := range errs {
		head, _, _ := strings.Cut(e, ":")
		var words []string
		for _, w := range strings.Fields(head) {
			if _, tool := tools.Get(w); !tool && !harnessUsageSteps[w] {
				break
			}
			words = append(words, w)
		}
		name := strings.Join(words, " ")
		if name == "" {
			name = "unknown"
		}
		if !slices.Contains(out, name) {
			out = append(out, name)
		}
	}
	return out
}
