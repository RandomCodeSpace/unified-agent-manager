// The busy mark on a thread while a request for it runs (settle, rename, delete …), and the red line that says which
// request failed.
import { useCallback, useState, type Dispatch } from 'react';
import { describeError, type SessionSummary } from '../api';
import type { Action } from '../state';

export function useRunTask(dispatch: Dispatch<Action>, setNotice: (notice: string | null) => void) {
  const [busyTasks, setBusyTasks] = useState<Readonly<Record<string, boolean>>>({});
  /** Runs one lifecycle request; the result is dispatched, a failure becomes the notice line. */
  const runTask = useCallback(
    async (id: string, op: () => Promise<SessionSummary | void>, verb: string) => {
      setBusyTasks((b) => ({ ...b, [id]: true }));
      setNotice(null);
      try {
        const s = await op();
        if (s) dispatch({ type: 'upsert_session', session: s });
      } catch (e) {
        setNotice(`Could not ${verb}: ${describeError(e)}`);
        throw e;
      } finally {
        setBusyTasks(({ [id]: _, ...rest }) => rest);
      }
    },
    [dispatch, setNotice],
  );
  return { busyTasks, runTask };
}

export type RunTask = ReturnType<typeof useRunTask>['runTask'];
