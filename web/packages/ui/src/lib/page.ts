// The state of the page as its parts read it: it stays outside React (state/pageStore.ts), and each part takes only the
// fact that it shows.

import { createContext, useContext, useEffectEvent, useLayoutEffect, useReducer, useRef } from 'react';
import { initialState, type Connection, type State } from '../state.ts';
import { createPageStore, type PageStore } from '../state/pageStore.ts';

/** Without a page around it, as in a test of one part, a part reads the state from before the first snapshot. */
export const Page = createContext<PageStore>(
  createPageStore(initialState, { append: () => {}, set: () => {}, delete: () => {} }),
);

/** The connection when it is lost. A thread that opens only connects, which is no loss. */
export const lostConnection = ({ connection }: State): Extract<Connection, 'reconnecting' | 'offline'> | null =>
  connection === 'reconnecting' || connection === 'offline' ? connection : null;

/** The store itself: to change the state, and to read it at a press. */
export const useStore = () => useContext(Page);

/**
 * One fact of the state. The part draws again only when `pick` gives another value, so `pick` must give the same object
 * while its fact is the same: a part of the state itself, or a plain value.
 *
 * It is not `useSyncExternalStore`, which makes each change urgent: a page of older messages and a new row of the list
 * come in a transition, which a scroll or a key can interrupt.
 */
export function usePage<T>(pick: (state: State) => T): T {
  const store = useStore();
  const [, draw] = useReducer((n: number) => n + 1, 0);
  const value = pick(store.shown());
  const seen = useRef(value);
  const look = useEffectEvent(() => {
    const next = pick(store.shown());
    if (Object.is(next, seen.current)) return;
    seen.current = next;
    draw();
  });
  useLayoutEffect(() => {
    // The state can be new since this was drawn.
    seen.current = value;
    look();
  });
  useLayoutEffect(() => store.subscribe(() => look()), [store]);
  return value;
}
