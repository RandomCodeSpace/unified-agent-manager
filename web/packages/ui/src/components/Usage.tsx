import { useApi } from '../ApiContext';
import { BrainCircuit, Check, Info, Laptop, TriangleAlert, X } from 'lucide-react';
import { useCallback, useContext, useEffect, useState } from 'react';
import {
  describeError,
  taskName,
  type ApiClient,
  type ModelCalls,
  type Quota,
  type TokenPeriodKey,
  type TokenPriceCatalog,
  type TokenUsageReport,
} from '../api';
import { cn } from '../lib/cn';
import { accountQuota, formatCount, planName, quotaBurn, quotaFace, quotaLabel, quotaPace } from '../lib/cost';
import { dateTime, Num, timeAgo, useApp, useUsage } from './common';
import { aggregateUsageModels, estimateCacheSaving, groupUsageModels } from '../lib/token-usage';
import { Count, costText, MODEL_COLORS, modelNames, ModelRows, TokenSplitValues } from './UsageModels';
import { Button, coarseHit, rowClass } from './ui/button';
import { PanelFoot, PanelHead, PanelSection } from './ui/panel';
import { HelpTip, Tip } from './ui/tooltip';
import { callsInFlight, ModelCallsContext, modelCallDetails } from './ModelPhase';
import { plural } from '../lib/plural';
import { TaskList } from './taskActions';
import { allowanceName, daysText, QUOTA_FILLS, QUOTA_TONES } from './UsageButton';

const PERIODS: { key: TokenPeriodKey; label: string }[] = [
  { key: 'today', label: 'Today' },
  { key: '7d', label: '7 days' },
  { key: '30d', label: '30 days' },
  { key: 'lifetime', label: 'Lifetime' },
];

const COLLECTION_STATUS = {
  starting: 'Reading local harness usage. Totals may be incomplete.',
  ready: '',
  partial: 'Some local harness usage is missing. Totals may be incomplete.',
  unavailable: 'Local harness usage is unavailable. Showing available usage.',
};

/** The last reads: the recorded usage and the price catalog. */
interface Reading {
  report: TokenUsageReport | null;
  error: string | null;
  prices: TokenPriceCatalog | null;
  priceError: boolean;
}
const UNREAD: Reading = { report: null, error: null, prices: null, priceError: false };

