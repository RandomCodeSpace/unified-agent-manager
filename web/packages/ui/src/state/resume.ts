// A thread that the page still had comes back from the service: what did not change since stays the same object, so a pane
// that stayed ready (components/ThreadPanes.tsx) has nothing to draw.

import type { Item, SessionDetail } from '../api';
import { initialWindow } from '../lib/historyState.ts';
import { NO_VERSIONS, bodyKey } from './bodies.ts';
import { keepSame, same } from './same.ts';

/** Whether `fresh` goes on from the record that `was` shows: nothing of it is gone, also not by a rewind. */
const goesOn = (was: SessionDetail, fresh: SessionDetail) =>
  !!fresh.epoch &&
  was.epoch === fresh.epoch &&
  // The reader is at an older place, and the newest messages are not in the window.
  !was.history_after &&
  (was.outline ?? []).every((entry, i) => fresh.outline?.[i]?.id === entry.id);

/**
 * The thread as the service sent it, with the older messages that the page had read of it before (`was`). Null when what
 * the page had is of another record, or ends before the page that came starts.
 */
export function resumed(was: SessionDetail, fresh: SessionDetail): SessionDetail | null {
  if (!goesOn(was, fresh)) return null;
  const from = was.items.findIndex((item) => item.id === fresh.items[0]?.id);
  if (from < 0) return null;
  const items: Item[] = [...was.items.slice(0, from), ...fresh.items];
  const next = initialWindow({
    ...fresh,
    items: keepSame(was.items, items),
    history_before: from ? was.history_before : fresh.history_before,
  });
  const out = Object.fromEntries(
    Object.entries(next).map(([key, value]) => {
      const before = was[key as keyof SessionDetail];
      const list = key === 'items' || key === 'recent_items' || key === 'history_index';
      return [key, list ? keepSame((before as Item[]) ?? [], value as Item[]) : same(before, value)];
    }),
  ) as unknown as SessionDetail;
  const keys = Object.keys(out) as (keyof SessionDetail)[];
  // The number of the last frame is in the state as well (detailSeq).
  const nothingNew = keys.length === Object.keys(was).length && keys.every((k) => k === 'seq' || out[k] === was[k]);
  return nothingNew ? was : out;
}

/**
 * The items that are new since `was`, each with the number of the answer that brought it: an opened one reads its full text
 * again (Details.tsx).
 */
export function newSince(was: SessionDetail, now: SessionDetail, seq: number): Readonly<Record<string, number>> {
  if (was.items === now.items) return NO_VERSIONS;
  const old = new Set(was.items);
  const changed = now.items.filter((item) => item.compact && !old.has(item));
  return changed.length ? Object.fromEntries(changed.map((item) => [bodyKey(item.id), seq])) : NO_VERSIONS;
}
