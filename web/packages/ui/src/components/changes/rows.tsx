import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { StructuredPatch } from 'diff';
import { hunkTitle, renderHunk, type LineNotes } from './hunk';
import { lineIndex, partsOf } from './patch';
import { inUse, selectAgain, selectionEnds, selectionTop, type SelectionEnd } from './selection';

/** Lines per slice: few enough that a slow machine draws one within a frame. */
const SLICE = 50;
/** The slices on each side of the rows that are painted before they come into view: the pane scrolls without this thread, and shows a slice that is not painted yet as an empty area. */
const AHEAD = 6;
/** A row's height, so the scrollbar is about right before a slice is laid out. */
const LINE_PX = 21.25;

/** A scroll within this many ms of a wheel turn, a press or a touch on the diff, or of the scroll before it, is the person's. */
const BY_HAND_MS = 1000;
const ACTS = ['wheel', 'pointerdown', 'touchstart'] as const;

/** An edge of a slice in `view`, and where it is: the last one that ends there, else the start of the one that fills it. */
function edgeInView(
  slices: HTMLElement[],
  view: DOMRect,
): { slice: HTMLElement; side: 'top' | 'bottom'; at: number } | null {
  let found: ReturnType<typeof edgeInView> = null;
  for (const slice of slices) {
    const { top, bottom } = slice.getBoundingClientRect();
    if (top >= view.bottom) break;
    if (bottom <= view.top) continue;
    if (bottom <= view.bottom) found = { slice, side: 'bottom', at: bottom };
    else found ??= { slice, side: 'top', at: top };
  }
  return found;
}

/**
 * The rows of a diff in slices, each a box the browser skips while far from the view. Only the slices near it hold
 * rows; the others hold the same lines as one text, so the whole diff stays there for find in page, a selection, a
 * copy and a screen reader, without the dozen elements that a row takes.
 */
