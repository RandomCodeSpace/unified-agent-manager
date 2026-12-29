import { Check, Copy, QrCode, RefreshCw } from 'lucide-react';
import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type SessionStats } from '../../api';
import { useCopied } from '../../lib/clipboard';
import { formatCount } from '../../lib/cost';
import { cn } from '../../lib/cn';
import { Note, Skeleton } from '../common';
import { Button } from '../ui/button';
import { Dialog } from '../ui/dialog';
import { Segmented } from '../ui/segmented';
import { Section } from './parts';
import { lazyAgain } from '../../lib/lazyAgain';

const StatsCodes = lazyAgain(() => import('./stats-codes').then((m) => ({ default: m.StatsCodes })));

/** A key that may wrap after each `_` or `-` (wbr: copied text stays the key). */
function breakable(name: string) {
  return name.split(/(?<=[_-])/).flatMap((part, i) => (i ? [<wbr key={i} />, part] : [part]));
}

type Counts = Map<string, string>;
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

/** The element's content width, for charts drawn in real pixels so their text never scales; fallback before the first measure. */
function useWidth(fallback: number) {
  const [width, setWidth] = useState(0);
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width || fallback] as const;
}

function Card({ title, children, className }: Readonly<{ title: string; children: ReactNode; className?: string }>) {
  return (
    <section aria-label={title} className={`flex min-w-0 flex-col gap-2 ${className ?? ''}`}>
      <h3 className="text-eyebrow uppercase text-muted">{title}</h3>
      {children}
    </section>
  );
}

const SANKEY_H = 180;

/** Tool calls flowing from each tool into succeeded and failed: the tools with a failure count, the rest as other tools. */
function ToolFlow({ c }: Readonly<{ c: Counts }>) {
  const [ref, w] = useWidth(545);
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
  const tools = [...named, rest].filter((t) => t.calls > 0);
  if (!total) return <p className="text-caption text-muted">No tool calls.</p>;
  // Each node keeps a label slot so its text fits; on narrow containers (phone) use stacked 2-line slots and tighter margins so bands stay readable.
  const compact = w < 460;
  // The label slots keep their widths and the bands between them narrow, so a phone's card (about 290px) fits whole.
  const svgW = Math.max(w, 260);
  const gap = 6,
    slot = compact ? 34 : 18,
    lw = compact ? 124 : 172,
    rw = compact ? 96 : 112,
    nodeW = 8;
  // Let the chart grow when stacked labels would consume the entire height.
  const available = Math.max(SANKEY_H - gap * (tools.length - 1), tools.length * slot);
  const k0 = available / total;
  const small = tools.filter((t) => t.calls * k0 < slot);
  const k = (available - slot * small.length) / Math.max(1, total - small.reduce((a, t) => a + t.calls, 0));
  const xl = lw,
    xr = svgW - rw - nodeW,
    xm = (xl + nodeW + xr) / 2;
  const band = (y0: number, y1: number, t: number) =>
    `M${xl + nodeW},${y0} C${xm},${y0} ${xm},${y1} ${xr},${y1} L${xr},${y1 + t} C${xm},${y1 + t} ${xm},${y0 + t} ${xl + nodeW},${y0 + t} Z`;
  const okH = (total - failed) * k,
    failY = okH + gap * 2;
  let y = 0,
    okAt = 0,
    failAt = failY;
  const left = tools.map((t) => {
    const h = Math.max(2, t.calls * k),
      top = y,
      okT = (t.calls - t.failed) * k,
      failT = t.failed ? Math.max(1, t.failed * k) : 0;
    y += Math.max(h, slot) + gap;
    const links = [band(top, okAt, okT), failT ? band(top + okT, failAt, failT) : ''];
    okAt += okT;
    failAt += failT;
    return { ...t, top, h, mid: top + Math.max(h, slot) / 2, links };
  });
  const failH = Math.max(2, failAt - failY);
  return (
    <div ref={ref} className="min-w-0 overflow-x-auto">
      <svg
        width={svgW}
        height={Math.max(y, failY + failH + 30)}
        role="img"
        aria-label={`${fmt(total)} tool calls, ${fmt(failed)} failed`}
        className="block overflow-visible"
      >
        {left.map((t) => (
          <g key={t.name}>
            <title>{`${t.name}: ${fmt(t.calls)} calls, ${fmt(t.failed)} failed (${pct(t.failed, t.calls)})`}</title>
            <path d={t.links[0]} className="fill-success/20" />
            {t.links[1] && <path d={t.links[1]} className="fill-error/55" />}
            <rect x={xl} y={t.top} width={nodeW} height={t.h} rx={2} className="fill-ink" />
            {compact || t.h + gap >= 34 ? (
              <>
                <text x={xl - 8} y={t.mid - 3} textAnchor="end" className="fill-ink text-caption">
                  {t.name}
                </text>
                <text x={xl - 8} y={t.mid + 12} textAnchor="end" className="fill-muted text-caption tabular-nums">
                  {fmt(t.calls)} · {pct(t.failed, t.calls)} failed
                </text>
              </>
            ) : (
              <text x={xl - 8} y={t.mid + 4} textAnchor="end" className="fill-ink text-caption tabular-nums">
                {t.name}{' '}
                <tspan className="fill-muted">
                  {fmt(t.calls)} · {pct(t.failed, t.calls)}
                </tspan>
              </text>
            )}
          </g>
        ))}
        <rect x={xr} y={0} width={nodeW} height={Math.max(2, okH)} rx={2} className="fill-success" />
        <rect x={xr} y={failY} width={nodeW} height={failH} rx={2} className="fill-error" />
        <text x={xr + nodeW + 8} y={Math.min(okH / 2, 40) - 3} className="fill-ink text-caption">
          succeeded
        </text>
        <text
          x={xr + nodeW + 8}
          y={Math.min(okH / 2, 40) + 12}
          className="fill-success text-caption font-medium tabular-nums"
        >
          {fmt(total - failed)} · {pct(total - failed, total)}
        </text>
        <text x={xr + nodeW + 8} y={failY + failH / 2 + 1} className="fill-ink text-caption">
          failed
        </text>
        <text
          x={xr + nodeW + 8}
          y={failY + failH / 2 + 16}
          className="fill-error text-caption font-medium tabular-nums"
        >
          {fmt(failed)} · {pct(failed, total)}
        </text>
      </svg>
    </div>
  );
}

