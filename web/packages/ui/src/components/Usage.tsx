import { ForecastKey, ForecastMeter, InfoTip, Link, Reader, Stat, Tag, type Tone } from '@nodaic/ui';
import { useApi } from '../ApiContext';
import { Check, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import {
  describeError,
  type ApiClient,
  type Quota,
  type TokenPeriodKey,
  type TokenPriceCatalog,
  type TokenUsageReport,
} from '../api';
import { accountQuota, fullNumber, ownPrice, planName, quotaBurn, quotaFace, quotaLabel, quotaPace } from '../lib/cost';
import { isBehind } from '../lib/behind';
import { closeUsage, useUsageOpen } from '../lib/usageWindow';
import { dateTime, Note, timeAgo, useApp, useSecond, useUsage } from './common';
import { aggregateUsageModels, estimateCacheSaving, groupUsageModels } from '../lib/token-usage';
import { costText, Count, modelNames, ModelRows, TokenSplit } from './UsageModels';
import { Button } from './ui/button';
import { PanelSection } from './ui/panel';
import { Segmented } from './ui/segmented';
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

/** How many models have a line of their own before the others are one. */
const TOP = 5;

/** The last reads: the recorded usage and the price catalog. */
interface Reading {
  report: TokenUsageReport | null;
  error: string | null;
  prices: TokenPriceCatalog | null;
  priceError: boolean;
}
const UNREAD: Reading = { report: null, error: null, prices: null, priceError: false };

/** Reads the recorded usage and prices while the window is open, every 15 seconds. */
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

/** The button in sight; none on a phone in a thread, where the window comes from the bottom. */
const buttonInSight = () =>
  [...document.querySelectorAll<HTMLElement>('[data-account-usage]')].find(
    (button) => !isBehind(button) && button.checkVisibility({ visibilityProperty: true }),
  ) ?? null;

/** Usage at its button, on a phone from the bottom. It is in the page from its opening until it is out of view. */
export function UsagePanel({ onClosed, onAddPrices }: Readonly<{ onClosed: () => void; onAddPrices: () => void }>) {
  const open = useUsageOpen();
  const [anchor] = useState(buttonInSight);
  // Another view came under it: Back, or a link in a notification.
  useEffect(() => {
    window.addEventListener('popstate', closeUsage);
    return () => window.removeEventListener('popstate', closeUsage);
  }, []);
  const api = useApi();
  const usage = useUsage();
  const { meta } = useApp();
  const [period, setPeriod] = useState<TokenPeriodKey>('today');
  const [reading, setReading] = useState(UNREAD);
  const [retry, setRetry] = useState(0);
  const onRead = useCallback((patch: Partial<Reading>) => setReading((was) => ({ ...was, ...patch })), []);
  const [all, setAll] = useState(false);
  const now = useSecond(true, 60000);
  const quotas = (usage?.quotas ?? []).filter(
    (q, _i, each) => !q.unlimited || !each.some((other) => other.provider === q.provider && !other.unlimited),
  );
  const account = accountQuota(quotas);
  const { report, error, prices, priceError } = reading;
  const shown = report?.periods[period];
  const models = groupUsageModels(shown?.models ?? []);
  const saved = estimateCacheSaving(shown?.models ?? [], prices);
  const unpriced = models.filter((model) => model.cost_usd === null || model.cost_partial).length;
  const addable = shown?.models.some((m) => (m.cost_usd === null || m.cost_partial) && ownPrice(m.provider, m.model));
  const collection = report?.collection;
  return (
    <Reader
      open={open}
      anchor={anchor}
      title="Usage"
      info={
        report && (
          <>
            UAM has counted the tokens since{' '}
            {new Date(report.since).toLocaleDateString(undefined, { dateStyle: 'long' })}, in the time of the server.
            {collection && ` Copilot outside of UAM: since ${dateTime(collection.copilot_since)}.`}
          </>
        )
      }
      aside={account && <span className="text-title text-ink tabular-nums">{quotaFace(account)}</span>}
      onOpenChange={(next) => !next && closeUsage()}
      onClosed={onClosed}
    >
      <UsageReader client={api} retry={retry} onRead={onRead} />
      <div className="flex min-w-0 flex-col gap-4 text-ui">
        {!quotas.length && (
          <PanelSection label="Allowance">
            <Note>Account usage not reported yet.</Note>
          </PanelSection>
        )}
        {quotas.map((q) => (
          <Allowance
            key={q.provider + ':' + q.type}
            quota={q}
            now={now}
            provider={meta?.providers.find((p) => p.name === q.provider)?.display_name ?? q.provider}
            stale={usage?.stale}
          />
        ))}
        <PanelSection label="Tokens" meta="recorded by UAM" className="gap-3">
          <Segmented
            wide
            aria-label="Usage period"
            items={PERIODS.map(({ key, label }) => ({ value: key, label }))}
            value={period}
            onValueChange={(key) => setPeriod(key as TokenPeriodKey)}
          />
          {error && (
            <Note role="alert" tone="error">
              <strong>
                {report ? 'Could not refresh usage. Showing the last report.' : 'The tokens and costs cannot be read'}
              </strong>
              <p>
                {error} {quotas.length > 0 && 'The allowance above comes from your account.'}
              </p>
              <Button size="sm" variant="secondary" onClick={() => setRetry((n) => n + 1)}>
                Try again
              </Button>
            </Note>
          )}
          {!shown && !error && <p role="status">Loading usage…</p>}
          {shown && (
            <>
              <div className="grid grid-cols-3 gap-3 tabular-nums">
                <Stat size="medium" label="Total tokens" value={<Count value={shown.total.total} />} />
                {shown.cost_usd !== null && models.length > 0 && (
                  <>
                    <Stat
                      size="medium"
                      label={
                        <span className="whitespace-nowrap">
                          Estimated cost{' '}
                          <InfoTip label="Estimated cost">
                            From the token prices of Settings, Models, or from amounts that the tools reported. Your
                            bill can differ.
                            {unpriced > 0 && ' What has no price is left out.'}
                          </InfoTip>
                        </span>
                      }
                      value={costText(shown.cost_usd)}
                    />
                    {!priceError && !!saved.saving && (
                      <Stat
                        size="medium"
                        label={
                          <span className="whitespace-nowrap">
                            Cache saving{' '}
                            <InfoTip label="Cache saving">
                              The same tokens with each cached one at the price of input, less the estimated cost.
                              {saved.partial && ' What has no price is left out.'}
                            </InfoTip>
                          </span>
                        }
                        value={saved.saving < 0 ? `−${costText(-saved.saving)}` : costText(saved.saving)}
                      />
                    )}
                  </>
                )}
              </div>
              {models.length === 0 ? (
                <p className="text-caption text-muted">No models recorded for this period.</p>
              ) : (
                <>
                  <TokenSplit value={{ ...aggregateUsageModels(models, 'All models'), ...shown.total }} />
                  <div className="flex items-center gap-1">
                    <h3 className="flex-1 font-medium text-ink">
                      {all || models.length <= TOP ? 'Models' : `Top ${TOP} models`}
                    </h3>
                    {models.length > TOP && (
                      <Button size="sm" aria-pressed={all} onClick={() => setAll(!all)}>
                        All models · {models.length}
                      </Button>
                    )}
                    <span className="text-meta text-muted">By token usage</span>
                  </div>
                  <ModelRows models={models} names={modelNames(meta)} limit={all ? undefined : TOP} />
                </>
              )}
              <Foot
                collection={collection}
                now={now}
                unpriced={unpriced}
                onAddPrices={addable ? onAddPrices : undefined}
                onRetryPrices={priceError ? () => setRetry((n) => n + 1) : undefined}
              />
            </>
          )}
        </PanelSection>
      </div>
    </Reader>
  );
}

/** What is missing in the numbers, how old they are, and the way to the prices. */
function Foot({
  collection,
  now,
  unpriced,
  onAddPrices,
  onRetryPrices,
}: Readonly<{
  collection: TokenUsageReport['collection'];
  now: number;
  /** How many models have no price for some or all of their tokens. */
  unpriced: number;
  /** One of them can have a price of the owner. */
  onAddPrices?: () => void;
  /** The prices could not be read. */
  onRetryPrices?: () => void;
}>) {
  const missing = collection && COLLECTION_STATUS[collection.status];
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-muted empty:hidden">
      {missing && <p className="w-full">{missing}</p>}
      {collection?.updated_at && (
        <p role="status">
          Updated{' '}
          <time title={dateTime(collection.updated_at)} dateTime={collection.updated_at}>
            {timeAgo(collection.updated_at, now)}
          </time>
        </p>
      )}
      {onRetryPrices ? (
        <p className="ml-auto flex items-center gap-2">
          Prices could not be read.
          <Button size="sm" onClick={onRetryPrices}>
            Retry prices
          </Button>
        </p>
      ) : (
        unpriced > 0 && (
          <p className="ml-auto">
            {unpriced} {unpriced === 1 ? 'model' : 'models'} without a price
            {onAddPrices && (
              <>
                {' · '}
                <Link
                  className="inline-flex min-h-6 items-center pointer-coarse:min-h-11"
                  href="#settings/models"
                  onClick={(e) => {
                    e.preventDefault();
                    onAddPrices();
                  }}
                >
                  Add prices
                </Link>
              </>
            )}
          </p>
        )
      )}
    </div>
  );
}

