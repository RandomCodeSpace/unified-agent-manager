import { Check, Folder, MoveRight, Play, Zap } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { MindMapConcept, MindMapKind, MindMapRule } from '../../api';
import { cn } from '../../lib/cn';
import { Summary, useApp } from '../common';
import { Button } from '../ui/button';
import { Meter } from '../ui/meter';
import { Tip } from '../ui/tooltip';
import { ConceptPanel } from './ConceptPanel';
import { defaultFocus, isBase, linkCount, neighbourMap } from './focus';
import { fmtDate, fmtDay, type NormalizedGraph } from './graph';
import type { MindMapFocus } from './types';

const REPLAY_STEPS = 40;
const TRAIL_MAX = 4;

type Side = 'on' | 'to' | 'tension';
// The connector a neighbour's card draws towards the focus (index.css, `.mm-focus`).
const WIRE: Record<Side, string> = { on: 'mm-out', to: 'mm-in', tension: 'mm-ten' };

// A concept's kind is a shape; the filled one is the firmer of each pair. Its theme is the shape's colour.
const KIND_SHAPES: Record<MindMapKind, ReactNode> = {
  principle: <rect x="2" y="2" width="8" height="8" rx="1.5" fill="currentColor" />,
  constraint: (
    <rect x="2.7" y="2.7" width="6.6" height="6.6" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.5" />
  ),
  decision: <path d="M6 1.2 10.8 6 6 10.8 1.2 6Z" fill="currentColor" />,
  heuristic: (
    <path d="M6 2 10 6 6 10 2 6Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
  ),
  goal: <circle cx="6" cy="6" r="4.4" fill="currentColor" />,
  preference: <circle cx="6" cy="6" r="3.7" fill="none" stroke="currentColor" strokeWidth="1.5" />,
  question: (
    <path
      d="M4 4.3a2.1 2.1 0 1 1 3.1 1.9c-.7.4-1.1.8-1.1 1.6M6 10.2v.1"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
    />
  ),
  idea: <path d="M6 1.8v8.4M1.8 6h8.4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />,
};

function KindMark({ kind, color, className }: Readonly<{ kind: MindMapKind; color?: string; className?: string }>) {
  return (
    <svg
      viewBox="0 0 12 12"
      aria-hidden="true"
      className={cn('size-3 shrink-0 text-muted', className)}
      style={{ color }}
    >
      {KIND_SHAPES[kind] ?? KIND_SHAPES.goal}
    </svg>
  );
}

const count = (n: number, word: string) => `${n.toLocaleString('en')} ${word}${n === 1 ? '' : 's'}`;

