/**
 * The selection of one connected result: a record id shared by its rows,
 * bars, segments and nodes. Display state only; it never sends anything. It follows the id through
 * sorting, view changes and data updates, and clears when the id leaves the data. The view, sort and
 * pick of a source are remembered for a remount (the history window), in a small bounded memory that
 * holds no record data beyond the picked id.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { durationOf, type ConnectedRecord } from './connected.ts';
import type { ShownView } from './presentation.ts';

export type SortKey = 'source' | 'duration';
export interface ResultState {
  /** undefined: the owner has not picked; null: cleared. */
  picked?: string | null;
  view?: ShownView;
  sort?: SortKey;
}

const LIMIT = 64;
const memory = new Map<string, ResultState>();

export function recall(key: string): ResultState {
  return memory.get(key) ?? {};
}

export function remember(key: string, state: ResultState) {
  memory.delete(key);
  memory.set(key, state);
  while (memory.size > LIMIT) memory.delete(memory.keys().next().value!);
}

/** For tests. */
export function forgetAll() {
  memory.clear();
}

/** One key per source: JSON keeps any id apart from its neighbours. */
export const sourceKey = (sessionId: string, callId: string, listId: string) =>
  JSON.stringify([sessionId, callId, listId]);

/** Until the owner picks: the first Failed row, else the longest known duration (first on a tie), else none. */
export function defaultSelection(rows: readonly ConnectedRecord[]): string | null {
  const failed = rows.find((r) => r.status === 'failed');
  if (failed) return failed.id;
  let best: ConnectedRecord | null = null;
  for (const r of rows) {
    const d = durationOf(r);
    if (d !== undefined && (best === null || d > durationOf(best)!)) best = r;
  }
  return best?.id ?? null;
}

/** The selected id now: the owner's pick while it exists, none once it has gone, else the default. */
export function resolveSelection(picked: string | null | undefined, rows: readonly ConnectedRecord[]): string | null {
  if (picked === undefined) return defaultSelection(rows);
  return picked !== null && rows.some((r) => r.id === picked) ? picked : null;
}

export function useResultSelection(key: string, rows: readonly ConnectedRecord[]) {
  const [state, setState] = useState<ResultState>(() => recall(key));
  const update = useCallback((change: Partial<ResultState>) => setState((prev) => ({ ...prev, ...change })), []);
  // A pick whose record left the data is cleared for good, so a record that comes back is not picked again
  // (state adjusted while rendering, as React documents for state that follows props).
  if (state.picked != null && !rows.some((r) => r.id === state.picked)) setState({ ...state, picked: null });
  // The memory outside React follows the state once it is committed.
  useEffect(() => {
    if (state.picked !== undefined || state.view !== undefined || state.sort !== undefined) remember(key, state);
  }, [key, state]);
  const selectedId = useMemo(() => resolveSelection(state.picked, rows), [state.picked, rows]);
  const onSelect = useCallback((id: string) => update({ picked: id }), [update]);
  const setView = useCallback((view: ShownView) => update({ view }), [update]);
  const setSort = useCallback((sort: SortKey) => update({ sort }), [update]);
  return {
    selectedId,
    onSelect,
    /** The owner has picked (so a change is worth announcing). */
    picked: state.picked !== undefined,
    /** The view the owner switched to, if any; the caller checks it is still possible. */
    view: state.view,
    setView,
    sort: state.sort ?? 'source',
    setSort,
  };
}
