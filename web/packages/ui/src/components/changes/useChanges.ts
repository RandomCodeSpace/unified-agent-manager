import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type Changes as ChangesData, type SessionDetail } from '../../api';
import { arrive } from '../../lib/arrive';
import { usePage } from '../../lib/page';
import { same } from '../../state/same';

/** How old the list gets while Changes is open, for nothing tells of a file that a program outside UAM changed; and how soon a read that failed is done again. */
export const SLOW_LOOK_MS = 60_000;

/**
 * The Thread's changed files, read again when the service says that files changed, and with Changes `open` also when the
 * page comes back to the front and after SLOW_LOOK_MS. A read that failed is done again when the connection is back and
 * after SLOW_LOOK_MS. There is one read at a time: what changes during one is read after it, so no old list replaces a
 * newer one.
 */
export function useChanges(session: SessionDetail, live: boolean, open: boolean) {
  const api = useApi();
  const [list, setList] = useState<{ changes: ChangesData | null; error: string | null }>({
    changes: null,
    error: null,
  });
  const [asked, setAsked] = useState(0);
  const request = useRef<AbortController | null>(null);
  /** Files changed during a read, or while nobody looked. */
  const missed = useRef(false);
  const readAt = useRef(0);
  const { id } = session;
  const connected = usePage((s) => s.connection === 'connected');

  const read = useEffectEvent(() => {
    missed.current = !!request.current || document.visibilityState !== 'visible';
    if (missed.current) return;
    const controller = new AbortController();
    request.current = controller;
    const came = (next: (was: typeof list) => typeof list) =>
      arrive(() => {
        if (request.current !== controller) return;
        request.current = null;
        readAt.current = performance.now();
        setList(next);
        if (missed.current) setAsked((n) => n + 1);
      });
    api.changes(id, 'task', controller.signal).then(
      // Most tools leave the list as it is: then nothing that shows it draws again.
      (changes) => came((was) => same(was, { changes: same(was.changes, changes), error: null })),
      // Open Changes keeps the list it shows, under the error.
      (e: unknown) => came((was) => ({ changes: open ? was.changes : null, error: describeError(e) })),
    );
  });
  const stop = useEffectEvent(() => {
    request.current?.abort();
    request.current = null;
  });
  useEffect(() => () => stop(), []);

  // An older service says no time: there the start and the end of a turn are the sign.
  const changedAt = session.files_at ?? String(live);
  useEffect(() => read(), [changedAt]);
  const readFor = useRef(0);
  useEffect(() => {
    // The thread came back to the screen: that is no new wish.
    if (asked === readFor.current) return;
    readFor.current = asked;
    // What is asked for now needs a list of now.
    stop();
    read();
  }, [asked]);
  const back = useEffectEvent(() => {
    if (open || missed.current || list.error) read();
  });
  const again = useEffectEvent(() => {
    if (list.error) read();
  });
  useEffect(() => {
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, []);
  useEffect(() => {
    if (connected) again();
  }, [connected]);
  useEffect(() => {
    if ((!open && !list.error) || !readAt.current) return;
    const timer = window.setTimeout(() => read(), Math.max(0, readAt.current + SLOW_LOOK_MS - performance.now()));
    return () => window.clearTimeout(timer);
  }, [open, list]);

  const refreshChanges = useCallback(() => setAsked((n) => n + 1), []);
  return { changes: list.changes, changesError: list.error, refreshChanges };
}
