package web

import (
	"context"
	"sync/atomic"
	"testing"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

type listUsageProvider struct {
	*agenttest.Provider
	calls atomic.Int32
}

func (p *listUsageProvider) ReadListUsage(string) (*agentapi.Usage, []agentapi.ModelUsage) {
	p.calls.Add(1)
	return &agentapi.Usage{AIUnits: 7}, []agentapi.ModelUsage{{Model: "gpt-5", Requests: 3, AIUnits: 7}}
}

func TestListUsageBackfillsOnlyActiveThreads(t *testing.T) {
	t.Parallel()
	m, prov, st := newTestManager(t)
	a, _ := createSession(t, m, prov)
	b, _ := createSession(t, m, prov)
	c, _ := createSession(t, m, prov)
	_, err := m.Settle(b.ID)
	noErr(t, err)
	_, err = m.Archive(c.ID)
	noErr(t, err)
	noErr(t, m.Shutdown(context.Background()))

	caps := allCaps
	caps.Usage = true
	p := &listUsageProvider{Provider: agenttest.NewProvider("fake", caps)}
	live := startManager(t, st, p)
	waitUntil(t, "active thread usage", func() bool { return mustSummary(t, live, a.ID).ModelsUsed != nil })
	row := mustSummary(t, live, a.ID)
	if row.Usage == nil || row.Usage.AIUnits != 7 || row.Open || !row.OwnerAt.Equal(a.OwnerAt) {
		t.Fatalf("usage=%+v, open=%v, ownerAt=%v (was %v)", row.Usage, row.Open, row.OwnerAt, a.OwnerAt)
	}
	for _, id := range []string{b.ID, c.ID} {
		if s := mustSummary(t, live, id); s.Usage != nil || s.ModelsUsed != nil {
			t.Fatal("inactive thread has cached counters")
		}
	}
	setSession(live, a.ID, func(s *webSession) {
		if s.usage.total != nil || s.usage.models != nil {
			t.Error("the cache populated live accounting")
		}
	})
	noErr(t, live.Shutdown(context.Background()))
	if got := p.calls.Load(); got != 1 || p.Last() != nil {
		t.Fatalf("read %d checkpoints or opened a session", got)
	}
	// A later start gets the same metadata before opening the Thread, even
	// if this provider cannot read legacy counters.
	again := startManager(t, st, agenttest.NewProvider("fake", caps))
	if row := mustSummary(t, again, a.ID); row.Usage == nil || row.Usage.AIUnits != 7 || row.ModelsUsed == nil {
		t.Fatal("backfill was not saved")
	}
}