/** Reads the recorded usage and prices while the popover is open, every 15 seconds. */
function UsageReader({
  id,
  client,
  retry,
  onRead,
}: Readonly<{ id: string; client: ApiClient; retry: number; onRead: (id: string, patch: Partial<Reading>) => void }>) {
  useEffect(() => {
    let current = true;
    let usagePending = false;
    let pricesPending = false;
    const readUsage = async () => {
      if (usagePending) return;
      usagePending = true;
      try {
        const result = await client.tokenUsage();
        if (current) onRead(id, { report: result, error: null });
      } catch (e) {
        if (current) onRead(id, { error: describeError(e) });
      } finally {
        usagePending = false;
      }
    };
    const readPrices = async () => {
      if (pricesPending) return;
      pricesPending = true;
      try {
        const result = await client.tokenPrices();
        if (current) onRead(id, { prices: result, priceError: false });
      } catch {
        if (current) onRead(id, { prices: null, priceError: true });
      } finally {
        pricesPending = false;
      }
    };
    // A slow price request must not delay usage or its subsequent refreshes.
    const read = () => {
      void readUsage();
      void readPrices();
    };
    read();
    const timer = window.setInterval(read, 15000);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [id, client, retry, onRead]);
  return null;
}

export function UsageContent({
  onClose,
  onAddPrices,
  now,
}: Readonly<{ onClose: () => void; onAddPrices?: () => void; now: number }>) {
  const api = useApi();
  const usage = useUsage();
  const { meta } = useApp();
  const quotas = (usage?.quotas ?? []).filter(
    (q, _i, all) => !q.unlimited || !all.some((other) => other.provider === q.provider && !other.unlimited),
  );
  const [period, setPeriod] = useState<TokenPeriodKey>('today');
  const [readings, setReadings] = useState<Record<string, Reading>>({});
  const [retry, setRetry] = useState(0);
  const [all, setAll] = useState(false);
  const [colors, setColors] = useState<Map<string, string>>(() => new Map());
  const onRead = useCallback((id: string, patch: Partial<Reading>) => {
    setReadings((previous) => ({ ...previous, [id]: { ...(previous[id] ?? UNREAD), ...patch } }));
    const report = patch.report;
    if (report)
      setColors((previous) => {
        const next = new Map(previous);
        const models = groupUsageModels(report.periods.lifetime.models);
        for (const model of models)
          if (!next.has(model.model)) next.set(model.model, MODEL_COLORS[next.size % MODEL_COLORS.length]);
        return next;
      });
  }, []);
  const reading = readings[''] ?? UNREAD;
  const report = reading.report;
  const error = reading.error;
  const pricesLoading = reading.prices === null && !reading.priceError;
  const shown = report?.periods[period];
  const models = groupUsageModels(shown?.models ?? []);
  const combined = aggregateUsageModels(models, 'All models');
  const saved = estimateCacheSaving(shown?.models ?? [], reading.prices);
  const unpriced = models.filter((model) => model.cost_usd === null || model.cost_partial).length;
  const names = modelNames(meta);
  const account = accountQuota(quotas);
  const [scrolled, setScrolled] = useState(false);
  const calls = useContext(ModelCallsContext);
  return (
    <>
      <UsageReader id="" client={api} retry={retry} onRead={onRead} />
      <PanelHead scrolled={scrolled} className="px-4 pt-3 pb-2">
        <div className="flex items-center gap-1">
          <h2 className="text-display-sm text-ink">Usage</h2>
          {report && (
            <HelpTip label="Usage">
              <span className="block">
                Since {new Date(report.since).toLocaleDateString(undefined, { dateStyle: 'medium' })} · server time
              </span>
              {report.collection && (
                <>
                  <span className="block">External Copilot since {dateTime(report.collection.copilot_since)}</span>
                  {report.collection.status !== 'ready' && (
                    <span className="mt-2 block">{COLLECTION_STATUS[report.collection.status]}</span>
                  )}
                </>
              )}
            </HelpTip>
          )}
          <span className="flex-1" />
          {account && <span className="mr-1 text-title tabular-nums text-ink">{quotaFace(account)}</span>}
          <Button size="icon-sm" aria-label="Close usage" className="text-muted" onClick={onClose}>
            <X aria-hidden="true" />
          </Button>
        </div>
      </PanelHead>
      {/* One column: the allowance above the tokens. In All models only the model list scrolls; the whole body scrolls only when the screen is too short for the rest. The Tokens rows keep only the section's own gap, so Now, the allowance, the top five models and the row of the others fit an 800px-tall window and an 844px-tall phone. */}
      <div
        className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain px-4 pt-1 pb-4"
        onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 4)}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-4 max-sm:gap-3">
          {calls && <NowSection calls={calls} onClose={onClose} />}
          <div className="flex min-w-0 shrink-0 flex-col gap-6">
            {quotas.length === 0 && (
              <PanelSection label="Allowance">
                <p className="text-caption text-muted">Account usage not reported yet.</p>
              </PanelSection>
            )}
            {quotas.map((quota) => (
              <Allowance
                key={`${quota.provider}:${quota.type}`}
                quota={quota}
                now={now}
                stale={usage?.stale}
                provider={meta?.providers.find((p) => p.name === quota.provider)?.display_name ?? quota.provider}
              />
            ))}
          </div>
          <PanelSection
            label="Tokens"
            meta="recorded by UAM"
            className={cn('@container min-w-0', all ? 'min-h-48 flex-1' : 'shrink-0')}
          >
            <div role="group" aria-label="Usage period" className="flex rounded-sm bg-sunken p-0.5">
              {PERIODS.map(({ key, label }) => (
                <Button
                  key={key}
                  size="sm"
                  className="flex-1 px-1 aria-pressed:bg-raised aria-pressed:shadow-raised"
                  aria-pressed={key === period}
                  onClick={() => setPeriod(key)}
                >
                  {label}
                </Button>
              ))}
            </div>
            {error && (
              <div role="alert" className="mt-3 flex items-center gap-2 text-caption text-error">
                <span className="min-w-0 flex-1">
                  {report ? 'Could not refresh usage. Showing the last read. ' : 'Could not load usage. '}
                  {error}
                </span>
                <Button size="sm" onClick={() => setRetry((n) => n + 1)}>
                  Retry
                </Button>
              </div>
            )}
            {reading.priceError && shown && (
              <div className="mt-3 flex items-center gap-2 text-caption text-muted">
                <span className="min-w-0 flex-1">Could not load token prices.</span>
                <Button size="sm" onClick={() => setRetry((n) => n + 1)}>
                  Retry prices
                </Button>
              </div>
            )}
            {!shown && !error && (
              <p role="status" className="py-4 text-muted">
                Loading usage…
              </p>
            )}
            {shown && (
              <>
                <div className="grid grid-cols-3 gap-3 py-2 @max-[22rem]:grid-cols-2 pointer-coarse:pt-3">
                  <div className="@max-[22rem]:col-span-2">
                    <p className="flex min-h-6 items-center text-caption text-muted">Total tokens</p>
                    <p className="mt-1 text-display-md text-ink tabular-nums">
                      <Count value={shown.total.total} />
                    </p>
                  </div>
                  <div>
                    <div className="flex min-h-6 items-center gap-0.5 text-caption text-muted">
                      {/* One line: on a phone the label is a little wider than its column, and a second line makes the sheet scroll. */}
                      <span className="whitespace-nowrap">Estimated cost</span>
                      <HelpTip label="Estimated cost">
                        <span className="block">
                          Costs use current base token prices or source-reported amounts when available. These are not
                          provider bills.
                        </span>
                        {shown.cost_usd === null ? (
                          <span className="mt-2 block">Cost unavailable: prices or token counts are missing.</span>
                        ) : (
                          (shown.unpriced_models > 0 || unpriced > 0) && (
                            <span className="mt-2 block">Partial estimate: includes known costs only.</span>
                          )
                        )}
                      </HelpTip>
                    </div>
                    <p className="mt-1 text-display-md text-ink tabular-nums [overflow-wrap:anywhere]">
                      {costText(shown.cost_usd)}
                    </p>
                  </div>
                  <div>
                    <div className="flex min-h-6 items-center gap-0.5 text-caption text-muted">
                      <span>Cache saving</span>
                      <HelpTip label="Cache saving">
                        <span className="block">
                          What prompt caching saved: the same tokens with every cached token charged at the standard
                          input rate, less the estimated cost.
                        </span>
                        {saved.saving === null ? (
                          <span className="mt-2 block">Estimate unavailable: prices or token counts are missing.</span>
                        ) : (
                          saved.partial && (
                            <span className="mt-2 block">
                              Partial estimate: some usage has missing prices, token counts or costs.
                            </span>
                          )
                        )}
                        <span className="mt-2 block">
                          Uses current configured prices. Records without prices, token counts or a cost are left out.
                          An estimate, not a refund.
                        </span>
                      </HelpTip>
                    </div>
                    <p
                      className={cn(
                        'mt-1 text-muted tabular-nums [overflow-wrap:anywhere]',
                        pricesLoading && models.length ? 'text-caption' : 'text-title',
                      )}
                    >
                      {pricesLoading && models.length ? 'Loading…' : costText(saved.saving)}
                    </p>
                  </div>
                </div>
                <div className="rounded-sm bg-surface px-3 py-1.5" role="group" aria-label="Total token split">
                  <TokenSplitValues
                    value={combined}
                    colors={models.slice(0, 3).map((model) => colors.get(model.model) ?? MODEL_COLORS[0])}
                  />
                </div>
                <div role="group" aria-label="Usage view" className="flex gap-1">
                  <Button size="sm" aria-pressed={!all} onClick={() => setAll(false)}>
                    Overview
                  </Button>
                  <Button size="sm" aria-pressed={all} onClick={() => setAll(true)}>
                    All models · {models.length}
                  </Button>
                </div>
                {models.length > 0 && (
                  <div className="flex items-center justify-between gap-2 pb-1">
                    <h3 className="font-medium text-ink">
                      {all ? 'All models' : models.length > 5 ? 'Top 5 models' : 'Models'}
                    </h3>
                    <span className="text-meta text-muted">By token usage</span>
                  </div>
                )}
              </>
            )}
            {shown && (
              <>
                {/* Keyed by view, so the other view cross-fades in (`base`); the totals above change in place. */}
                <div
                  key={String(all)}
                  className={cn(
                    'min-w-0 animate-fade-in',
                    all && 'min-h-24 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain',
                  )}
                  role="region"
                  aria-label="Model usage"
                  // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- A labelled scroll region must accept keyboard scrolling.
                  tabIndex={all ? 0 : undefined}
                >
                  {models.length === 0 ? (
                    <p className="py-4 text-caption text-muted">No usage recorded for this period.</p>
                  ) : (
                    <ModelRows models={models} colors={colors} names={names} limit={all ? undefined : 5} />
                  )}
                </div>
              </>
            )}
          </PanelSection>
        </div>
      </div>
      {/* Narrow, the foot wraps rather than cutting "Updated" short. For a finger its lines stand apart: each control reacts on 44px. */}
      <PanelFoot className="gap-x-3 gap-y-1 pointer-coarse:gap-y-7.5 max-[959px]:h-auto max-[959px]:flex-wrap max-[959px]:py-2 pointer-coarse:py-3.5">
        {report?.collection?.updated_at && (
          <p role="status" className="shrink-0">
            Updated{' '}
            <time dateTime={report.collection.updated_at} title={dateTime(report.collection.updated_at)}>
              {timeAgo(report.collection.updated_at)}
            </time>
          </p>
        )}
        <span className="flex-1" />
        {shown && unpriced > 0 && (
          <p className="shrink-0">
            {unpriced} {unpriced === 1 ? 'model' : 'models'} unpriced ·{' '}
            <a
              href="#settings"
              className={cn(
                "relative text-ink underline underline-offset-2 after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-['']",
                coarseHit,
              )}
              onClick={(event) => {
                if (onAddPrices) {
                  event.preventDefault();
                  onAddPrices();
                }
                onClose();
              }}
            >
              Add prices
            </a>
          </p>
        )}
        <Tip label="Estimates include known costs only. They are not provider bills.">
          <button
            type="button"
            className={cn(
              "relative flex shrink-0 items-center gap-1 rounded-xs after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-[''] hover:text-body",
              coarseHit,
            )}
          >
            <Info aria-hidden="true" className="size-3" />
            Estimates
          </button>
        </Tip>
      </PanelFoot>
    </>
  );
}

