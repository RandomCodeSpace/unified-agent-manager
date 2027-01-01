import { readJSON, writeJSON } from './storage';

/** The names of the sizes until v0.24.40, and the names that Nodaic's `Workspace` reads. */
const NAMES = [
  ['uam.sidebar.width', 'uam:sidebar'],
  ['uam.panel.terminal-h', 'uam:bottom'],
  ['uam.panel.changes', 'uam.thread:panel'],
] as const;

/** Keeps the widths and the height that the user chose in a version before Nodaic. */
export function keepOldSizes() {
  for (const [before, now] of NAMES) {
    const size = readJSON<unknown>(before, 0);
    if (typeof size !== 'number' || !(size > 0)) continue;
    if (!readJSON<unknown>(now, 0)) writeJSON(now, size);
    // The disk can be full: the old one stays until the new one is there.
    if (!readJSON<unknown>(now, 0)) continue;
    try {
      localStorage.removeItem(before);
    } catch {
      /* Read again next time. */
    }
  }
}
