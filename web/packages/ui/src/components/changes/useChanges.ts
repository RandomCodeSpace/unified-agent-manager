import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { useApi } from '../../ApiContext';
import { describeError, type Changes as ChangesData, type SessionSummary } from '../../api';
import { splitPath } from './fileFacts';

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The Thread's changed files: the list the Task has, read again every 5 s while Changes is open and in view. */
export function useChanges({
  session,
  changes,
  changesError,
  isDefaultPending,
  open,
  active,
  onChanges,
}: Readonly<{
  session: SessionSummary;
  changes: ChangesData | null;
  changesError: string | null;
  isDefaultPending: () => boolean;
  open: boolean;
  active: boolean;
  onChanges: (changes: ChangesData) => void;
}>) {
  const api = useApi();
  // Why the last read here failed, and the list it was to replace: a list that comes in is the answer to it.
  const [failed, setFailed] = useState<{ changes: ChangesData | null; error: string } | null>(null);
  const [tick, setTick] = useState(0);
  const request = useRef<AbortController | null>(null);
  const read = useRef(false);

  const error = failed && failed.changes === changes ? failed.error : changesError;
  // By folder, then name: the list reads like the tree it came from.
  const files = useMemo(
    () =>
      [...(changes?.supported ? changes.files : [])].sort(
        (a, b) => cmp(splitPath(a.path).dir, splitPath(b.path).dir) || cmp(a.path, b.path),
      ),
    [changes],
  );

  const stop = useEffectEvent(() => {
    request.current?.abort();
    request.current = null;
  });
  const refresh = useEffectEvent(() => {
    if (!open || !active || document.visibilityState !== 'visible' || request.current || isDefaultPending()) return;
    const controller = new AbortController();
    request.current = controller;
    api
      .changes(session.id, 'task', controller.signal)
      .then((list) => {
        if (controller.signal.aborted) return;
        setFailed(null);
        read.current = true;
        onChanges(list);
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setFailed({ changes, error: describeError(e) });
      })
      .finally(() => {
        if (request.current === controller) request.current = null;
      });
  });
  // Back from another tab, a list that was read here is as old as the visit there.
  const again = useEffectEvent(() => {
    if (read.current) refresh();
  });
  useEffect(() => {
    if (!open || !active) return;
    again();
    let timer: number | undefined;
    const schedule = () => {
      timer = window.setInterval(() => {
        refresh();
      }, 5000);
    };
    const visibility = () => {
      window.clearInterval(timer);
      timer = undefined;
      if (document.visibilityState === 'visible') {
        refresh();
        schedule();
      } else stop();
    };
    if (document.visibilityState === 'visible') schedule();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
      stop();
    };
  }, [session.id, open, active]);
  useEffect(() => {
    if (tick) {
      stop();
      refresh();
    }
  }, [tick]);
  const reread = useCallback(() => setTick((t) => t + 1), []);
  return { data: changes, error, files, reread };
}
