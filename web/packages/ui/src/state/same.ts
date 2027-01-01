// What did not change stays the same object, so the parts of the page that show it do not draw again.

import type { SessionDetail } from '../api';

/** `prev` when it equals `next`, else `next`. */
export function same<T>(prev: T, next: T): T {
  return sameJSON(prev, next) ? prev : next;
}

/** `next`, with each entry equal to the one of the same ID in `prev` replaced by that one; `prev` itself when nothing changed. */
export function keepSame<T extends { id: string }>(prev: T[], next: T[]): T[] {
  const old = new Map(prev.map((v) => [v.id, v]));
  const out = next.map((v) => {
    const o = old.get(v.id);
    return o && sameJSON(o, v) ? o : v;
  });
  return out.length === prev.length && out.every((v, i) => v === prev[i]) ? prev : out;
}

/** `next`, with each value equal to the one of the same key in `prev` replaced by that one; `prev` itself when nothing changed. */
export function sameEntries<T>(
  prev: Readonly<Record<string, T>>,
  next: Record<string, T>,
): Readonly<Record<string, T>> {
  const keys = Object.keys(next);
  const out = Object.fromEntries(keys.map((k) => [k, Object.hasOwn(prev, k) ? same(prev[k], next[k]) : next[k]]));
  return keys.length === Object.keys(prev).length && keys.every((k) => out[k] === prev[k]) ? prev : out;
}

/** Deep equality of JSON values: what the stream sends. */
export function sameJSON(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    a === null ||
    b === null ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every(
    (k) => Object.hasOwn(b, k) && sameJSON((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

/** The same Task apart from its transcript rows: the window, the latest rows and the index are new arrays on every streamed frame. */
export function sameOutsideTranscript(a: SessionDetail, b: SessionDetail): boolean {
  if (a === b) return true;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof SessionDetail)[]);
  for (const k of ['items', 'recent_items', 'history_index'] as const) keys.delete(k);
  for (const k of keys) if (a[k] !== b[k]) return false;
  return true;
}
