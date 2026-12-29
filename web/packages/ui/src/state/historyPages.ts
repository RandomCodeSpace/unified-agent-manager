// The history of the thread on screen, page by page: a page is asked for as the reader scrolls, arrives or fails, and
// "the latest" brings the end back. What streams in meanwhile is newer than its copy in the page, and stays.

import { recentProjection, windowPage } from '../lib/historyState.ts';
import { boundItems, idleSteerEcho, itemCursor, mergeItems, TAIL_ITEMS } from '../lib/historyWindow.ts';
import type { Item, SessionDetail } from '../api';
import type { ActionOf, Frame, State } from '../state.ts';
import { frameChars, tooManyHeld, type HeldFrame } from './heldFrames.ts';
import { appendDelta, appendToolOutput, trimItems, upsert } from './items.ts';

export function historyLatest(state: State, action: ActionOf<'history_latest'>): State {
  if (state.detail?.id !== action.sessionId || !state.detail.recent_items) return state;
  return {
    ...state,
    detail: { ...state.detail, ...recentProjection(state.detail), history_index: state.detail.history_index },
    historyRequest: null,
  };
}

export function historyLoading(state: State, action: ActionOf<'history_loading'>): State {
  if (
    state.detail?.id !== action.sessionId ||
    (action.direction === 'newer' ? state.detail.history_after : state.detail.history_before) !== action.before ||
    !action.before ||
    state.historyRequest?.loading
  )
    return state;
  return {
    ...state,
    historyRequest: {
      before: action.before,
      direction: action.direction,
      loading: true,
      buffered: [],
      bufferedChars: 0,
    },
  };
}

export function historyCancelled(state: State, action: ActionOf<'history_cancelled'>): State {
  if (state.detail?.id !== action.sessionId || !state.historyRequest?.loading) return state;
  return { ...state, historyRequest: null };
}

export function historyFailed(state: State, action: ActionOf<'history_failed'>): State {
  if (
    state.detail?.id !== action.sessionId ||
    !state.historyRequest?.loading ||
    state.historyRequest.before !== action.before
  )
    return state;
  return {
    ...state,
    historyRequest: {
      ...state.historyRequest,
      loading: false,
      error: action.error,
      buffered: [],
      bufferedChars: 0,
    },
  };
}

/** Keeps a frame of the main transcript for the page on its way, if there is one. */
export function holdForPage(state: State, frame: Frame<'item' | 'delta' | 'tool_output' | 'items_trimmed'>): State {
  const request = state.historyRequest;
  if (!request?.loading) return state;
  const size = frameChars(frame);
  return {
    ...state,
    historyRequest: tooManyHeld(state, request.buffered, size)
      ? {
          ...request,
          loading: false,
          error: `History changed too quickly. Scroll ${request.direction === 'newer' ? 'down' : 'up'} to retry.`,
          buffered: [],
          bufferedChars: 0,
        }
      : { ...request, buffered: [...request.buffered, frame], bufferedChars: request.bufferedChars + size },
  };
}

export function historyLoaded(state: State, { sessionId, before, page }: ActionOf<'history_loaded'>): State {
  const detail = state.detail;
  const request = state.historyRequest;
  if (
    detail?.id !== sessionId ||
    (request?.direction === 'newer' ? detail.history_after : detail.history_before) !== before ||
    !request?.loading ||
    request.before !== before
  )
    return state;
  if (detail.epoch && page.epoch && page.epoch !== detail.epoch) return state;
  const streamedSince = (item: Item) => (state.historyItemSeq[item.id] ?? -1) > page.seq;
  const read = withHeldFrames(
    detail.representation === 'compact-v1'
      ? page.items
      : page.items.filter((item) => !detail.items.some((held) => held.id === item.id)),
    request.buffered,
    page.seq,
  );
  const received = byId(read);
  const items = detail.items.map((item) => (streamedSince(item) ? item : pageCopy(item, received)));
  const held = byId([...(detail.recent_items ?? []), ...detail.items]);
  const pageItems = read.map((item) => (streamedSince(item) ? (held.get(item.id) ?? item) : item));
  const recent = detail.recent_items && refreshedTail(detail.recent_items, pageItems);
  let next = windowPage(
    {
      ...detail,
      items,
      recent_items: recent?.items,
      recent_before: recent?.droppedBefore.length ? itemCursor(recent.items[0].id) : detail.recent_before,
    },
    { ...page, items: pageItems },
    request.direction ?? 'older',
  );
  if (request.direction === 'newer' && page.after === '')
    next = joinedToLatest(next, (recent?.items ?? []).filter(streamedSince));
  return { ...state, detail: next, historyRequest: null, historyItemSeq: pageSeqs(state, next, pageItems, page.seq) };
}

const byId = (items: Item[]) => new Map(items.map((item) => [item.id, item]));

/** The page's items with the frames that arrived while it was read, unless the page has them already. */
function withHeldFrames(items: Item[], frames: HeldFrame[], pageSeq: number): Item[] {
  for (const frame of frames) {
    if (frame.seq <= pageSeq) continue;
    if (frame.name === 'items_trimmed') items = trimItems(items, frame.items, '');
    else if (frame.name !== 'subagent' && !frame.agent_id) {
      const id = frame.name === 'item' ? frame.item.id : frame.item_id;
      if (!items.some((i) => i.id === id)) continue;
      if (frame.name === 'item') items = upsert(items, frame.item);
      else if (frame.name === 'delta') items = appendDelta(items, id, frame.kind, frame.text);
      else items = appendToolOutput(items, id, frame.text);
    }
  }
  return items;
}

/** The page's copy of an item on screen. A steer that began a turn of its own stays as it was: the merge gives it its new place. */
function pageCopy(item: Item, page: Map<string, Item>): Item {
  const copy = page.get(item.id);
  return !copy || idleSteerEcho(item, copy) ? item : copy;
}

/** The latest items, kept beside a window that shows an older part, with the page's copies of them. */
function refreshedTail(tail: Item[], pageItems: Item[]) {
  const copies = byId(pageItems);
  const kept = new Set(tail.map((item) => item.id));
  return boundItems(
    mergeItems(
      tail.map((item) => pageCopy(item, copies)),
      pageItems.filter((item) => kept.has(item.id)),
      'newer',
    ),
    'newer',
    TAIL_ITEMS,
  );
}

/** The last page forward reaches the end of the thread: what streamed in since it was read follows it. */
function joinedToLatest(detail: SessionDetail, streamed: Item[]): SessionDetail {
  const ids = new Set(detail.items.map((item) => item.id));
  const newer = streamed.filter((item) => !ids.has(item.id));
  const latest = boundItems([...detail.items, ...newer], 'newer', TAIL_ITEMS);
  return {
    ...detail,
    history_after: newer.length && detail.items.length ? itemCursor(detail.items.at(-1)!.id) : detail.history_after,
    recent_items: latest.items,
    recent_before:
      latest.items.length && (latest.droppedBefore.length || detail.history_before)
        ? itemCursor(latest.items[0].id)
        : '',
  };
}

/** The seq that each item kept on the page is at least as new as: older frames about it change nothing. */
function pageSeqs(state: State, detail: SessionDetail, pageItems: Item[], pageSeq: number): Record<string, number> {
  const seqs = { ...state.historyItemSeq };
  for (const item of pageItems) seqs[item.id] = Math.max(seqs[item.id] ?? -1, pageSeq);
  const retained = new Set([...detail.items, ...(detail.recent_items ?? [])].map((item) => item.id));
  for (const id of Object.keys(seqs)) if (!retained.has(id)) delete seqs[id];
  return seqs;
}
