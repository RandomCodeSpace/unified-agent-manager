// The lists of threads on the page (components/sidebar/threadRows.tsx).
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { RowSection, RowsControl } from '@nodaic/ui';
import { isBehind } from './behind';
import { useStore } from './page';
import { useVisit } from './visit';

interface RowList {
  control: RefObject<RowsControl | null>;
  /** The box that scrolls. */
  view: RefObject<HTMLElement | null>;
}

const lists = new Set<RowList>();
/** How far the lists of one name are scrolled. */
const places = new Map<string, number>();

/**
 * `place`: lists with the same rows at the same height have this name in common. The one that comes to the screen stands
 * where the other one was, so no row moves.
 */
export function useRowList(control: RowList['control'], view: RowList['view'], place?: string) {
  const visit = useVisit();
  useEffect(() => {
    const list = { control, view };
    lists.add(list);
    return () => void lists.delete(list);
  }, [control, view]);
  // As it is made, it takes the place from the memory of Nodaic. To ask the box for its place would cost a layout.
  const own = useRef<number>(undefined);
  const made = useRef(false);
  useLayoutEffect(() => {
    const top = place && made.current ? places.get(place) : undefined;
    made.current = true;
    if (top === undefined || top === own.current) return;
    view.current?.scrollTo(0, top);
    // The browser tells the list in the next frame, and a change of the rows before that would put the old place back.
    view.current?.dispatchEvent(new Event('scroll'));
  }, [visit, view, place]);
  useEffect(() => {
    const box = view.current;
    if (!box || !place) return;
    const keep = () => {
      own.current = box.scrollTop;
      places.set(place, own.current);
    };
    box.addEventListener('scroll', keep, { passive: true });
    return () => box.removeEventListener('scroll', keep);
  }, [view, place]);
}

/**
 * A thread that a press takes away keeps its row for some time, with Undo in it: in each list on the screen that has the
 * row, before it goes. `false`: none has it.
 */
export function leaveRow(...row: Parameters<RowsControl['leave']>): boolean {
  return [...lists]
    .filter(({ view }) => !view.current || !isBehind(view.current))
    .map(({ control }) => !!control.current?.leave(...row))
    .includes(true);
}

/** The thread that a person pinned a moment ago: its tray is at the top, and the list can be scrolled away from it. */
let pinned: { id: string; until: number } | null = null;
/** `null`: the thread was not pinned after all. */
export const showPinned = (id: string | null) => {
  pinned = id ? { id, until: Date.now() + 5000 } : null;
};

/** Goes to the top as soon as the list has the thread in its tray, and on to its row where the tray is longer than the view. */
export function useShowPinned({ control, view }: RowList, sections: readonly RowSection[] | undefined) {
  const store = useStore();
  useLayoutEffect(() => {
    if (!pinned || !view.current || isBehind(view.current)) return;
    const { id, until } = pinned;
    if (Date.now() > until) pinned = null;
    else if (
      store.shown().sessions.some((s) => s.id === id && s.pinned) &&
      sections?.some(({ rows }) => rows.some((row) => row.id === id))
    ) {
      pinned = null;
      view.current.scrollTo(0, 0);
      view.current.dispatchEvent(new Event('scroll'));
      control.current?.goTo(id);
    }
  }, [control, view, sections, store]);
}
