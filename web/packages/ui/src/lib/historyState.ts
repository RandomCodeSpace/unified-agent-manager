import type { HistoryPage, Item, SessionDetail } from '../api';
import {
  boundItems,
  idleSteerEcho,
  itemCursor,
  mergeItems,
  placeIdleSteerEchoes,
  TAIL_ITEMS,
} from './historyWindow.ts';
import { isRealUserTurn, openCall } from './turnState.ts';
import { ASK_TOOL, FORM_TOOL } from './transcript/asked.ts';

/** Identity/grouping records survive page eviction; no deferred or chat text does, but a question with its answer: how it ended is in its words. */
export function indexItem(item: Item): Item {
  const tool = item.tool;
  return {
    id: item.id,
    kind: item.kind,
    time: item.time,
    ended_at: item.ended_at,
    agent_id: item.agent_id,
    delivery: item.delivery,
    ...(item.steer_status ? { steer_status: item.steer_status } : {}),
    compact: item.compact,
    ...(tool
      ? {
          tool: {
            name: tool.name,
            status: tool.status,
            ...(tool.name === ASK_TOOL || tool.name === FORM_TOOL ? { input: tool.input, output: tool.output } : {}),
          },
        }
      : {}),
  };
}
/** A provider idle echo starts a new turn at its actual position, after any old-turn output. */
export function upsertTranscriptItem(items: Item[], item: Item): Item[] {
  const at = items.findIndex((previous) => previous.id === item.id);
  if (at < 0) return [...items, item];
  if (idleSteerEcho(items[at], item)) return [...items.slice(0, at), ...items.slice(at + 1), item];
  const next = items.slice();
  next[at] = item;
  return next;
}
export function indexPage(held: Item[] | undefined, items: Item[], direction: 'older' | 'newer' = 'newer'): Item[] {
  const index = held ?? [];
  const incoming = items.map(indexItem),
    fresh = new Map(incoming.map((item) => [item.id, item]));
  const known = new Map(index.map((item) => [item.id, item]));
  const moved = new Set(
    incoming
      .filter((item) => {
        const previous = known.get(item.id);
        return previous && idleSteerEcho(previous, item);
      })
      .map((item) => item.id),
  );
  // The index holds only the newest items: what a page read forward has from before them does not go behind them.
  const oldest = Date.parse(index[0]?.time ?? '');
  const before = incoming.filter(
    (item) => !known.has(item.id) && (direction === 'older' || Date.parse(item.time) < oldest),
  );
  const updated = index.filter((item) => !moved.has(item.id)).map((item) => fresh.get(item.id) ?? item);
  const after = incoming.filter((item) => moved.has(item.id) || (!known.has(item.id) && !before.includes(item)));
  const merged = [...before, ...updated, ...after];
  return placeIdleSteerEchoes(merged, incoming, moved).slice(-2000);
}
/**
 * The older items that the page has of this conversation, for a new copy that holds only the newest ones: the reader stays
 * where they are. They must reach the new copy, and what could still change since is not taken over.
 */
function withOlder(detail: SessionDetail, held: SessionDetail | null | undefined): SessionDetail {
  if (held?.id !== detail.id || !detail.epoch || held.epoch !== detail.epoch) return detail;
  const [first] = detail.items;
  const at = first ? held.items.findIndex((item) => item.id === first.id) : -1;
  const older = held.items.slice(0, Math.max(at, 0));
  const from = older.findLastIndex((item) => item.partial || openCall(item.tool?.status)) + 1;
  if (from >= older.length) return detail;
  return {
    ...detail,
    items: [...older.slice(from), ...detail.items],
    history_before: from ? itemCursor(older[from].id) : held.history_before,
  };
}

/** The items to start with. `held`: the copy of this conversation that the page has. */
export function initialWindow(given: SessionDetail, held?: SessionDetail | null): SessionDetail {
  if (given.representation !== 'compact-v1') return given;
  const detail = withOlder(given, held);
  const bounded = boundItems(detail.items, 'newer');
  const tail = boundItems(detail.items, 'newer', TAIL_ITEMS);
  return {
    ...detail,
    items: bounded.items,
    history_before: bounded.droppedBefore.length ? itemCursor(bounded.items[0].id) : detail.history_before,
    history_after: '',
    recent_items: tail.items,
    recent_before: tail.droppedBefore.length ? itemCursor(tail.items[0].id) : detail.history_before,
    history_index: indexPage([], detail.items),
  };
}
export function windowPage(detail: SessionDetail, page: HistoryPage, direction: 'older' | 'newer'): SessionDetail {
  if (detail.representation !== 'compact-v1' || page.after === undefined)
    return { ...detail, items: mergeItems(detail.items, page.items, direction), history_before: page.before };
  const merged = mergeItems(detail.items, page.items, direction);
  const bounded = boundItems(merged, direction);
  let before = detail.history_before;
  if (bounded.droppedBefore.length) before = itemCursor(bounded.items[0].id);
  else if (direction === 'older') before = page.before;
  let after = detail.history_after ?? '';
  if (bounded.droppedAfter.length) after = itemCursor(bounded.items.at(-1)!.id);
  else if (direction === 'newer') after = page.after ?? '';
  return {
    ...detail,
    items: bounded.items,
    history_before: before,
    history_after: after,
    history_index: indexPage(detail.history_index, page.items, direction),
  };
}
export function recentProjection(detail: SessionDetail): SessionDetail {
  const { recent_items, recent_before, history_index: _index, ...rest } = detail;
  return {
    ...rest,
    items: recent_items ?? detail.items,
    history_before: recent_before ?? detail.history_before,
    history_after: '',
  };
}
// During a read the requested boundary must survive until its page can join the window.
export function liveEdge(after?: string, page?: { direction?: 'older' | 'newer' }) {
  return page ? (page.direction ?? 'older') : after ? 'older' : 'newer';
}

/** Reapply limits after live changes, preserving the reader's end when detached. */
export function liveWindow(
  detail: SessionDetail,
  edge: 'older' | 'newer',
  items: Item[],
  tail: Item[],
  changed: Item[] = [],
): SessionDetail {
  if (detail.representation !== 'compact-v1') return { ...detail, items };
  const bounded = boundItems(items, edge);
  const latest = boundItems(tail, 'newer', TAIL_ITEMS);
  return {
    ...detail,
    items: bounded.items,
    history_before: bounded.droppedBefore.length ? itemCursor(bounded.items[0].id) : detail.history_before,
    history_after: bounded.droppedAfter.length ? itemCursor(bounded.items.at(-1)!.id) : detail.history_after,
    recent_items: latest.items,
    recent_before: latest.droppedBefore.length ? itemCursor(latest.items[0].id) : detail.recent_before,
    history_index: changed.length ? indexPage(detail.history_index, changed) : detail.history_index,
  };
}

/** Keep each turn's disclosure identity stable while older history extends it. */
export function groupIdentities(
  items: Item[],
  previous?: Map<string, string>,
  starts: (item: Item) => boolean = isRealUserTurn,
): Map<string, string> {
  const identities = new Map<string, string>();
  const used = new Set<string>();
  const known = new Set(items.map((item) => item.id));
  let group: string[] = [];
  const flush = () => {
    if (!group.length) return;
    const established = group
      .map((id) => previous?.get(id))
      .find((id) => id && !used.has(id) && (!known.has(id) || group.includes(id)));
    const key = established ?? group[0];
    used.add(key);
    for (const id of group) identities.set(id, key);
    group = [];
  };
  for (const item of items) {
    if (starts(item)) flush();
    else group.push(item.id);
  }
  flush();
  return identities;
}
