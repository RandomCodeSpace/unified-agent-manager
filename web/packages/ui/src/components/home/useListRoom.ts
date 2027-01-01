// How wide the list of Home is: the part that it has beside a thread too, and the words beside it.
import { useLayoutEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import { readJSON, writeJSON } from '../../lib/storage';

/** Nodaic's `Rows` puts the words of a row beside its name from here on, and below it in a smaller place. */
const COLUMNS = 912;
/** From here on it has more space between its columns. */
const SPACIOUS = 1296;
/** The width of one letter of a command in a row, in pixels. */
const LETTER = 7.25;

const limit = (least: number, size: number, most: number) => Math.max(least, Math.min(size, most));

/** Where Nodaic's `Workspace` keeps the width of the sidebar: a number, or nothing for the normal one. */
const KEPT = 'uam:sidebar';

/** The least and the most that the window allows, as Nodaic's `Workspace` has it. */
export const sideLimits = () => ({ least: 240, most: Math.max(240, Math.min(560, window.innerWidth - 480)) });

export const sideWidth = () => {
  const { least, most } = sideLimits();
  return limit(least, readJSON<number>(KEPT, 0) || 320, most);
};

/** Keeps the width for the list of Home and for the sidebar of the other views; 0 is the normal one. */
export function chooseSideWidth(size: number) {
  if (size) writeJSON(KEPT, Math.round(size));
  else localStorage.removeItem(KEPT);
  // `Workspace` hears of a change by another part only as it hears of one in another tab.
  window.dispatchEvent(new StorageEvent('storage', { key: KEPT }));
}

function onSideWidth(changed: () => void) {
  window.addEventListener('storage', changed);
  return () => window.removeEventListener('storage', changed);
}

export function useListRoom(page: RefObject<HTMLElement | null>, rail: boolean) {
  const [width, setWidth] = useState(() => window.innerWidth - (rail ? 48 : 0));
  useLayoutEffect(() => {
    const element = page.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const sizes = new ResizeObserver(() => element.clientWidth && setWidth(element.clientWidth));
    sizes.observe(element);
    return () => sizes.disconnect();
  }, [page]);
  const side = useSyncExternalStore(onSideWidth, sideWidth);
  const letters = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return { side, ...roomOf(width, side, letters / 16) };
}

/** `scale`: how much larger than usual the letters of this browser are. The list grows with them, but not its `side`. */
export function roomOf(width: number, side: number, scale = 1) {
  const room = width / scale;
  const columns = room >= COLUMNS;
  const [space, act, ends] = room >= SPACIOUS ? [24, 200, 88] : [16, 184, 72];
  // The space around the rows, and the one of a scroll bar.
  const words = Math.min(900, room - side / scale - 16 - 48 - 8 - 2 * space - act - ends);
  // Below the name, the words wrap and are always there in full: this is only what is still good to read there.
  return { columns, fits: columns ? Math.floor(words / LETTER) : 240 };
}
