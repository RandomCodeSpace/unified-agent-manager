import { useCallback, useEffect, useRef, useState } from 'react';
import { taskName, type SessionSummary } from '../api';
import { usePage } from './page';

/** What a finished Regenerate title did: `kept` when the job kept the title, `title` is the name the Thread shows. */
export interface TitleNews {
  id: string;
  kept: boolean;
  title: string;
}

/**
 * One Regenerate title in flight: `prev` is the Thread's `title_job` when it was clicked, `job` the title job its
 * accepted request started; `token` ties the request to it.
 */
interface Watch {
  prev: number;
  job?: number;
  token: object;
}

/** The longest a watch lasts: the service gives up on a title job well before, after titleTimeout. */
const WATCH_MS = 120_000;
/** The Threads while none is watched: a change of the list then draws nothing. */
const NONE: readonly SessionSummary[] = [];

/**
 * What Regenerate title did. `start` watches a Thread before its request, and a second `start` for a Thread
 * already watched changes nothing. The request's outcome calls `accepted` with the reply, or `rejected`. The watch ends
 * on the first summary, a frame or a snapshot, that has no `title_pending` and a `title_job` at least the reply's; the
 * news then says what `title_kept` says. `title_job` is not persisted, so a lower one that is not the Thread's value
 * from before the click means the service restarted: the watch ends without news. The value from before the click
 * is a frame that has not caught up yet and is waited out. A watch still open after 2 minutes ends without news. A
 * Thread removed meanwhile gives no news. `news` holds those not told yet, the newest last; `told` takes them
 * back, so that none comes again.
 * Another instance (`api`) clears the watches and the news, and a late outcome of a request to the old one does
 * nothing. `watched` holds the Threads watched, whose Regenerate title waits.
 */
export function useTitleNews(api: unknown) {
  const [instance, setInstance] = useState(api);
  const [watched, setWatched] = useState<Readonly<Record<string, Watch>>>({});
  const [news, setNews] = useState<readonly TitleNews[]>([]);
  const sessions = usePage((s) => (Object.keys(watched).length ? s.sessions : NONE));
  if (api !== instance) {
    setInstance(api);
    setWatched({});
    setNews([]);
  }

  let next = watched;
  const done: TitleNews[] = [];
  for (const [id, w] of api === instance ? Object.entries(watched) : []) {
    const s = sessions.find((x) => x.id === id);
    const job = s?.title_job ?? 0;
    if (s && (w.job === undefined || s.title_pending || (job < w.job && job === w.prev))) continue;
    const { [id]: _, ...rest } = next;
    next = rest;
    if (s && w.job !== undefined && job >= w.job) done.push({ id, kept: !!s.title_kept, title: taskName(s) });
  }
  if (next !== watched) setWatched(next);
  if (done.length) setNews([...news, ...done]);

  // The 2-minute bounds of this instance's watches, cleared on unmount and on another instance.
  const bounds = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const own = bounds.current;
    return () => {
      for (const timer of own) clearTimeout(timer);
      own.clear();
    };
  }, [api]);

  const start = useCallback((id: string, before: Pick<SessionSummary, 'title_job'>) => {
    const token = {};
    const prev = before.title_job ?? 0;
    setWatched((w) => (w[id] ? w : { ...w, [id]: { prev, token } }));
    const own = (w: Readonly<Record<string, Watch>>) => w[id]?.token === token;
    const end = () =>
      setWatched((w) => {
        if (!own(w)) return w;
        const { [id]: _, ...rest } = w;
        return rest;
      });
    const timer = setTimeout(() => {
      bounds.current.delete(timer);
      end();
    }, WATCH_MS);
    bounds.current.add(timer);
    return {
      accepted: (reply: Pick<SessionSummary, 'title_job'>) =>
        setWatched((w) => (own(w) ? { ...w, [id]: { ...w[id], job: reply.title_job ?? 0 } } : w)),
      rejected: end,
    };
  }, []);
  const told = useCallback(
    (shown: readonly TitleNews[]) => setNews((now) => now.filter((t) => !shown.includes(t))),
    [],
  );
  return { news, told, start, watched };
}
