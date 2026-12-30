import {
  Dialog,
  ForecastMeter,
  Heading as NdHeading,
  Meter,
  MeterKey,
  ShareMeter,
  Spinner,
  type Tone,
} from '@nodaic/ui';
import { Check, Copy, QrCode, RefreshCw } from 'lucide-react';
import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type SessionStats } from '../../api';
import { useCopied } from '../../lib/clipboard';
import { formatCount } from '../../lib/cost';
import { cn } from '../../lib/cn';
import { Note, Skeleton } from '../common';
import { Button } from '../ui/button';
import { Segmented } from '../ui/segmented';
import { Section } from './parts';
import { lazyAgain } from '../../lib/lazyAgain';

const StatsCodes = lazyAgain(() => import('./stats-codes').then((m) => ({ default: m.StatsCodes })));

/** A key that may wrap after each `_` or `-` (wbr: copied text stays the key). */
function breakable(name: string) {
  return name.split(/(?<=[_-])/).flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]));
}

type Counts = Map<string, string>;
type Share = { label: string; value: number; valueText?: string; tone?: Tone; title?: string };
type Stat = SessionStats['stats'][number];

const num = (c: Counts, key: string) => Number(c.get(key)) || 0;
/** A group's `<name>` entries in the server's order, which is biggest first for ranked groups. */
const entries = (c: Counts, group: string) =>
  [...c]
    .filter(([k]) => k.startsWith(group + '.'))
    .map(([k, v]) => [k.slice(group.length + 1), Number(v) || 0] as const);
const fmt = (v: number, digits = 0) =>
  digits
    ? v.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits })
    : formatCount(Math.round(v));
const pct = (part: number, whole: number, digits = 1) => (whole ? `${fmt((part * 100) / whole, digits)}%` : '–');
const lines = (stats: SessionStats) =>
  [
    ...stats.stats,
    ...(stats.recent ?? [])
      .filter((s) => !s.key.startsWith('scan.'))
      .map((s) => ({ key: `7d.${s.key}`, value: s.value })),
  ]
    .map((s) => `${s.key}=${s.value}\n`)
    .join('');

function Card({ title, children, className }: Readonly<{ title: string; children: ReactNode; className?: string }>) {
  return (
    <section aria-label={title} className={`flex min-w-0 flex-col gap-2 ${className ?? ''}`}>
      <NdHeading level={3} size="caption">
        {title}
      </NdHeading>
      {children}
    </section>
  );
}

/** A bar of shares and the words for its colours. */
function Shares({ parts, title, label }: Readonly<{ parts: Share[]; title?: string; label?: string }>) {
  return (
    <>
      {label ? (
        // The words stand in the key: the bar's name says only what it shows.
        <ShareMeter label={label} valueText="" parts={parts} />
      ) : (
        <ShareMeter decorative parts={parts} title={title} />
      )}
      <MeterKey parts={parts} />
    </>
  );
}

/** Rows on one scale: a name, a bar as long as the row's amount with its parts, and the amount in words. */
function BarRows({ rows }: Readonly<{ rows: { name: string; parts: Share[]; words: string; title: string }[] }>) {
  const size = (parts: Share[]) => parts.reduce((a, p) => a + p.value, 0);
  const max = Math.max(0, ...rows.map((r) => size(r.parts)));
  return (
    <div className="grid grid-cols-[fit-content(40%)_minmax(2rem,1fr)_auto] items-center gap-x-2 gap-y-1">
      {rows.map((r) => (
        <div key={r.name} className="contents" title={r.title}>
          <span className="min-w-0 text-caption break-words text-ink">{breakable(r.name)}</span>
          <ShareMeter decorative parts={[...r.parts, { label: '', value: max - size(r.parts), free: true }]} />
          <span className="text-caption whitespace-nowrap tabular-nums text-muted">{r.words}</span>
        </div>
      ))}
    </div>
  );
}

