// Context usage, credits and cost (issues #186, #188): the numbers behind the composer's
// context ring, account quota and cost estimate. Pure, so the unit tests run in node.

import type { ContextUsage, CostTier, Model, Prices, Quota, TierPrices } from '../api';

export type Tone = 'muted' | 'accent' | 'attention' | 'danger';

/** Share of the context window used, 0…1: 0 before any report, and never above 1 when the provider reports usage past the limit. */
export function ringFraction(context: Pick<ContextUsage, 'used' | 'limit'> | undefined): number {
  if (!context || !(context.limit > 0) || !(context.used > 0)) return 0;
  return Math.min(1, context.used / context.limit);
}

/** The ring's colour: `accent`, `attention` from 80% and `danger` from 95% (#186). */
export function ringTone(fraction: number): Tone {
  if (fraction >= 0.95) return 'danger';
  if (fraction >= 0.8) return 'attention';
  return 'accent';
}

/**
 * Working days (Monday to Friday, in the browser's time zone) from `from` to `to`, both ms: each
 * local weekday counts by the share of it inside the span, so a 23- or 25-hour day is still one
 * day; a Saturday or Sunday adds nothing. Steps by local calendar day, never by 24 hours.
 */
function workingDays(from: number, to: number): number {
  const at = new Date(from);
  let total = 0;
  for (let d = at.getDate(), begin = new Date(at.getFullYear(), at.getMonth(), d).getTime(); begin < to;) {
    const end = new Date(at.getFullYear(), at.getMonth(), ++d).getTime();
    const weekday = new Date(begin).getDay();
    if (weekday !== 0 && weekday !== 6) total += (Math.min(to, end) - Math.max(from, begin)) / (end - begin);
    begin = end;
  }
  return total;
}

/** The instant `days` working days after `from` (as `workingDays` counts them): within the weekday they run out on. */
function afterWorkingDays(from: number, days: number): number {
  const at = new Date(from);
  let rest = days;
  for (let d = at.getDate(), begin = new Date(at.getFullYear(), at.getMonth(), d).getTime(); ;) {
    const end = new Date(at.getFullYear(), at.getMonth(), ++d).getTime();
    const weekday = new Date(begin).getDay();
    if (weekday !== 0 && weekday !== 6) {
      const start = Math.max(from, begin);
      const left = (end - start) / (end - begin);
      if (rest <= left) return start + rest * (end - begin);
      rest -= left;
    }
    begin = end;
  }
}

/** Account pace uses Copilot's calendar-month allowance, not the task's token totals.
 * https://docs.github.com/en/copilot/concepts/billing-and-usage/individuals/billing
 * Time counts working days only (`workingDays`); before the period's first working day there is no pace.
 * Unknown reset periods and stale reports must not imply a healthy pace.
 */
export function quotaPace(
  quota: Quota | null,
  now: number,
  stale = false,
): {
  remaining: number | null;
  tone: 'healthy' | 'attention' | 'danger' | 'muted';
  daysUntilReset: number | null;
  daysAtPace: number | null;
  label: string;
} {
  const unknown = {
    remaining: null,
    tone: 'muted' as const,
    daysUntilReset: null,
    daysAtPace: null,
    label: 'Account usage unavailable',
  };
  if (!quota) return unknown;
  if (quota.unlimited)
    return {
      ...unknown,
      remaining: 100,
      tone: stale ? 'muted' : 'healthy',
      label: stale ? 'Previous unlimited allowance; refresh failed' : 'Unlimited allowance',
    };
  if (!Number.isFinite(quota.remaining_percent)) return unknown;
  const remaining = Math.max(0, Math.min(100, quota.remaining_percent));
  const date = new Date(now);
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const next = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  // Copilot sometimes omits reset_at; its allowance still resets on the first UTC day.
  const reset = quota.reset_at ? Date.parse(quota.reset_at) : quota.provider === 'copilot' ? next : NaN;
  const daysUntilReset = reset > now ? (reset - now) / 86400000 : null;
  const result = { ...unknown, remaining, daysUntilReset, label: 'Usage pace unavailable' };
  if (stale) return { ...result, label: 'Previous quota; refresh failed' };
  if (quota.reset_at && !(reset > now)) return { ...result, label: 'Waiting for the refreshed allowance' };
  if (remaining === 0) return { ...result, tone: 'danger', daysAtPace: 0, label: 'Allowance exhausted' };
  // No other provider's billing cycle is inferred from its reset date.
  if (quota.provider !== 'copilot' || reset !== next || now <= start) return result;
  const elapsed = workingDays(start, now);
  if (!(elapsed > 0)) return result;
  const used = 100 - remaining;
  // Spending slower than the budget leaves allowance at the reset: a good state, not a warning.
  if (used === 0) return { ...result, tone: 'healthy', label: 'Under pace' };
  const daysAtPace = (remaining * elapsed) / used;
  // Compare average consumption with the allowance budget per working day; allow 5% either way.
  const relativePace = used / 100 / (elapsed / workingDays(start, next));
  if (relativePace < 0.95) return { ...result, daysAtPace, tone: 'healthy', label: 'Under pace' };
  if (relativePace > 1.05) return { ...result, daysAtPace, tone: 'danger', label: 'Ahead of pace' };
  return { ...result, daysAtPace, tone: 'healthy', label: 'On pace' };
}

