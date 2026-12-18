import { useCallback, useEffect, useRef, useState } from 'react';
import { taskName, type SessionSummary } from '../api';

type Named = Pick<SessionSummary, 'name' | 'title'>;

/** What a finished Regenerate title did: `kept` when the Thread shows the name it had, `title` is the name it shows. */
export interface TitleToast {
  id: string;
  kept: boolean;
  title: string;
}

/**
 * One Regenerate title in flight. `starting` until the request is accepted (`accepted`, with the snapshot seq of that
 * moment) or the stream says `title_pending` (`pending`). `token` ties the request's outcome to this watch.
 */
interface Watch {
  before: Named;
  phase: 'starting' | 'accepted' | 'pending';
  seq: number;
  token: object;
}

/** How long each toast stays on screen. */
const SHOWN_MS = 5000;

/**
 * The toast after Regenerate title. `start` watches a Thread before its request; the request's outcome calls
 * `accepted` or `rejected`. The ordered stream decides when the job ends: once the Thread's summary said
 * `title_pending`, the next one without it ends the watch, and so does a snapshot that came after the request was
 * accepted. A frame from before the request, without `title_pending`, does not. The toast says whether the Thread
 * shows a new title: a name still set means the job kept it, or the owner renamed the Thread meanwhile, which the job
 * also keeps. A Thread removed meanwhile gets no toast. Toasts that come together show in turn. Another instance
 * (`api`) clears the watches and the toasts, and a late outcome of a request to the old one does nothing.
 */
export function useTitleToast(api: unknown, sessions: readonly SessionSummary[], snapshotSeq: number) {
  const [instance, setInstance] = useState(api);
  const [watched, setWatched] = useState<Record<string, Watch>>({});
  const [queue, setQueue] = useState<readonly TitleToast[]>([]);
  if (api !== instance) {
    setInstance(api);
    setWatched({});
    setQueue([]);
  }
  const latestSeq = useRef(snapshotSeq);
  useEffect(() => {
    latestSeq.current = snapshotSeq;
  }, [snapshotSeq]);

  let next = watched;
  const done: TitleToast[] = [];
  for (const [id, w] of api === instance ? Object.entries(watched) : []) {
    const s = sessions.find((x) => x.id === id);
    const pending = !!s?.title_pending;
    if (s && pending && w.phase !== 'pending') next = { ...next, [id]: { ...w, phase: 'pending' } };
    if (s && (pending || (w.phase !== 'pending' && !(w.phase === 'accepted' && w.seq !== snapshotSeq)))) continue;
    const { [id]: _, ...rest } = next;
    next = rest;
    if (s) done.push({ id, kept: !!s.name || taskName(s) === taskName(w.before), title: taskName(s) });
  }
  if (next !== watched) setWatched(next);
  if (done.length) setQueue([...queue, ...done]);

  const toast = queue[0] ?? null;
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setQueue((q) => q.slice(1)), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  const start = useCallback((id: string, before: Named) => {
    const token = {};
    setWatched((w) => ({ ...w, [id]: { before, phase: 'starting', seq: latestSeq.current, token } }));
    const own = (w: Record<string, Watch>) => w[id]?.token === token;
    return {
      accepted: () =>
        setWatched((w) =>
          own(w) && w[id].phase === 'starting'
            ? { ...w, [id]: { ...w[id], phase: 'accepted', seq: latestSeq.current } }
            : w,
        ),
      rejected: () =>
        setWatched((w) => {
          if (!own(w)) return w;
          const { [id]: _, ...rest } = w;
          return rest;
        }),
    };
  }, []);
  return { toast, start };
}
