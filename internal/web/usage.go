package web

import (
	"cmp"
	"context"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

const (
	// quotaMaxAge is how often, at most, a connected browser makes the
	// service read account quotas again.
	quotaMaxAge = time.Minute
	// quotaCheck is how often the usage loop checks whether a read is due.
	quotaCheck = 5 * time.Second
)

// threadUsage is what a Thread's conversation used, as the provider reports it.
type threadUsage struct {
	context *agentapi.Context // how full the context window is
	total   *agentapi.Usage
	// models is the use by brand (summaryModels); it is replaced, never
	// changed in place.
	models *[]agentapi.ModelUsage
}

// units are the AI units used, 0 while they are not known.
func (usage *threadUsage) units() float64 {
	if usage.total == nil {
		return 0
	}
	return usage.total.AIUnits
}

// quotaCache is one usage provider's last good quotas and when they were
// read; stale is set while its latest read failed.
type quotaCache struct {
	quotas []Quota
	at     time.Time
	// from is when the read that last answered began: a read that began
	// earlier and ends later does not replace it.
	from  time.Time
	stale bool
}

// The account states an agent is told about, and the share of a quota used
// from which it counts as low.
const (
	accountLow        = "low"
	accountAhead      = "ahead"
	accountLowPercent = 90
)

// workingDays counts Monday to Friday from from to to in loc: each weekday
// by the share of it inside the span, a Saturday or Sunday adds nothing.
func workingDays(from, to time.Time, loc *time.Location) float64 {
	y, mo, d := from.In(loc).Date()
	total := 0.0
	for begin := time.Date(y, mo, d, 0, 0, 0, 0, loc); begin.Before(to); {
		d++
		end := time.Date(y, mo, d, 0, 0, 0, 0, loc)
		if wd := begin.Weekday(); wd != time.Saturday && wd != time.Sunday {
			lo, hi := begin, end
			if from.After(lo) {
				lo = from
			}
			if to.Before(hi) {
				hi = to
			}
			total += float64(hi.Sub(lo)) / float64(end.Sub(begin))
		}
		begin = end
	}
	return total
}

// accountFact says what an agent should know about quota q, read at read:
// that it is nearly used up (accountLow), or used faster than the month's
// working days pass (accountAhead, by the pace rule of the Usage panel,
// quotaPace in web/packages/ui/src/lib/cost.ts: Copilot's calendar month,
// 5% allowed). It is "" while there is nothing to act on, and for a reading
// from before the month began.
func accountFact(q Quota, read, now time.Time, loc *time.Location) (state, note string) {
	y, mo, _ := now.UTC().Date()
	start := time.Date(y, mo, 1, 0, 0, 0, 0, time.UTC)
	next := start.AddDate(0, 1, 0)
	if q.Unlimited || read.Before(start) {
		return "", ""
	}
	used := 100 - min(100, max(0, q.RemainingPercent))
	reset := q.ResetAt
	if reset.IsZero() && q.Provider == "copilot" {
		reset = next
	}
	resets := ""
	if days := math.Ceil(reset.Sub(now).Hours() / 24); days > 1 {
		resets = fmt.Sprintf(", resets in %.0f days", days)
	} else if reset.After(now) {
		resets = ", resets within a day"
	}
	if used >= accountLowPercent {
		return accountLow, fmt.Sprintf("uam account: %.0f%% of the account quota used%s.", used, resets)
	}
	if q.Provider != "copilot" || !reset.Equal(next) {
		return "", ""
	}
	gone := workingDays(start, now, loc) / workingDays(start, next, loc)
	if gone <= 0 || used/100/gone <= 1.05 {
		return "", ""
	}
	return accountAhead, fmt.Sprintf("uam account: ahead of pace, %.0f%% of the account quota used with %.0f%% of the month's working days gone%s.", used, gone*100, resets)
}

// usageProviderLocked reports whether an available provider has the usage
// capability and reports quotas.
func (m *Manager) usageProviderLocked() bool {
	return slices.ContainsFunc(m.order, func(name string) bool { return m.quotaReporterLocked(name) != nil })
}

func (m *Manager) quotaReporterLocked(name string) agentapi.QuotaReporter {
	if info := m.infos[name]; !info.Available || !info.Capabilities.Usage {
		return nil
	}
	qr, _ := m.providers[name].(agentapi.QuotaReporter)
	return qr
}

// usageLoop reads account quotas at start, after each turn of a usage
// provider ends, and every quotaMaxAge at most while a browser is connected.
func (m *Manager) usageLoop() {
	m.refreshQuota()
	t := time.NewTicker(m.quotaTick)
	defer t.Stop()
	for {
		select {
		case <-m.ctx.Done():
			return
		case <-m.quotaKick:
			m.refreshQuota()
		case <-t.C:
			m.pollQuota()
		}
	}
}

// pollQuota reads the quotas when a browser is connected and the last read
// began quotaMaxAge ago or more.
func (m *Manager) pollQuota() {
	m.mu.Lock()
	due := len(m.subs) > 0 && m.now().Sub(m.quotaPolled) >= quotaMaxAge
	m.mu.Unlock()
	if due {
		m.refreshQuota()
	}
}

// kickQuotaLocked asks the usage loop for a read after a turn of provider
// ended. Kicks during a read coalesce into one more read.
func (m *Manager) kickQuotaLocked(provider string) {
	if m.quotaReporterLocked(provider) == nil {
		return
	}
	select {
	case m.quotaKick <- struct{}{}:
	default:
	}
}

// refreshQuota reads the quotas of every usage provider at once and sends a
// usage frame when what browsers see changed. A failed read keeps that
// provider's last quotas and marks them stale. The usage loop calls it, so
// its reads never overlap.
func (m *Manager) refreshQuota() {
	m.readQuotas("")
}

// currentQuota reports whether provider's cached quotas are a usable
// reading at most quotaMaxAge old, reading them now when they are older,
// stale, missing or give no share used: a run nobody watches is not admitted
// on an old or empty reading. The read is the provider's, outside mu.
func (m *Manager) currentQuota(provider string) bool {
	m.mu.Lock()
	current := m.quotaCurrentLocked(provider)
	m.mu.Unlock()
	if current {
		return true
	}
	m.readQuotas(provider)
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.quotaCurrentLocked(provider)
}

func (m *Manager) quotaCurrentLocked(provider string) bool {
	c := m.quota[provider]
	_, usable := m.quotaUsedLocked(provider)
	return usable && c != nil && !c.stale && !c.at.IsZero() && m.now().Sub(c.at) < quotaMaxAge
}

// readQuotas is refreshQuota for the provider only, or for every usage
// provider when only is empty.
func (m *Manager) readQuotas(only string) {
	m.mu.Lock()
	started := m.now()
	if only == "" {
		m.quotaPolled = started
	}
	reporters := map[string]agentapi.QuotaReporter{}
	for _, name := range m.order {
		if qr := m.quotaReporterLocked(name); qr != nil && (only == "" || name == only) {
			reporters[name] = qr
		}
	}
	m.mu.Unlock()
	type result struct {
		quotas []Quota
		err    error
	}
	results := make(map[string]result, len(reporters))
	var (
		wg sync.WaitGroup
		mu sync.Mutex
	)
	for name, qr := range reporters {
		wg.Go(func() {
			ctx, cancel := context.WithTimeout(m.ctx, checkTimeout)
			defer cancel()
			got, err := qr.Quota(ctx)
			var quotas []Quota
			for _, q := range got {
				if clean, ok := cleanQuota(name, q); ok {
					quotas = append(quotas, clean)
				}
			}
			slices.SortFunc(quotas, func(a, b Quota) int { return strings.Compare(a.Type, b.Type) })
			mu.Lock()
			results[name] = result{quotas: quotas, err: err}
			mu.Unlock()
		})
	}
	wg.Wait()
	if m.ctx.Err() != nil {
		return // shutting down; the failure says nothing about the account
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	before := m.accountUsageLocked()
	for name, r := range results {
		c := m.quota[name]
		if c == nil {
			c = &quotaCache{}
			m.quota[name] = c
		}
		if c.from.After(started) {
			continue // a read that began later already answered
		}
		if r.err != nil {
			if m.causes.changed("quota of "+name, r.err.Error()) {
				log.Warn("read web provider quota failed", "provider", name, "error", r.err)
			}
			c.stale = true
			continue
		}
		if m.causes.changed("quota of "+name, "") {
			log.Info("web provider quota is read again", "provider", name)
		}
		*c = quotaCache{quotas: r.quotas, at: m.now(), from: started}
	}
	after := m.accountUsageLocked()
	if after.Stale != before.Stale || !slices.EqualFunc(after.Quotas, before.Quotas, sameQuota) {
		m.broadcastLocked("usage", "", func(seq uint64) any { return usageEvent{Seq: seq, Usage: after} })
	}
	m.checkQuotaBudgetsLocked()
}

// AccountUsage returns the cached account quotas.
func (m *Manager) AccountUsage() AccountUsage {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.accountUsageLocked()
}

func (m *Manager) accountUsageLocked() AccountUsage {
	u := AccountUsage{Quotas: []Quota{}}
	now := m.now()
	for _, name := range m.order {
		c := m.quota[name]
		if c == nil {
			continue
		}
		for _, q := range c.quotas {
			if !q.ResetAt.After(now) {
				q.ResetAt = time.Time{}
			}
			u.Quotas = append(u.Quotas, q)
		}
		u.Stale = u.Stale || c.stale
		if !c.at.IsZero() && (u.UpdatedAt.IsZero() || c.at.Before(u.UpdatedAt)) {
			u.UpdatedAt = c.at
		}
	}
	return u
}

func sameQuota(a, b Quota) bool {
	resetA, resetB := a.ResetAt, b.ResetAt
	a.ResetAt, b.ResetAt = time.Time{}, time.Time{}
	return a == b && resetA.Equal(resetB)
}

// cleanQuota makes a provider's quota safe to show and to encode: a
// sanitized type, no negative counts, and finite percentages within 0-100.
func cleanQuota(provider string, q agentapi.Quota) (Quota, bool) {
	kind := clipRunes(strings.TrimSpace(displaytext.Sanitize(q.Type)), maxNameRunes)
	if kind == "" {
		return Quota{}, false
	}
	out := Quota{
		Provider: provider, Type: kind, Used: max(q.Used, 0), Entitlement: max(q.Entitlement, 0), Unlimited: q.Unlimited,
		RemainingPercent: min(max(finite(q.RemainingPercent), 0), 100), Overage: max(finite(q.Overage), 0), ResetAt: q.ResetAt,
	}
	if out.Unlimited {
		out.Entitlement = 0
	}
	if q.Unit == agentapi.QuotaUnitCredits || q.Unit == agentapi.QuotaUnitRequests {
		out.Unit = q.Unit
	}
	out.Plan = clipRunes(strings.TrimSpace(displaytext.Sanitize(q.Plan)), maxNameRunes)
	return out, true
}

// finite returns v, or 0 when it is NaN or infinite, which JSON cannot carry.
func finite(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return v
}

// validUsage reports whether a provider's per-conversation usage can be
// shown.
func validUsage(u *agentapi.Usage) bool {
	return u != nil && u.AIUnits >= 0 && !math.IsInf(u.AIUnits, 0)
}

// applyUsageLocked records the conversation total u for s when its provider
// has the usage capability.
func (m *Manager) applyUsageLocked(s *webSession, u *agentapi.Usage) {
	if m.infos[s.provider].Capabilities.Usage && validUsage(u) && (s.usage.total == nil || *s.usage.total != *u) {
		usage := *u
		s.usage.total = &usage
		m.checkBudgetLocked(s)
	}
}

// applyModelsLocked records the conversation's use by model for s when its
// provider has the usage capability. It never touches s.usage.total: a Thread on
// models that report no AI units keeps its usage not reported. A report
// with no usable model keeps the last one.
func (m *Manager) applyModelsLocked(s *webSession, models []agentapi.ModelUsage) {
	if !m.infos[s.provider].Capabilities.Usage {
		return
	}
	if used := summaryModels(models); used != nil && (s.usage.models == nil || !sameModels(*s.usage.models, used)) {
		s.usage.models = &used
	}
}

// maxSummaryModels bounds the rows a summary's models_used carries; a
// Thread's row shows a few of them.
const maxSummaryModels = 8

// summaryModels is the named models of a report with valid counts that used
// anything, one row per brand (modelBrand), named by the brand's model with
// the most use and summed: most AI units first, then most calls, then by
// name, at most maxSummaryModels. Grouping comes before the bound, so many
// models of one brand never push another brand out. Model IDs are
// sanitized and clipped. nil when none is left; models is not changed.
func summaryModels(models []agentapi.ModelUsage) []agentapi.ModelUsage {
	byUse := func(a, b agentapi.ModelUsage) int {
		return cmp.Or(cmp.Compare(b.AIUnits, a.AIUnits), cmp.Compare(b.Requests, a.Requests), strings.Compare(a.Model, b.Model))
	}
	var valid []agentapi.ModelUsage
	for _, mu := range models {
		mu.Model = clipRunes(strings.TrimSpace(displaytext.Sanitize(mu.Model)), maxNameRunes)
		if mu.Model != "" && mu.AIUnits >= 0 && !math.IsInf(mu.AIUnits, 0) && mu.Requests >= 0 && (mu.AIUnits > 0 || mu.Requests > 0) {
			valid = append(valid, mu)
		}
	}
	slices.SortFunc(valid, byUse)
	var out []agentapi.ModelUsage
	at := map[string]int{}
	for _, mu := range valid {
		key := modelBrand(mu.Model)
		if key == "" {
			key = "model:" + mu.Model
		}
		if i, ok := at[key]; ok {
			out[i].AIUnits += mu.AIUnits
			out[i].Requests += mu.Requests
			continue
		}
		at[key] = len(out)
		out = append(out, mu)
	}
	slices.SortStableFunc(out, byUse)
	return slices.Clip(out[:min(len(out), maxSummaryModels)])
}

// sameModels reports whether a and b encode alike.
func sameModels(a, b []agentapi.ModelUsage) bool {
	return sameSliceFunc(a, b, func(x, y agentapi.ModelUsage) bool {
		return x.Model == y.Model && sameFloat(x.AIUnits, y.AIUnits) && x.Requests == y.Requests
	})
}

// modelBrands match a model ID's last path segment, lower-cased, to the
// brand whose mark the UI draws, in order. They are modelBrand's BRANDS in
// web/packages/ui/src/lib/models.ts: keep the two alike.
var modelBrands = []struct {
	brand string
	re    *regexp.Regexp
}{
	{"openai", regexp.MustCompile(`^(gpt|o\d|codex|chatgpt)`)},
	{"claude", regexp.MustCompile(`^claude`)},
	{"gemini", regexp.MustCompile(`^(gemini|gemma)`)},
	{"qwen", regexp.MustCompile(`^(qwen|qwq)`)},
	{"deepseek", regexp.MustCompile(`^deepseek`)},
	{"kimi", regexp.MustCompile(`^(kimi|moonshot)`)},
	{"grok", regexp.MustCompile(`^grok`)},
	{"microsoft", regexp.MustCompile(`^(mai-|phi)`)},
	{"meta", regexp.MustCompile(`^(llama|meta-llama)`)},
	{"mistral", regexp.MustCompile(`^(mistral|codestral|devstral|magistral|ministral)`)},
}

// modelBrand is the brand of model ID id, "" when none matches.
func modelBrand(id string) string {
	name := strings.ToLower(id[strings.LastIndex(id, "/")+1:])
	if name == "auto" {
		return "copilot"
	}
	for _, b := range modelBrands {
		if b.re.MatchString(name) {
			return b.brand
		}
	}
	return ""
}

// cleanPrices copies a model's prices, dropping any that is negative or not
// finite, and returns nil when none is left.
func cleanPrices(p *agentapi.Prices) *agentapi.Prices {
	if p == nil {
		return nil
	}
	out := &agentapi.Prices{BatchSize: max(p.BatchSize, 0), TierPrices: cleanTier(p.TierPrices)}
	if p.LongContext != nil {
		if long := cleanTier(*p.LongContext); long != (agentapi.TierPrices{}) {
			out.LongContext = &long
		}
	}
	if out.TierPrices == (agentapi.TierPrices{}) && out.LongContext == nil {
		return nil
	}
	return out
}

func cleanTier(t agentapi.TierPrices) agentapi.TierPrices {
	price := func(v *float64) *float64 {
		if v == nil || *v < 0 || math.IsNaN(*v) || math.IsInf(*v, 0) {
			return nil
		}
		c := *v
		return &c
	}
	return agentapi.TierPrices{
		Input: price(t.Input), Output: price(t.Output), CacheRead: price(t.CacheRead), CacheWrite: price(t.CacheWrite),
		MaxPromptTokens: max(t.MaxPromptTokens, 0),
	}
}

// validCostTier reports whether tier is one of agentapi's cost tiers.
func validCostTier(tier string) bool {
	switch tier {
	case agentapi.CostLow, agentapi.CostMedium, agentapi.CostHigh, agentapi.CostVeryHigh:
		return true
	}
	return false
}

func (s *Server) handleUsage(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.m.AccountUsage())
}
