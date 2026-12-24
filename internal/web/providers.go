package web

import (
	"cmp"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/displaytext"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// slowCheckTimeout is the time a provider gets that did not answer its first
// check; slowCheckWaits are the waits before it is asked again, the last one
// for every later time. Tests shorten the waits.
const slowCheckTimeout = time.Minute

var slowCheckWaits = []time.Duration{5 * time.Second, 15 * time.Second, 30 * time.Second, time.Minute}

// answer brings info in line with err, what p's check answered. No answer in
// time does not make p unavailable: what its runtime said before stays. A
// refusal from before it ran, such as a CLI that was not installed, is what
// the owner may have just put right, so it gives way to Starting.
func (info *ProviderInfo) answer(p agentapi.Provider, err error) {
	if errors.Is(err, agentapi.ErrNoAnswer) {
		if !info.Available && !info.SignedOut && !info.AccountMismatch {
			info.Starting, info.CLITooOld, info.Reason = true, false, shortError(err)
		}
		return
	}
	info.Available, info.Starting = err == nil, false
	info.Reason, info.SignedOut = "", false
	info.CLITooOld = errors.Is(err, agentapi.ErrCLITooOld)
	info.SignInRejected = errors.Is(err, agentapi.ErrSignInRevoked)
	if err != nil {
		info.Reason, info.SignedOut = unavailableReason(p, err)
	}
}

// askAgainLocked checks a provider that is Starting again and again until it
// answers, one goroutine for each. The caller holds mu.
func (m *Manager) askAgainLocked(name string) {
	if m.closed || m.asking[name] || !m.infos[name].Starting {
		return
	}
	p := m.providers[name]
	m.asking[name] = true
	m.wg.Add(1)
	go func() {
		defer log.Recover("provider check", &m.mu)
		defer m.wg.Done()
		for i := 0; ; i++ {
			select {
			case <-m.ctx.Done():
				return
			case <-time.After(slowCheckWaits[min(i, len(slowCheckWaits)-1)]):
			}
			m.mu.Lock()
			starting := m.infos[name].Starting
			m.mu.Unlock()
			if starting {
				_ = m.checkAvailability(m.ctx, p, slowCheckTimeout)
			}
			m.mu.Lock()
			if starting = m.infos[name].Starting; !starting {
				delete(m.asking, name)
			}
			m.mu.Unlock()
			if !starting {
				return
			}
		}
	}()
}

func (m *Manager) checkProviders(ctx context.Context) map[string]ProviderInfo {
	infos := make(map[string]ProviderInfo, len(m.order))
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, name := range m.order {
		p := m.providers[name]
		wg.Add(1)
		go func() {
			defer log.Recover("provider check", &m.mu)
			defer wg.Done()
			info := ProviderInfo{Name: p.Name(), DisplayName: p.DisplayName(), Models: []agentapi.Model{}}
			checkCtx, cancel := context.WithTimeout(ctx, checkTimeout)
			err := p.Check(checkCtx)
			cancel()
			info.answer(p, err)
			if err != nil {
				log.Warn("web provider unavailable", "provider", name, "error", err)
			}
			// A signed-out provider still offers its custom models.
			if err == nil || info.SignedOut {
				if models, err := loadModels(ctx, p); err != nil {
					log.Warn("load web provider models failed", "provider", name, "error", err)
				} else {
					info.Models = models
				}
			}
			info.Capabilities = p.Capabilities()
			mu.Lock()
			infos[name] = info
			mu.Unlock()
		}()
	}
	wg.Wait()
	return infos
}

// loadModels reads p's selectable models. ErrUnsupported means only the
// provider default is offered.
func loadModels(ctx context.Context, p agentapi.Provider) ([]agentapi.Model, error) {
	ctx, cancel := context.WithTimeout(ctx, checkTimeout)
	defer cancel()
	models, err := p.Models(ctx)
	if errors.Is(err, agentapi.ErrUnsupported) {
		return []agentapi.Model{}, nil
	}
	if err != nil {
		return nil, err
	}
	out := make([]agentapi.Model, 0, len(models))
	seen := map[string]bool{}
	for _, mo := range models {
		if mo.ID == "" || seen[mo.ID] {
			continue
		}
		seen[mo.ID] = true
		name := clipRunes(strings.TrimSpace(displaytext.Sanitize(mo.Name)), maxNameRunes)
		mo.Name = cmp.Or(name, mo.ID)
		mo.Efforts = append([]string{}, mo.Efforts...)
		mo.UnavailableEfforts = slices.Clone(mo.UnavailableEfforts)
		mo.FusionPromos = slices.Clone(mo.FusionPromos)
		mo.ContextSizes = append([]agentapi.ContextSize{}, mo.ContextSizes...)
		if !validCostTier(mo.CostTier) {
			mo.CostTier = ""
		}
		if mo.DiscountPercent < 0 || mo.DiscountPercent > 100 {
			mo.DiscountPercent = 0
		}
		mo.Prices = cleanPrices(mo.Prices)
		if mo.Media != nil {
			media := *mo.Media
			media.Types = slices.Clone(media.Types)
			mo.Media = &media
		}
		out = append(out, mo)
	}
	return out, nil
}

// RefreshModels reloads the catalog of every available provider whose copy
// is older than modelsMaxAge. It waits only for providers with no models
// yet: one that has some keeps serving them while it reloads. The returned
// channel is closed once every reload it started has finished. A failed load
// keeps the previous catalog and is retried after modelsMaxAge.
func (m *Manager) RefreshModels() <-chan struct{} {
	var all, empty sync.WaitGroup
	m.mu.Lock()
	for _, name := range m.order {
		info := m.infos[name]
		if m.closed || !info.Available && !info.SignedOut || m.fetching[name] || m.now().Sub(m.modelsAt[name]) < modelsMaxAge {
			continue
		}
		m.fetching[name] = true
		p, wait := m.providers[name], len(info.Models) == 0
		m.wg.Add(1)
		all.Add(1)
		if wait {
			empty.Add(1)
		}
		go func() {
			defer log.Recover("model load", &m.mu)
			defer m.wg.Done()
			defer all.Done()
			if wait {
				defer empty.Done()
			}
			models, err := loadModels(m.ctx, p)
			m.mu.Lock()
			defer m.mu.Unlock()
			delete(m.fetching, p.Name())
			m.modelsAt[p.Name()] = m.now()
			if err != nil {
				if m.causes.changed("models of "+p.Name(), err.Error()) {
					m.logLater(slog.LevelWarn, "refresh web provider models failed", "provider", p.Name(), "error", err)
				}
				return
			}
			if m.causes.changed("models of "+p.Name(), "") {
				m.logLater(slog.LevelInfo, "web provider models are read again", "provider", p.Name())
			}
			info := m.infos[p.Name()]
			info.Models = models
			m.infos[p.Name()] = info
		}()
	}
	m.mu.Unlock()
	empty.Wait()
	done := make(chan struct{})
	go func() {
		all.Wait()
		close(done)
	}()
	return done
}

// Providers lists every provider with its availability.
func (m *Manager) Providers() []ProviderInfo {
	updates := m.cliUpdatesAvailable()
	for _, name := range m.order {
		m.syncAssisted(name)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]ProviderInfo, 0, len(m.order))
	for _, name := range m.order {
		info := m.infos[name]
		// Assisted is offered only with its reviewer: say so before a Task asks.
		// Signed out, the catalog holds only custom models, so a sign-in is
		// what is missing.
		if c := &info.Capabilities; c.AssistedPermissions && c.AssistedUnavailable == "" && len(info.Models) > 0 && m.modelLocked(name, assistedApprovalModel).ID == "" {
			c.AssistedUnavailable = "this account does not offer the " + assistedApprovalModel + " reviewer model"
			if info.SignedOut {
				c.AssistedUnavailable = signedOutAssisted(info.DisplayName)
			}
		}
		info.CheapestModel = m.cheapestModelLocked(name, false)
		_, info.UtilityNote = m.utilityChoiceLocked(name)
		info.CLIUpdate = updates[name]
		out = append(out, info)
	}
	return out
}