const PACE_TONES: Record<keyof typeof QUOTA_TONES, Tone> = {
  healthy: 'success',
  attention: 'warning',
  danger: 'danger',
  muted: 'neutral',
};
const day = (at: number, timeZone?: string) =>
  new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone });
const number = (n: number) => fullNumber(Math.round(n));

/** One allowance: what is used of it with its pace, and the month as a bar where that is known. */
function Allowance({
  quota: q,
  now,
  stale,
  provider,
}: Readonly<{ quota: Quota; now: number; stale?: boolean; provider: string }>) {
  const pace = quotaPace(q, now, stale);
  const burn = stale ? null : quotaBurn(q, now);
  const reset = pace.daysUntilReset !== null ? now + pace.daysUntilReset * 86400000 : null;
  const count = (share: number) => number(share * q.entitlement);
  const tone = PACE_TONES[pace.tone];
  return (
    <PanelSection
      label="Allowance"
      meta={`${[provider, planName(q.plan)].filter(Boolean).join(' ')} · ${allowanceName(q)}`}
      className="tabular-nums"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <p className="text-muted">
          {q.unlimited ? (
            `Unlimited ${quotaLabel(q).replace(/^ai /, 'AI ')}`
          ) : (
            <>
              <strong className="text-display-md text-ink">{number(q.used)}</strong> / {number(q.entitlement)} used
            </>
          )}
          {q.overage > 0 && <span className="text-error"> · {number(q.overage)} over</span>}
          {reset !== null && !q.unlimited && (
            <span title={`${dateTime(new Date(reset))} · ${daysText(pace.daysUntilReset!)}`}>
              {' '}
              · Resets {day(reset, 'UTC')}
            </span>
          )}
        </p>
        {stale ? (
          <span className="text-caption text-muted">Previous report. Refresh failed.</span>
        ) : (
          !q.unlimited &&
          pace.tone !== 'muted' && (
            <Tag tone={tone}>
              {pace.tone === 'healthy' ? <Check aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
              {pace.label}
            </Tag>
          )
        )}
      </div>
      {burn ? (
        <figure className="flex min-w-0 flex-col gap-1.5">
          <ForecastMeter
            label={`${number(q.used)} used, ${count(burn.elapsed)} expected by today, ${count(burn.projected)} projected`}
            valueText=""
            used={burn.used}
            forecast={burn.projected}
            expected={burn.elapsed}
            max={1}
            tone={tone}
          />
          <figcaption className="flex items-start justify-between gap-3 text-caption text-muted">
            <ForecastKey
              tone={tone}
              used={`Used ${number(q.used)}`}
              expected={`Budget to date ${count(burn.elapsed)}`}
              forecast={
                burn.runsOut ? `Runs out around ${day(burn.runsOut)}` : `At this pace about ${count(burn.projected)}`
              }
            />
            <span className="whitespace-nowrap">{number(q.entitlement)}</span>
          </figcaption>
        </figure>
      ) : (
        pace.daysAtPace !== null && <Note>At this pace about {daysText(pace.daysAtPace, 'working day')} left.</Note>
      )}
    </PanelSection>
  );
}
