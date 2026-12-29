// The files of drafts whose composer is not on screen (lib/draftFiles.ts has the rules): this part is on the first load,
// for what ends them and for an update of the page, which waits for them.

import type { Pending } from '../components/Attachments';

/** The chips of a draft, and by chip the files that wait for a first Send. */
export interface DraftFiles {
  chips: Pending[];
  held: Map<string, File>;
}

/** Drafts whose composer has closed, by draft key. */
export const away = new Map<string, DraftFiles>();

/** Whether a reload would lose a file that no composer on screen shows. */
export const filesWait = () => [...away.values()].some((f) => f.chips.some((c) => !c.id && c.status !== 'error'));

/** The Thread or the Project is gone, or with no key the owner signed out: its uploads stop. */
export function forgetFiles(key?: string) {
  for (const [draft, { chips }] of away)
    if (!key || draft === key) {
      for (const c of chips) c.abort?.();
      away.delete(draft);
    }
}
