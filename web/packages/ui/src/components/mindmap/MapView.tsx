import { Play } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { MindMapConcept, MindMapRule } from '../../api';
import { cn } from '../../lib/cn';
import { Button } from '../ui/button';
import { HelpTip, Tip } from '../ui/tooltip';
import { ConceptPanel } from './ConceptPanel';
import { layoutConstellation, wrapLabel } from './constellation';
import { fmtDate, fmtDay, promptCountLabel, type NormalizedGraph } from './graph';
import type { MindMapFocus } from './types';

const TENSION = 'var(--mm-tension)';
// Soft clouds for the daytime sky, on the backdrop's 1000 by 1000 grid.
const CLOUDS = [
  [180, 170, 260, 70],
  [760, 120, 300, 80],
  [520, 620, 340, 90],
  [900, 800, 260, 70],
  [120, 880, 240, 60],
];
const REPLAY_STEPS = 40;

// The backdrop's stars: fixed positions from a small seeded generator, so the sky is the same on every draw.
const SKY = (() => {
  let seed = 7;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: 160 }, () => ({
    x: next() * 1000,
    y: next() * 1000,
    r: 0.5 + next() * 1.1,
    o: 0.15 + next() * 0.6,
  }));
})();

/**
 * The map: a flat star chart drawn as SVG on a sky, daytime in the light theme and night in the dark one. Gradients give the depth; there is no 3D,
 * no filter and no animation loop. It is drawn again only when the selection, the day or the data
 * changes, so it costs the same on a remote desktop as on a fast machine.
 */
