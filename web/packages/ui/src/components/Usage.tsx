import { ForecastKey, ForecastMeter, Link, Stat, Tag, type Tone } from '@nodaic/ui';
import { useApi } from '../ApiContext';
import { Check, Info, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useId, useState, type ComponentProps } from 'react';
import {
  describeError,
  type ApiClient,
  type Quota,
  type TokenPeriodKey,
  type TokenPriceCatalog,
  type TokenUsageReport,
} from '../api';
import { accountQuota, formatCount, planName, quotaBurn, quotaFace, quotaLabel, quotaPace } from '../lib/cost';
import { dateTime, Num, timeAgo, useApp, useUsage } from './common';
import { aggregateUsageModels, estimateCacheSaving, groupUsageModels } from '../lib/token-usage';
import { Count, costText, modelNames, ModelRows, TokenSplitValues } from './UsageModels';
import { Button } from './ui/button';
import { Segmented } from './ui/segmented';
import { PanelSection } from './ui/panel';
import { AnchoredReader } from './ui/reader';
import { HelpTip, Tip } from './ui/tooltip';
import { allowanceName, daysText, QUOTA_TONES } from './UsageButton';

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

/** How many models lack a price for some or all of their tokens. */
const withoutPrice = (models: ReturnType<typeof groupUsageModels>) =>
  models.filter((model) => model.cost_usd === null || model.cost_partial).length;

