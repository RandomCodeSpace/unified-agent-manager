// The messages and tool calls of the thread on screen as they stream in: a new item, more text, more output of a tool,
// and items that the service lets go. The older pages of the history are in historyPages.ts.

import { liveEdge, liveWindow, upsertTranscriptItem } from '../lib/historyState.ts';
import type { Item, SessionDetail } from '../api';
import type { Frame, State } from '../state.ts';
import { newestBodyVersions, withBodyVersion, withoutBodyVersions } from './bodies.ts';
import { holdForPage } from './historyPages.ts';
import { appendDelta, appendToolOutput, trimItems } from './items.ts';
import { withAgentFrame } from './subagents.ts';

export function itemFrame(state: State, detail: SessionDetail, d: Frame<'item'>): State {
  state = received(state, d);
  if (!accepts(state, detail, d.item.id, d)) return state;
  state = withBodyVersion(withItemSeq(state, d.item.id, d.seq), d);
  return withWindow(
    state,
    liveWindow(
      detail,
      edgeInUse(state, detail),
      detail.representation === 'compact-v1' &&
        !detail.items.some((item) => item.id === d.item.id) &&
        (detail.history_after || !d.append)
        ? detail.items
        : upsertTranscriptItem(detail.items, d.item),
      d.append || detail.recent_items?.some((item) => item.id === d.item.id)
        ? upsertTranscriptItem(detail.recent_items ?? detail.items, d.item)
        : (detail.recent_items ?? detail.items),
      [d.item],
    ),
  );
}

export function deltaFrame(state: State, detail: SessionDetail, d: Frame<'delta'>): State {
  state = received(state, d);
  if (!accepts(state, detail, d.item_id, d)) return state;
  state = withItemSeq(state, d.item_id, d.seq);
  return withWindow(
    state,
    liveWindow(
      detail,
      edgeInUse(state, detail),
      detail.representation !== 'compact-v1' || detail.items.some((item) => item.id === d.item_id)
        ? appendDelta(detail.items, d.item_id, d.kind, d.text)
        : detail.items,
      detail.recent_items?.some((item) => item.id === d.item_id)
        ? appendDelta(detail.recent_items, d.item_id, d.kind, d.text)
        : (detail.recent_items ?? detail.items),
    ),
  );
}

export function toolOutputFrame(state: State, detail: SessionDetail, d: Frame<'tool_output'>): State {
  state = received(state, d);
  if (!accepts(state, detail, d.item_id, d)) return state;
  state = withItemSeq(state, d.item_id, d.seq);
  return withWindow(
    state,
    liveWindow(
      detail,
      edgeInUse(state, detail),
      appendToolOutput(detail.items, d.item_id, d.text),
      appendToolOutput(detail.recent_items ?? detail.items, d.item_id, d.text),
    ),
  );
}

export function itemsTrimmedFrame(state: State, detail: SessionDetail, d: Frame<'items_trimmed'>): State {
  state = received(state, d);
  const historyItemSeq = { ...state.historyItemSeq };
  for (const item of d.items) if (!item.agent_id) delete historyItemSeq[item.id];
  state = {
    ...withoutBodyVersions(state, d.items),
    historyItemSeq,
    detail: {
      ...detail,
      history_truncated: detail.history_truncated || !d.replaced,
      items: trimItems(detail.items, d.items, ''),
      recent_items: detail.recent_items ? trimItems(detail.recent_items, d.items, '') : undefined,
      history_index: detail.history_index ? trimItems(detail.history_index, d.items, '') : undefined,
      outline: detail.outline && trimItems(detail.outline, d.items, ''),
    },
  };
  for (const agentId of new Set(d.items.flatMap((it) => (it.agent_id ? [it.agent_id] : [])))) {
    state = withAgentFrame(state, agentId, d);
  }
  return state;
}

type TextFrame = Frame<'item' | 'delta' | 'tool_output'>;

/** What holds for each frame, also for an item that is not on the page: a page on its way keeps the frame, and its seq counts. */
function received(state: State, d: TextFrame | Frame<'items_trimmed'>): State {
  return { ...holdForPage(state, d), itemSeq: d.seq };
}

function accepts(state: State, detail: SessionDetail, id: string, d: TextFrame): boolean {
  if (d.seq <= (state.historyItemSeq[id] ?? -1)) return false;
  // Updates to items not fetched yet belong to a future history page.
  return !!(
    detail.history_before === undefined ||
    detail.items.some((i) => i.id === id) ||
    detail.recent_items?.some((i) => i.id === id) ||
    (detail.history_index && idsOf(detail.history_index).has(id)) ||
    (d.name === 'item' && d.append)
  );
}

/** Each identity index's IDs, built once per index: it is replaced, never changed, so live frames reuse one. */
const indexIds = new WeakMap<Item[], Set<string>>();
function idsOf(items: Item[]): Set<string> {
  let ids = indexIds.get(items);
  if (!ids) indexIds.set(items, (ids = new Set(items.map((item) => item.id))));
  return ids;
}

const withItemSeq = (state: State, id: string, seq: number): State => ({
  ...state,
  historyItemSeq: { ...state.historyItemSeq, [id]: seq },
});

const edgeInUse = (state: State, detail: SessionDetail) =>
  liveEdge(detail.history_after, state.historyRequest?.loading ? state.historyRequest : undefined);

/** Drop the seqs of items that left the window and the oldest body versions; each map stays as it is when nothing goes. */
function withWindow(state: State, detail: SessionDetail): State {
  if (detail.representation !== 'compact-v1') return { ...state, detail };
  const retained = new Set([...detail.items, ...(detail.recent_items ?? [])].map((item) => item.id));
  const ids = Object.keys(state.historyItemSeq);
  const historyItemSeq = ids.every((id) => retained.has(id))
    ? state.historyItemSeq
    : Object.fromEntries(ids.flatMap((id) => (retained.has(id) ? [[id, state.historyItemSeq[id]]] : [])));
  return { ...state, detail, historyItemSeq, bodyVersions: newestBodyVersions(state) };
}