// availableProvider returns the provider name when it is available, or
// signed out and model is a custom model; else why it cannot run model.
func (m *Manager) availableProvider(name, model string) (agentapi.Provider, error) {
	m.mu.Lock()
	prov := m.providers[name]
	info := m.infos[name]
	m.mu.Unlock()
	if prov == nil {
		return nil, newError(http.StatusBadRequest, msgUnknownProvider, name)
	}
	if info.Available || info.AccountMismatch {
		// The runtime may have been signed in to another account since.
		if err := m.verifyAccount(name, info.AccountMismatch); !m.signedOutOK(err, model) {
			return nil, err
		}
		return prov, nil
	}
	// Re-check so installing or signing in to a provider does not need a
	// service restart. One still starting gets the time to answer.
	limit := checkTimeout
	if info.Starting {
		limit = slowCheckTimeout
	}
	err := m.checkAvailability(m.ctx, prov, limit)
	m.mu.Lock()
	info = m.infos[name]
	m.mu.Unlock()
	if info.SignedOut && m.customModel(model) {
		return prov, nil
	}
	if info.SignedOut {
		return nil, &Error{Status: http.StatusConflict, Code: codeSignedOut, Message: info.Reason}
	}
	if info.Starting {
		return nil, newError(http.StatusConflict, "%s Send this again when it is ready.", info.Reason)
	}
	if err != nil {
		return nil, newError(http.StatusConflict, "%s is unavailable: %s", prov.DisplayName(), info.Reason)
	}
	if err := m.verifyAccount(name, true); !m.signedOutOK(err, model) {
		return nil, err
	}
	return prov, nil
}
