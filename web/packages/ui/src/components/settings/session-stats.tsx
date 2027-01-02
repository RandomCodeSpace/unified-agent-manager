// Session stats: counts over every Copilot session of the server, as charts and as a list.
import {
  CheckIcon,
  CopyIcon,
  Heading as NdHeading,
  Meter,
  MeterKey,
  RefreshIcon,
  ShareMeter,
  Table,
  type Tone,
} from '@nodaic/ui';
import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useApi } from '../../ApiContext';
import { describeError, type SessionStats } from '../../api';
import { useCopied } from '../../lib/clipboard';
import { fullNumber } from '../../lib/cost';
import { lazyAgain } from '../../lib/lazyAgain';
import { Note, Skeleton } from '../common';
import { Button } from '../ui/button';
import { Segmented } from '../ui/segmented';
import { Page, Refusal } from './parts';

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
    : fullNumber(Math.round(v));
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

/** `info`: how to read it, behind an info icon after the title. */
function Card({
  title,
  info,
  children,
  className,
}: Readonly<{ title: string; info?: string; children: ReactNode; className?: string }>) {
  return (
    <section aria-label={title} className={`flex min-w-0 flex-col gap-2 ${className ?? ''}`}>
      <NdHeading level={2} size="s" info={info}>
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
        <ShareMeter tone="neutral" label={label} valueText="" parts={parts} />
      ) : (
        <ShareMeter tone="neutral" decorative parts={parts} title={title} />
      )}
      <MeterKey tone="neutral" parts={parts} />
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
          <ShareMeter decorative tone="neutral" parts={r.parts} whole={max} />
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
    { label: 'Succeeded', value: calls - failures, tone: 'neutral' },
    { label: 'Failed', value: failures, tone: 'danger' },
  ];
  const rows = [...named, rest].filter((t) => t.calls > 0);
  const whole = Math.max(...rows.map((t) => t.calls));
  return (
    <Table
      size="small"
      plain
      caption={`${fmt(total)} tool calls, ${fmt(failed)} failed`}
      rows={rows}
      rowKey={(r) => r.name}
      columns={[
        { key: 'tool', header: 'Tool', cell: (t) => breakable(t.name), sum: 'All tools' },
        {
          key: 'meter',
          header: (
            <MeterKey
              parts={outcome(total, failed).map((p) => ({ ...p, title: `${fmt(p.value)} · ${pct(p.value, total)}` }))}
            />
          ),
          meter: true,
          cell: (t) => (
            <ShareMeter
              decorative
              title={`${t.name}: ${fmt(t.calls)} calls, ${fmt(t.failed)} failed (${pct(t.failed, t.calls)})`}
              parts={outcome(t.calls, t.failed)}
              whole={whole}
            />
          ),
        },
        { key: 'calls', header: 'Calls', numeric: true, cell: (t) => fmt(t.calls), sum: fmt(total) },
        { key: 'failed', header: 'Failed', numeric: true, cell: (t) => fmt(t.failed), sum: fmt(failed) },
        {
          key: 'rate',
          header: 'Part that failed',
          numeric: true,
          cell: (t) => pct(t.failed, t.calls),
          sum: pct(failed, total),
        },
      ]}
    />
  );
}

