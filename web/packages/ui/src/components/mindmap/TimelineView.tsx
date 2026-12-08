import { Fragment, useEffect, useRef, useState } from 'react';
import type { MindMapActivityWeek } from '../../api';
import { HelpTip } from '../ui/tooltip';
import { fmtDate, type NormalizedGraph } from './graph';

export function TimelineView({
  normalized,
  activity,
  onOpenConcept,
}: Readonly<{
  normalized: NormalizedGraph;
  activity: MindMapActivityWeek[];
  onOpenConcept: (id: string) => void;
}>) {
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | null>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    setWidth(el.clientWidth || 640);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (host.current) setWidth(host.current.clientWidth || 640);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (normalized.graph.concepts.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <div className="flex max-w-md flex-col items-center gap-2 rounded-lg bg-raised p-6 text-center shadow-raised">
          <h2 className="text-title text-ink">No timeline yet</h2>
          <p className="text-ui text-muted">Start a run to plot how your concepts evolved over time.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain p-4 md:p-6">
      <div className="flex flex-col gap-4 rounded-lg bg-raised p-4 shadow-raised md:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <h2 className="text-title text-ink">Timeline</h2>
            <HelpTip label="Timeline">
              When each idea showed up, how long it stayed, and where you changed your mind. The bars on top are the
              prompts you typed each week.
            </HelpTip>
          </div>
          <div className="flex items-center gap-4 text-caption text-muted">
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2.5 rounded-xs bg-accent" />
              Prompts / week
            </span>
            <span className="inline-flex items-center gap-1.5">
              <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12">
                <circle
                  cx="6"
                  cy="6"
                  r="5"
                  fill="var(--color-raised)"
                  stroke="var(--color-warning)"
                  strokeWidth="1.5"
                />
                <circle cx="6" cy="6" r="1.75" fill="var(--color-warning)" />
              </svg>
              Changed mind
            </span>
          </div>
        </div>

        <div ref={host} className="w-full overflow-x-auto">
          {width !== null && (
            <TimelineChart width={width} normalized={normalized} activity={activity} onOpenConcept={onOpenConcept} />
          )}
        </div>
      </div>
    </div>
  );
}

