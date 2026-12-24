import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { cn } from '../../lib/cn';
import { markOf, messageAt, messageStart, railMarks, type OwnMessages } from '../../lib/ownMessages';
import type { Item } from '../../api';
import { clockTime } from '../common';
import { corner } from '../ui/button';
import { floatClass } from '../ui/floating';

/** The rail's free space at the top of the conversation, and at its foot, over which the dock lies (TaskDock.tsx). */
const TOP = 8;
const FOOT = 48;
/** The gutter beside the text: `md:px-6` of the transcript. */
const GUTTER = 24;
/** A press that moved this far selects text; it is no click on a mark. */
const MOVED = 4;
/** The reader's own input, but for the rail's keys: after it a mark they chose is no longer where they are. */
const INPUT = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;

/** "16:42", "yesterday 16:42", "28 Sep 16:42", in the browser's locale. */
function sentAt(iso: string, now = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days <= 0) return clockTime(at);
  if (days === 1) return `yesterday ${clockTime(at)}`;
  const date = at.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(at.getFullYear() !== now.getFullYear() && { year: 'numeric' }),
  });
  return `${date} ${clockTime(at)}`;
}

/**
 * The place of the user's message in view: the first one in the upper part of the conversation, else the one whose
 * turn fills it. One observer tells when a message or a turn comes or goes there; nothing is measured on a scroll.
 */
function useInView(
  view: RefObject<HTMLElement | null>,
  log: RefObject<HTMLElement | null>,
  { list, place }: OwnMessages,
  turns: readonly string[],
  above: number,
): number {
  const [at, setAt] = useState(list.length - 1);
  useEffect(() => {
    if (!view.current || !log.current || typeof IntersectionObserver === 'undefined') return;
    const own = new Set(list.map((m) => m.id));
    const there = new Set<HTMLElement>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries)
          if (isIntersecting) there.add(target as HTMLElement);
          else there.delete(target as HTMLElement);
        let message = Infinity;
        let turn = -1;
        for (const { dataset } of there)
          if (dataset.reply === undefined) message = Math.min(message, place.get(dataset.historyAnchor!) ?? Infinity);
          else turn = Math.max(turn, place.get(dataset.reply) ?? above);
        if (there.size) setAt(Math.max(0, message < Infinity ? message : turn));
      },
      { root: view.current, rootMargin: '0px 0px -60% 0px' },
    );
    for (const node of log.current.querySelectorAll<HTMLElement>('[data-history-anchor], [data-reply]'))
      if (node.dataset.reply !== undefined || own.has(node.dataset.historyAnchor!)) observer.observe(node);
    return () => observer.disconnect();
  }, [view, log, list, place, turns, above]);
  return at;
}

/** From the start of a mark's part of the rail to its 2px line. */
const lead = (pitch: number) => Math.floor(pitch / 2) - 1;

/** One mark that stands out from the others. */
const Mark = ({ at, pitch, className }: Readonly<{ at: number; pitch: number; className: string }>) => (
  <span
    className={cn('absolute left-0 h-0.5 rounded-full forced-colors:bg-[Highlight]', className)}
    style={{ top: at * pitch + lead(pitch) }}
  />
);

/**
 * One thin mark for each of the user's messages, in the gutter at the left edge of the conversation: the one in view
 * is accent blue and longer. Pointing at one shows the message; a click goes there, also to one whose page is not
 * loaded. The rail itself takes no pointer event: the conversation below it scrolls and selects text as without it.
 */