/**
 * Copilot's calendar-month allowance as the Usage chart draws it, in shares of the allowance (0…1):
 * how far through the month's working days it is (`elapsed`), how much is used, and, at the average
 * pace so far, how much will be by the reset (`projected`, may pass 1) and when it runs out first
 * (`runsOut`, ms, on a working day). Null where the month is not known: other providers, a reset off
 * the month's first day, the unlimited and the unreported; and before its first working day.
 */
export function quotaBurn(
  quota: Quota | null,
  now: number,
): { start: number; reset: number; elapsed: number; used: number; projected: number; runsOut: number | null } | null {
  if (!quota || quota.unlimited || quota.provider !== 'copilot' || !Number.isFinite(quota.remaining_percent))
    return null;
  const date = new Date(now);
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const next = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  if ((quota.reset_at ? Date.parse(quota.reset_at) : next) !== next || now <= start) return null;
  const worked = workingDays(start, now);
  if (!(worked > 0)) return null;
  const elapsed = worked / workingDays(start, next);
  const used = (100 - Math.max(0, Math.min(100, quota.remaining_percent))) / 100;
  const projected = used / elapsed;
  return {
    start,
    reset: next,
    elapsed,
    used,
    projected,
    runsOut: projected > 1 ? afterWorkingDays(start, worked / used) : null,
  };
}

/** First limited account allowance, otherwise the first reported allowance. */
export function accountQuota(quotas: readonly Quota[] | undefined): Quota | null {
  return quotas?.find((q) => !q.unlimited) ?? quotas?.[0] ?? null;
}

/** Counts from here up read compact (12.3K); below it in full (9,999). */
export const COMPACT_FROM = 10_000;
const fullFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const compactFormat = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

/** The one format for tokens, credits and counts: 9,999, then 10K, 12.3K, 1.2M. `Num` adds the exact value as its title. */
export function formatCount(n: number): string {
  return Math.abs(n) >= COMPACT_FROM ? compactFormat.format(n) : fullFormat.format(n);
}

/** The exact value a compact count stands for: 12,345. */
export const fullNumber = (n: number) => fullFormat.format(n);

/** "+12 −3", "+12", "−3": a change's line counts, in the one format; a side with nothing is left out, unless both are. */
export const lineCountsText = (additions: number, deletions: number) =>
  [
    additions || !deletions ? `+${formatCount(additions)}` : '',
    deletions || !additions ? `−${formatCount(deletions)}` : '',
  ]
    .filter(Boolean)
    .join(' ');

/** "31K of 200K tokens · 15%": the ring's value, as its popover, tooltip and accessible name carry it. */
export function contextText(context: Pick<ContextUsage, 'used' | 'limit'>): string {
  const pct = context.limit > 0 ? Math.round((context.used / context.limit) * 100) : 0;
  return `${formatCount(context.used)} of ${formatCount(context.limit)} tokens · ${pct}%`;
}

const BATCH = 1_000_000;

/** The tier whose prices apply: long context when it is selected, or when the context exceeds the default prompt budget, where the model has one. */
export function priceTier(prices: Prices, tokens: number, contextSize: string): TierPrices {
  const long = prices.long_context;
  if (!long) return prices;
  if (contextSize === 'long_context') return long;
  return prices.max_prompt_tokens && tokens > prices.max_prompt_tokens ? long : prices;
}

/**
 * Estimated AI Credits to send the Task's current context to `model` once more: the cached
 * share at `cache_read` (at `input` when the tier has no cache price), the rest at `input`.
 * Output is excluded. Null when the model has no input price or nothing has been reported.
 */
export function estimateTurnCost(
  model: Pick<Model, 'prices'> | undefined,
  context: ContextUsage | undefined,
  contextSize = 'default',
): number | null {
  const prices = model?.prices;
  if (!prices || !context || !(context.used > 0)) return null;
  const tier = priceTier(prices, context.used, contextSize);
  const input = tier.input;
  if (input === undefined) return null;
  const cacheRead = tier.cache_read ?? input;
  const cached = Math.max(0, Math.min(context.cached ?? 0, context.used));
  return ((context.used - cached) * input + cached * cacheRead) / (prices.batch_size || BATCH);
}