/** Tool calls into succeeded and failed, then each tool: the tools with a failure count, the rest as other tools. */
function ToolFlow({ c }: Readonly<{ c: Counts }>) {
  const total = num(c, 'work.tool_calls');
  const failed = num(c, 'friction.tool_failures');
  const failures = new Map(entries(c, 'tool_failures'));
  const named = entries(c, 'tools')
    .filter(([name]) => failures.has(name))
    .map(([name, calls]) => ({ name, calls, failed: failures.get(name)! }));
  const rest = {
    name: 'other tools',
    calls: total - named.reduce((a, t) => a + t.calls, 0),
    failed: failed - named.reduce((a, t) => a + t.failed, 0),
  };
  if (!total) return <p className="text-caption text-muted">No tool calls.</p>;
  const outcome = (calls: number, failures: number): Share[] => [
    // Quiet, so that the failures are the part that the eye finds.
    { label: 'succeeded', value: calls - failures, tone: 'neutral' },
    { label: 'failed', value: failures, tone: 'danger' },
  ];
  return (
    <>
      <Shares
        label={`${fmt(total)} tool calls, ${fmt(failed)} failed`}
        parts={outcome(total, failed).map((p) => ({ ...p, valueText: `${fmt(p.value)} · ${pct(p.value, total)}` }))}
      />
      <BarRows
        rows={[...named, rest]
          .filter((t) => t.calls > 0)
          .map((t) => ({
            name: t.name,
            parts: outcome(t.calls, t.failed),
            words: `${fmt(t.calls)} · ${pct(t.failed, t.calls)} failed`,
            title: `${t.name}: ${fmt(t.calls)} calls, ${fmt(t.failed)} failed (${pct(t.failed, t.calls)})`,
          }))}
      />
    </>
  );
}

/** Median and p90 of the first token and of a whole turn on one seconds scale. */
function TurnTime({ c }: Readonly<{ c: Counts }>) {
  const rows = [
    {
      label: 'first token',
      p50: num(c, 'models.ttfb_median_ms') / 1000,
      p90: num(c, 'models.ttfb_p90_ms') / 1000,
    },
    {
      label: 'whole turn',
      p50: num(c, 'turns.median_s'),
      p90: num(c, 'turns.p90_s'),
    },
  ] as const;
  // A long p90 tail would flatten the medians: the scale stops at 5× the larger median.
  const max = Math.max(1, Math.min(Math.max(...rows.map((r) => r.p90)), 5 * Math.max(...rows.map((r) => r.p50))));
  const share = rows[1].p50 ? Math.round((rows[0].p50 * 100) / rows[1].p50) : 0;
  return (
    <Card title="Turn time">
      <div className="grid grid-cols-[4.75rem_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1.5">
        {rows.map((r) => (
          <div
            key={r.label}
            className="contents"
            title={`${r.label}: median ${fmt(r.p50, 1)} s, 9 of 10 within ${fmt(r.p90, 1)} s`}
          >
            <span className="text-caption text-body">{r.label}</span>
            <ForecastMeter decorative tone="info" used={r.p50} forecast={r.p90} max={max} className="w-full" />
            <span className="text-caption whitespace-nowrap tabular-nums text-ink">
              {fmt(r.p50, 1)} s <span className="text-muted">· p90 {fmt(r.p90, 1)}</span>
            </span>
          </div>
        ))}
      </div>
      <p className="text-caption text-muted">
        {share ? (
          <>
            Waiting for the first token is <b className="font-medium text-ink">{share}%</b> of a median turn.{' '}
          </>
        ) : null}
        Median {num(c, 'turns.per_prompt_median')} turns per prompt, {num(c, 'turns.tool_calls_median')} tool call per
        turn. p90: 9 of 10 were faster.
      </p>
    </Card>
  );
}

/** One large number and what it counts. */
function Headline({ value, children }: Readonly<{ value: string; children: ReactNode }>) {
  return (
    <p className="text-caption text-body">
      <b className="text-title font-semibold tabular-nums text-ink">{value}</b> {children}
    </p>
  );
}

const PERMISSION_NAMES: Record<string, string> = {
  'approved-for-location': 'approved for location',
  'denied-interactively-by-user': 'denied by you',
  'denied-no-approval-rule-and-could-not-request-from-user': 'denied, no rule',
};
// Each result keeps its colour whatever its rank; results not named here take the colour of their place.
const PERMISSION_TONES: Record<string, Tone> = {
  'approved-for-location': 'info',
  'approved-for-session': 'success',
  cancelled: 'neutral',
  'denied-interactively-by-user': 'danger',
  'denied-no-approval-rule-and-could-not-request-from-user': 'warning',
};