const PACE_CHIPS = {
  healthy: 'bg-success-wash text-success',
  attention: 'bg-warning-wash text-warning',
  danger: 'bg-error-wash text-error',
  muted: 'bg-tint-well text-muted',
};

/** "Nov 1": a day of the month, in the browser's locale and time zone, or in `timeZone` (the reset's is UTC, where Copilot's month turns). */
const day = (at: number, timeZone?: string) =>
  new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone });

/**
 * One allowance (DESIGN.md Account allowance in Usage): used of the whole with its pace, the month as a
 * bar where it is known (`BurnBar`), then when it resets and where the average pace so far lands.
 */
function Allowance({
  quota,
  now,
  stale,
  provider,
}: Readonly<{ quota: Quota; now: number; stale?: boolean; provider: string }>) {
  const pace = quotaPace(quota, now, stale);
  const burn = stale ? null : quotaBurn(quota, now);
  const unit = quotaLabel(quota);
  const n = (v: number) => formatCount(Math.round(v));
  // With the bar its legend says where the pace lands; without it, a row does.
  const projection =
    !burn && pace.daysAtPace !== null ? `About ${daysText(pace.daysAtPace, 'working day')} left` : null;
  const resetAt = pace.daysUntilReset !== null ? now + pace.daysUntilReset * 86400000 : null;
  return (
    <PanelSection
      label="Allowance"
      meta={`${[provider, planName(quota.plan)].filter(Boolean).join(' ')} · ${allowanceName(quota)}`}
    >
      {quota.unlimited ? (
        <p className="text-ui text-body">
          Unlimited {unit}
          {stale ? ' · previous report; refresh failed' : ''}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <p className="tabular-nums">
              <span className="text-display-md text-ink">{n(quota.used)}</span>
              <span className="text-ui text-muted"> / {n(quota.entitlement)} used</span>
              {quota.overage > 0 && <span className="text-ui text-error"> · {n(quota.overage)} over</span>}
              {resetAt !== null && (
                <span
                  className="text-ui text-muted"
                  title={`${dateTime(new Date(resetAt))} · ${daysText(pace.daysUntilReset!)}`}
                >
                  {' '}
                  · Resets {day(resetAt, 'UTC')}
                </span>
              )}
            </p>
            {!QUIET_PACE.has(pace.label) && (
              <span
                className={cn(
                  'flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-caption font-medium',
                  PACE_CHIPS[pace.tone],
                )}
              >
                {pace.tone === 'healthy' ? (
                  <Check aria-hidden="true" className="size-3.5" />
                ) : (
                  <TriangleAlert aria-hidden="true" className="size-3.5" />
                )}
                {pace.label}
              </span>
            )}
          </div>
          {burn && <BurnBar burn={burn} tone={pace.tone} used={quota.used} entitlement={quota.entitlement} />}
          {projection && (
            <dl className="flex flex-col text-ui">
              <div className="flex items-baseline justify-between gap-3 py-1.5">
                <dt className="flex items-center gap-1 text-muted">
                  At this pace
                  <HelpTip label="At this pace">
                    The average spent per working day (Monday to Friday) so far this month, carried on to the reset.
                    Pace allows 5% either way.
                  </HelpTip>
                </dt>
                <dd className="tabular-nums text-ink">{projection}</dd>
              </div>
            </dl>
          )}
        </>
      )}
    </PanelSection>
  );
}

