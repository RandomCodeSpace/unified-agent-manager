// The lists of threads on the page (components/sidebar/threadRows.tsx).
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { RowsControl } from '@nodaic/ui';
import { isBehind } from './behind';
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