/** Permission requests: the plain approvals as one bar, the rest magnified below it. */
function Permissions({ c, all }: Readonly<{ c: Counts; all: Counts }>) {
  const total = num(c, 'friction.permission_prompts');
  const approved = num(c, 'permissions.approved');
  const others = entries(c, 'permissions').filter(([name, v]) => name !== 'approved' && v > 0);
  const rest = others.reduce((a, [, v]) => a + v, 0);
  const threads = num(all, 'config.threads');
  const parts = others.map(([name, v]) => ({
    label: PERMISSION_NAMES[name] ?? name.replaceAll('-', ' '),
    value: v,
    valueText: fmt(v),
    tone: PERMISSION_TONES[name],
  }));
  return (
    <Card title="Permission requests">
      <Headline value={fmt(approved)}>
        of {fmt(total)} approved without you · {pct(approved, total, 2)}
      </Headline>
      {rest > 0 && <Shares parts={parts} title={`The other ${fmt(rest)}`} />}
      <p className="text-caption text-muted">
        Waits: median {c.get('approvals.wait_median_s') ?? '–'} s, 9 of 10 within {c.get('approvals.wait_p90_s') ?? '–'}{' '}
        s, total {fmt(num(c, 'approvals.wait_total_s') / 3600, 1)} h.
        {threads > 0 && num(all, 'config.threads_yolo') === threads && ` All ${fmt(threads)} threads use Allow all.`}
      </p>
    </Card>
  );
}

function WorkView({ c, all }: Readonly<{ c: Counts; all: Counts }>) {
  return (
    <div className="@container flex flex-col gap-5">
      <Card title={`${fmt(num(c, 'work.tool_calls'))} tool calls`}>
        <ToolFlow c={c} />
      </Card>
      <div className="grid gap-5 @lg:grid-cols-2">
        <TurnTime c={c} />
        <Permissions c={c} all={all} />
      </div>
    </div>
  );
}

const WHO = ['user', 'subagent', 'other'] as const;

/** AI credits by who started the call: user, subagent, other, as parts of the total. */
function CostShares({ c }: Readonly<{ c: Counts }>) {
  const total = num(c, 'tokens.total_ai_units');
  const parts = WHO.map((who) => {
    const v = num(c, `tokens.${who}_ai_units`);
    return {
      label: who,
      value: v,
      valueText: fmt(v),
      title: `${who}: ${fmt(v)} AI credits over ${fmt(num(c, `tokens.${who}_calls`))} calls`,
    };
  });
  return (
    <Card title="AI credits, by who started the call">
      <Headline value={fmt(total)}>AI credits in total</Headline>
      <Shares parts={parts} label={`${fmt(total)} AI credits`} />
      <p className="text-caption text-muted">
        As Copilot reports them. Calls of your own models use none. Per call:{' '}
        {WHO.map(
          (who) => `${who} ${fmt(num(c, `tokens.${who}_ai_units`) / Math.max(1, num(c, `tokens.${who}_calls`)), 2)}`,
        ).join(' · ')}
        .
      </p>
    </Card>
  );
}

const CACHE_KEY = [
  { label: 'read from cache', tone: 'info' },
  { label: 'fresh', tone: 'neutral' },
] as const;

/** Input tokens per group (bar length), each split into read-from-cache and fresh. */
function CacheShares({ c }: Readonly<{ c: Counts }>) {
  const groups = WHO.map((who) => ({
    who,
    input: num(c, `tokens.${who}_input`),
    cached: num(c, `tokens.${who}_cache_read`),
  })).filter((g) => g.input > 0);
  return (
    <Card title="Input tokens, cached or fresh">
      <Headline value={pct(num(c, 'tokens.total_cache_read'), num(c, 'tokens.total_input'), 0)}>
        of input tokens read from cache
      </Headline>
      <BarRows
        rows={groups.map((g) => ({
          name: g.who,
          parts: [
            { ...CACHE_KEY[0], value: g.cached },
            { ...CACHE_KEY[1], value: g.input - g.cached },
          ],
          words: `${fmt(g.input / 1e6, g.input < 1e7 ? 1 : 0)}M · ${pct(g.cached, g.input, 0)} cached`,
          title: `${g.who}: ${fmt(g.input / 1e6, 1)}M input, ${pct(g.cached, g.input, 0)} cached`,
        }))}
      />
      <MeterKey parts={CACHE_KEY} />
      <p className="text-caption text-muted">Bar length is input tokens.</p>
    </Card>
  );
}

const MODEL_TONES: Tone[] = ['info', 'success', 'warning'];