export function MapView({
  normalized,
  focus,
  rules,
  onFocus,
  onSelectConcept,
  onClosePanel,
  onToast,
  onTrack,
}: Readonly<{
  normalized: NormalizedGraph;
  focus: MindMapFocus | null;
  rules: MindMapRule[];
  onFocus: (next: MindMapFocus | null) => void;
  onSelectConcept: (id: string) => void;
  onClosePanel: () => void;
  onToast: (msg: string, onAction?: () => void, actionLabel?: string) => void;
  onTrack: <T>(p: Promise<T>) => Promise<T>;
}>) {
  const { graph, totalDays, dayOf, themeById } = normalized;
  const layout = useMemo(() => layoutConstellation(graph), [graph]);
  const [day, setDay] = useState<number | null>(null);
  const replay = useRef(0);
  useEffect(() => () => window.clearInterval(replay.current), []);

  if (graph.concepts.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <div className="flex max-w-md flex-col items-center gap-2 rounded-lg bg-raised p-6 text-center shadow-raised">
          <h2 className="text-title text-ink">No concepts on the map yet</h2>
          <p className="text-ui text-muted">Start a run to extract concepts from your prompts.</p>
        </div>
      </div>
    );
  }

  const cut = Math.min(day ?? totalDays, totalDays);
  const born = (c: MindMapConcept) => dayOf(c.first_seen) <= cut;
  const selected = focus && 'concept' in focus ? focus.concept.id : null;
  const hits = focus && 'hits' in focus ? new Set(focus.hits.map((h) => h.id)) : null;
  const linked = new Map<string, 'related' | 'tension'>();
  for (const l of graph.links) {
    if (l.a === selected) linked.set(l.b, l.kind);
    else if (l.b === selected) linked.set(l.a, l.kind);
  }
  // A concept is lit when it is the selection, linked to it, or one of an Ask's results.
  const lit = (id: string) => (hits ? hits.has(id) : !selected || id === selected || linked.has(id));
  // Gradients are defined once per theme and looked up by the theme's position.
  const themeIndex = new Map(graph.themes.map((t, i) => [t.id, i]));

  const play = () => {
    window.clearInterval(replay.current);
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setDay(null);
      return;
    }
    let step = 0;
    setDay(0);
    // A timer, not an animation loop: four redraws a second for ten seconds.
    replay.current = window.setInterval(() => {
      step++;
      if (step < REPLAY_STEPS) setDay((totalDays * step) / REPLAY_STEPS);
      else {
        window.clearInterval(replay.current);
        setDay(null);
      }
    }, 250);
  };

  return (
    <div className="mm-sky relative flex min-h-0 flex-1 overflow-hidden" style={{ background: 'var(--mm-sky)' }}>
      <svg
        aria-hidden="true"
        viewBox="0 0 1000 1000"
        preserveAspectRatio="xMidYMid slice"
        className="pointer-events-none absolute inset-0 h-full w-full"
      >
        <defs>
          <radialGradient id="mm-cloud">
            <stop offset="0%" stopColor="#ffffff" stopOpacity={0.9} />
            <stop offset="100%" stopColor="#ffffff" stopOpacity={0} />
          </radialGradient>
        </defs>
        <g style={{ opacity: 'var(--mm-clouds)' }}>
          {CLOUDS.map(([x, y, rx, ry]) => (
            <ellipse key={`${x} ${y}`} cx={x} cy={y} rx={rx} ry={ry} fill="url(#mm-cloud)" />
          ))}
        </g>
        <g style={{ opacity: 'var(--mm-stars)' }}>
          {SKY.map((s) => (
            <circle key={`${s.x} ${s.y}`} cx={s.x} cy={s.y} r={s.r} fill="#c9d6ff" fillOpacity={s.o} />
          ))}
        </g>
      </svg>

      {/* On a wide screen the details panel has its own column, so the map never moves when it opens. */}
      <div className="relative flex min-w-0 flex-1 flex-col lg:mr-[24.5rem]">
        <ul
          aria-label="Themes"
          className="pointer-events-none absolute top-3 left-3 z-10 flex max-w-[calc(100%-5rem)] flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-[var(--mm-pill)] px-3 py-1.5 text-caption text-[var(--mm-ink)]"
        >
          {graph.themes.map((t) => (
            <li key={t.id} className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: t.color }} />
              <span>{t.label}</span>
            </li>
          ))}
          <li className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: TENSION }} />
            <span>Tension</span>
          </li>
        </ul>
        <div className="absolute top-3 right-3 z-10 rounded-sm bg-raised p-0.5 shadow-float">
          <HelpTip label="How to read the map">
            Each star is a concept; a bigger star came up more often. Lines are links, and dashed red lines are
            tensions. Select a concept to see what it is linked to. {graph.motes.concept.length.toLocaleString('en')}{' '}
            prompts mapped.
          </HelpTip>
        </div>

        <div className="flex min-h-0 flex-1 overflow-auto px-2 pt-12 pb-16">
          <svg
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            role="group"
            aria-label="Concept map"
            className="m-auto block h-full w-full shrink-0"
            // Held between 0.8 and 1.5 times its natural size: a dense map scrolls
            // instead of shrinking its labels, and a sparse one does not balloon.
            style={{
              minWidth: layout.width * 0.8,
              minHeight: layout.height * 0.8,
              maxWidth: layout.width * 1.5,
              maxHeight: layout.height * 1.5,
            }}
          >
            <defs>
              {graph.themes.map((t, i) => (
                <Fragment key={t.id}>
                  <radialGradient id={`mm-core-${i}`} cx="34%" cy="30%" r="78%">
                    <stop offset="0%" stopColor="#ffffff" stopOpacity={0.95} />
                    <stop offset="42%" stopColor={t.color} />
                    <stop offset="100%" style={{ stopColor: `color-mix(in srgb, ${t.color} 70%, #0b1230)` }} />
                  </radialGradient>
                  <radialGradient id={`mm-glow-${i}`}>
                    <stop offset="0%" stopColor={t.color} stopOpacity={0.5} />
                    <stop offset="100%" stopColor={t.color} stopOpacity={0} />
                  </radialGradient>
                </Fragment>
              ))}
            </defs>

            {layout.clusters.map((c) => (
              <g key={c.theme.id}>
                <circle
                  cx={c.x}
                  cy={c.y}
                  r={c.r - 4}
                  fill={`url(#mm-glow-${themeIndex.get(c.theme.id)})`}
                  opacity={0.42}
                />
                <circle cx={c.x} cy={c.y} r={c.r - 6} fill="none" stroke={c.theme.color} strokeOpacity={0.18} />
                <text
                  x={c.x}
                  y={c.y - c.r + 16}
                  textAnchor="middle"
                  fontSize={10.5}
                  fontWeight={600}
                  letterSpacing={1.4}
                  style={{
                    textTransform: 'uppercase',
                    // The theme's own colour at night; darkened towards the ink by day so it stays readable.
                    fill: `color-mix(in srgb, ${c.theme.color} var(--mm-tint), var(--mm-ink))`,
                  }}
                >
                  {c.theme.label}
                </text>
              </g>
            ))}

            {graph.links.map((l) => {
              const a = layout.stars[l.a];
              const b = layout.stars[l.b];
              if (!a || !b || !born(a.concept) || !born(b.concept)) return null;
              const hot = l.a === selected || l.b === selected;
              const on = hits ? hits.has(l.a) && hits.has(l.b) : hot;
              const tension = l.kind === 'tension';
              // A gentle bow, so links read as arcs across the sky instead of ruler lines.
              const mx = (a.x + b.x) / 2 - (b.y - a.y) * 0.12;
              const my = (a.y + b.y) / 2 + (b.x - a.x) * 0.12;
              let stroke = 'var(--mm-link)';
              if (tension) stroke = TENSION;
              else if (on) stroke = 'var(--mm-ink-strong)';
              let opacity = tension ? 0.7 : 0.32;
              if (focus) opacity = on ? 0.9 : 0.08;
              return (
                <path
                  key={`${l.a} ${l.b} ${l.kind}`}
                  d={`M ${a.x} ${a.y} Q ${mx} ${my} ${b.x} ${b.y}`}
                  fill="none"
                  stroke={stroke}
                  strokeWidth={on ? 1.8 : 1}
                  strokeLinecap="round"
                  strokeDasharray={tension ? '5 5' : undefined}
                  className="transition-opacity duration-150"
                  style={{ opacity }}
                />
              );
            })}

            {graph.concepts.map((c) => {
              const s = layout.stars[c.id];
              if (!s || !born(c)) return null;
              const isSelected = c.id === selected;
              const on = lit(c.id);
              const named = focus ? on : s.named;
              const select = () => onFocus(isSelected ? null : { concept: c });
              const lines = wrapLabel(c.label);
              const labelY = s.labelAbove ? s.y - s.r - 6 - (lines.length - 1) * 12 : s.y + s.r + 14;
              const theme = themeIndex.get(c.theme);
              return (
                <g
                  key={c.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  aria-label={`${c.label}, ${themeById[c.theme]?.label ?? c.theme}, ${promptCountLabel(c.evidence_count)}`}
                  className="group cursor-pointer outline-none transition-opacity duration-150"
                  style={{ opacity: on ? 1 : 0.2 }}
                  onClick={select}
                  onKeyDown={(e) => {
                    if (e.key !== 'Enter' && e.key !== ' ') return;
                    e.preventDefault();
                    select();
                  }}
                >
                  <circle
                    cx={s.x}
                    cy={s.y}
                    r={s.r * (isSelected ? 3.4 : 2.5)}
                    fill={`url(#mm-glow-${theme})`}
                    className="pointer-events-none"
                  />
                  <circle
                    cx={s.x}
                    cy={s.y}
                    r={s.r}
                    fill={`url(#mm-core-${theme})`}
                    strokeWidth={2}
                    className={cn(
                      'group-focus-visible:stroke-[var(--mm-ink-strong)]',
                      isSelected && 'stroke-[var(--mm-ink-strong)]',
                    )}
                  />
                  <text
                    textAnchor="middle"
                    fontSize={11}
                    fontWeight={isSelected ? 600 : 500}
                    fill={isSelected ? 'var(--mm-ink-strong)' : 'var(--mm-ink)'}
                    // A dark outline under the letters keeps them readable where a link passes behind.
                    stroke="var(--mm-edge)"
                    strokeWidth={3}
                    strokeLinejoin="round"
                    paintOrder="stroke"
                    className={cn(
                      !named && 'pointer-events-none opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100',
                    )}
                  >
                    {lines.map((line, i) => (
                      <tspan key={line + i} x={s.x} y={labelY + i * 12}>
                        {line}
                      </tspan>
                    ))}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        <div className="absolute bottom-3 left-1/2 z-10 flex w-[min(32rem,calc(100%-1.5rem))] -translate-x-1/2 items-center gap-2 rounded-md bg-raised px-3 py-1.5 shadow-float">
          <Tip label="Replay how your thinking grew">
            <Button size="icon" variant="subtle" aria-label="Replay how your thinking grew" onClick={play}>
              <Play />
            </Button>
          </Tip>
          <span className="shrink-0 text-caption tabular-nums text-muted max-sm:hidden">
            {fmtDate(graph.range.start)}
          </span>
          <input
            type="range"
            aria-label="Show the map as of a day"
            min={0}
            max={totalDays}
            step={0.5}
            value={cut}
            onChange={(e) => {
              window.clearInterval(replay.current);
              setDay(Number(e.currentTarget.value));
            }}
            className="h-5 min-w-0 flex-1 accent-[var(--color-accent)]"
          />
          <span className="w-14 shrink-0 text-right text-caption font-medium tabular-nums text-ink">
            {day === null ? fmtDate(graph.range.end) : fmtDay(graph.range.start, cut)}
          </span>
        </div>
      </div>

      {!focus && (
        <div className="absolute top-3 right-3 w-[23rem] rounded-md bg-[var(--mm-pill)] px-4 py-3 max-lg:hidden">
          <h2 className="text-ui font-medium text-[var(--mm-ink)]">Select a concept</h2>
          <p className="mt-0.5 text-caption text-[var(--mm-ink-soft)]">
            Its details show here: what it says, how it changed, your own words and what it is linked to.
          </p>
        </div>
      )}
      <ConceptPanel
        focus={focus}
        normalized={normalized}
        rules={rules}
        onSelect={onSelectConcept}
        onClose={onClosePanel}
        onToast={onToast}
        onTrack={onTrack}
      />
    </div>
  );
}
