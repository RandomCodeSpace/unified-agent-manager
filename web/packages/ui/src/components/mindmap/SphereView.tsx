import { Play } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { MindMapRule } from '../../api';
import { Note, Spinner } from '../common';
import { Button } from '../ui/button';
import { HelpTip, Tip } from '../ui/tooltip';
import { ConceptPanel } from './ConceptPanel';
import { fmtDate, fmtDay, type NormalizedGraph } from './graph';
import type { SphereHandle } from './sphere';
import type { MindMapFocus } from './types';

export function SphereView({
  normalized,
  active,
  focus,
  rules,
  onFocus,
  onSelectConcept,
  onClosePanel,
  onToast,
  onTrack,
}: Readonly<{
  normalized: NormalizedGraph;
  active: boolean;
  focus: MindMapFocus | null;
  rules: MindMapRule[];
  onFocus: (next: MindMapFocus | null) => void;
  onSelectConcept: (id: string) => void;
  onClosePanel: () => void;
  onToast: (msg: string, onAction?: () => void, actionLabel?: string) => void;
  onTrack: <T>(p: Promise<T>) => Promise<T>;
}>) {
  const { graph, totalDays } = normalized;
  const empty = graph.concepts.length === 0;
  const stage = useRef<HTMLDivElement>(null);
  const sphere = useRef<SphereHandle | null>(null);
  const ownFocus = useRef<MindMapFocus | null>(null);
  const activeRef = useRef(active);
  const onFocusRef = useRef(onFocus);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [day, setDay] = useState<number | null>(null);
  const [pacing, setPacing] = useState('');

  useEffect(() => {
    activeRef.current = active;
    sphere.current?.setActive(active);
  }, [active]);

  useEffect(() => {
    onFocusRef.current = onFocus;
  }, [onFocus]);

  useEffect(() => {
    if (empty || !stage.current) return;
    let cancelled = false;
    setReady(false);
    setFailed(false);
    setDay(null);
    let handle: SphereHandle | null = null;
    void import('./sphere')
      .then(({ createSphere }) =>
        createSphere(
          stage.current!,
          normalized,
          {
            onSelect: (concept) => {
              const next: MindMapFocus | null = concept ? { concept } : null;
              ownFocus.current = next;
              onFocusRef.current(next);
            },
            onHud: setPacing,
          },
          () => cancelled,
        ),
      )
      .then((s) => {
        if (cancelled) {
          s.dispose();
          return;
        }
        handle = s;
        sphere.current = s;
        s.setActive(activeRef.current);
        setReady(true);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error(err);
        setFailed(true);
      });
    return () => {
      cancelled = true;
      handle?.dispose();
      if (sphere.current === handle) sphere.current = null;
    };
  }, [normalized, empty]);

  useEffect(() => {
    const s = sphere.current;
    if (!s || !ready) return;
    if (!focus) {
      s.select(null);
      s.clearHighlight();
      return;
    }
    if (focus === ownFocus.current) return;
    if ('concept' in focus) s.select(focus.concept.id);
    else s.highlight(focus.hits.map((h) => h.id));
  }, [focus, ready]);

  if (empty) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <div className="flex max-w-md flex-col items-center gap-2 rounded-lg bg-raised p-6 text-center shadow-raised">
          <h2 className="text-title text-ink">No concepts on the map yet</h2>
          <p className="text-ui text-muted">Start a run to extract concepts from your prompts.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-[#02040a]">
      <div ref={stage} className="relative h-full w-full flex-1 overflow-hidden" />

      {/* Theme legend: neutral dark pill over the cosmic stage, no backdrop-filter. */}
      <ul
        aria-label="Themes"
        className="pointer-events-none absolute top-3 left-3 z-10 flex max-w-[calc(100%-5rem)] flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-[#0a0f1c]/90 px-3 py-1.5 text-caption text-[#e8ecf4]"
      >
        {graph.themes.map((t) => (
          <li key={t.id} className="inline-flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: t.color }} />
            <span>{t.label}</span>
          </li>
        ))}
        <li className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-[#ff5d73]" />
          <span>Tension</span>
        </li>
      </ul>

      <div className="absolute top-3 right-3 z-10 rounded-sm bg-raised p-0.5 shadow-float">
        <HelpTip label="How to read the map">
          Drag to rotate, scroll or pinch to zoom, select a concept. Each spark is one prompt (
          {graph.motes.concept.length.toLocaleString('en')} mapped).
          {pacing && <span className="mt-1 block">Drawing: {pacing}</span>}
        </HelpTip>
      </div>

      {/* Time scrubber: neutral UAM surface, no backdrop-filter. */}
      <div className="absolute bottom-3 left-1/2 z-10 flex w-[min(32rem,calc(100%-1.5rem))] -translate-x-1/2 items-center gap-2 rounded-md bg-raised px-3 py-1.5 shadow-float">
        <Tip label="Replay how your thinking grew">
          <Button
            size="icon"
            variant="subtle"
            aria-label="Replay how your thinking grew"
            disabled={!ready}
            onClick={() => sphere.current?.play((d) => setDay(d))}
          >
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
          value={day ?? totalDays}
          disabled={!ready}
          onChange={(e) => {
            const d = Number(e.currentTarget.value);
            sphere.current?.setDay(d);
            setDay(d);
          }}
          className="h-5 min-w-0 flex-1 accent-[var(--color-accent)]"
        />
        <span className="w-14 shrink-0 text-right text-caption font-medium tabular-nums text-ink">
          {day === null ? fmtDate(graph.range.end) : fmtDay(graph.range.start, day)}
        </span>
      </div>

      <ConceptPanel
        focus={focus}
        normalized={normalized}
        rules={rules}
        onSelect={onSelectConcept}
        onClose={onClosePanel}
        onToast={onToast}
        onTrack={onTrack}
      />

      {!ready && !failed && (
        <output className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
          <span className="flex items-center gap-2 rounded-md bg-raised px-3.5 py-2 text-caption text-ink shadow-float">
            <Spinner />
            Drawing your map…
          </span>
        </output>
      )}

      {failed && (
        <div className="absolute inset-0 z-10 flex items-center justify-center p-6">
          <div className="max-w-sm rounded-lg bg-raised p-4 shadow-float">
            <Note tone="error" role="alert">
              This browser supports neither WebGPU nor WebGL2.
            </Note>
          </div>
        </div>
      )}
    </div>
  );
}
