import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DiagramError, diagramHeader, errorReason, renderDiagram, svgDataUrl, type Rendered } from '../lib/diagram';
import { drawnHeight, keepDrawnHeight } from '../lib/diagramHeights';
import { usePreview } from '../lib/previewContext';
import { useScheme } from '../lib/theme';
import { Lightbox } from './Attachments';
import { CodeBlock, DRAWN_BLOCK, Note, Spinner } from './common';
import { Button } from './ui/button';
import type { ReactNode } from 'react';
import type { FlowEdgeState, FlowNodeState, FlowVariant } from '../lib/flowGraph';

const FlowDiagram = lazy(() => import('./FlowDiagram'));
/** The card's height before a diagram never drawn here is laid out (FlowDiagram's least). */
const LEAST_HEIGHT = 120;

type View = 'flow' | 'mermaid' | 'code';
const VIEW_LABELS: Record<View, string> = { flow: 'Diagram', mermaid: 'Static', code: 'Source' };

/** A flowchart: the React Flow view draws only this type. */
const FLOWCHART = diagramHeader('flowchart|graph');
/** Why the React Flow view could not draw the source: Pele cannot read it, or it is too big. */
export type FlowMiss = 'unreadable' | 'too-big';

/**
 * A fenced `mermaid` block: the code-block chrome with a React Flow / Mermaid / Code toggle. A
 * flowchart opens in the React Flow view (FlowDiagram.tsx), or in the Mermaid view when Pele cannot
 * read it or it is too big; every other diagram opens in the Mermaid view. That view is rendered in
 * the sandboxed frame and shown only as a `data:` image, never as inline markup, which opens the
 * lightbox on a click. Mermaid renders only once its view is shown. Until the fence has closed
 * (`ready`), and whenever Mermaid cannot parse the source in its view, the code shows instead, the
 * latter with a quiet note.
 */
