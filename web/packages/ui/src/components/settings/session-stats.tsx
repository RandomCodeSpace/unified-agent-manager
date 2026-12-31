// Session stats: counts over every Copilot session of the server, as charts and as a list.
import {
  CheckIcon,
  CopyIcon,
  DescriptionList,
  ForecastMeter,
  Heading,
  Meter,
  MeterKey,
  RefreshIcon,
  SettingGroup,
  ShareMeter,
  type Tone,
} from '@nodaic/ui';
import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type SessionStats } from '../../api';
import { useCopied } from '../../lib/clipboard';
import { formatCount } from '../../lib/cost';
import { lazyAgain } from '../../lib/lazyAgain';
import { Skeleton } from '../common';
import { Button } from '../ui/button';
import { Segmented } from '../ui/segmented';
import { Page, Refusal, Said } from './parts';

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
    <div className="grid grid-cols-[minmax(0,7rem)_minmax(2rem,1fr)_auto] items-center gap-x-3 gap-y-0.5 py-1">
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

/** Each tool with its failures: the tools with a failure count, the rest as other tools. */
function ToolCalls({ c, aside }: Readonly<{ c: Counts; aside: ReactNode }>) {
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
  return (
    <SettingGroup
      title={`${fmt(total)} tool calls`}
      detail={total ? `${fmt(total - failed)} succeeded, ${fmt(failed)} failed (${pct(failed, total)})` : undefined}
      aside={aside}
    >
      <BarRows
        rows={[...named, rest]
          .filter((t) => t.calls > 0)
          .map((t) => ({
            name: t.name,
            parts: [
              // Quiet, so that the failures are the part that the eye finds.
              { label: 'succeeded', value: t.calls - t.failed, tone: 'neutral' },
              { label: 'failed', value: t.failed, tone: 'danger' },
            ],
            words: `${fmt(t.calls)}, ${pct(t.failed, t.calls)} failed`,
            title: `${t.name}: ${fmt(t.calls)} calls, ${fmt(t.failed)} failed (${pct(t.failed, t.calls)})`,
          }))}
      />
    </SettingGroup>
  );
}

/** The first token and a whole turn on one seconds scale: the median, and the time that 9 of 10 stay below. */
function TurnTime({ c }: Readonly<{ c: Counts }>) {
  const rows = [
    {
      label: 'First token',
      p50: num(c, 'models.ttfb_median_ms') / 1000,
      p90: num(c, 'models.ttfb_p90_ms') / 1000,
    },
    { label: 'Whole turn', p50: num(c, 'turns.median_s'), p90: num(c, 'turns.p90_s') },
  ] as const;
  // A long p90 tail would flatten the medians: the scale stops at 5× the larger median.
  const max = Math.max(1, Math.min(Math.max(...rows.map((r) => r.p90)), 5 * Math.max(...rows.map((r) => r.p50))));
  const share = rows[1].p50 ? Math.round((rows[0].p50 * 100) / rows[1].p50) : 0;
  return (
    <SettingGroup title="Turn time">
      <div className="grid grid-cols-[minmax(0,7rem)_minmax(2rem,1fr)_auto] items-center gap-x-3 gap-y-0.5 py-1">
        {rows.map((r) => (
          <div
            key={r.label}
            className="contents"
            title={`${r.label}: median ${fmt(r.p50, 1)} s, 9 of 10 within ${fmt(r.p90, 1)} s`}
          >
            <span className="text-caption text-ink">{r.label}</span>
            <ForecastMeter decorative tone="info" used={r.p50} forecast={r.p90} max={max} className="w-full" />
            <span className="text-caption whitespace-nowrap text-muted tabular-nums">
              {fmt(r.p50, 1)} s, slow {fmt(r.p90, 1)} s
            </span>
          </div>
        ))}
      </div>
      <Said>
        Slow: 9 of 10 were faster.{share ? ` The first token takes ${share}% of a median turn.` : ''} Median{' '}
        {num(c, 'turns.per_prompt_median')} turns for a prompt, {num(c, 'turns.tool_calls_median')} tool calls in a
        turn.
      </Said>
    </SettingGroup>
  );
}

const PERMISSION_NAMES: Record<string, string> = {
  'approved-for-location': 'Approved for location',
  'approved-for-session': 'Approved for session',
  cancelled: 'Cancelled',
  'denied-interactively-by-user': 'Denied by you',
  'denied-no-approval-rule-and-could-not-request-from-user': 'Denied, no rule',
};

/** Permission requests: the plain approvals in the title line, the other results as a list. */
function Permissions({ c, all }: Readonly<{ c: Counts; all: Counts }>) {
  const total = num(c, 'friction.permission_prompts');
  const approved = num(c, 'permissions.approved');
  const others = entries(c, 'permissions').filter(([name, v]) => name !== 'approved' && v > 0);
  const threads = num(all, 'config.threads');
  return (
    <SettingGroup
      title={`${fmt(total)} permission requests`}
      detail={`${fmt(approved)} were approved without you (${pct(approved, total)})`}
    >
      {others.length > 0 && (
        <DescriptionList
          compact
          className="py-1"
          items={others.map(([name, v]) => ({
            key: name,
            label: PERMISSION_NAMES[name] ?? name.replaceAll('-', ' '),
            value: fmt(v),
          }))}
        />
      )}
      <Said>
        Waits: median {c.get('approvals.wait_median_s') ?? '–'} s, 9 of 10 within {c.get('approvals.wait_p90_s') ?? '–'}{' '}
        s, together {fmt(num(c, 'approvals.wait_total_s') / 3600, 1)} h.
        {threads > 0 && num(all, 'config.threads_yolo') === threads && ` All ${fmt(threads)} threads use Allow all.`}
      </Said>
    </SettingGroup>
  );
}

