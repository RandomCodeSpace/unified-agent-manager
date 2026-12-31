// Long messages and tool results come shortened, and an opened one reads its full text. A version for each such item
// tells the opened one (Details.tsx) that its text changed.

import type { Frame, State } from '../state.ts';

const MAX_BODY_VERSIONS = 2000;

/** No long text changed since its thread came: always the same object, so that nothing is drawn for it. */
export const NO_VERSIONS: State['bodyVersions'] = {};

export const bodyKey = (itemId: string, agentId = '') => JSON.stringify([agentId, itemId]);

export function withBodyVersion(state: State, d: Frame<'item'>): State {
  if (!d.item.compact) return state;
  return { ...state, bodyVersions: { ...state.bodyVersions, [bodyKey(d.item.id, d.agent_id)]: d.seq } };
}

export function withoutBodyVersions(state: State, items: { id: string; agent_id?: string }[]): State {
  const bodyVersions = { ...state.bodyVersions };
  for (const item of items) delete bodyVersions[bodyKey(item.id, item.agent_id)];
  return { ...state, bodyVersions };
}

/** The newest versions; the map stays as it is when nothing goes. */
export function newestBodyVersions(state: State): State['bodyVersions'] {
  return Object.keys(state.bodyVersions).length > MAX_BODY_VERSIONS
    ? Object.fromEntries(Object.entries(state.bodyVersions).slice(-MAX_BODY_VERSIONS))
    : state.bodyVersions;
}
