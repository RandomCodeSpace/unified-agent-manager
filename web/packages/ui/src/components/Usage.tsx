import { ForecastMeter, Link, type Tone, InfoTip } from '@nodaic/ui';
import { useApi } from '../ApiContext';
import { Check, Gauge, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  describeError,
  type ApiClient,
  type Quota,
  type TokenPeriodKey,
  type TokenPriceCatalog,
  type TokenUsageReport,
} from '../api';
import { fullNumber, planName, quotaBurn, quotaLabel, quotaPace } from '../lib/cost';
import { dateTime, Note, timeAgo, useApp, useSecond, useUsage } from './common';
import { estimateCacheSaving, groupUsageModels } from '../lib/token-usage';
import { costText, modelNames, ModelRows } from './UsageModels';
import { Button } from './ui/button';
import { Segmented } from './ui/segmented';
import { PageHead } from './common/PageHead';
import { daysText, QUOTA_TONES } from './UsageButton';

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

/** Reads the recorded usage and prices while the page is open, every 15 seconds. */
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

export function UsagePanel({
  leading,
  onClose,
  onAddPrices,
}: Readonly<{ leading?: ReactNode; onClose: () => void; onAddPrices: () => void }>) {
  const api = useApi();
  const usage = useUsage();
  const { meta } = useApp();
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // The page can load after the reader has moved to another sidebar control.
    if (document.activeElement?.matches('[data-account-usage]')) close.current?.focus();
  }, []);
  const [period, setPeriod] = useState<TokenPeriodKey>('today');
  const [reading, setReading] = useState(UNREAD);
  const [retry, setRetry] = useState(0);
  const onRead = useCallback((patch: Partial<Reading>) => setReading((was) => ({ ...was, ...patch })), []);
  const now = useSecond(true, 60000);
  const quotas = (usage?.quotas ?? []).filter(
    (q, _i, all) => !q.unlimited || !all.some((other) => other.provider === q.provider && !other.unlimited),
  );
  const provider = (q: Quota) => meta?.providers.find((p) => p.name === q.provider)?.display_name ?? q.provider;
  const { report, error, prices, priceError } = reading;
  const shown = report?.periods[period];
  const models = groupUsageModels(shown?.models ?? []);
  const saved = estimateCacheSaving(shown?.models ?? [], prices);
  const unpriced = Math.max(withoutPrice(models), shown?.unpriced_models ?? 0);
  const since = report && new Date(report.since).toLocaleDateString(undefined, { dateStyle: 'long' });
  const collection = report?.collection;
  const when =
    period === 'today'
      ? 'today'
      : period === 'lifetime'
        ? since
          ? `since ${since}`
          : 'over the lifetime'
        : `in the last ${period === '7d' ? 7 : 30} days`;
  return (
    <section aria-label="Usage" className="flex min-h-0 flex-1 flex-col text-ui">
      <UsageReader client={api} retry={retry} onRead={onRead} />
      <PageHead
        leading={leading}
        above={
          <>
            <Gauge className="size-4" />
            <span className="truncate">{quotas.length === 1 ? provider(quotas[0]) : 'Account'}</span>
          </>
        }
        title="Usage"
        close="Close usage"
        closeRef={close}
        onClose={onClose}
      />
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-7 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
        {!quotas.length && (
          <section aria-label="Allowance">
            <Note>Account usage not reported yet.</Note>
          </section>
        )}
        {quotas.map((q) => (
          <Allowance
            key={q.provider + ':' + q.type}
            quota={q}
            now={now}
            provider={provider(q)}
            multiple={quotas.length > 1}
            stale={usage?.stale}
          />
        ))}
        <section aria-label="Tokens">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              <h2 className="text-title">Tokens {(!error || report) && when}</h2>
              {shown && (
                <InfoTip label="tokens and costs">
                  Costs use the token prices of Settings, Models, or amounts that the tools reported. Your bill can
                  differ. The cache rate counts reads only. The total has no records without prices, counts or a cost.
                  UAM has counted since {since}, in the time of the server.
                  {collection && ` Copilot outside of UAM: since ${dateTime(collection.copilot_since)}.`}
                </InfoTip>
              )}
            </div>
            {(!error || report) && (
              <Segmented
                aria-label="Usage period"
                items={PERIODS.map(({ key, label }) => ({ value: key, label }))}
                value={period}
                onValueChange={(key) => setPeriod(key as TokenPeriodKey)}
              />
            )}
          </div>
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
              <ModelRows
                models={models}
                names={modelNames(meta)}
                total={shown.total}
                price={shown.cost_usd}
                onAddPrices={onAddPrices}
              />
              <p className="mt-4 text-caption text-muted [overflow-wrap:anywhere]">
                {unpriced > 0 && `${unpriced} ${unpriced === 1 ? 'model has' : 'models have'} no complete price. `}
                {shown.cost_usd === null && 'Cost unavailable. '}
                {priceError
                  ? 'Cache saving unavailable. Prices could not be read. '
                  : !prices
                    ? 'Reading prices… '
                    : saved.saving === null
                      ? 'Cache saving unavailable. '
                      : saved.saving < 0
                        ? `The cache cost about ${costText(-saved.saving)} extra. `
                        : `The cache saved about ${costText(saved.saving)}. `}
                {collection && COLLECTION_STATUS[collection.status] && `${COLLECTION_STATUS[collection.status]} `}
                {collection?.updated_at && (
                  <>
                    <span role="status">
                      Updated{' '}
                      <time title={dateTime(collection.updated_at)} dateTime={collection.updated_at}>
                        {timeAgo(collection.updated_at, now)}
                      </time>
                    </span>
                    .{' '}
                  </>
                )}
                <Link
                  className="inline-flex min-h-6 items-center pointer-coarse:min-h-11"
                  href="#settings/models"
                  onClick={(e) => {
                    e.preventDefault();
                    onAddPrices();
                  }}
                >
                  Token prices
                </Link>
              </p>
              {priceError && (
                <Button size="sm" onClick={() => setRetry((n) => n + 1)}>
                  Retry prices
                </Button>
              )}
            </>
          )}
        </section>
      </div>
    </section>
  );
}

