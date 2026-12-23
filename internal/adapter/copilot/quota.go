package copilot

import (
	"context"
	"fmt"
	"maps"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/microsoft/copilot-sdk/go/v2/rpc"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// Quota reads the account's quotas through an open conversation, else through
// account.getQuota. The CLI answers both from its latest readings, those of
// the model calls' responses included, and fetches the ones that are old.
func (p *webProvider) Quota(ctx context.Context) ([]agentapi.Quota, error) {
	client, err := p.ensureStarted(ctx)
	if err != nil {
		return nil, err
	}
	res := p.sessionQuota(ctx, client)
	if res == nil {
		if res, err = client.Quota(ctx); err != nil {
			p.poke()
			return nil, fmt.Errorf("read copilot quota: %s", errText(err))
		}
	}
	p.quotaMu.Lock()
	defer p.quotaMu.Unlock()
	return monthlyQuotas(res, p.plan), nil
}

// monthlyQuotas are the monthly allowances of res that Copilot gives counts
// for: the web UI sets each against the calendar month. An allowance whose
// rest is not known is left out, for it is not used up.
func monthlyQuotas(res *rpc.Quota, plan string) []agentapi.Quota {
	details, ok := res.Details.(*rpc.QuotaDetailsCopilot)
	if !ok {
		return nil
	}
	out := make([]agentapi.Quota, 0, len(res.Meters))
	for _, m := range res.Meters {
		q, ok := details.Snapshots[m.ID]
		if !ok || m.WindowDuration != nil && *m.WindowDuration != "P1M" || m.PercentRemaining == nil && !m.Unlimited {
			continue
		}
		quota := agentapi.Quota{
			Type: m.ID, Used: int64(math.Round(q.UsedRequests)), Unlimited: m.Unlimited,
			RemainingPercent: 100, Overage: q.Overage, Plan: plan,
		}
		if !m.Unlimited {
			quota.Entitlement, quota.RemainingPercent = int64(math.Round(q.EntitlementRequests)), *m.PercentRemaining
		}
		if m.ResetsAt != nil {
			quota.ResetAt, _ = time.Parse(time.RFC3339, *m.ResetsAt)
		}
		if q.TokenBasedBilling != nil {
			quota.Unit = agentapi.QuotaUnitRequests
			if *q.TokenBasedBilling {
				quota.Unit = agentapi.QuotaUnitCredits
			}
		}
		out = append(out, quota)
	}
	slices.SortFunc(out, func(a, b agentapi.Quota) int { return strings.Compare(a.Type, b.Type) })
	return out
}

// quotaSession is a session that reads its account; only the SDK adapter has
// it.
type quotaSession interface {
	Quota(ctx context.Context) (*rpc.Quota, error)
	// Plan is GitHub's name of the account's Copilot plan, "" when the CLI
	// does not know it.
	Plan(ctx context.Context) (string, error)
}

var _ quotaSession = sdkSessionAdapter{}

// sessionQuota reads the quota through an open conversation of client; nil
// when there is none or it has no readings. It also keeps the account's plan,
// which only a session reports; a failed read keeps what was known.
func (p *webProvider) sessionQuota(ctx context.Context, client sdkClient) *rpc.Quota {
	p.mu.Lock()
	convs := slices.Collect(maps.Keys(p.convs))
	p.mu.Unlock()
	for _, c := range convs {
		c.mu.Lock()
		qs, ok := c.sess.(quotaSession)
		c.mu.Unlock()
		if !ok || c.client != client {
			continue
		}
		if plan, err := qs.Plan(ctx); err != nil {
			log.Debug("read copilot plan failed", "error", err)
		} else if plan != "" {
			p.quotaMu.Lock()
			p.plan = planTier(plan)
			p.quotaMu.Unlock()
		}
		res, err := qs.Quota(ctx)
		if err != nil {
			log.Debug("read copilot session quota failed", "error", err)
			return nil
		}
		if len(res.Meters) == 0 {
			return nil
		}
		return res
	}
	return nil
}

// planTier is the plan tier of GitHub's plan name, which calls the paid
// plans of one person individual ones. Any other name is its tier's.
func planTier(plan string) string {
	switch plan {
	case "individual":
		return string(rpc.SessionQuotaPlanTierPro)
	case "individual_pro":
		return string(rpc.SessionQuotaPlanTierProPlus)
	case "individual_max":
		return string(rpc.SessionQuotaPlanTierMax)
	}
	return plan
}
