// The messages and tool calls of the thread on screen as they stream in: a new item, more text, more output of a tool,
// and items that the service lets go. The older pages of the history are in historyPages.ts.

import { liveEdge, liveWindow } from '../lib/historyState.ts';
import { idleSteerEcho } from '../lib/historyWindow.ts';
import type { Item, SessionDetail } from '../api';
import type { Frame, State } from '../state.ts';
import { newestBodyVersions, withBodyVersion, withoutBodyVersions } from './bodies.ts';
import { holdForPage, retainSeqs } from './historyPages.ts';
import { applyFrame, trimItems, upsert } from './items.ts';
import { withAgentFrame } from './subagents.ts';

type TextFrame = Frame<'item' | 'delta' | 'tool_output'>;

/** The page and the recent tail can show different parts of the thread. Only an append enters both at the end. */
export function textFrame(state: State, detail: SessionDetail, d: TextFrame): State {
  state = received(state, d);
  const id = d.name === 'item' ? d.item.id : d.item_id;
  if (d.seq <= (state.historyItemSeq[id] ?? -1)) return state;
  const visible = detail.items.some((item) => item.id === id);
  const recent = detail.recent_items?.some((item) => item.id === id);
  const append = d.name === 'item' && d.append;
  // The frame of an item outside both windows can still correct its entry in the index.
  if (
    detail.history_before !== undefined &&
    !visible &&
    !recent &&
    !append &&
    !(detail.history_index && idsOf(detail.history_index).has(id))
  )
    return { ...state, missedSeq: d.seq };
  if (!visible && !recent && !append) state = { ...state, missedSeq: d.seq };
  state = { ...state, historyItemSeq: { ...state.historyItemSeq, [id]: d.seq } };
  if (d.name === 'item') state = withBodyVersion(state, d);
  // A confirmed idle steer starts a turn after any remaining output of the previous one.
  const change = (items: Item[]) => (d.name === 'item' ? upsert(items, d.item, idleSteerEcho) : applyFrame(items, d));
  const tail = detail.recent_items ?? detail.items;
  const onPage = visible || detail.representation !== 'compact-v1' || (append && !detail.history_after);
  return withWindow(
    state,
    liveWindow(
      detail,
      liveEdge(detail.history_after, state.historyRequest?.loading ? state.historyRequest : undefined),
      onPage ? change(detail.items) : detail.items,
      recent || append ? change(tail) : tail,
      d.name === 'item' ? [d.item] : undefined,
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
    missedSeq: d.seq,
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

/** What holds for each frame, also for an item that is not on the page: a page on its way keeps the frame. */
function received(state: State, d: TextFrame | Frame<'items_trimmed'>): State {
  return holdForPage(state, d);
}

/** Each identity index's IDs, built once per index: it is replaced, never changed, so live frames reuse one. */
const indexIds = new WeakMap<Item[], Set<string>>();
function idsOf(items: Item[]): Set<string> {
  let ids = indexIds.get(items);
  if (!ids) indexIds.set(items, (ids = new Set(items.map((item) => item.id))));
  return ids;
}

function withWindow(state: State, detail: SessionDetail): State {
  if (detail.representation !== 'compact-v1') return { ...state, detail };
  return {
    ...state,
    detail,
    historyItemSeq: retainSeqs(detail, state.historyItemSeq),
    bodyVersions: newestBodyVersions(state),
  };
}