const PACE_TONES: Record<keyof typeof QUOTA_TONES, Tone> = {
  healthy: 'success',
  attention: 'warning',
  danger: 'danger',
  muted: 'neutral',
};
const day = (at: number, timeZone?: string) =>
  new Date(at).toLocaleDateString(undefined, { month: 'long', day: 'numeric', timeZone });
const number = (n: number) => fullNumber(Math.round(n));

function Allowance({
  quota: q,
  now,
  stale,
  provider,
  multiple,
}: Readonly<{ quota: Quota; now: number; stale?: boolean; provider: string; multiple: boolean }>) {
  const pace = quotaPace(q, now, stale);
  const burn = stale ? null : quotaBurn(q, now);
  const reset = pace.daysUntilReset !== null ? now + pace.daysUntilReset * 86400000 : null;
  const unit = quotaLabel(q).replace(/^ai /, 'AI ');
  const count = (share: number) => number(share * q.entitlement);
  const plan = [provider, planName(q.plan)].filter(Boolean).join(' ');
  return (
    <section aria-label="Allowance" title={plan} className="grid grid-cols-[minmax(0,1fr)] gap-3 tabular-nums">
      {multiple && <h2 className="text-title">{plan}</h2>}
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p>
          {q.unlimited ? (
            `Unlimited ${unit}`
          ) : (
            <>
              <strong className="text-display-md">{number(q.used)}</strong> of {number(q.entitlement)} {unit} used
              {burn ? ' this month' : ''}.
            </>
          )}
          {q.overage > 0 && <span className="text-error"> {number(q.overage)} over</span>}
        </p>
        <p className="flex flex-wrap items-center gap-1.5 text-muted">
          {stale
            ? 'Previous report. Refresh failed.'
            : !q.unlimited &&
              pace.tone !== 'muted' && (
                <>
                  {pace.tone === 'healthy' ? (
                    <Check aria-hidden="true" className="size-4 text-success" />
                  ) : (
                    <TriangleAlert aria-hidden="true" className={QUOTA_TONES[pace.tone]} />
                  )}
                  {pace.tone === 'healthy' ? 'On course' : pace.label}.
                </>
              )}
          {reset !== null && !q.unlimited && (
            <span title={`${dateTime(new Date(reset))} · ${daysText(pace.daysUntilReset!)}`}>
              Resets on {day(reset, 'UTC')}.
            </span>
          )}
        </p>
      </div>
      {burn ? (
        <figure className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
          <ForecastMeter
            label={`${number(q.used)} used, ${count(burn.elapsed)} expected by today, ${count(burn.projected)} projected`}
            valueText=""
            used={burn.used}
            forecast={burn.projected}
            expected={burn.elapsed}
            max={1}
            tone={PACE_TONES[pace.tone]}
          />
          <figcaption className="flex flex-wrap justify-between gap-x-4 text-caption text-muted">
            <span>
              {burn.runsOut
                ? `Runs out around ${day(burn.runsOut)}`
                : `At this pace about ${count(burn.projected)} on ${day(burn.reset, 'UTC')}`}
            </span>
            <span title="Where you would be today with the same use each day">Even pace: {count(burn.elapsed)}</span>
            <span>{number(q.entitlement)}</span>
          </figcaption>
        </figure>
      ) : (
        pace.daysAtPace !== null && <Note>At this pace about {daysText(pace.daysAtPace, 'working day')} left.</Note>
      )}
    </section>
  );
}
