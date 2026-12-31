// The two ends of a conversation whose history comes in pages.
import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject, type TouchEvent, type WheelEvent } from 'react';
import type { Item } from '../../api';
import { boundItems } from '../../lib/historyWindow';
import { editing } from '../../lib/overlays';

export type Direction = 'older' | 'newer';

/** A conversation with so many items reads more only for a reader who moves, while it does not fill some views. */
const READ_BY_ITSELF = 100;

/**
 * What the conversation is told of each end that is not loaded. It asks for a page as the reader comes near.
 *
 * Steps that are folded take no room, so a long history may never fill the view. And a page can take others away at the
 * other end, which can be near too. So such a page waits until the reader moves that way.
 */
export function useEnds({
  items,
  before,
  after,
  request,
  active,
  scroller,
  read,
  toStart,
  toLatest,
}: {
  items: Item[];
  /** Where the older items begin; empty when all are here. */ before?: string;
  after?: string;
  /** The page on its way, or the one that did not come. */
  request?: { direction?: Direction; loading?: boolean; error?: string } | null;
  /** Something can answer. */ active: boolean;
  scroller: RefObject<HTMLElement | null>;
  read: (direction: Direction) => void;
  /** Goes to the true start: older items are not loaded. */ toStart: () => void;
  /** Goes to the true end: newer items are not loaded. */ toLatest: () => void;
}) {
  /** Where the reader moved since the last page came. */
  const moved = useRef<Direction | null>(null);
  /** The end that waits for the reader. */
  const waiting = useRef<Direction | null>(null);
  /** The end whose page is on its way. */
  const coming = useRef<Direction | null>(null);
  useLayoutEffect(() => {
    if (request?.loading) coming.current = request.direction ?? 'older';
    else if (coming.current) {
      // The reader went to the newest message before it came: the next move that way reads it.
      if (!request?.error) waiting.current = coming.current;
      coming.current = null;
    }
  }, [request]);
  useLayoutEffect(() => {
    moved.current = null;
    waiting.current = null;
  }, [before, after]);

  const near = (direction: Direction) => {
    const view = scroller.current;
    const isShort = !!view && view.scrollHeight < view.clientHeight * 3;
    const waits = !!after || (isShort && boundItems(items, 'newer', READ_BY_ITSELF).droppedBefore.length > 0);
    const atNewest = !!view && view.scrollHeight - view.scrollTop - view.clientHeight < 1;
    if (waiting.current === direction && atNewest) return;
    if (waits && moved.current !== direction) waiting.current = direction;
    else read(direction);
  };
  const moves = (direction: Direction) => {
    moved.current = direction;
    if (waiting.current !== direction) return;
    waiting.current = null;
    read(direction);
  };
  const end = (direction: Direction) => {
    // The conversation asks one time for each end that it can have more of: not while nothing can answer.
    if (!(direction === 'older' ? before : after) || !active) return undefined;
    const failed = !!request?.error && (request.direction ?? 'older') === direction;
    return {
      state: failed ? 'failed' : request?.loading ? 'loading' : 'more',
      onLoad: () => (failed ? read(direction) : near(direction)),
    } as const;
  };

  const touchY = useRef(0);
  /** The message field is beside the conversation: what happens in it is no move of the reader. */
  const inView = (event: { target: EventTarget }) => !!scroller.current?.contains(event.target as Node);
  return {
    older: end('older'),
    newer: end('newer'),
    /** For an element around the conversation. */
    handlers: {
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (event.defaultPrevented || !inView(event) || editing()) return;
        const { key, shiftKey } = event;
        if (['ArrowUp', 'PageUp', 'Home'].includes(key) || (key === ' ' && shiftKey)) moves('older');
        if (['ArrowDown', 'PageDown', 'End'].includes(key) || (key === ' ' && !shiftKey)) moves('newer');
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        // Home reaches the first message in one press, as End reaches the last.
        const go = key === 'Home' && before ? toStart : key === 'End' && after ? toLatest : undefined;
        if (!go) return;
        event.preventDefault();
        go();
      },
      onWheel: (event: WheelEvent<HTMLElement>) => {
        if (event.deltaY && !event.ctrlKey && inView(event)) moves(event.deltaY < 0 ? 'older' : 'newer');
      },
      onTouchStart: (event: TouchEvent<HTMLElement>) => {
        touchY.current = event.touches[0]?.clientY ?? 0;
      },
      onTouchMove: (event: TouchEvent<HTMLElement>) => {
        const y = event.touches[0]?.clientY ?? 0;
        if (y !== touchY.current && inView(event)) moves(y > touchY.current ? 'older' : 'newer');
        touchY.current = y;
      },
    },
  };
}
