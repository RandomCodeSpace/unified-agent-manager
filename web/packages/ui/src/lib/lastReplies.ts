// What a few threads said last, for Home. The list of threads does not have it: the service reads it on request.
import { useEffect, useMemo, useReducer } from 'react';
import { useApi } from '../ApiContext';
import type { SessionSummary } from '../api';

/** What the service gave, by thread and the time of its last activity: a later turn has another reply. */
const known = new Map<string, string>();
const keyOf = (s: SessionSummary) => `${s.id} ${s.updated_at}`;

/** The first words of the last reply of each of these threads, once they are here. */
export function useLastReplies(threads: readonly SessionSummary[]): (s: SessionSummary) => string | undefined {
  const api = useApi();
  const [came, redraw] = useReducer((n: number) => n + 1, 0);
  const asks = threads
    .filter((s) => !known.has(keyOf(s)))
    .map(keyOf)
    .join('\n');
  useEffect(() => {
    if (!asks) return;
    const keys = asks.split('\n').slice(0, 20);
    let over = false;
    // The code for the words comes with the first replies, not on the first load.
    Promise.all([api.lastReplies(keys.map((key) => key.split(' ')[0])), import('./firstWords')]).then(
      ([{ replies }, { firstWords }]) => {
        for (const key of keys) known.set(key, firstWords(replies[key.split(' ')[0]] ?? ''));
        if (!over) redraw();
      },
      // The rows say how their turn ended.
      () => {},
    );
    return () => void (over = true);
  }, [api, asks]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a new reply gives the rows a new function.
  return useMemo(() => (s) => known.get(keyOf(s)) || undefined, [came]);
}