export function DiffRows({ hunks, notes }: Readonly<{ hunks: StructuredPatch['hunks']; notes: LineNotes }>) {
  const total = hunks.reduce((n, h) => n + h.lines.length, 0);
  const count = Math.ceil(total / SLICE);
  const box = useRef<HTMLDivElement>(null);
  // The first rows show at once. Where nothing can watch the scroll, all of them are drawn.
  const [near, setNear] = useState<ReadonlySet<number>>(
    () => new Set(typeof IntersectionObserver === 'undefined' ? Array.from({ length: count }, (_, i) => i) : [0]),
  );
  const selected = useRef<{ ends: SelectionEnd[]; top: number } | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const slices = [...el.children] as HTMLElement[];
    const root = el.closest('[data-diff-scroller]');
    // The browser's search bar has the focus while it jumps to a match: rows would take the text it marks there. So in
    // a page without focus, what a jump brings into view stays text, until the focus is back or the person scrolls.
    let byHand = -Infinity;
    let jumped = false;
    // Whether the last scroll went to the end, which moves on as the slices there get their heights.
    let atEnd = false;
    // Set while the scroll event of `hold` is on its way.
    let holding = false;
    /** Holds the end or an edge in view where it was before the slices changed. */
    const hold = (edge: ReturnType<typeof edgeInView>) => {
      if (!root) return;
      const from = root.scrollTop;
      if (atEnd) root.scrollTop = root.scrollHeight;
      else if (edge) root.scrollTop += Math.round(edge.slice.getBoundingClientRect()[edge.side] - edge.at);
      holding ||= root.scrollTop !== from;
    };
    const watch = new IntersectionObserver(
      (entries) => {
        const ends = selectionEnds(el);
        selected.current = ends && { ends, top: selectionTop() };
        const view = root?.getBoundingClientRect();
        const came: number[] = [],
          left: number[] = [];
        for (const { target, isIntersecting, boundingClientRect: at } of entries) {
          const slice = target as HTMLElement;
          const index = slices.indexOf(slice);
          if (isIntersecting) {
            slice.style.minHeight = '';
            const found = jumped && !document.hasFocus() && !!view && at.bottom > view.top && at.top < view.bottom;
            if (!found) came.push(index);
          } else if (!inUse(slice)) {
            // Out of view, a slice keeps the height its rows had, so the lines in view stay where they are.
            if (slice.querySelector('table')) slice.style.minHeight = `${at.height}px`;
            left.push(index);
          }
        }
        // The slices above the view get their heights as they are painted. The browser holds the lines in view through
        // that, but not where rows take the place of their text: a jump went back by all of it.
        const edge = view && !ends && !atEnd ? edgeInView(slices, view) : null;
        // At once, so that nobody scrolls in between. Most of what the watch reports changes nothing, such as the slices
        // it finds as it starts.
        flushSync(() =>
          setNear((old) => {
            const next = [...new Set([...old, ...came])].filter((i) => i < count && !left.includes(i));
            return next.length === old.size && next.every((i) => old.has(i)) ? old : new Set(next);
          }),
        );
        // A selection in text that went holds itself (selectAgain).
        if (!ends) hold(edge);
      },
      // One view ahead on both sides, so rows are there before they scroll in.
      { root, rootMargin: '100% 0px' },
    );
    const look = () => {
      jumped = false;
      watch.disconnect();
      for (const slice of slices) watch.observe(slice);
    };
    const act = () => {
      byHand = performance.now();
      atEnd = false;
      if (jumped) look();
    };
    const scroll = () => {
      atEnd = !!root && root.scrollTop + root.clientHeight >= root.scrollHeight - 1;
      const own = holding;
      holding = false;
      if (own) return;
      const now = performance.now();
      if (now - byHand < BY_HAND_MS) byHand = now;
      else jumped = true;
    };
    // The heights kept are of this diff at this width.
    const forget = () => {
      for (const slice of slices) slice.style.minHeight = '';
    };
    let width: number | undefined;
    const sized =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(([{ contentRect }]) => {
            if (width !== undefined && width !== contentRect.width) forget();
            width = contentRect.width;
          });
    look();
    sized?.observe(root ?? el);
    window.addEventListener('focus', look);
    root?.addEventListener('scroll', scroll, { passive: true });
    for (const event of ACTS) root?.addEventListener(event, act, { passive: true });
    return () => {
      watch.disconnect();
      sized?.disconnect();
      forget();
      window.removeEventListener('focus', look);
      root?.removeEventListener('scroll', scroll);
      for (const event of ACTS) root?.removeEventListener(event, act);
    };
  }, [hunks, count]);
  useLayoutEffect(() => {
    if (selected.current)
      selectAgain(selected.current.ends, selected.current.top, box.current!.closest('[data-diff-scroller]'));
    selected.current = null;
  }, [near]);
  const { comments, writing } = notes;
  const boxes = useMemo(() => new Set(writing.map((c) => Math.floor(lineIndex(hunks, c) / SLICE))), [hunks, writing]);
  const posted = useMemo(() => {
    const at = new Map<number, string[]>();
    for (const c of comments) {
      const i = lineIndex(hunks, c);
      at.set(i, [...(at.get(i) ?? []), c.body]);
    }
    return at;
  }, [hunks, comments]);
  const painted = new Set<number>();
  for (const n of near) for (let i = n - AHEAD; i <= n + AHEAD; i++) painted.add(i);
  return (
    <div ref={box}>
      {Array.from({ length: count }, (_, i) => (
        <DiffSlice
          key={i}
          hunks={hunks}
          from={i * SLICE}
          to={Math.min((i + 1) * SLICE, total)}
          notes={notes}
          posted={posted}
          // A comment being written keeps its box, and so its slice's rows, wherever the diff is scrolled to.
          drawn={near.has(i) || boxes.has(i)}
          painted={painted.has(i)}
        />
      ))}
    </div>
  );
}

/** The lines [from, to) of the diff: rows when drawn, else their text. A hunk's bar comes with its first line. */
const DiffSlice = memo(function DiffSlice({
  hunks,
  from,
  to,
  notes,
  posted,
  drawn,
  painted,
}: Readonly<{
  hunks: StructuredPatch['hunks'];
  from: number;
  to: number;
  notes: LineNotes;
  /** The text of the comments on each line, by its place in the diff. */
  posted: ReadonlyMap<number, string[]>;
  drawn: boolean;
  painted: boolean;
}>) {
  const parts = partsOf(hunks, from, to);
  return (
    <div
      className={painted ? 'slice painted' : 'slice'}
      style={{ containIntrinsicSize: `auto ${(to - from) * LINE_PX}px` }}
    >
      {drawn ? (
        <table>
          <tbody>{parts.flatMap((p) => renderHunk(p.h, p.hi, notes, p.from, p.to, false, hunks[p.hi - 1]))}</tbody>
        </table>
      ) : (
        // A line for each row, its comments' too, so find in page and a copy have them, drawn or not.
        <pre>
          {parts
            .flatMap((p) => [
              ...(p.from === 0 ? [hunkTitle(p.h, notes, hunks[p.hi - 1])] : []),
              ...p.h.lines
                .slice(p.from, p.to)
                .flatMap((line, i) => [
                  line,
                  ...(posted.get(p.at + i) ?? []).map((body) => body.replaceAll('\n', ' ')),
                ]),
            ])
            .join('\n')}
        </pre>
      )}
    </div>
  );
});
