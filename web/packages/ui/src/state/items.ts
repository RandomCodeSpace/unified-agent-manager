// One change in a list: an entry comes or is replaced, a text grows, entries go. Each gives a new list and keeps the
// entries that did not change.

import type { Item, ItemKind } from '../api';
import type { HeldFrame } from './heldFrames.ts';

export function upsert<T extends { id: string }>(list: T[], v: T, moveToEnd?: (held: T, incoming: T) => boolean): T[] {
  const i = list.findIndex((x) => x.id === v.id);
  if (i < 0) return [...list, v];
  const out = list.slice();
  if (moveToEnd?.(list[i], v)) {
    out.splice(i, 1);
    out.push(v);
  } else out[i] = v;
  return out;
}

export function appendDelta(items: Item[], itemId: string, kind: ItemKind, text: string, agentId?: string): Item[] {
  const out = items.slice();
  const i = out.findIndex((x) => x.id === itemId);
  if (i < 0)
    out.push({
      id: itemId,
      kind,
      text,
      partial: true,
      time: new Date().toISOString(),
      ...(agentId ? { agent_id: agentId } : {}),
    });
  else out[i] = { ...out[i], text: (out[i].text ?? '') + text };
  return out;
}

export function appendToolOutput(items: Item[], itemId: string, text: string): Item[] {
  const i = items.findIndex((item) => item.id === itemId);
  const item = items[i];
  if (!item?.tool || !text) return items;
  const out = items.slice();
  out[i] = { ...item, tool: { ...item.tool, output: (item.tool.output ?? '') + text } };
  return out;
}

/** The items without the removed ones of this transcript: '' names the main one, else the subagent's. */
export function trimItems<T extends { id: string }>(
  items: T[],
  removed: { id: string; agent_id?: string }[],
  agentId: string,
): T[] {
  const ids = new Set(removed.filter((it) => (it.agent_id ?? '') === agentId).map((it) => it.id));
  return ids.size ? items.filter((it) => !ids.has(it.id)) : items;
}

export function applyFrame(items: Item[], frame: HeldFrame, agentId = ''): Item[] {
  if (frame.name === 'item') return upsert(items, frame.item);
  if (frame.name === 'delta') return appendDelta(items, frame.item_id, frame.kind, frame.text, agentId);
  if (frame.name === 'tool_output') return appendToolOutput(items, frame.item_id, frame.text);
  if (frame.name === 'items_trimmed') return trimItems(items, frame.items, agentId);
  return items;
}