/** Model calls, or their AI credits, as one strip: the three biggest models of all time in colour, the rest grey. */
function ModelStrip({ c, all, cost = false }: Readonly<{ c: Counts; all: Counts; cost?: boolean }>) {
  const models = entries(c, cost ? 'model_ai_units' : 'model_calls').filter(([, v]) => v > 0);
  // Colour by the all-time rank, so a model keeps its colour when the window changes.
  const ranked = entries(all, 'model_calls').map(([name]) => name);
  const total = models.reduce((a, [, v]) => a + v, 0);
  if (!total) return null;
  const parts = models.map(([name, v]) => ({
    label: name,
    value: v,
    valueText: `${fmt(v)} · ${pct(v, total, 0)}`,
    tone: MODEL_TONES[ranked.indexOf(name)] ?? 'neutral',
  }));
  return (
    <Card title={cost ? `${fmt(total)} AI credits, by model` : `${fmt(total)} model calls, by model`}>
      <Shares parts={parts} label={cost ? 'AI credits by model' : 'Model calls by model'} />
      {!cost && <p className="text-caption text-muted">Changed by hand {fmt(num(c, 'model_changes.model_picker'))}</p>}
    </Card>
  );
}

function SpendView({ c, all }: Readonly<{ c: Counts; all: Counts }>) {
  return (
    <div className="@container flex flex-col gap-5">
      <div className="grid gap-5 @lg:grid-cols-2">
        <CostShares c={c} />
        <CacheShares c={c} />
      </div>
      <ModelStrip c={c} all={all} />
      <ModelStrip c={c} all={all} cost />
      <p className="text-caption text-muted">
        “other” is calls the CLI gave no initiator; its documentation says that marks user-initiated calls.
      </p>
    </div>
  );
}

/** Every key, grouped by prefix, with a thin bar under each number scaled within its group. */
function EveryCounter({ list, allTime }: Readonly<{ list: Stat[]; allTime: Set<string> }>) {
  const groups = new Map<string, { name: string; value: string }[]>();
  for (const { key, value } of list) {
    if (key.startsWith('scan.')) continue;
    const dot = key.indexOf('.');
    const group = key.slice(0, dot);
    groups.set(group, [...(groups.get(group) ?? []), { name: key.slice(dot + 1), value }]);
  }
  return (
    // Columns, not a grid: each column fills the height it is given before the next starts, so the list spreads across
    // the screen and scrolls sideways, never down. A group runs on into the next column; its heading stays with its rows.
    <div className="min-h-64 flex-1 columns-[10rem] gap-x-4 overflow-x-auto overflow-y-hidden [column-fill:auto]">
      {[...groups].map(([group, rows]) => {
        const max = Math.max(0, ...rows.map((r) => Number(r.value) || 0));
        return (
          <section key={group} aria-labelledby={`session-stats-${group}`} className="mb-3 flex min-w-0 flex-col">
            <NdHeading level={3} size="caption" id={`session-stats-${group}`} className="break-after-avoid">
              {group}
              {allTime.has(group) && ' · all time'}
            </NdHeading>
            <dl className="flex flex-col">
              {rows.map((row) => (
                <div
                  key={row.name}
                  className="flex break-inside-avoid flex-wrap items-baseline gap-x-2 text-caption leading-[1.35]"
                >
                  <dt className="min-w-0 flex-1 font-mono text-meta break-words text-body">{breakable(row.name)}</dt>
                  <dd className="font-medium text-ink tabular-nums">{row.value}</dd>
                  {max > 0 && (
                    <Meter
                      aria-hidden="true"
                      label={row.name}
                      size="small"
                      value={Number(row.value) || 0}
                      max={max}
                      className="-mt-0.5 mb-0.5 w-full"
                    />
                  )}
                </div>
              ))}
            </dl>
          </section>
        );
      })}
    </div>
  );
}

/**
 * Settings → Session stats: counts over every Copilot session journal on the server, drawn as charts on Work and Spend
 * and listed whole on Every counter, which opens over the whole screen: its columns need the width the Settings page
 * does not have. Work and Spend each fit one 14-inch laptop screen for a screenshot. Last 7 days swaps in
 * the journal counts of that window; uam's own counts and the configuration have no window. The page shows the last
 * scan as stored; the server scans again in the background when that is over an hour old or on Scan again, reading only
 * the sessions that changed, and the page asks again until the new counts are in.
 */
