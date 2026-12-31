// Which cards and shelves of the list of threads are not in their first state. The list beside a thread and the one on
// Home are the same for the owner, so they share it, and this browser remembers it.
import { useSyncExternalStore } from 'react';
import { readJSON, writeJSON } from './storage';

const KEY = 'uam.shelves';
type Shelves = Readonly<Record<string, boolean>>;

let shelves: Shelves | undefined;
const listeners = new Set<() => void>();
const now = () => (shelves ??= readJSON<Shelves>(KEY, {}));

/** The other state of this one; only the ones not in their first state are kept. */
export function flipShelf(key: string) {
  const { [key]: flipped, ...rest } = now();
  shelves = flipped ? rest : { ...rest, [key]: true };
  writeJSON(KEY, shelves);
  listeners.forEach((l) => l());
}

/** Reads them anew the next time that a list shows, for tests. */
export const forgetShelves = () => void (shelves = undefined);

export const useShelves = (): Shelves =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, now);
