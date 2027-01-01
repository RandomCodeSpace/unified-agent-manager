// A list of threads must not move under the pointer. Nodaic's `Rows` keeps its order while a person uses it, and for a
// moment after that. Home and the sidebar are two lists of the same threads, and each of them knows only its own use: here
// the use of one counts for both, so no row moves as the other one comes to the screen.
import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';

/** How long the order stays after the last use, in milliseconds: as in Nodaic. */
const PAUSE = 10_000;
const USES = ['pointerenter', 'pointerleave', 'focusin', 'focusout', 'keydown', 'scroll'] as const;

const used = new Set<HTMLElement>();
const listeners = new Set<() => void>();
function set(list: HTMLElement, use: boolean) {
  if (used.has(list) === use) return;
  if (use) used.add(list);
  else used.delete(list);
  for (const tell of listeners) tell();
}
const subscribe = (tell: () => void) => {
  listeners.add(tell);
  return () => void listeners.delete(tell);
};
const inUse = () => used.size > 0;

/** Says when a person uses this list: the pointer or the focus is in it. */
export function useListUse(view: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const list = view.current;
    if (!list) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    const look = () => {
      if (!over && !list.contains(document.activeElement)) set(list, false);
    };
    const use = ({ type }: Event) => {
      if (type === 'pointerenter') over = true;
      if (type === 'pointerleave') over = false;
      set(list, true);
      clearTimeout(timer);
      timer = setTimeout(look, PAUSE);
    };
    for (const name of USES) list.addEventListener(name, use, { passive: true });
    return () => {
      clearTimeout(timer);
      for (const name of USES) list.removeEventListener(name, use);
      set(list, false);
    };
  }, [view]);
}

/** `now` in the order of `held`, for what both have. Something new has its own place. */
export function holdOrder<T>(held: readonly T[], now: readonly T[], keyOf: (item: T) => string): readonly T[] {
  const items = new Map(now.map((item) => [keyOf(item), item]));
  const known = new Set(held.map(keyOf));
  const queue = held.flatMap((item) => items.get(keyOf(item)) ?? []);
  let next = 0;
  const order = now.map((item) => (known.has(keyOf(item)) ? (queue[next++] ?? item) : item));
  return order.every((item, at) => item === now[at]) ? now : order;
}

/** `now`, whose order stays while somebody uses a list of threads. `keyOf` is a function of the module. */
export function useHeldOrder<T>(now: readonly T[], keyOf: (item: T) => string): readonly T[] {
  const use = useSyncExternalStore(subscribe, inUse);
  const [kept, setKept] = useState({ now, use, shown: now });
  if (kept.now === now && kept.use === use) return kept.shown;
  const shown = use ? holdOrder(kept.shown, now, keyOf) : now;
  setKept({ now, use, shown });
  return shown;
}