export function DiagramCard({
  source,
  ready,
  children,
  selectedId,
  onSelect,
  variant = 'flow',
  nodeStates,
  edgeStates,
}: Readonly<{
  source: string;
  ready: boolean;
  children: ReactNode;
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  variant?: FlowVariant;
  nodeStates?: Readonly<Record<string, FlowNodeState>>;
  edgeStates?: Readonly<Record<string, FlowEdgeState>>;
}>) {
  const preview = usePreview();
  const [miss, setMiss] = useState<FlowMiss | null>(null);
  const flowable = FLOWCHART.test(source) && miss === null;
  const [chosen, setView] = useState<View | null>(null);
  const view: View = chosen === 'flow' && !flowable ? 'mermaid' : (chosen ?? (flowable ? 'flow' : 'mermaid'));
  const [result, setResult] = useState<{ source: string; rendered?: Rendered; error?: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState(false);
  // Defer mounting heavy React Flow + ELK layout until the card nears the viewport so
  // off-screen diagrams loaded in older history pages do not block scroll frames.
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  const flowSlot = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (near || !ready || view !== 'flow') return;
    const el = flowSlot.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }
    // Headless DOM environments without a layout engine report 0×0 boxes and never fire IntersectionObserver.
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true);
          observer.disconnect();
        }
      },
      { rootMargin: '600px 0px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [near, ready, view]);
  // The height kept is that of the view the card opens in.
  const kept = useMemo(() => drawnHeight(source), [source]);
  const [measured, setMeasured] = useState<number>();
  const reserved = chosen ? undefined : (kept ?? measured);
  const keepHeight = useCallback((height: number) => !chosen && keepDrawnHeight(source, height), [chosen, source]);
  // A card still far from the view is measured once the page is idle, so it has its height before the reader gets to it.
  useEffect(() => {
    const el = flowSlot.current;
    if (near || !ready || view !== 'flow' || reserved || !el) return;
    let on = true;
    const measure = async () => {
      const { flowHeight } = await import('./FlowDiagram');
      const height = on && (await flowHeight(source, el.clientWidth || 640, variant));
      if (!on || !height) return;
      keepDrawnHeight(source, height);
      setMeasured(height);
    };
    // One it cannot measure keeps the least height; drawing it says why.
    const idle = window.requestIdleCallback ?? ((run: () => void) => window.setTimeout(run, 200));
    const cancel = window.cancelIdleCallback ?? window.clearTimeout;
    const handle = idle(() => void measure().catch(() => {}));
    return () => {
      on = false;
      cancel(handle);
    };
  }, [near, ready, view, reserved, source, variant]);
  // The SVG carries the scheme's colours, so a scheme change renders it again.
  const scheme = useScheme();

  useEffect(() => {
    if (!ready || view !== 'mermaid') return;
    let on = true;
    renderDiagram(source).then(
      (rendered) => on && setResult({ source, rendered }),
      (err: unknown) =>
        on && setResult({ source, error: err instanceof DiagramError ? err.message : 'Rendering failed' }),
    );
    return () => {
      on = false;
    };
  }, [source, ready, scheme, view]);

  const rendered = result?.source === source ? result.rendered : undefined;
  const error = result?.source === source ? result.error : undefined;
  const pending = ready && view === 'mermaid' && !rendered && !error;
  const url = rendered ? svgDataUrl(rendered.svg) : '';

  const drawn = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (url && view === 'mermaid' && drawn.current) keepHeight(drawn.current.offsetHeight);
  }, [url, view, keepHeight]);
  const image = rendered && view === 'mermaid' && (
    <button
      ref={drawn}
      type="button"
      className="block w-full cursor-zoom-in px-3 py-3 outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 animate-fade-in"
      aria-label="Open diagram"
      onClick={(event) => {
        if (preview) {
          preview(
            {
              url,
              name: 'Diagram',
              description: 'mermaid',
              image: true,
              original: false,
              size: { width: rendered.width, height: rendered.height },
            },
            event.currentTarget,
          );
          return;
        }
        setShown(true);
        setOpen(true);
      }}
    >
      <img
        src={url}
        width={rendered.width}
        height={rendered.height}
        alt="Diagram"
        decoding="async"
        // At most 480px tall. The width is set, so the box has its size before the image has loaded.
        style={{ width: Math.min(rendered.width, (480 * rendered.width) / rendered.height) }}
        className="mx-auto block h-auto max-w-full"
      />
    </button>
  );
  const flow =
    ready &&
    view === 'flow' &&
    (near ? (
      <Suspense fallback={<div style={{ height: reserved ?? LEAST_HEIGHT }} />}>
        <FlowDiagram
          source={source}
          reserve={reserved}
          onHeight={keepHeight}
          onUnavailable={setMiss}
          variant={variant}
          selectedId={selectedId}
          onSelect={onSelect}
          nodeStates={nodeStates}
          edgeStates={edgeStates}
        />
      </Suspense>
    ) : (
      <div ref={flowSlot} style={{ height: reserved ?? LEAST_HEIGHT }} />
    ));
  const body = flow || image || (pending && reserved ? <div style={{ height: reserved }} /> : undefined);
  const views: View[] = flowable ? ['flow', 'mermaid', 'code'] : ['mermaid', 'code'];
  const toggle = ready && (
    <div role="group" aria-label="View" className="flex items-center gap-0.5">
      {views.map((v) => (
        <Button key={v} size="xs" className="text-muted" aria-pressed={view === v} onClick={() => setView(v)}>
          {VIEW_LABELS[v]}
        </Button>
      ))}
    </div>
  );
  return (
    <>
      <CodeBlock
        language="mermaid"
        text={source}
        className={body ? DRAWN_BLOCK : undefined}
        head={
          <>
            {pending && <Spinner className="border-muted" />}
            <span className="flex-1" />
            {toggle}
          </>
        }
        body={body}
        foot={
          view === 'mermaid' &&
          error && <Note className="px-3 py-1.5">Diagram could not be rendered: {errorReason(error)}</Note>
        }
      >
        {children}
      </CodeBlock>
      {!preview && shown && rendered && (
        <Lightbox
          open={open}
          onOpenChange={setOpen}
          onClosed={() => setShown(false)}
          title="Diagram"
          description="mermaid"
          src={url}
          alt="Diagram"
          size={{ width: rendered.width, height: rendered.height }}
        />
      )}
    </>
  );
}
