import { Check, Copy, MessageCircleQuestion, TextQuote } from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { cn } from '../lib/cn';
import { useCopied } from '../lib/clipboard';
import { COARSE } from './composer/shared';
import { Button, corner } from './ui/button';
import { floatClass } from './ui/floating';

/** The selection is done when it has not changed for this long with no button down: a third click may follow the second. */
const SETTLED_MS = 200;
/** A press on the bar has its click within this, and what the click does to the selection. */
const PRESS_MS = 500;
const GAP = 8;
/** The bar's height, with buttons of 44px for a finger, and half of its greatest width: enough to keep it inside the conversation. */
const HEIGHT = 36;
const COARSE_HEIGHT = 52;
const HALF = 140;
/** The dock lies over this much of the conversation's foot (TaskDock.tsx). */
const DOCK = 44;

const elementOf = (node: Node) => (node instanceof Element ? node : node.parentElement);

/** The selection when it is in one reply of `view` (`data-reply-text`, transcript/messages.tsx); null for any other. */
function selectedReply(view: HTMLElement): { text: string; range: Range } | null {
  const selection = document.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  // A copy: the selection follows changes of its own range.
  const range = selection.getRangeAt(0).cloneRange();
  const reply = elementOf(range.startContainer)?.closest('[data-reply-text]');
  if (!reply || !view.contains(reply)) return null;
  if (!reply.contains(range.endContainer)) {
    // A triple click ends at the start of the next block, which can be past the reply with no text of its own.
    const rest = range.cloneRange();
    rest.setStartAfter(reply);
    if (rest.toString().trim()) return null;
    range.setEndAfter(reply.lastChild ?? reply);
  }
  const text = selection
    .toString()
    .replaceAll('\u00a0', ' ')
    .replace(/^\s*\n|\s+$/g, '');
  return text.trim() ? { text, range } : null;
}

interface Place {
  text: string;
  /** In the conversation's box: the bar's middle, and its top. */
  x: number;
  y: number;
}

/** Where the bar goes: at the end of the selection the pointer is at, with the other end as the second choice. */
function placeAt(view: HTMLElement, range: Range, point: { x: number; y: number } | null, touch: boolean) {
  const box = view.getBoundingClientRect();
  const r = range.getBoundingClientRect();
  const height = window.matchMedia(COARSE).matches ? COARSE_HEIGHT : HEIGHT;
  const lowest = box.height - DOCK - height - GAP;
  const half = Math.min(HALF, box.width / 2);
  const middle = (x: number) => Math.max(half, Math.min(box.width - half, x));
  // A phone puts its own menu at the selection: the bar goes to the foot of the conversation, clear of it.
  if (touch) return { x: middle(box.width / 2), y: Math.max(GAP, lowest) };
  const above = r.top - box.top - height - GAP;
  const below = r.bottom - box.top + GAP;
  const down = !!point && r.height > 40 && point.y > (r.top + r.bottom) / 2;
  const fits = (y: number) => y >= GAP && y <= lowest;
  const [first, second] = down ? [below, above] : [above, below];
  const y = fits(first) ? first : fits(second) ? second : Math.max(GAP, Math.min(lowest, first));
  return { x: middle((point?.x ?? (r.left + r.right) / 2) - box.left), y };
}

/**
 * The small bar at text selected in one reply: Quote it in the message box, Ask aside about it, Copy it. It takes no
 * focus and leaves the selection as it is; Tab goes from the text to it. Esc, a press elsewhere and a scroll close it.
 */
export function QuoteBar({
  view,
  onQuote,
  onAside,
}: Readonly<{
  view: RefObject<HTMLElement | null>;
  /** Absent when there is no box to put it in; without both, no bar. */
  onQuote?: (text: string) => void;
  onAside?: (text: string) => void;
}>) {
  const [at, setAt] = useState<Place | null>(null);
  const [copied, copy] = useCopied();
  const bar = useRef<HTMLDivElement>(null);
  const offered = !!onQuote || !!onAside;
  if (at && !offered) setAt(null);

  useEffect(() => {
    if (!offered) return;
    let timer = 0;
    let down = false;
    let touch = false;
    let pressed = -PRESS_MS;
    let point: { x: number; y: number } | null = null;
    const conversation = view.current;
    const read = () => {
      const found = view.current && selectedReply(view.current);
      setAt(found ? { text: found.text, ...placeAt(view.current!, found.range, point, touch) } : null);
    };
    const soon = () => {
      window.clearTimeout(timer);
      if (!down) timer = window.setTimeout(read, SETTLED_MS);
    };
    const close = () => {
      window.clearTimeout(timer);
      if (bar.current?.contains(document.activeElement)) conversation?.focus({ preventScroll: true });
      setAt(null);
    };
    /** Whether `e` is on the bar, which then keeps through what its press does to the selection. */
    const onBar = (e: Event) => {
      const on = !!bar.current?.contains(e.target as Node);
      if (on) pressed = e.timeStamp;
      return on;
    };
    const onDown = (e: PointerEvent) => {
      down = true;
      window.clearTimeout(timer);
      if (onBar(e)) return;
      touch = e.pointerType === 'touch';
      setAt(null);
    };
    const onUp = (e: PointerEvent) => {
      down = false;
      if (onBar(e)) return;
      point = { x: e.clientX, y: e.clientY };
      soon();
    };
    const onSelection = (e: Event) => {
      // A press on the bar can end the selection on a phone, before its click, and Copy can move it.
      if (down || e.timeStamp - pressed < PRESS_MS) return;
      if (document.getSelection()?.isCollapsed !== false) close();
      else soon();
    };
    const onKey = (e: KeyboardEvent) => {
      point = null;
      if (!bar.current) return;
      const from = e.target as Node;
      if (e.key === 'Escape') close();
      else if (!onBar(e) && e.key === 'Tab' && !e.shiftKey && (from === document.body || conversation?.contains(from)))
        // It comes next after the text, not after all that takes the focus below it.
        bar.current.querySelector('button')!.focus();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('pointerup', onUp, true);
    document.addEventListener('pointercancel', onUp, true);
    document.addEventListener('selectionchange', onSelection);
    document.addEventListener('keydown', onKey, true);
    conversation?.addEventListener('scroll', close, { passive: true });
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('pointerup', onUp, true);
      document.removeEventListener('pointercancel', onUp, true);
      document.removeEventListener('selectionchange', onSelection);
      document.removeEventListener('keydown', onKey, true);
      conversation?.removeEventListener('scroll', close);
    };
  }, [offered, view]);

  if (!at || !offered) return null;
  const take = (put: (text: string) => void) => () => {
    setAt(null);
    document.getSelection()?.removeAllRanges();
    put(at.text);
  };
  const size = 'pointer-coarse:h-11 pointer-coarse:px-3';
  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label="Selected text"
      tabIndex={-1}
      // The press leaves the selection and the focus where they are.
      onMouseDown={(e) => e.preventDefault()}
      className={cn(
        'absolute z-10 flex -translate-x-1/2 items-center gap-0.5 p-1 shadow-float select-none animate-fade-in',
        corner.md,
        floatClass,
      )}
      style={{ left: at.x, top: at.y }}
    >
      {onQuote && (
        <Button size="sm" className={size} onClick={take(onQuote)}>
          <TextQuote />
          Quote
        </Button>
      )}
      {onAside && (
        <Button size="sm" className={size} onClick={take(onAside)}>
          <MessageCircleQuestion />
          Ask aside
        </Button>
      )}
      <Button size="sm" className={size} onClick={() => copy(at.text)}>
        {copied ? <Check /> : <Copy />}
        {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}
