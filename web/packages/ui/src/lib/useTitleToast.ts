import { useCallback, useEffect, useState } from 'react';
import { taskName, type SessionSummary } from '../api';

/** What a finished Regenerate title did: `kept` when the job kept the title, `title` is the name the Thread shows. */
export interface TitleToast {
  id: string;
  kept: boolean;
  title: string;
}

/** One Regenerate title in flight: `job` is the title job its accepted request started; `token` ties the request to it. */
interface Watch {
  job?: number;
  token: object;
}

/** How long each toast stays on screen. */
const SHOWN_MS = 5000;

/**
 * The toast after Regenerate title. `start` watches a Thread before its request, and a second `start` for a Thread
 * already watched changes nothing. The request's outcome calls `accepted` with the reply, or `rejected`. The watch ends
 * on the first summary, a frame or a snapshot, that has no `title_pending` and a `title_job` at least the reply's; the
 * toast then says what `title_kept` says. A Thread removed meanwhile gets no toast. Toasts that come together show in
 * turn. Another instance (`api`) clears the watches and the toasts, and a late outcome of a request to the old one does
 * nothing. `watched` holds the Threads watched, whose Regenerate title waits.
 */
export function useTitleToast(api: unknown, sessions: readonly SessionSummary[]) {
  const [instance, setInstance] = useState(api);
  const [watched, setWatched] = useState<Readonly<Record<string, Watch>>>({});
  const [queue, setQueue] = useState<readonly TitleToast[]>([]);
  if (api !== instance) {
    setInstance(api);
    setWatched({});
    setQueue([]);
  }

  let next = watched;
  const done: TitleToast[] = [];
  for (const [id, w] of api === instance ? Object.entries(watched) : []) {
    const s = sessions.find((x) => x.id === id);
    if (s && (w.job === undefined || s.title_pending || (s.title_job ?? 0) < w.job)) continue;
    const { [id]: _, ...rest } = next;
    next = rest;
    if (s) done.push({ id, kept: !!s.title_kept, title: taskName(s) });
  }
  if (next !== watched) setWatched(next);
  if (done.length) setQueue([...queue, ...done]);

  const toast = queue[0] ?? null;
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setQueue((q) => q.slice(1)), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  const start = useCallback((id: string) => {
    const token = {};
    setWatched((w) => (w[id] ? w : { ...w, [id]: { token } }));
    const own = (w: Readonly<Record<string, Watch>>) => w[id]?.token === token;
    return {
      accepted: (reply: Pick<SessionSummary, 'title_job'>) =>
        setWatched((w) => (own(w) ? { ...w, [id]: { token, job: reply.title_job ?? 0 } } : w)),
      rejected: () =>
        setWatched((w) => {
          if (!own(w)) return w;
          const { [id]: _, ...rest } = w;
          return rest;
        }),
    };
  }, []);
  return { toast, start, watched };
}
