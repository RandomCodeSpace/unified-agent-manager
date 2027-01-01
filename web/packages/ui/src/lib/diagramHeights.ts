import { readJSON, writeJSON } from './storage.ts';

/**
 * How tall each diagram was last drawn in this browser: its card stands that tall before the drawing is in, so the
 * text under it does not move. Kept by a hash of the source, never the source itself.
 */
const KEY = 'uam.graphHeights';
/** The height of what stands around each drawing: the head of its card and the edges. */
const FRAME = 'uam.graphFrame';
let frame = readJSON<unknown>(FRAME, 0);
/** How many are kept, the last drawn ones. */
export const KEPT_HEIGHTS = 200;
const heights: Record<string, unknown> = readJSON<Record<string, unknown> | null>(KEY, null) ?? {};

/** FNV-1a; the letter in front keeps the keys in the order they were added. */
function hash(source: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < source.length; i++) h = Math.imul(h ^ source.charCodeAt(i), 0x01000193);
  return `d${(h >>> 0).toString(36)}`;
}

export function drawnHeight(source: string): number | undefined {
  const height = heights[hash(source)];
  return typeof height === 'number' && height > 0 ? height : undefined;
}

/** The height of the whole card, while the code that draws it is on its way. */
export function cardHeight(source: string): number | undefined {
  const height = drawnHeight(source);
  return height && height + (typeof frame === 'number' ? frame : 0);
}

export function keepFrame(height: number) {
  if (height !== frame) writeJSON(FRAME, (frame = height));
}

export function keepDrawnHeight(source: string, height: number) {
  const key = hash(source);
  if (heights[key] === height) return;
  delete heights[key];
  heights[key] = height;
  const keys = Object.keys(heights);
  for (const old of keys.slice(0, Math.max(0, keys.length - KEPT_HEIGHTS))) delete heights[old];
  writeJSON(KEY, heights);
}