function TimelineChart({
  width,
  normalized,
  activity,
  onOpenConcept,
}: Readonly<{
  width: number;
  normalized: NormalizedGraph;
  activity: MindMapActivityWeek[];
  onOpenConcept: (id: string) => void;
}>) {
  const { graph, totalDays, dayOf } = normalized;
  const W = Math.max(640, width);
  const LBL = 140;
  const PAD = 16;
  const X0 = LBL;
  const X1 = W - PAD;
  const x = (day: number) => X0 + ((X1 - X0) * Math.max(0, Math.min(totalDays, day))) / totalDays;
  const ACT_H = 104;
  const ROW = 24;
  const LANE_GAP = 14;

  const lanes = graph.themes.map((t) => {
    const rows: number[] = [];
    const items = graph.concepts
      .filter((c) => c.theme === t.id)
      .sort((a, b) => a.first_seen.localeCompare(b.first_seen))
      .map((c) => {
        const a = dayOf(c.first_seen);
        const b = Math.max(dayOf(c.last_seen), a + 2);
        const lw = c.label.length * 6.4 + 12;
        const xa = x(a);
        const xb = x(b);
        const place = xb - xa >= lw ? 'in' : xb + lw <= X1 ? 'right' : 'left';
        const left = place === 'left' ? xa - lw : xa;
        const right = place === 'right' ? xb + lw : xb;
        let r = rows.findIndex((end) => end < left - 6);
        if (r < 0) {
          r = rows.length;
          rows.push(0);
        }
        rows[r] = right;
        return { c, a, b, r, place };
      });
    return { t, items, rows: Math.max(1, rows.length) };
  });

  const laneY: number[] = [];
  let y = ACT_H + 34;
  for (const l of lanes) {
    laneY.push(y);
    y += l.rows * ROW + LANE_GAP + 18;
  }
  const H = y + 10;
  const maxPrompts = Math.max(1, ...activity.map((w) => w.prompts));
  const bw = Math.min(28, ((X1 - X0) / Math.max(1, activity.length)) * 0.78);

  const months: string[] = [];
  const startMonth = new Date(graph.range.start.slice(0, 7) + '-01T00:00:00Z');
  if (!Number.isNaN(+startMonth)) {
    while (months.length < 120) {
      startMonth.setUTCMonth(startMonth.getUTCMonth() + 1);
      const iso = startMonth.toISOString().slice(0, 10);
      if (iso > graph.range.end) break;
      months.push(iso);
    }
  }

  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Concept timeline">
      {months.map((m) => (
        <Fragment key={m}>
          <line x1={x(dayOf(m))} x2={x(dayOf(m))} y1={8} y2={H - 6} stroke="var(--color-hairline)" strokeWidth="1" />
          <text x={x(dayOf(m)) + 4} y={18} fill="var(--color-muted)" fontSize="11">
            {fmtDate(m).split(' ')[0]}
          </text>
        </Fragment>
      ))}

      <text x={0} y={ACT_H / 2 + 20} fill="var(--color-muted)" fontSize="12" fontWeight="500">
        Prompts / week
      </text>

      {activity.map((w) => {
        const cx = x(Math.max(1, dayOf(w.week) + 3.5));
        const h = (w.prompts / maxPrompts) * (ACT_H - 16);
        const top = ACT_H + 20 - h;
        return w.prompts > 0 ? (
          <rect
            key={w.week}
            x={cx - bw / 2}
            y={top}
            width={bw}
            height={h}
            rx={2}
            fill="var(--color-accent)"
            opacity={0.78}
          >
            <title>
              Week of {fmtDate(w.week)}: {w.prompts} prompts
            </title>
          </rect>
        ) : null;
      })}

      {lanes.map((l, li) => (
        <Fragment key={l.t.id}>
          <text x={0} y={laneY[li] + 14} fill="var(--color-ink)" fontSize="12" fontWeight="600">
            {l.t.label}
          </text>
          <line x1={0} x2={W} y1={laneY[li] - 8} y2={laneY[li] - 8} stroke="var(--color-hairline)" strokeWidth="1" />
          {l.items.map(({ c, a, b, r, place }) => {
            const yy = laneY[li] + r * ROW + 4;
            const barW = Math.max(8, x(b) - x(a));
            const tx = place === 'in' ? x(a) + 8 : place === 'right' ? x(a) + barW + 6 : x(a) - 6;
            const anchor = place === 'left' ? 'end' : 'start';
            return (
              <g
                key={c.id}
                role="button"
                tabIndex={0}
                className="cursor-pointer focus-visible:outline-2 focus-visible:outline-focus"
                onClick={() => onOpenConcept(c.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onOpenConcept(c.id);
                  }
                }}
              >
                <title>
                  {c.label}: {fmtDate(c.first_seen)} to {fmtDate(c.last_seen)}, {c.evidence_count} prompts
                </title>
                <rect
                  x={x(a)}
                  y={yy}
                  width={barW}
                  height={14}
                  rx={7}
                  fill={l.t.color}
                  opacity={0.35 + c.weight * 0.11}
                />
                <text
                  x={tx}
                  y={yy + 11}
                  textAnchor={anchor}
                  fill="var(--color-ink)"
                  fontSize="11"
                  opacity={c.weight <= 2 ? 0.8 : 1}
                >
                  {c.label}
                </text>
                {c.evolution
                  .filter((e) => e.shift)
                  .map((e, ei) => (
                    <g key={`${e.date}:${ei}`}>
                      <circle
                        cx={x(dayOf(e.date))}
                        cy={yy + 7}
                        r={5.5}
                        fill="var(--color-raised)"
                        stroke="var(--color-warning)"
                        strokeWidth="1.5"
                      />
                      <circle cx={x(dayOf(e.date))} cy={yy + 7} r={1.75} fill="var(--color-warning)" />
                    </g>
                  ))}
              </g>
            );
          })}
        </Fragment>
      ))}
    </svg>
  );
}