/** Median and p90 of the first token and of a whole turn on one seconds scale. */
function TurnTime({ c }: Readonly<{ c: Counts }>) {
  const rows = [
    {
      label: 'first token',
      p50: num(c, 'models.ttfb_median_ms') / 1000,
      p90: num(c, 'models.ttfb_p90_ms') / 1000,
      bar: 'bg-accent',
      band: 'bg-accent-wash',
    },
    {
      label: 'whole turn',
      p50: num(c, 'turns.median_s'),
      p90: num(c, 'turns.p90_s'),
      bar: 'bg-ink',
      band: 'bg-hairline',
    },
  ];
  // A long p90 tail would flatten the medians: the scale stops at 5× the larger median and a clipped band ends in a notch.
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
            <span className="relative h-3.5">
              <span
                className={`absolute inset-y-0 left-0 rounded-xs ${r.band}`}
                style={{ width: `${Math.min(100, (r.p90 * 100) / max)}%` }}
              />
              {r.p90 > max && <span aria-hidden="true" className="absolute inset-y-0 right-1 w-0.5 bg-raised" />}
              <span
                className={`absolute inset-y-1 left-0 rounded-xs ${r.bar}`}
                style={{ width: `${Math.min(100, (r.p50 * 100) / max)}%` }}
              />
            </span>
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

const PERMISSION_NAMES: Record<string, string> = {
  'approved-for-location': 'approved for location',
  'denied-interactively-by-user': 'denied by you',
  'denied-no-approval-rule-and-could-not-request-from-user': 'denied, no rule',
};
// Each result keeps its colour whatever its rank; results not named here are pink.
const PERMISSION_TONES: Record<string, string> = {
  'approved-for-location': 'bg-badge-blue',
  'approved-for-session': 'bg-badge-teal',
  cancelled: 'bg-hairline-strong',
  'denied-interactively-by-user': 'bg-error',
  'denied-no-approval-rule-and-could-not-request-from-user': 'bg-badge-amber',
};
const permissionTone = (name: string) => PERMISSION_TONES[name] ?? 'bg-badge-pink';

/** Permission requests: the plain approvals as one bar, the rest magnified below it. */
function Permissions({ c, all }: Readonly<{ c: Counts; all: Counts }>) {
  const total = num(c, 'friction.permission_prompts');
  const approved = num(c, 'permissions.approved');
  const others = entries(c, 'permissions').filter(([name, v]) => name !== 'approved' && v > 0);
  const rest = others.reduce((a, [, v]) => a + v, 0);
  const threads = num(all, 'config.threads');
  return (
    <Card title="Permission requests">
      <p className="text-caption text-body">
        <b className="text-title font-semibold tabular-nums text-ink">{fmt(approved)}</b> of {fmt(total)} approved
        without you · {pct(approved, total, 2)}
      </p>
      {rest > 0 && (
        <>
          <span className="flex h-2.5 gap-0.5" title={`The other ${fmt(rest)}`}>
            {others.map(([name, v]) => (
              <span key={name} className={`rounded-xs ${permissionTone(name)}`} style={{ flexGrow: v }} />
            ))}
          </span>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-caption">
            {others.map(([name, v]) => (
              <li key={name} className="flex min-w-0 max-w-full items-center gap-1.5" title={name}>
                <span aria-hidden="true" className={`size-2 shrink-0 rounded-xs ${permissionTone(name)}`} />
                <span className="truncate">{PERMISSION_NAMES[name] ?? name.replaceAll('-', ' ')}</span>
                <b className="shrink-0 font-medium tabular-nums text-ink">{fmt(v)}</b>
              </li>
            ))}
          </ul>
        </>
      )}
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

const WHO = [
  { group: 'user', label: 'user', fill: 'fill-accent', bg: 'bg-accent' },
  { group: 'subagent', label: 'subagent', fill: 'fill-activity', bg: 'bg-activity' },
  { group: 'other', label: 'other', fill: 'fill-badge-amber', bg: 'bg-badge-amber' },
] as const;

/** AI credits added up by who started the call: user, subagent, other, then the total. */
function CostSteps({ c }: Readonly<{ c: Counts }>) {
  const [ref, w] = useWidth(260);
  const total = num(c, 'tokens.total_ai_units');
  const h = 150,
    top = 18,
    base = h - 20,
    colGap = 10,
    bw = Math.max(24, (w - colGap * 3) / 4);
  const scale = total ? (base - top) / total : 0;
  const costs = WHO.map((who) => num(c, `tokens.${who.group}_ai_units`));
  const steps = WHO.map((who, i) => ({
    ...who,
    v: costs[i],
    x: i * (bw + colGap),
    y: base - costs.slice(0, i + 1).reduce((a, v) => a + v, 0) * scale,
  }));
  return (
    <Card title="AI credits, by who started the call">
      <div ref={ref} className="min-w-0">
        <svg width={w} height={h} role="img" aria-label={`${fmt(total)} AI credits`} className="block">
          {steps.map(({ v, x, y, ...who }) => (
            <g key={who.group}>
              <title>{`${who.label}: ${fmt(v)} AI credits over ${fmt(num(c, `tokens.${who.group}_calls`))} calls`}</title>
              <rect x={x} y={y} width={bw} height={Math.max(1, v * scale)} rx={3} className={who.fill} />
              <line
                x1={x + bw}
                x2={x + bw + colGap}
                y1={y}
                y2={y}
                className="stroke-hairline-strong"
                strokeDasharray="2 2"
              />
              <text x={x} y={y - 5} className="fill-ink text-caption font-medium tabular-nums">
                +{fmt(v)}
              </text>
              <text x={x} y={h - 4} className="fill-muted text-caption">
                {who.label}
              </text>
            </g>
          ))}
          <rect
            x={3 * (bw + colGap)}
            y={base - total * scale}
            width={bw}
            height={total * scale}
            rx={3}
            className="fill-ink"
          />
          <text
            x={3 * (bw + colGap)}
            y={base - total * scale - 5}
            className="fill-ink text-caption font-medium tabular-nums"
          >
            {fmt(total)}
          </text>
          <text x={3 * (bw + colGap)} y={h - 4} className="fill-muted text-caption">
            total
          </text>
        </svg>
      </div>
      <p className="text-caption text-muted">
        As Copilot reports them. Calls of your own models use none. Per call:{' '}
        {WHO.map(
          (who) =>
            `${who.label} ${fmt(num(c, `tokens.${who.group}_ai_units`) / Math.max(1, num(c, `tokens.${who.group}_calls`)), 2)}`,
        ).join(' · ')}
        .
      </p>
    </Card>
  );
}

/** Input tokens per group (column width), each split into read-from-cache and fresh. */
function CacheMosaic({ c }: Readonly<{ c: Counts }>) {
  const groups = WHO.map((who) => ({
    ...who,
    input: num(c, `tokens.${who.group}_input`),
    cached: num(c, `tokens.${who.group}_cache_read`),
  })).filter((g) => g.input > 0);
  const total = groups.reduce((a, g) => a + g.input, 0);
  return (
    <Card title="Input tokens, cached or fresh">
      <div
        className="flex h-[150px] gap-0.5"
        role="img"
        aria-label={`${pct(num(c, 'tokens.total_cache_read'), num(c, 'tokens.total_input'), 0)} of input tokens read from cache`}
      >
        {groups.map((g) => (
          <div
            key={g.group}
            className="flex min-w-0 flex-col gap-0.5"
            style={{ flexGrow: g.input / Math.max(1, total) }}
            title={`${g.label}: ${fmt(g.input / 1e6, 1)}M input, ${pct(g.cached, g.input, 0)} cached`}
          >
            <div
              className="min-h-0 overflow-hidden rounded-xs bg-accent-wash px-1.5 py-1 text-caption text-ink"
              style={{ flexGrow: g.cached }}
            >
              <span className="block truncate font-medium">{g.label}</span>
              <span className="block truncate tabular-nums">{pct(g.cached, g.input, 0)}</span>
            </div>
            <div className="min-h-[3px] rounded-xs bg-accent" style={{ flexGrow: g.input - g.cached }} />
          </div>
        ))}
      </div>
      <p className="text-caption text-muted">
        Width is input tokens:{' '}
        {groups.map((g) => `${g.label} ${fmt(g.input / 1e6, g.input < 1e7 ? 1 : 0)}M`).join(' · ')}. Light is read from
        cache, dark is fresh.
      </p>
    </Card>
  );
}

const MODEL_TONES = ['bg-badge-blue', 'bg-badge-pink', 'bg-badge-amber'];

/** Model calls, or their AI credits, as one strip: the three biggest models of all time in colour, the rest grey. */
function ModelStrip({ c, all, cost = false }: Readonly<{ c: Counts; all: Counts; cost?: boolean }>) {
  const models = entries(c, cost ? 'model_ai_units' : 'model_calls').filter(([, v]) => v > 0);
  // Colour by the all-time rank, so a model keeps its colour when the window changes.
  const ranked = entries(all, 'model_calls').map(([name]) => name);
  const tone = (name: string) => MODEL_TONES[ranked.indexOf(name)] ?? 'bg-hairline-strong';
  const total = models.reduce((a, [, v]) => a + v, 0);
  if (!total) return null;
  return (
    <Card title={cost ? `${fmt(total)} AI credits, by model` : `${fmt(total)} model calls, by model`}>
      <div className="flex h-7 gap-0.5" role="img" aria-label={cost ? 'AI credits by model' : 'Model calls by model'}>
        {models.map(([name, v]) => (
          <span
            key={name}
            className={`flex min-w-[3px] items-center overflow-hidden rounded-xs px-1.5 text-caption font-medium text-on-primary ${tone(name)}`}
            style={{ flexGrow: v }}
            title={`${name}: ${fmt(v)} (${pct(v, total, 0)})`}
          >
            {v / total >= 0.15 && <span className="truncate">{pct(v, total, 0)}</span>}
          </span>
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-3 gap-y-0.5 text-caption">
        {models.map(([name, v]) => (
          <li key={name} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={`size-2 rounded-xs ${tone(name)}`} />
            {name} <b className="font-medium tabular-nums text-ink">{fmt(v)}</b>
          </li>
        ))}
        {!cost && <li className="text-muted">· changed by hand {fmt(num(c, 'model_changes.model_picker'))}</li>}
      </ul>
    </Card>
  );
}

function SpendView({ c, all }: Readonly<{ c: Counts; all: Counts }>) {
  return (
    <div className="@container flex flex-col gap-5">
      <div className="grid gap-5 @lg:grid-cols-2">
        <CostSteps c={c} />
        <CacheMosaic c={c} />
      </div>
      <ModelStrip c={c} all={all} />
      <ModelStrip c={c} all={all} cost />
      <p className="text-caption text-muted">
        “other” is calls the CLI gave no initiator; its documentation says that marks user-initiated calls.
      </p>
    </div>
  );
}

/** Every key, grouped by prefix, with a hairline bar under each number scaled within its group. */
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
            <h3 id={`session-stats-${group}`} className="break-after-avoid text-eyebrow uppercase text-muted">
              {group}
              {allTime.has(group) && <span className="normal-case"> · all time</span>}
            </h3>
            <dl className="flex flex-col">
              {rows.map((row) => (
                <div
                  key={row.name}
                  className="relative flex break-inside-avoid items-baseline gap-2 border-b border-hairline text-caption leading-[1.35] last:border-b-0"
                >
                  <dt className="min-w-0 flex-1 font-mono text-meta break-words text-body">{breakable(row.name)}</dt>
                  <dd className="font-medium text-ink tabular-nums">{row.value}</dd>
                  {max > 0 && Number(row.value) > 0 && (
                    <span
                      aria-hidden="true"
                      className="absolute -bottom-px left-0 h-0.5 bg-accent/45"
                      style={{ width: `${(Number(row.value) * 100) / max}%` }}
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
          <RefreshCw aria-hidden="true" className={scanning ? 'animate-spin' : undefined} />
          Scan again
        </Button>
        {/* The same key=value lines as the file, for pasting where the file cannot go. */}
        <Button size="sm" variant="secondary" onClick={() => copy(lines(stats))}>
          {copied ? <Check aria-hidden="true" className="animate-glyph-in" /> : <Copy aria-hidden="true" />}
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
          className="w-80 max-w-full max-sm:w-full"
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
            className="w-56 max-sm:w-full"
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
    <Dialog
      open
      onOpenChange={(open) => setEvery(open)}
      title="Session stats"
      className="h-[calc(var(--app-height,100dvh)-32px)] max-w-none"
    >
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