const WHO = ['user', 'subagent', 'other'] as const;

/** AI credits by who started the call: user, subagent, other, as parts of the total. */
function CostShares({ c, aside }: Readonly<{ c: Counts; aside: ReactNode }>) {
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
    <SettingGroup title={`${fmt(total)} AI credits`} detail="By who started the call" aside={aside}>
      <Shares parts={parts} label={`${fmt(total)} AI credits`} />
      <Said>
        As Copilot reports them. Calls of your own models use none. For one call:{' '}
        {WHO.map(
          (who) => `${who} ${fmt(num(c, `tokens.${who}_ai_units`) / Math.max(1, num(c, `tokens.${who}_calls`)), 2)}`,
        ).join(', ')}
        . “other” is calls the CLI gave no initiator; its documentation says that marks user-initiated calls.
      </Said>
    </SettingGroup>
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
    <SettingGroup
      title="Input tokens"
      detail={`${pct(num(c, 'tokens.total_cache_read'), num(c, 'tokens.total_input'), 0)} read from cache`}
    >
      <BarRows
        rows={groups.map((g) => ({
          name: g.who,
          parts: [
            { ...CACHE_KEY[0], value: g.cached },
            { ...CACHE_KEY[1], value: g.input - g.cached },
          ],
          words: `${fmt(g.input / 1e6, g.input < 1e7 ? 1 : 0)}M, ${pct(g.cached, g.input, 0)} cached`,
          title: `${g.who}: ${fmt(g.input / 1e6, 1)}M input, ${pct(g.cached, g.input, 0)} cached`,
        }))}
      />
      <MeterKey parts={CACHE_KEY} />
    </SettingGroup>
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
    valueText: `${fmt(v)}, ${pct(v, total, 0)}`,
    tone: MODEL_TONES[ranked.indexOf(name)] ?? 'neutral',
  }));
  return (
    <SettingGroup
      title={cost ? 'AI credits by model' : `${fmt(total)} model calls`}
      detail={cost ? undefined : `By model. You changed the model ${fmt(num(c, 'model_changes.model_picker'))} times.`}
    >
      <Shares parts={parts} label={cost ? 'AI credits by model' : 'Model calls by model'} />
    </SettingGroup>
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
    <div className="columns-[14rem] gap-x-6 py-2">
      {[...groups].map(([group, rows]) => {
        const max = Math.max(0, ...rows.map((r) => Number(r.value) || 0));
        return (
          <section key={group} aria-labelledby={`session-stats-${group}`} className="mb-3 flex min-w-0 flex-col">
            <Heading level={3} size="caption" id={`session-stats-${group}`} className="break-after-avoid">
              {group}
              {allTime.has(group) && ', all time'}
            </Heading>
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
      timer = setTimeout(() => void load().finally(() => active && schedule()), 2000);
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
  const read = scanning
    ? 'Scanning…'
    : all.has('scan.journals') && `Read ${all.get('scan.journals_read')} of ${all.get('scan.journals')} sessions`;
  const skipped = all.get('scan.skipped');
  const choose = (
    <div className="flex flex-wrap gap-2 @max-[40rem]/nd-settings:w-full">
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
  );
  let body = (
    <>
      <ToolCalls c={c} aside={choose} />
      <TurnTime c={c} />
      <Permissions c={c} all={all} />
    </>
  );
  if (recent && !num(c, 'sessions.total'))
    body = (
      <SettingGroup title="Last 7 days" aside={choose}>
        <Said>No session has events from the last 7 days.</Said>
      </SettingGroup>
    );
  else if (view === 'every')
    body = (
      <SettingGroup title="Every counter" aside={choose}>
        <EveryCounter list={list} allTime={recent ? allTime : new Set()} />
      </SettingGroup>
    );
  else if (view === 'spend')
    body = (
      <>
        <CostShares c={c} aside={choose} />
        <CacheShares c={c} />
        <ModelStrip c={c} all={all} />
        <ModelStrip c={c} all={all} cost />
      </>
    );
  return (
    <Page
      tools={
        <>
          {read && (
            <span role="status" className="text-caption text-muted tabular-nums">
              {read}
            </span>
          )}
          <Button size="sm" variant="secondary" loading={scanning} onClick={scan}>
            <RefreshIcon />
            Scan again
          </Button>
          {/* The same key=value lines as the file, for pasting where the file cannot go. */}
          <Button size="sm" variant="secondary" onClick={() => copy(lines(stats))}>
            {copied ? <CheckIcon /> : <CopyIcon />}
            {copied ? 'Copied' : 'Copy'}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setCodes(true)}>
            QR codes
          </Button>
        </>
      }
    >
      {codes && (
        <Suspense>
          <StatsCodes lines={lines(stats)} onClose={() => setCodes(false)} />
        </Suspense>
      )}
      {error && <Refusal text={error} />}
      {body}
      <Said>
        Counts from every Copilot session on this server, scanned{' '}
        {all.get('scan.at')?.replace('T', ' ').replace('Z', ' UTC')}
        {skipped && skipped !== '0' && `, ${skipped} unreadable lines skipped`}. No text of a prompt or a reply is in
        them. They are in <span className="font-mono">{stats.path}</span>. To take them from a computer that lets no
        file out, take a picture of the QR codes.
      </Said>
    </Page>
  );
}