/** Reads the recorded usage and prices while the popover is open, every 15 seconds. */
function UsageReader({
  client,
  retry,
  onRead,
}: Readonly<{ client: ApiClient; retry: number; onRead: (patch: Partial<Reading>) => void }>) {
  useEffect(() => {
    let current = true;
    let usagePending = false;
    let pricesPending = false;
    const readUsage = async () => {
      if (usagePending) return;
      usagePending = true;
      try {
        const result = await client.tokenUsage();
        if (current) onRead({ report: result, error: null });
      } catch (e) {
        if (current) onRead({ error: describeError(e) });
      } finally {
        usagePending = false;
      }
    };
    const readPrices = async () => {
      if (pricesPending) return;
      pricesPending = true;
      try {
        const result = await client.tokenPrices();
        if (current) onRead({ prices: result, priceError: false });
      } catch {
        if (current) onRead({ prices: null, priceError: true });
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
  }, [client, retry, onRead]);
  return null;
}

/** The panel beside the button that opens it (UsageButton.tsx). */
export function UsagePanel({
  now,
  onAddPrices,
  onClose,
  ...reader
}: Readonly<
  Pick<ComponentProps<typeof AnchoredReader>, 'id' | 'open' | 'anchor' | 'onClose' | 'onClosed'> & {
    now: number;
    onAddPrices?: () => void;
  }
>) {
  const quota = accountQuota(useUsage()?.quotas);
  const balanceId = useId();
  const [period, setPeriod] = useState<TokenPeriodKey>('today');
  const [reading, setReading] = useState(UNREAD);
  const onRead = useCallback((patch: Partial<Reading>) => setReading((was) => ({ ...was, ...patch })), []);
  return (
    <AnchoredReader
      {...reader}
      onClose={onClose}
      title="Usage"
      aside={
        quota && (
          <span id={balanceId} className="text-title text-ink tabular-nums">
            {quotaFace(quota)}
          </span>
        )
      }
      aria-describedby={quota ? balanceId : undefined}
      // In a low window it stays in sight under the counts, which scroll.
      actions={<UsageFoot report={reading.report} period={period} onClose={onClose} onAddPrices={onAddPrices} />}
    >
      <UsageContent now={now} period={period} onPeriod={setPeriod} reading={reading} onRead={onRead} />
    </AnchoredReader>
  );
}

function UsageContent({
  now,
  period,
  onPeriod,
  reading,
  onRead,
}: Readonly<{
  now: number;
  period: TokenPeriodKey;
  onPeriod: (period: TokenPeriodKey) => void;
  reading: Reading;
  onRead: (patch: Partial<Reading>) => void;
}>) {
  const api = useApi();
  const usage = useUsage();
  const { meta } = useApp();
  const quotas = (usage?.quotas ?? []).filter(
    (q, _i, all) => !q.unlimited || !all.some((other) => other.provider === q.provider && !other.unlimited),
  );
  const [retry, setRetry] = useState(0);
  const [all, setAll] = useState(false);
  const report = reading.report;
  const error = reading.error;
  const pricesLoading = reading.prices === null && !reading.priceError;
  const shown = report?.periods[period];
  const models = groupUsageModels(shown?.models ?? []);
  const combined = aggregateUsageModels(models, 'All models');
  const saved = estimateCacheSaving(shown?.models ?? [], reading.prices);
  const unpriced = withoutPrice(models);
  const names = modelNames(meta);
  return (
    <>
      <UsageReader client={api} retry={retry} onRead={onRead} />
      {/* One column: the allowance above the tokens. The Tokens rows keep only the section's own gap, so the allowance, the top five models and the row of the others fit an 800px-tall window and an 844px-tall phone. */}
      <div className="flex flex-col gap-4 max-sm:gap-3">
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
          action={
            report && (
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
            )
          }
          className="@container"
        >
          <Segmented
            aria-label="Usage period"
            wide
            value={period}
            onValueChange={(key) => onPeriod(key as TokenPeriodKey)}
            items={PERIODS.map(({ key, label }) => ({ value: key, label }))}
          />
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
              <div className="grid grid-cols-3 gap-2 py-2 @max-[21rem]:grid-cols-2 pointer-coarse:pt-3">
                <Stat
                  size="medium"
                  className="self-start @max-[21rem]:col-span-2"
                  label={<span className="flex min-h-6 items-center">Total tokens</span>}
                  value={<Count value={shown.total.total} />}
                />
                <Stat
                  size="medium"
                  className="self-start"
                  value={costText(shown.cost_usd)}
                  label={
                    <span className="flex min-h-6 items-center gap-0.5">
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
                    </span>
                  }
                />
                <Stat
                  size="small"
                  className="self-start"
                  value={
                    pricesLoading && models.length ? (
                      <span className="text-caption font-normal text-muted">Loading…</span>
                    ) : (
                      <span className="text-muted">{costText(saved.saving)}</span>
                    )
                  }
                  label={
                    <span className="flex min-h-6 items-center gap-0.5">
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
                    </span>
                  }
                />
              </div>
              <div role="group" aria-label="Total token split">
                <TokenSplitValues value={combined} />
              </div>
              <Segmented
                aria-label="Usage view"
                // The list below is its own, the split above belongs to the totals.
                className="mt-1 self-start sm:mt-2"
                value={all ? 'all' : 'overview'}
                onValueChange={(view) => setAll(view === 'all')}
                items={[
                  { value: 'overview', label: 'Overview' },
                  { value: 'all', label: `All models · ${models.length}` },
                ]}
              />
              {models.length > 0 && (
                <div className="flex items-center justify-between gap-2 pt-1 pb-1">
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
              <div key={String(all)} className="min-w-0" role="region" aria-label="Model usage">
                {models.length === 0 ? (
                  <p className="py-4 text-caption text-muted">No usage recorded for this period.</p>
                ) : (
                  <ModelRows models={models} names={names} limit={all ? undefined : 5} />
                )}
              </div>
            </>
          )}
        </PanelSection>
      </div>
    </>
  );
}

/** Under the counts: when they are from, the models without a price, and what an estimate is. */
function UsageFoot({
  report,
  period,
  onClose,
  onAddPrices,
}: Readonly<{
  report: TokenUsageReport | null;
  period: TokenPeriodKey;
  onClose: () => void;
  onAddPrices?: () => void;
}>) {
  const unpriced = withoutPrice(groupUsageModels(report?.periods[period]?.models ?? []));
  return (
    // Narrow, the foot wraps rather than cutting "Updated" short. For a finger its lines stand apart: each control reacts on 44px.
    <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted pointer-coarse:gap-y-7.5 pointer-coarse:py-3.5">
      {report?.collection?.updated_at && (
        <p role="status" className="shrink-0">
          Updated{' '}
          <time dateTime={report.collection.updated_at} title={dateTime(report.collection.updated_at)}>
            {timeAgo(report.collection.updated_at)}
          </time>
        </p>
      )}
      <span className="flex-1" />
      {unpriced > 0 && (
        <p className="shrink-0">
          {unpriced} {unpriced === 1 ? 'model' : 'models'} unpriced ·{' '}
          <Link
            href="#settings/models"
            // The link reacts on 44px for a finger, which is more than it shows.
            className="relative after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-[''] pointer-coarse:after:inset-[min(0px,calc(50%-22px))]"
            onClick={(event) => {
              if (onAddPrices) {
                event.preventDefault();
                onAddPrices();
              }
              onClose();
            }}
          >
            Add prices
          </Link>
        </p>
      )}
      <Tip label="Estimates include known costs only. They are not provider bills.">
        <Button size="xs" variant="ghost" tone="neutral">
          <Info aria-hidden="true" />
          Estimates
        </Button>
      </Tip>
    </div>
  );
}

const PACE_TONES: Record<keyof typeof QUOTA_TONES, Tone> = {
  healthy: 'success',
  attention: 'warning',
  danger: 'danger',
  muted: 'neutral',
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
              <Tag tone={PACE_TONES[pace.tone]}>
                {pace.tone === 'healthy' ? (
                  <Check aria-hidden="true" className="size-3.5" />
                ) : (
                  <TriangleAlert aria-hidden="true" className="size-3.5" />
                )}
                {pace.label}
              </Tag>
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
      <ForecastMeter
        label={label}
        valueText=""
        used={burn.used}
        forecast={burn.projected}
        expected={burn.elapsed}
        max={1}
        tone={PACE_TONES[tone]}
      />
      <figcaption aria-hidden="true" className="flex items-end gap-3 text-meta text-muted">
        <ForecastKey
          className="min-w-0 flex-1 tabular-nums"
          tone={PACE_TONES[tone]}
          used={`Used ${usedText}`}
          forecast={burn.runsOut ? `Runs out ~${day(burn.runsOut)}` : `At this pace ~${n(burn.projected)}`}
          expected={`Budget to date ${n(burn.elapsed)}`}
        />
        <span className="shrink-0 tabular-nums">
          <Num value={entitlement} />
        </span>
      </figcaption>
    </figure>
  );
}

/** Pace labels that say nothing the face does not: left out of the footer's line. */
const QUIET_PACE = new Set(['Account usage unavailable', 'Usage pace unavailable', 'Unlimited allowance']);