/**
 * The allowance month as one bar, from what the account reports (only the total so far): what is
 * used (the pace tone), that pace carried on to the reset (the same tone, faint; to the end when it
 * runs out first), and a tick at the even pace's budget to date. A legend line under it says each in
 * words; the bar is an image named with the same.
 */
function BurnBar({
  burn,
  tone,
  used,
  entitlement,
}: Readonly<{
  burn: NonNullable<ReturnType<typeof quotaBurn>>;
  tone: keyof typeof QUOTA_TONES;
  used: number;
  entitlement: number;
}>) {
  const n = (share: number) => formatCount(Math.round(share * entitlement));
  // The reported count, as the headline prints it: the bar's share times the allowance can round to one more or less.
  const usedText = formatCount(Math.round(used));
  const label = `${usedText} used; ${n(burn.elapsed)} is the even budget to date; at this pace ${burn.runsOut ? `it runs out ${day(burn.runsOut)}` : `about ${n(burn.projected)} by the reset`}.`;
  return (
    <figure className="flex flex-col gap-1.5">
      <div role="img" aria-label={label} className="relative h-2">
        <span className="absolute inset-0 overflow-hidden rounded-full bg-hairline">
          <span
            className={cn('absolute inset-0 origin-left opacity-30', QUOTA_FILLS[tone])}
            style={{ transform: `scaleX(${Math.min(1, burn.projected)})` }}
          />
          <span
            className={cn('absolute inset-0 origin-left rounded-full', QUOTA_FILLS[tone])}
            style={{ transform: `scaleX(${Math.min(1, burn.used)})` }}
          />
        </span>
        <span
          aria-hidden="true"
          className="absolute -top-1 -bottom-1 w-0.5 -translate-x-1/2 rounded-full bg-ink"
          style={{ left: `${burn.elapsed * 100}%` }}
        />
      </div>
      <figcaption
        aria-hidden="true"
        className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-meta tabular-nums text-muted"
      >
        <span className="flex items-center gap-1">
          <span className={cn('size-2 rounded-xs', QUOTA_FILLS[tone])} />
          Used {usedText}
        </span>
        <span className="flex items-center gap-1">
          <span className="h-2.5 w-0.5 rounded-full bg-ink" />
          Budget to date {n(burn.elapsed)}
        </span>
        <span className={cn('flex items-center gap-1', burn.runsOut && 'text-error')}>
          <span className={cn('size-2 rounded-xs opacity-30', QUOTA_FILLS[tone])} />
          {burn.runsOut ? `Runs out ~${day(burn.runsOut)}` : `At this pace ~${n(burn.projected)}`}
        </span>
        <span className="ml-auto">
          <Num value={entitlement} />
        </span>
      </figcaption>
    </figure>
  );
}