/**
 * The map: one concept in focus, between the concepts it builds on and the ones it leads to, with its
 * tensions below, a trail back and an index of every concept. Static DOM laid out by a CSS grid; the
 * connectors are borders, so nothing is measured and nothing animates.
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
  const { graph, byId, themeById, totalDays, dayOf } = normalized;
  const { narrow } = useApp();
  const [day, setDay] = useState<number | null>(null);
  const replay = useRef(0);
  useEffect(() => () => window.clearInterval(replay.current), []);

  const cut = Math.min(day ?? totalDays, totalDays);
  const shown = useMemo(() => graph.concepts.filter((c) => dayOf(c.first_seen) <= cut), [graph, dayOf, cut]);
  const near = useMemo(() => neighbourMap(shown, graph.links), [shown, graph.links]);
  const heaviest = useMemo(() => Math.max(1, ...graph.concepts.map((c) => c.weight)), [graph]);

  const selected = focus && 'concept' in focus ? focus.concept.id : null;
  const opening = useMemo(() => defaultFocus(shown, near), [shown, near]);
  const [trail, setTrail] = useState<string[]>([]);
  // The trail follows every selection, wherever it was made: a card, the index, the details or another tab.
  // It starts at the concept the map opened on.
  if (selected && trail.at(-1) !== selected) {
    const from = trail.length || !opening ? trail : [opening.id];
    setTrail([...from.filter((id) => id !== selected), selected].slice(-TRAIL_MAX));
  }
  const last = trail.at(-1);
  // Closing the details keeps the focus where it was.
  const centre = (last && near.has(last) ? byId[last] : undefined) ?? opening;

  const scroller = useRef<HTMLDivElement>(null);
  const centreId = centre?.id;
  // A concept chosen from the index far below is shown at once.
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [centreId]);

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

  const hits = focus && 'hits' in focus ? new Set(focus.hits.map((h) => h.id)) : null;
  const n = (centre && near.get(centre.id)) || { on: [], to: [], tension: [] };
  const linked = new Set([...n.on, ...n.to]);
  const tense = new Set(n.tension);
  let related = 0;
  let tensions = 0;
  for (const v of near.values()) {
    related += v.on.length;
    tensions += v.tension.length / 2;
  }
  const themeLabel = (c: MindMapConcept) => themeById[c.theme]?.label ?? c.theme;
  const select = (c: MindMapConcept) => onFocus({ concept: c });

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

  // Each neighbour names where it leads next, so the second ring is words, not more boxes.
  const also = (id: string) => {
    const m = near.get(id)!;
    const rest = [...new Set([...m.on, ...m.to, ...m.tension])].filter((o) => o !== centreId);
    if (!rest.length) return 'no other links';
    const more = rest.length > 2 ? ` +${rest.length - 2}` : '';
    return `also: ${rest
      .slice(0, 2)
      .map((o) => byId[o].label)
      .join(', ')}${more}`;
  };

  const group = (side: Side, title: string, ids: string[], none: string) => (
    <div
      role="group"
      aria-label={title}
      data-side={side}
      // The dashed rail to the tensions passes this group when the groups are stacked.
      data-pass={side === 'to' && n.tension.length > 0 ? '' : undefined}
      className="mm-group"
    >
      <h3 className="mm-head text-eyebrow uppercase text-muted">
        {title}
        <span className="ml-1 font-normal tracking-normal tabular-nums">{ids.length}</span>
      </h3>
      {ids.length === 0 ? (
        <p className="text-caption text-muted">{none}</p>
      ) : (
        <ul>
          {ids.map((id) => {
            const c = byId[id];
            return (
              <li key={id}>
                <i aria-hidden="true" className={WIRE[side]} />
                <button
                  type="button"
                  data-link={side === 'tension' ? 'tension' : 'related'}
                  onClick={() => select(c)}
                  className={cn(
                    'block h-full w-full rounded-sm border bg-raised px-2.5 py-2 text-left hover:bg-tint-well active:bg-tint-hover',
                    // A tension differs by its dashes, not only by its tone.
                    side === 'tension' ? 'border-dashed border-warning' : 'border-transparent shadow-raised',
                  )}
                >
                  <span className="flex items-start gap-1.5">
                    <KindMark kind={c.kind} color={themeById[c.theme]?.color} className="mt-[3px]" />
                    <span className="min-w-0 flex-1 text-ui font-medium text-ink [overflow-wrap:anywhere]">
                      {c.label}
                    </span>
                    {c.scope === 'project' && (
                      <>
                        <Folder aria-hidden="true" className="mt-[3px] size-3 shrink-0 text-faint" />
                        <span className="sr-only">project scope</span>
                      </>
                    )}
                    {c.promoted && (
                      <>
                        <Check aria-hidden="true" className="mt-[3px] size-3 shrink-0 text-success" />
                        <span className="sr-only">in the agent rules</span>
                      </>
                    )}
                  </span>
                  <span className="mt-0.5 block text-meta text-muted">
                    {themeLabel(c)} · {c.kind} · {count(linkCount(near.get(id)), 'link')}
                    {side === 'tension' && <span className="sr-only">, in tension with the focus</span>}
                  </span>
                  <span className="block truncate text-meta text-muted">{also(id)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );

  const legendRow = 'flex flex-wrap items-center gap-x-3.5 gap-y-1';
  const legendHead = 'w-12 shrink-0 text-eyebrow uppercase';
  const legendItem = 'inline-flex items-center gap-1.5';

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden">
      {/* On a wide screen the details panel has its own column, so the map never moves when it opens. */}
      <div
        ref={scroller}
        className="min-w-0 flex-1 overflow-y-auto overscroll-contain px-3 pt-3 pb-6 md:px-4 lg:mr-[24.5rem]"
      >
        <div className="@container/mm flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-caption text-muted">
            <span>{count(shown.length, 'concept')}</span>
            <span>{count(related + tensions, 'link')}</span>
            <span className="inline-flex items-center gap-1">
              <Zap aria-hidden="true" className="size-3.5 text-warning" />
              {count(tensions, 'tension')}
            </span>
            <span>{graph.motes.concept.length.toLocaleString('en')} prompts mapped</span>
            <span className="flex-1" />
            <div className="flex min-w-0 items-center gap-2 max-sm:w-full">
              <Tip label="Replay how your thinking grew">
                <Button size="icon" variant="subtle" aria-label="Replay how your thinking grew" onClick={play}>
                  <Play />
                </Button>
              </Tip>
              <span className="shrink-0 tabular-nums max-sm:hidden">{fmtDate(graph.range.start)}</span>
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
                className="h-5 w-28 min-w-0 accent-[var(--color-accent)] max-sm:flex-1"
              />
              <span className="w-12 shrink-0 text-right font-medium tabular-nums text-ink">
                {day === null ? fmtDate(graph.range.end) : fmtDay(graph.range.start, cut)}
              </span>
            </div>
          </div>

          {!centre ? (
            <p className="py-6 text-ui text-muted">No concepts yet on this day.</p>
          ) : (
            <>
              <nav aria-label="Trail" className="flex min-h-6 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption">
                <span className="text-muted">Trail</span>
                {[...trail.filter((id) => id !== centre.id && byId[id]), centre.id].map((id, i, path) =>
                  i === path.length - 1 ? (
                    <span key={id} aria-current="location" className="font-semibold text-ink">
                      {byId[id].label}
                    </span>
                  ) : (
                    <span key={id} className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => select(byId[id])}
                        className="rounded-xs bg-fill-hover px-1.5 py-0.5 text-muted hover:bg-fill hover:text-ink"
                      >
                        {byId[id].label}
                      </button>
                      <span aria-hidden="true" className="text-faint">
                        ›
                      </span>
                    </span>
                  ),
                )}
              </nav>

              <div className="mm-focus">
                {group('on', 'Builds on', n.on, 'Nothing yet.')}
                <div role="group" aria-label="In focus" className="mm-centre">
                  {n.on.length > 0 && <i aria-hidden="true" className="mm-in" />}
                  {n.to.length > 0 && <i aria-hidden="true" className="mm-out" />}
                  {n.tension.length > 0 && <i aria-hidden="true" className="mm-ten" />}
                  <button
                    type="button"
                    aria-pressed={selected === centre.id}
                    onClick={() => onFocus(selected === centre.id ? null : { concept: centre })}
                    className="relative z-10 flex w-full flex-col gap-1.5 rounded-md bg-raised p-3 text-left ring-[1.5px] ring-accent hover:bg-tint-well active:bg-tint-hover"
                  >
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-muted">
                      <span className="inline-flex items-center gap-1.5">
                        <KindMark kind={centre.kind} color={themeById[centre.theme]?.color} />
                        {centre.kind}
                      </span>
                      <span>{themeLabel(centre)}</span>
                      <span>{centre.scope === 'project' ? `project ${centre.project ?? ''}`.trim() : 'global'}</span>
                      {centre.promoted && (
                        <>
                          <Check aria-hidden="true" className="size-3 shrink-0 text-success" />
                          <span className="sr-only">in the agent rules</span>
                        </>
                      )}
                    </span>
                    <span className="text-display-sm text-ink [overflow-wrap:anywhere]">{centre.label}</span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption tabular-nums text-muted">
                      <Meter share={centre.weight / heaviest} fill="bg-muted" className="h-1 w-9 shrink-0" />
                      <span>
                        weight <b className="font-semibold text-ink">{centre.weight.toFixed(1)}</b>
                      </span>
                      <span>
                        {fmtDate(centre.first_seen)} – {fmtDate(centre.last_seen)}
                      </span>
                    </span>
                  </button>
                </div>
                {group('to', 'Leads to', n.to, 'Nothing yet.')}
                {group('tension', 'In tension with', n.tension, 'No tensions.')}
              </div>

              <div className="fade-rule mt-3" aria-hidden="true" />
              <section aria-label="All concepts" className="flex flex-col gap-2">
                <h3 className="flex flex-wrap items-baseline gap-x-3 text-eyebrow uppercase text-muted">
                  All concepts
                  <span className="text-caption font-normal normal-case tracking-normal text-muted">
                    select any to move the focus there
                  </span>
                </h3>
                <div className="mm-index">
                  {graph.themes.map((t) => {
                    const list = shown.filter((c) => c.theme === t.id).sort((a, b) => (isBase(a, b) ? -1 : 1));
                    if (!list.length) return null;
                    return (
                      // On a phone only the focus's own theme starts open.
                      <details key={t.id} open={!narrow || t.id === centre.theme} className="mb-2.5 break-inside-avoid">
                        <Summary className="-ml-1.5 text-eyebrow uppercase text-muted">
                          <span
                            aria-hidden="true"
                            className="size-2 shrink-0 rounded-full"
                            style={{ backgroundColor: t.color }}
                          />
                          {t.label}
                          <span className="font-normal tracking-normal tabular-nums">{list.length}</span>
                        </Summary>
                        <ul>
                          {list.map((c) => {
                            const here = c.id === centre.id;
                            const tension = tense.has(c.id);
                            const link = tension || linked.has(c.id);
                            const links = linkCount(near.get(c.id));
                            const lit = hits ? hits.has(c.id) : here || link;
                            return (
                              <li key={c.id}>
                                <button
                                  type="button"
                                  aria-current={here || undefined}
                                  aria-label={`${c.label}, ${count(links, 'link')}${
                                    tension ? ', in tension with the focus' : link ? ', linked to the focus' : ''
                                  }`}
                                  data-link={tension ? 'tension' : link ? 'related' : undefined}
                                  onClick={() => select(c)}
                                  className={cn(
                                    '-ml-1.5 flex min-h-6 w-[calc(100%+0.375rem)] items-center gap-1.5 rounded-xs px-1.5 text-left text-caption hover:bg-fill-hover pointer-coarse:min-h-11',
                                    lit ? 'text-ink' : 'text-muted',
                                    here && 'bg-tint-selected font-semibold',
                                  )}
                                >
                                  <KindMark kind={c.kind} color={t.color} className={cn(!lit && 'opacity-55')} />
                                  <span className="min-w-0 flex-1 truncate">{c.label}</span>
                                  {link && (
                                    <i
                                      aria-hidden="true"
                                      className={cn(
                                        'w-3.5 shrink-0 border-t-[1.5px]',
                                        tension ? 'border-dashed border-warning' : 'border-ink',
                                      )}
                                    />
                                  )}
                                  <span className="w-4 shrink-0 text-right text-meta font-normal tabular-nums text-muted">
                                    {links}
                                  </span>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      </details>
                    );
                  })}
                </div>
              </section>

              <div className="fade-rule" aria-hidden="true" />
              <div role="group" aria-label="Legend" className="flex flex-col gap-1.5 text-caption text-muted">
                <p className={legendRow}>
                  <span className={legendHead}>Links</span>
                  <span className={legendItem}>
                    <MoveRight aria-hidden="true" className="size-4 text-ink" />
                    builds on (older to newer, by first seen)
                  </span>
                  <span className={legendItem}>
                    <i aria-hidden="true" className="w-6 border-t-[1.5px] border-dashed border-warning" />
                    tension
                  </span>
                </p>
                <p className={legendRow}>
                  <span className={legendHead}>Kind</span>
                  {(Object.keys(KIND_SHAPES) as MindMapKind[]).map((kind) => (
                    <span key={kind} className={legendItem}>
                      <KindMark kind={kind} />
                      {kind}
                    </span>
                  ))}
                </p>
                <p className={legendRow}>
                  <span className={legendHead}>Theme</span>
                  {graph.themes.map((t) => (
                    <span key={t.id} className={legendItem}>
                      <span
                        aria-hidden="true"
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: t.color }}
                      />
                      {t.label}
                    </span>
                  ))}
                  <span>the kind mark takes its theme's colour</span>
                </p>
                <p className={legendRow}>
                  <span className={legendHead}>Marks</span>
                  <span className={legendItem}>
                    <Meter share={0.7} fill="bg-muted" className="h-1 w-9 shrink-0" />
                    weight
                  </span>
                  <span className={legendItem}>
                    <Check aria-hidden="true" className="size-3 text-success" />
                    in the agent rules
                  </span>
                  <span className={legendItem}>
                    <Folder aria-hidden="true" className="size-3 text-faint" />
                    project scope (unmarked is global)
                  </span>
                </p>
              </div>
            </>
          )}
        </div>
      </div>

      {!focus && (
        <div className="absolute top-3 right-3 w-[23rem] rounded-lg bg-sunken px-4 py-3 max-lg:hidden">
          <h2 className="text-ui font-medium text-ink">Select a concept</h2>
          <p className="mt-0.5 text-caption text-muted">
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
