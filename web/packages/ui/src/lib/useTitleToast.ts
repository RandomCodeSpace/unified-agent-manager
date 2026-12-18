import { useCallback, useEffect, useState } from 'react';
import { taskName, type SessionSummary } from '../api';

type Named = Pick<SessionSummary, 'name' | 'title'>;

/** What a finished Regenerate title did: `kept` when the Thread shows the name it had, `title` is the name it shows. */
export interface TitleToast {
  kept: boolean;
  title: string;
}

/** How long the toast stays on screen. */
const SHOWN_MS = 5000;

/**
 * The toast after Regenerate title. `watch` takes a Thread whose title the service now makes, with its name and title
 * from before the request; once its summary stops saying `title_pending`, the toast says whether the Thread shows a new
 * title. A name still set means the job kept it or the owner renamed the Thread meanwhile, which the job also keeps. A
 * Thread removed meanwhile gets no toast.
 */
export function useTitleToast(sessions: readonly SessionSummary[]) {
  const [watched, setWatched] = useState<Record<string, Named>>({});
  const [toast, setToast] = useState<TitleToast | null>(null);
  const done = Object.keys(watched).filter((id) => !sessions.find((s) => s.id === id)?.title_pending);
  if (done.length) {
    setWatched(({ ...rest }) => {
      for (const id of done) delete rest[id];
      return rest;
    });
    for (const id of done) {
      const s = sessions.find((x) => x.id === id);
      if (s) setToast({ kept: !!s.name || taskName(s) === taskName(watched[id]), title: taskName(s) });
    }
  }
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [toast]);
  const watch = useCallback((id: string, before: Named) => setWatched((w) => ({ ...w, [id]: before })), []);
  return { toast, watch };
}