export function SessionStatsSettings() {
  const api = useApi();
  const [stats, setStats] = useState<SessionStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [startingScan, setStartingScan] = useState(false);
  const [view, setView] = useState('work');
  // Every counter is shown over the screen; closing it returns to the chart view it was opened from.
  const [every, setEvery] = useState(false);
  const [range, setRange] = useState('all');
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const load = useCallback(
    (scan = false) =>
      api.sessionStats(scan).then(
        (s) => {
          if (!mounted.current) return;
          setStats(s);
          setError(s.error ?? null);
        },
        (e: unknown) => {
          if (mounted.current) setError(describeError(e));
        },
      ),
    [api],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const serverScanning = stats?.scanning ?? false;
  const scanning = serverScanning || startingScan;
  // While the server reports an active scan, keep asking even if one poll fails transiently.
  useEffect(() => {
    if (!serverScanning) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      timer = setTimeout(() => {
        void load().finally(() => {
          if (active) schedule();
        });
      }, 2000);
    };
    schedule();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [serverScanning, load]);
  const [copied, copy] = useCopied();
  const [codes, setCodes] = useState(false);
  if (!stats?.stats.length)
    return error && !scanning ? (
      <Note tone="error" role="alert">
        Could not read the sessions: {error}
      </Note>
    ) : (
      <Skeleton label="Reading every session…" rows={4} />
    );
  const all: Counts = new Map(stats.stats.map((s) => [s.key, s.value]));
  const recent = range === 'recent' && stats.recent ? stats.recent : null;
  const c: Counts = recent ? new Map(recent.map((s) => [s.key, s.value])) : all;
  // uam's counts and the configuration have no window: Every counter keeps their all-time rows.
  const allTime = new Set(['uam', 'actions', 'config']);
  const list = recent
    ? [
        ...recent.filter((s) => !s.key.startsWith('scan.')),
        ...stats.stats.filter((s) => allTime.has(s.key.slice(0, s.key.indexOf('.')))),
      ]
    : stats.stats;
  const body = (
    <div className={cn('flex flex-col gap-4', every && 'h-full')}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="flex min-w-0 flex-1 basis-full flex-col text-caption text-muted sm:basis-60">
          <span className="truncate font-mono">{stats.path}</span>
          <span className="tabular-nums">
            Scanned {all.get('scan.at')?.replace('T', ' ').replace('Z', ' UTC')}
            {all.has('scan.journals') &&
              ` · read ${all.get('scan.journals_read')} of ${all.get('scan.journals')} sessions`}
            {all.get('scan.skipped') !== '0' && ` · ${all.get('scan.skipped')} unreadable lines skipped`}
            {scanning && ' · scanning again…'}
          </span>
        </span>
        <Button
          size="sm"
          variant="secondary"
          disabled={scanning}
          onClick={() => {
            setStartingScan(true);
            void load(true).finally(() => {
              if (mounted.current) setStartingScan(false);
            });
          }}
        >
          {scanning ? <Spinner /> : <RefreshCw aria-hidden="true" />}
          Scan again
        </Button>
        {/* The same key=value lines as the file, for pasting where the file cannot go. */}
        <Button size="sm" variant="secondary" onClick={() => copy(lines(stats))}>
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => setCodes(true)}>
          <QrCode aria-hidden="true" />
          QR codes
        </Button>
        {codes && (
          <Suspense>
            <StatsCodes lines={lines(stats)} onClose={() => setCodes(false)} />
          </Suspense>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2.5 sm:gap-3">
        <Segmented
          aria-label="View"
          className="max-sm:w-full"
          value={every ? 'every' : view}
          onValueChange={(v) => {
            setEvery(v === 'every');
            if (v !== 'every') setView(v);
          }}
          items={[
            { value: 'work', label: 'Work' },
            { value: 'spend', label: 'Spend' },
            { value: 'every', label: 'Every counter' },
          ]}
          wide="phone"
        />
        {stats.recent && (
          <Segmented
            aria-label="Window"
            className="max-sm:w-full"
            value={range}
            onValueChange={setRange}
            items={[
              { value: 'recent', label: 'Last 7 days' },
              { value: 'all', label: 'All time' },
            ]}
            wide="phone"
          />
        )}
      </div>
      {error && (
        <Note tone="error" role="alert">
          {error}
        </Note>
      )}
      {recent && !num(c, 'sessions.total') ? (
        <Note>No session has events from the last 7 days.</Note>
      ) : every ? (
        <EveryCounter list={list} allTime={recent ? allTime : new Set()} />
      ) : view === 'work' ? (
        <WorkView c={c} all={all} />
      ) : (
        <SpendView c={c} all={all} />
      )}
    </div>
  );
  if (!every) return body;
  return (
    <Dialog open onOpenChange={(open) => setEvery(open)} title="Session stats" size="full">
      {body}
    </Dialog>
  );
}

export function SessionStatsPage() {
  return (
    <Section
      id="session-stats"
      title="Session stats"
      help="Counts from every Copilot session on this server: prompts, turns, tools, stops, failures and permission prompts. No prompt or reply text is read into it. To share it from a computer that lets no file out, take a picture of the QR codes."
    >
      <SessionStatsSettings />
    </Section>
  );
}