/** What a Thread in Now does: its main agent calls the model, its subagents do, or it runs a tool locally. */
interface Busy {
  id: string;
  name: string;
  model: boolean;
  subagents: boolean;
  local: boolean;
}

function busyWords(b: Busy): string {
  if (b.local) return 'Local tool';
  if (b.model && b.subagents) return 'Model · subagents';
  return b.model ? 'Model' : 'Subagents';
}

/**
 * Now (DESIGN.md Usage and AI): the work in flight on this service, each Thread a link that opens it, in the
 * sidebar's order: whose model works (its main agent, its subagents) and which run a tool locally; then the Background
 * AI calls. An older service names no Threads: its counts in words. "Nothing running" while idle.
 */
function NowSection({ calls, onClose }: Readonly<{ calls: ModelCalls; onClose: () => void }>) {
  const { sessions, openTask } = useContext(TaskList);
  const model = new Set(calls.model_threads),
    subagents = new Set(calls.subagent_threads),
    local = new Set(calls.local_threads);
  const named = !!calls.model_threads;
  const rows: Busy[] = sessions
    .filter((s) => model.has(s.id) || subagents.has(s.id) || local.has(s.id))
    .map((s) => ({
      id: s.id,
      name: taskName(s) || 'New thread',
      model: model.has(s.id),
      subagents: subagents.has(s.id),
      local: local.has(s.id),
    }));
  // Threads counted but not listed: past the service's cap, or not in this browser's list.
  const more = Math.max(0, (calls.busy ?? 0) - rows.length);
  const ai = callsInFlight(calls);
  const idle = ai === 0 && calls.local === 0;
  const totals = idle ? 'Nothing running' : `${plural(ai, 'AI call')} · ${plural(calls.local, 'local thread')}`;
  return (
    // Idle, "Nothing running" sits beside the label, so the section is one row and the top five models still fit.
    <PanelSection label="Now" meta={totals} className="shrink-0">
      {!named &&
        modelCallDetails(calls).map((line) => (
          <p key={line} className="text-caption text-body">
            {line}
          </p>
        ))}
      {!idle && named && (
        <ul className="-mx-2 flex flex-col">
          {rows.map((b) => {
            const Icon = b.local ? Laptop : BrainCircuit;
            return (
              <li key={b.id}>
                <button
                  type="button"
                  className={cn(rowClass, 'h-8 focus-visible:-outline-offset-2 pointer-coarse:h-11')}
                  onClick={() => {
                    onClose();
                    openTask(b.id);
                  }}
                >
                  <Icon
                    aria-hidden="true"
                    className={cn('size-3.5 shrink-0', b.local ? 'text-success' : 'text-accent')}
                  />
                  <span className="min-w-0 flex-1 truncate text-ink">{b.name}</span>
                  <span className={cn('shrink-0 text-caption', b.local ? 'text-success' : 'text-accent')}>
                    {busyWords(b)}
                  </span>
                </button>
              </li>
            );
          })}
          {more > 0 && (
            <li className="flex h-8 items-center px-2 text-caption text-muted">
              {more} more {more === 1 ? 'thread' : 'threads'}
            </li>
          )}
          {calls.background > 0 && (
            <li className="flex h-8 items-center gap-2 px-2 text-ui text-body">
              <BrainCircuit aria-hidden="true" className="size-3.5 shrink-0 text-accent" />
              <span className="flex-1">Background AI</span>
              <span className="text-caption text-accent tabular-nums">
                {calls.background} {calls.background === 1 ? 'call' : 'calls'}
              </span>
            </li>
          )}
        </ul>
      )}
    </PanelSection>
  );
}

/** Pace labels that say nothing the face does not: left out of the footer's line. */
const QUIET_PACE = new Set(['Account usage unavailable', 'Usage pace unavailable', 'Unlimited allowance']);
