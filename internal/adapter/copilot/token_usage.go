package copilot

import (
	"cmp"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	copilot "github.com/microsoft/copilot-sdk/go/v2"
	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// modelCallUsageLocked counts a model call, a subagent's included: its tokens,
// the account's quotas, the main agent's context and what the call cost.
func (c *conversation) modelCallUsageLocked(ev copilot.SessionEvent, d *rpc.AssistantUsageData, agentID string) {
	if c.usageSeenLocked(ev.ID) {
		return
	}
	if tokens := modelTokens(ev, d); tokens != nil {
		if d.IsByok != nil && *d.IsByok {
			tokens.Model = c.p.customSelection(d.Model, c.selected)
		}
		c.emitLocked(agentapi.Event{Kind: agentapi.EventTokens, Tokens: tokens})
	}
	// The account's quotas as of this call, a subagent's included.
	c.p.noteQuota(d.QuotaSnapshots)
	if agentID == "" {
		c.mainCallUsageLocked(d, ev.Timestamp)
	}
	if c.firstCall.IsZero() {
		// One without a time can be in any record: it was before them all.
		c.firstCall = cmp.Or(ev.Timestamp, time.Unix(0, 0))
	}
	// Every call costs, a subagent's included.
	if d.CopilotUsage != nil && d.CopilotUsage.TotalNanoAiu > 0 {
		c.nanoAIU += d.CopilotUsage.TotalNanoAiu
		c.emitUsageLocked()
	}
	c.countModelCallLocked(d)
	c.emitModelsLocked()
	if sa, ok := c.subs.count(ev); ok {
		c.emitLocked(agentapi.Event{Kind: agentapi.EventSubagent, Subagent: &sa})
	}
}

// usageSeenLocked reports whether the usage event id came before, and
// remembers it if not.
func (c *conversation) usageSeenLocked(id string) bool {
	if id == "" {
		return false
	}
	if c.tokenSeen[id] {
		return true
	}
	if c.tokenSeen == nil {
		c.tokenSeen = map[string]bool{}
	}
	c.tokenSeen[id] = true
	c.tokenOrder = append(c.tokenOrder, id)
	if len(c.tokenOrder) > maxTokenSeen {
		delete(c.tokenSeen, c.tokenOrder[0])
		c.tokenOrder = c.tokenOrder[1:]
	}
	return false
}

// mainCallUsageLocked takes over what the main agent's model call at at says
// of the turn's model, of the context and of its cache.
func (c *conversation) mainCallUsageLocked(d *rpc.AssistantUsageData, at time.Time) {
	// Reported with the next context report.
	c.usage.CacheExpiresAt = cacheExpiry(at, d)
	if d.Model != "" {
		c.turnModel = d.Model
		if d.IsByok != nil && *d.IsByok {
			c.turnModel = c.p.customSelection(d.Model, c.selected)
		}
	}
	if d.InputTokens != nil && *d.InputTokens >= 0 {
		// Input tokens include those read from and written to the cache.
		c.usage.Prompt, c.usage.Cached = *d.InputTokens, 0
		if d.CacheReadTokens != nil {
			c.usage.Cached = min(max(*d.CacheReadTokens, 0), *d.InputTokens)
		}
		c.emitContextLocked()
	}
	c.keepUsageLocked(d, at)
}

// usageTotalLocked takes over the CLI's own accounting for the whole session:
// its nano-AI units, nil for none, and its use by model.
func (c *conversation) usageTotalLocked(nano *float64, models map[string]modelUse) {
	if nano != nil && *nano >= 0 {
		c.nanoAIU, c.totalKnown = *nano, true
		c.emitUsageLocked()
	}
	c.setModelsLocked(models)
	c.emitModelsLocked()
}

// cacheBreakLocked counts a break of the prompt cache, a subagent's included:
// the prefix is billed again.
func (c *conversation) cacheBreakLocked(d *rpc.PromptCacheBreakData) {
	if c.cacheBreaks == nil {
		c.cacheBreaks = map[string]int{}
	}
	c.cacheBreaks[cacheBreakReason(d.PrimaryReason, c.cacheBreaks)]++
	c.cacheBreakTokens += int(max(d.FrontierTokens, 0))
}

func modelTokens(ev copilot.SessionEvent, d *rpc.AssistantUsageData) *agentapi.TokenUsage {
	if d.InputTokens == nil && d.OutputTokens == nil && d.CacheReadTokens == nil && d.CacheWriteTokens == nil && d.CopilotUsage == nil && d.Cost == nil {
		return nil
	}
	tokens := &agentapi.TokenUsage{
		Model: d.Model, Time: ev.Timestamp,
		Input: max(orZero(d.InputTokens), 0), Output: max(orZero(d.OutputTokens), 0),
		CacheRead: max(orZero(d.CacheReadTokens), 0), CacheWrite: max(orZero(d.CacheWriteTokens), 0),
		DurationMS: max(orZero(d.Duration), 0),
	}
	if d.CopilotUsage != nil {
		tokens.NanoAIU = int64(max(d.CopilotUsage.TotalNanoAiu, 0))
	}
	if d.Cost != nil {
		tokens.Cost = max(*d.Cost, 0)
	}
	return tokens
}

// cacheTTL is the prompt cache lifetime taken for a Copilot model whose calls
// report no expiry, and claudeCacheTTL that of a Claude model. The models that
// report one give these lifetimes.
const (
	cacheTTL       = 30 * time.Minute
	claudeCacheTTL = 5 * time.Minute
)

// cacheTTLEnv gives every call's cache this lifetime, a custom model's too,
// for the browser regression pack (web/e2e/composer-compact-first.spec.ts and
// keep-cache.spec.ts): its mock model is a custom one, and it cannot wait half
// an hour. It takes a Go duration; it is not a setting.
const cacheTTLEnv = "UAM_E2E_CACHE_TTL"

var e2eCacheTTL, _ = time.ParseDuration(os.Getenv(cacheTTLEnv))

// cacheExpiry is when the prompt cache left by the model call d, which ended at
// at, expires: the time the call reports, else the model's lifetime from the
// call's start, as the cache can be that old. It is zero, not known, for a
// custom model that reports none
// (docs/guide/usage-and-budgets.md "Compact first").
func cacheExpiry(at time.Time, d *rpc.AssistantUsageData) time.Time {
	switch {
	case at.IsZero():
		return time.Time{}
	case e2eCacheTTL > 0:
		return at.Add(e2eCacheTTL)
	case d.CacheExpiresAt != nil:
		return *d.CacheExpiresAt
	case d.IsByok != nil && *d.IsByok:
		return time.Time{}
	}
	life := cacheTTL
	if strings.HasPrefix(d.Model, "claude-") {
		life = claudeCacheTTL
	}
	return at.Add(life - time.Duration(max(orZero(d.Duration), 0))*time.Millisecond)
}

// SetUsageSessionRecorder installs the host's durable ownership recorder.
func (p *webProvider) SetUsageSessionRecorder(record func(string, bool) error) {
	p.mu.Lock()
	p.usageSessionRecorder = record
	p.mu.Unlock()
}

// usageMu serializes callbacks with process-stop cleanup, including utility
// sessions and conversations already removed from the live conversation map.
func (p *webProvider) recordUsageSession(client sdkClient, id string, active bool) error {
	p.usageMu.Lock()
	defer p.usageMu.Unlock()
	p.mu.Lock()
	record := p.usageSessionRecorder
	current := p.client == client
	p.mu.Unlock()
	if record == nil {
		return nil
	}
	if active && !current {
		return agentapi.ErrClosed
	}
	if !active && p.usageOwned[id] != client {
		return nil
	}
	if err := record(id, active); err != nil {
		return err
	}
	if active {
		if p.usageOwned == nil {
			p.usageOwned = map[string]sdkClient{}
		}
		p.usageOwned[id] = client
	} else {
		delete(p.usageOwned, id)
	}
	return nil
}

// Called only after Stop or ForceStop has terminated this client's runtime.
func (p *webProvider) releaseClientUsage(client sdkClient) error {
	p.usageMu.Lock()
	defer p.usageMu.Unlock()
	p.mu.Lock()
	record := p.usageSessionRecorder
	p.mu.Unlock()
	if record == nil {
		return nil
	}
	var errs []error
	for id, owner := range p.usageOwned {
		if owner != client {
			continue
		}
		if err := record(id, false); err != nil {
			errs = append(errs, fmt.Errorf("release copilot usage ownership: %w", err))
			continue
		}
		delete(p.usageOwned, id)
	}
	return errors.Join(errs...)
}

// Any explicit telemetry environment belongs to the owner, including empty
// values and disable flags. A nonnil SDK Telemetry would override enablement.
func usageTelemetry(env []string, homeDir func() (string, error)) (*copilot.TelemetryConfig, error) {
	copilotHome := ""
	for _, entry := range env {
		key, val, ok := strings.Cut(entry, "=")
		if strings.HasPrefix(key, "OTEL_") || strings.HasPrefix(key, "COPILOT_OTEL_") {
			return nil, nil
		}
		if ok && key == "COPILOT_HOME" && val != "" {
			copilotHome = val
		}
	}
	if copilotHome == "" {
		home, err := homeDir()
		if err != nil {
			return nil, fmt.Errorf("locate copilot usage directory: %w", err)
		}
		copilotHome = filepath.Join(home, ".copilot")
	}
	dir := filepath.Join(copilotHome, "otel")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("create copilot usage directory: %w", err)
	}
	pruneEmptyExports(dir, time.Now().Add(-exportPruneAge))
	file, err := os.CreateTemp(dir, "uam-*.jsonl")
	if err != nil {
		return nil, fmt.Errorf("create copilot usage export: %w", err)
	}
	if err := file.Close(); err != nil {
		_ = os.Remove(file.Name())
		return nil, fmt.Errorf("close copilot usage export: %w", err)
	}
	return &copilot.TelemetryConfig{FilePath: file.Name(), ExporterType: "file", SourceName: "uam", CaptureContent: copilot.Bool(false)}, nil
}

// exportPruneAge is how old an empty usage export must be before a start
// removes it: one a uam that did not stop its CLI left behind. A CLI that
// writes nothing for a month has nothing to lose.
const exportPruneAge = 30 * 24 * time.Hour

// pruneEmptyExports removes uam's empty usage exports in dir last changed
// before cutoff. Exports with content stay: they are usage history.
func pruneEmptyExports(dir string, cutoff time.Time) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if ok, _ := filepath.Match("uam-*.jsonl", e.Name()); !ok || !e.Type().IsRegular() {
			continue
		}
		if info, err := e.Info(); err == nil && info.Size() == 0 && info.ModTime().Before(cutoff) {
			_ = os.Remove(filepath.Join(dir, e.Name()))
		}
	}
}

// removeEmptyExport removes the usage export at path if nothing was written
// to it. Called only once its CLI has stopped.
func removeEmptyExport(path string) {
	if path == "" {
		return
	}
	if info, err := os.Lstat(path); err == nil && info.Mode().IsRegular() && info.Size() == 0 {
		_ = os.Remove(path)
	}
}