/** Median and p90 of the first token and of a whole turn on one seconds scale. */
function TurnTime({ c }: Readonly<{ c: Counts }>) {
  const rows = [
    {
      label: 'First token',
      p50: num(c, 'models.ttfb_median_ms') / 1000,
      p90: num(c, 'models.ttfb_p90_ms') / 1000,
    },
    {
      label: 'Whole turn',
      p50: num(c, 'turns.median_s'),
      p90: num(c, 'turns.p90_s'),
    },
  ] as const;
  const max = Math.max(1, ...rows.map((r) => r.p90));
  const share = rows[1].p50 ? Math.round((rows[0].p50 * 100) / rows[1].p50) : 0;
  return (
    <Card title="Time of a turn">
      <Table
        size="small"
        plain
        caption="Turn time"
        rows={rows}
        rowKey={(r) => r.label}
        columns={[
          { key: 'step', header: 'Step', cell: (r) => r.label },
          {
            key: 'meter',
            header: 'Time',
            meter: true,
            cell: (r) => (
              <ShareMeter
                decorative
                whole={max}
                tone="neutral"
                parts={[
                  { label: 'Half under', value: r.p50 },
                  { label: '9 of 10 under', value: Math.max(0, r.p90 - r.p50) },
                ]}
              />
            ),
          },
          { key: 'median', numeric: true, header: 'Half under', cell: (r) => `${fmt(r.p50, 1)} s` },
          { key: 'p90', numeric: true, header: '9 of 10 under', cell: (r) => `${fmt(r.p90, 1)} s` },
        ]}
      />
      <p className="text-caption text-muted">
        {share ? (
          <>
            Waiting for the first token is <b className="font-medium text-ink">{share}%</b> of a median turn.{' '}
          </>
        ) : null}
        Median {num(c, 'turns.per_prompt_median')} turns per prompt, {num(c, 'turns.tool_calls_median')} tool call per
        turn.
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
  approved: 'Approved without you',
  'approved-for-location': 'Approved for location',
  'approved-for-session': 'Approved for session',
  cancelled: 'Cancelled',
  'denied-interactively-by-user': 'Denied by you',
  'denied-no-approval-rule-and-could-not-request-from-user': 'Denied, no rule',
};

function Permissions({ c, all }: Readonly<{ c: Counts; all: Counts }>) {
  const total = num(c, 'friction.permission_prompts');
  const threads = num(all, 'config.threads');
  const rows = entries(c, 'permissions')
    .filter(([, v]) => v > 0)
    .map(([name, count]) => ({ name: PERMISSION_NAMES[name] ?? name.replaceAll('-', ' '), count }));
  const other = total - rows.reduce((n, r) => n + r.count, 0);
  if (other > 0) rows.push({ name: 'Other', count: other });
  return (
    <Card title={`${fmt(total)} permission requests`}>
      <Table
        plain
        size="small"
        caption="Permission requests"
        rows={rows}
        rowKey={(r) => r.name}
        columns={[
          { key: 'result', header: 'Result', cell: (r) => r.name },
          { key: 'count', header: 'Requests', numeric: true, cell: (r) => fmt(r.count) },
          { key: 'share', header: 'Share', numeric: true, cell: (r) => pct(r.count, total) },
        ]}
      />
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
      <div className="grid gap-5 @2xl:grid-cols-[1.4fr_1fr]">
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
    <Card
      title="AI credits, by who started the call"
      info="As Copilot reports them. Calls of your own models use none. “other” is calls the CLI gave no initiator; its documentation says that marks user-initiated calls."
    >
      <Headline value={fmt(total)}>AI credits in total</Headline>
      <Shares parts={parts} label={`${fmt(total)} AI credits`} />
      <p className="text-caption text-muted">
        Per call:{' '}
        {WHO.map(
          (who) => `${who} ${fmt(num(c, `tokens.${who}_ai_units`) / Math.max(1, num(c, `tokens.${who}_calls`)), 2)}`,
        ).join(' · ')}
        .
      </p>
    </Card>
  );
}

const CACHE_KEY = [{ label: 'read from cache' }, { label: 'fresh' }];

/** Input tokens per group (bar length), each split into read-from-cache and fresh. */
function CacheShares({ c }: Readonly<{ c: Counts }>) {
  const groups = WHO.map((who) => ({
    who,
    input: num(c, `tokens.${who}_input`),
    cached: num(c, `tokens.${who}_cache_read`),
  })).filter((g) => g.input > 0);
  return (
    <Card title="Input tokens, cached or fresh" info="Bar length is input tokens.">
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
      <MeterKey tone="neutral" parts={CACHE_KEY} />
    </Card>
  );
}

function ModelStrip({ c, cost = false }: Readonly<{ c: Counts; cost?: boolean }>) {
  const models = entries(c, cost ? 'model_ai_units' : 'model_calls').filter(([, v]) => v > 0);
  const total = models.reduce((a, [, v]) => a + v, 0);
  if (!total) return null;
  const parts = models.map(([name, v]) => ({
    label: name,
    value: v,
    valueText: `${fmt(v)} · ${pct(v, total, 0)}`,
  }));
  return (
    <Card title={cost ? `${fmt(total)} AI credits, by model` : `${fmt(total)} model calls, by model`}>
      <Shares parts={parts} label={cost ? 'AI credits by model' : 'Model calls by model'} />
      {!cost && <p className="text-caption text-muted">Changed by hand {fmt(num(c, 'model_changes.model_picker'))}</p>}
    </Card>
  );
}

function SpendView({ c }: Readonly<{ c: Counts }>) {
  return (
    <div className="@container flex flex-col gap-5">
      <div className="grid gap-5 @lg:grid-cols-2">
        <CostShares c={c} />
        <CacheShares c={c} />
      </div>
      <ModelStrip c={c} />
      <ModelStrip c={c} cost />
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
    // Columns, not a grid: a group runs on into the next one, and its heading stays with its rows.
    <div className="columns-[14rem] gap-x-6">
      {[...groups].map(([group, rows]) => {
        const max = Math.max(0, ...rows.map((r) => Number(r.value) || 0));
        return (
          <section key={group} aria-labelledby={`session-stats-${group}`} className="mb-3 flex min-w-0 flex-col">
            <NdHeading level={2} size="caption" id={`session-stats-${group}`} className="break-after-avoid">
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
                      tone="neutral"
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
 * Last 7 days swaps in the counts of that window; UAM's own counts and the configuration have none. The page shows the
 * last scan as stored; the server scans again in the background when that is over an hour old or on Scan again, reading
 * only the sessions that changed, and the page asks again until the new counts are in.
 */
export function SessionStatsPage() {
  const api = useApi();
  const [stats, setStats] = useState<SessionStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [startingScan, setStartingScan] = useState(false);
  const [view, setView] = useState('work');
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
  function scan() {
    setStartingScan(true);
    void load(true).finally(() => mounted.current && setStartingScan(false));
  }
  const [copied, copy] = useCopied();
  const [codes, setCodes] = useState(false);
  const codesButton = useRef<HTMLButtonElement>(null);
  if (!stats?.stats.length)
    return (
      <Page>
        {error && !scanning ? (
          <Refusal text={`Could not read the sessions: ${error}`} again={scan} />
        ) : (
          <Skeleton label="Reading every session…" rows={4} />
        )}
      </Page>
    );
  if (codes) {
    const back = () => {
      flushSync(() => setCodes(false));
      codesButton.current?.focus();
    };
    return (
      <Suspense
        fallback={
          <Page part="QR codes">
            <Skeleton label="Making the codes…" rows={4} />
          </Page>
        }
      >
        <StatsCodes lines={lines(stats)} onClose={back} />
      </Suspense>
    );
  }
  const all: Counts = new Map(stats.stats.map((s) => [s.key, s.value]));
  const recent = range === 'recent' && stats.recent ? stats.recent : null;
  const c: Counts = recent ? new Map(recent.map((s) => [s.key, s.value])) : all;
  // UAM's counts and the configuration have no window: Every counter keeps their all-time rows.
  const allTime = new Set(['uam', 'actions', 'config']);
  const list = recent
    ? [
        ...recent.filter((s) => !s.key.startsWith('scan.')),
        ...stats.stats.filter((s) => allTime.has(s.key.slice(0, s.key.indexOf('.')))),
      ]
    : stats.stats;
  let body = <WorkView c={c} all={all} />;
  if (recent && !num(c, 'sessions.total')) body = <Note>No session has events from the last 7 days.</Note>;
  else if (view === 'every') body = <EveryCounter list={list} allTime={recent ? allTime : new Set()} />;
  else if (view === 'spend') body = <SpendView c={c} />;
  return (
    <Page
      tools={
        <>
          <Button size="sm" variant="secondary" loading={scanning} onClick={scan}>
            <RefreshIcon />
            Scan again
          </Button>
          {/* The same key=value lines as the file, for pasting where the file cannot go. */}
          <Button size="sm" variant="secondary" onClick={() => copy(lines(stats))}>
            {copied ? <CheckIcon /> : <CopyIcon />}
            {copied ? 'Copied' : 'Copy'}
          </Button>
          <Button ref={codesButton} size="sm" variant="secondary" onClick={() => setCodes(true)}>
            QR codes
          </Button>
        </>
      }
    >
      <p className="pt-2 text-caption text-muted [overflow-wrap:anywhere]">
        {all.has('scan.journals_read') && all.has('scan.journals') && (
          <strong className="text-ink">
            {all.get('scan.journals_read')} of {all.get('scan.journals')} sessions read on the last scan.{' '}
          </strong>
        )}
        {all.has('scan.at') && `Scanned ${all.get('scan.at')?.replace('T', ' ').replace('Z', ' UTC')}, from `}
        <span>{stats.path}</span>
        {num(all, 'scan.skipped') > 0 && `, ${all.get('scan.skipped')} unreadable lines skipped`}
        {scanning && ', scanning again…'}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <Segmented
          aria-label="View"
          value={view}
          onValueChange={setView}
          items={[
            { value: 'work', label: 'Work' },
            { value: 'spend', label: 'Spend' },
            { value: 'every', label: 'Every counter' },
          ]}
        />
        {stats.recent && (
          <Segmented
            aria-label="Window"
            value={range}
            onValueChange={setRange}
            items={[
              { value: 'recent', label: 'Last 7 days' },
              { value: 'all', label: 'All time' },
            ]}
          />
        )}
      </div>
      {error && <Refusal text={error} />}
      {/* The switches stay, and the report scrolls. On a phone the page scrolls as one. */}
      <div
        data-lists=""
        className="flex min-w-0 flex-col gap-3 pb-6 *:shrink-0 min-[821px]:-mx-6 min-[821px]:min-h-0 min-[821px]:flex-[1_0_18rem] min-[821px]:overflow-x-hidden min-[821px]:overflow-y-auto min-[821px]:overscroll-contain min-[821px]:px-6"
      >
        {body}
      </div>
    </Page>
  );
}
