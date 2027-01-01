// The width of the list of threads, which Home and the sidebar beside a thread have in common. This browser remembers it.
import { useSyncExternalStore } from 'react';
import { readJSON, writeJSON } from './storage';

export const NORMAL_SIDE = 320;
/** The least and the most that the window allows, as Nodaic's `Workspace` has it. */
export const sideLimits = () => ({ min: 240, max: Math.max(240, Math.min(560, window.innerWidth - 480)) });

const KEPT = 'uam:sidebar';
const kept = () => readJSON(KEPT, NORMAL_SIDE);
/** The width where the storage of the browser is full or blocked: it is for this page only. */
let unsaved: number | undefined;
const now = () => unsaved ?? kept();
const listeners = new Set<() => void>();

export function chooseSideWidth(size: number) {
  writeJSON(KEPT, size);
  unsaved = kept() === size ? undefined : size;
  for (const tell of listeners) tell();
}

function listen(tell: () => void) {
  listeners.add(tell);
  // Another tab.
  window.addEventListener('storage', tell);
  return () => {
    listeners.delete(tell);
    window.removeEventListener('storage', tell);
  };
}

/** What the person chose. A small window can have less room. */
export const useSideWidth = () => useSyncExternalStore(listen, now);
