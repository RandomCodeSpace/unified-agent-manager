package web

import (
	"context"
	"os"
	"time"

	"github.com/RandomCodeSpace/aiusage-core/adapter"
	"github.com/RandomCodeSpace/aiusage-core/adapter/all"
	coremodel "github.com/RandomCodeSpace/aiusage-core/model"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/web/stats"
)

// harnessAdapters are the library's readers of the local tools, with uam's own
// for the two whose records are too many to read as the library does.
func (m *Manager) harnessAdapters() *adapter.Registry {
	adapters := all.Default().All()
	for i, a := range adapters {
		switch a.ID() {
		case coremodel.ToolClaudeCode:
			adapters[i] = stats.NewClaudeUsage(m.harness.pace.rest)
		case coremodel.ToolCopilot:
			adapters[i] = copilotUsage{a, m}
		}
	}
	return adapter.NewRegistry(adapters...)
}

// copilotUsage is the library's Copilot adapter without the sources that add
// nothing to the totals, which were most of its bytes: the session journals,
// which hold no tokens, and the usage exports last written before the time
// from which usageOnlyStore takes a call at all.
type copilotUsage struct {
	adapter.Adapter
	m *Manager
}

func (a copilotUsage) CollectIncremental(ctx context.Context, src adapter.Source, cp *coremodel.SourceCheckpoint) (adapter.Observation, error) {
	return a.Adapter.(adapter.Incremental).CollectIncremental(ctx, src, cp)
}

func (a copilotUsage) Discover(ctx context.Context, cfg adapter.DiscoverConfig) ([]adapter.Source, error) {
	sources, err := a.Adapter.Discover(ctx, cfg)
	a.m.mu.Lock()
	since := a.m.copilotUsageSinceLocked()
	a.m.mu.Unlock()
	kept := sources[:0]
	for _, src := range sources {
		if !src.CarriesUsage() {
			continue
		}
		// An hour for a clock that was set back while the export was written.
		if info, err := os.Stat(src.Path); err == nil && info.ModTime().Add(time.Hour).Before(since) {
			continue
		}
		kept = append(kept, src)
	}
	return kept, err
}

// copilotUsageSinceLocked is the time before which no external Copilot call is
// counted: uam cannot tell those calls from its own. The caller holds mu.
func (m *Manager) copilotUsageSinceLocked() time.Time {
	if m.tokens.CopilotPruned.After(m.tokens.CopilotSince) {
		return m.tokens.CopilotPruned
	}
	return m.tokens.CopilotSince
}