/** AI Credits for reading: two decimals under 1, one under 10, whole numbers past that (compact from 10K, as `formatCount`), and "<0.01" for a trace. */
export function formatCredits(n: number): string {
  if (n === 0) return '0';
  if (n < 0.005) return '<0.01';
  if (n < 1) return n.toFixed(2);
  if (n < 10) return n.toFixed(1);
  return formatCount(Math.round(n));
}

export const COST_TIER_LABEL: Record<CostTier, string> = {
  low: 'Low cost',
  medium: 'Medium cost',
  high: 'High cost',
  very_high: 'Very high cost',
};

const promoDate = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

/** A Fusion promotion replaces the base rate only for its own level and time window. */
export function modelDiscount(model: Pick<Model, 'discount_percent' | 'fusion_promos'>, effort = '', now = Date.now()) {
  const promo = model.fusion_promos?.find((p) => (effort ? p.effort === effort : p.default));
  let percent = model.discount_percent ?? 0;
  let expiry = '';
  if (
    promo &&
    (!promo.starts_at || Date.parse(promo.starts_at) <= now) &&
    (!promo.ends_at || now < Date.parse(promo.ends_at))
  ) {
    percent = promo.discount_percent;
    if (promo.ends_at) {
      const end = Date.parse(promo.ends_at);
      // An exclusive midnight boundary includes the entire previous UTC day.
      expiry =
        end % 86_400_000 === 0 ? ` through ${promoDate.format(end - 1)}` : ` until ${new Date(end).toUTCString()}`;
    }
  }
  return { percent, label: percent ? `${percent}% off usage${expiry}` : '' };
}

/**
 * "Low cost · 0.25 in, 2 out credits per 1M tokens", "10% off usage", or "" when the model reports no cost. Prices are in AI Credits.
 * Without `unit` (a list that says MODEL_PRICE_UNIT once): "Low cost · 0.25 in / 2 out", naming only a batch other than 1M.
 */
export function modelCostLine(
  model: Pick<Model, 'cost_tier' | 'discount_percent' | 'fusion_promos' | 'prices'> & { id?: string },
  unit = true,
): string {
  const parts: string[] = [];
  if (model.cost_tier) parts.push(COST_TIER_LABEL[model.cost_tier]);
  if (model.id === 'auto' && !model.prices) parts.push('Varies by model');
  const discount = modelDiscount(model);
  if (discount.label) parts.push(discount.label);
  const p = model.prices;
  if (p && (p.input !== undefined || p.output !== undefined)) {
    const batch = p.batch_size || BATCH;
    const io = [p.input !== undefined ? `${p.input} in` : '', p.output !== undefined ? `${p.output} out` : '']
      .filter(Boolean)
      .join(unit ? ', ' : ' / ');
    if (unit) parts.push(`${io} credits per ${formatCount(batch)} tokens`);
    else parts.push(batch === BATCH ? io : `${io} per ${formatCount(batch)}`);
  }
  return parts.join(' · ');
}

/** The unit of `modelCostLine` without its own. */
export const MODEL_PRICE_UNIT = `credits per ${formatCount(BATCH)} tokens`;

/** "AI credits" when the provider bills the quota by tokens, "premium requests" for Copilot's premium_interactions; other types read as words. */
export function quotaLabel(quota: Pick<Quota, 'type' | 'unit'>): string {
  if (quota.unit === 'ai_credits') return 'AI credits';
  return quota.type === 'premium_interactions' ? 'premium requests' : quota.type.replaceAll('_', ' ');
}

const PLAN_NAMES: Record<string, string> = {
  free: 'Free',
  pro: 'Pro',
  pro_plus: 'Pro+',
  max: 'Max',
  business: 'Business',
  enterprise: 'Enterprise',
  edu: 'Education',
  access: 'Access',
};

/** "Pro+" for Copilot's pro_plus; an unknown tier reads as words, a missing one as "". */
export function planName(plan: string | undefined): string {
  if (!plan) return '';
  return PLAN_NAMES[plan] ?? plan.replaceAll('_', ' ');
}

/** The chip's face: "88% left", or "Unlimited". */
export function quotaFace(quota: Pick<Quota, 'unlimited' | 'remaining_percent'>): string {
  return quota.unlimited ? 'Unlimited' : `${Math.round(quota.remaining_percent)}% left`;
}