export function MessageRail({
  messages,
  turns,
  above,
  view,
  log,
  atEnd,
  items,
  onGo,
}: Readonly<{
  messages: OwnMessages;
  /** The turns that are drawn (`drawnTurns`): the same list until others are. */
  turns: readonly string[];
  /** The place of the message whose reply starts above what is drawn; -1 without one. */
  above: number;
  view: RefObject<HTMLElement | null>;
  log: RefObject<HTMLElement | null>;
  /** The conversation is at its end: the last message is the one in view, however short its turn is. */
  atEnd: boolean;
  /** The loaded items, for the text of the card. */
  items: () => readonly Item[];
  /** Goes to a message, loading what is missing; false when it is not there. */
  onGo: (id: string) => Promise<boolean>;
}>) {
  const { list } = messages;
  const count = list.length;
  const root = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  const inView = useInView(view, log, messages, turns, above);
  /** The message whose card shows: under the pointer, or chosen with the arrow keys. */
  const [shown, setShown] = useState<{ at: number; by: 'pointer' | 'keys' } | null>(null);
  /** The message the reader went to. It stays marked until they scroll, also while its page loads. */
  const [chosen, setChosen] = useState<{ id: string; there: boolean } | null>(null);
  const [counted, setCounted] = useState(count);
  if (counted !== count) {
    setCounted(count);
    if (chosen?.there) setChosen(null);
  }
  const { marks, pitch } = railMarks(count, height - TOP - FOOT);
  const length = marks * pitch;
  const top = TOP + Math.max(0, Math.round((height - TOP - FOOT - length) / 2));
  const chosenAt = chosen ? list.findIndex((m) => m.id === chosen.id) : -1;
  const current = chosenAt >= 0 ? chosenAt : atEnd ? count - 1 : Math.min(inView, count - 1);
  const card = shown && shown.at < count ? shown.at : null;

  useLayoutEffect(() => {
    const el = root.current!;
    setHeight(el.clientHeight);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => setHeight(el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const there = !!chosen?.there;
  useEffect(() => {
    if (!there) return;
    const rail = root.current;
    const done = (e: Event) => {
      if (!rail?.contains(e.target as Node)) setChosen(null);
    };
    const options = { capture: true, passive: true };
    for (const type of INPUT) document.addEventListener(type, done, options);
    return () => {
      for (const type of INPUT) document.removeEventListener(type, done, options);
    };
  }, [there]);

  function go(at: number) {
    const { id } = list[at];
    setShown(null);
    // A double click is one jump: a second would end the first.
    if (chosen?.id === id && !chosen.there) return;
    setChosen({ id, there: false });
    void onGo(id).then((found) =>
      setChosen((now) => (now?.id !== id || now.there ? now : found ? { id, there: true } : null)),
    );
  }

  // The pointer is followed on the pane, not on the rail: a press in the gutter still starts a selection of the text
  // and the wheel still scrolls it. TaskSidePanels asks `data-pointed` whether a press there is for a mark.
  const latest = useRef({ count, length, top, go });
  useLayoutEffect(() => {
    latest.current = { count, length, top, go };
  });
  useEffect(() => {
    const el = root.current!;
    const pane = el.parentElement!;
    let pressed: { x: number; y: number } | null = null;
    const at = (e: MouseEvent) => {
      const { count, length, top } = latest.current;
      // Read each time: a side panel, a banner or the window moves the pane under a pointer that stays in it.
      const box = pane.getBoundingClientRect();
      const x = e.clientX - box.left;
      const y = e.clientY - box.top - top;
      return length && x >= 0 && x < GUTTER && y >= -4 && y < length + 4 ? messageAt(y, count, length) : null;
    };
    const show = (next: number | null) => {
      el.toggleAttribute('data-pointed', next !== null);
      setShown((now) =>
        next === null ? (now?.by === 'pointer' ? null : now) : now?.at === next ? now : { at: next, by: 'pointer' },
      );
    };
    const onMove = (e: PointerEvent) => {
      // A drag selects text: it is no pointing at a mark.
      if (e.pointerType !== 'mouse' || (e.buttons && !pressed)) return;
      show(at(e));
    };
    const onDown = (e: PointerEvent) => {
      pressed = e.button === 0 && e.pointerType === 'mouse' && at(e) !== null ? { x: e.clientX, y: e.clientY } : null;
    };
    const onLeave = () => show(null);
    const onClick = (e: MouseEvent) => {
      const from = pressed;
      pressed = null;
      const to = at(e);
      if (!from || to === null || Math.hypot(e.clientX - from.x, e.clientY - from.y) > MOVED) return;
      latest.current.go(to);
    };
    pane.addEventListener('pointermove', onMove, { passive: true });
    pane.addEventListener('pointerdown', onDown, { passive: true });
    pane.addEventListener('pointerleave', onLeave);
    pane.addEventListener('click', onClick);
    return () => {
      pane.removeEventListener('pointermove', onMove);
      pane.removeEventListener('pointerdown', onDown);
      pane.removeEventListener('pointerleave', onLeave);
      pane.removeEventListener('click', onClick);
    };
  }, []);

  function onKeyDown(e: KeyboardEvent) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const from = shown?.at ?? current;
    const to = { ArrowUp: from - 1, ArrowDown: from + 1, Home: 0, End: count - 1 }[e.key];
    if (to !== undefined) setShown({ at: Math.max(0, Math.min(count - 1, to)), by: 'keys' });
    else if (e.key === 'Enter') go(from);
    else if (e.key === 'Escape' && shown) setShown(null);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  const said = card ?? Math.max(0, current);
  const start = card === null ? {} : messageStart(items(), list[card].id);
  const text = (at: number) => list[at].text || 'a message without text';
  return (
    <div ref={root} data-message-rail="" className="pointer-events-none absolute inset-y-0 left-0 z-10 w-6 select-none">
      <div
        // A slider moves with the arrow keys and says its value as it changes: which message, and how it starts.
        role="slider"
        tabIndex={0}
        aria-label="Your messages"
        aria-orientation="vertical"
        aria-valuemin={1}
        aria-valuemax={count}
        aria-valuenow={said + 1}
        aria-valuetext={`${said + 1} of ${count}: ${text(said)}`}
        className="absolute left-0.75 w-4.5 rounded-xs"
        style={{ top, height: length }}
        onKeyDown={onKeyDown}
        onFocus={(e) => e.currentTarget.matches(':focus-visible') && setShown({ at: Math.max(0, current), by: 'keys' })}
        onBlur={() => setShown((now) => (now?.by === 'keys' ? null : now))}
      >
        {/* One background, not an element for each mark: a layer over the conversation is composed on every scroll. */}
        <span
          data-marks={marks}
          className="absolute inset-y-0 left-0 w-2.5 [--mark:color-mix(in_srgb,var(--color-faint)_40%,transparent)] forced-colors:[--mark:CanvasText]"
          style={{
            backgroundImage: `linear-gradient(transparent ${lead(pitch)}px, var(--mark) ${lead(pitch)}px ${lead(pitch) + 2}px, transparent ${lead(pitch) + 2}px)`,
            backgroundSize: `100% ${pitch}px`,
          }}
        />
        {marks > 0 && current >= 0 && (
          <Mark at={markOf(current, count, marks)} pitch={pitch} className="w-4.5 bg-accent" />
        )}
        {marks > 0 && card !== null && card !== current && (
          <Mark at={markOf(card, count, marks)} pitch={pitch} className="w-3.5 bg-ink" />
        )}
      </div>
      {card !== null && (
        <Card
          text={start.text ?? text(card)}
          reply={start.reply}
          foot={[`${card + 1} of ${count}`, sentAt(list[card].time)].filter(Boolean).join(' · ')}
          y={top + ((card + 0.5) / count) * length}
          height={height}
        />
      )}
    </div>
  );
}

/** What a mark stands for, beside the rail: the message, the start of its reply when it is loaded, and when it was sent. */
function Card({
  text,
  reply,
  foot,
  y,
  height,
}: Readonly<{ text: string; reply?: string; foot: string; y: number; height: number }>) {
  // It hangs from the mark in the upper half and stands on it in the lower, so it never leaves the pane.
  const place: CSSProperties = y < height / 2 ? { top: Math.max(4, y - 20) } : { bottom: Math.max(4, height - y - 20) };
  return (
    <div
      aria-hidden="true"
      className={cn(
        'absolute left-6 flex w-80 max-w-[calc(100cqw-3rem)] flex-col gap-0.5 px-3 py-2 shadow-float',
        corner.md,
        floatClass,
      )}
      style={place}
    >
      <span className="line-clamp-2 text-ui text-ink wrap-anywhere">{text}</span>
      {reply && <span className="line-clamp-2 text-caption text-body wrap-anywhere">{reply}</span>}
      <span className="text-caption tabular-nums text-muted">{foot}</span>
    </div>
  );
}
