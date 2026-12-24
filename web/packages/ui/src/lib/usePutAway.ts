// Settle and Archive of a thread: the question where unsaved work or a Ship would end, and the line that offers Undo.
import { useCallback, useMemo } from 'react';
import type { ApiClient, SessionSummary } from '../api';
import { useUndoLine } from '../components/UndoLine';
import { shipping } from './ship';
import { putAwayWork } from './tasks';
import type { RunTask } from './useRunTask';
import type { ThreadMemory } from './useThreadMemory';
import type { UnsavedTarget, useUnsavedGuard } from './useUnsavedGuard';

export function usePutAway({
  api,
  sessions,
  memory: { latestSessions },
  runTask,
  select,
  unsaved: { askUnsaved, askPutAway, setUnsavedOpen, setChangesRequest },
}: {
  api: ApiClient;
  sessions: SessionSummary[];
  /** Its `latestSessions` are the same, read at a press: the actions keep their identity as the Threads change. */
  memory: ThreadMemory;
  runTask: RunTask;
  select: (id: string | null) => void;
  unsaved: ReturnType<typeof useUnsavedGuard>;
}) {
  const shipsNow = useCallback(
    (id: string) => latestSessions.current.some((s) => s.id === id && shipping(s)),
    [latestSessions],
  );
  /** This machine's Thread in the confirmation: its forced request, and Open Changes. */
  const localTarget = useCallback(
    (id: string, kind: UnsavedTarget['kind']) =>
      (refused: Pick<UnsavedTarget, 'pending' | 'paths' | 'anchor'>): UnsavedTarget => ({
        id,
        kind,
        ...refused,
        ships: shipsNow(id),
        force: () => runTask(id, () => api.stage(id, kind, { force: true }), `${kind} the thread`),
        openChanges: () => {
          setUnsavedOpen(false);
          select(id);
          setChangesRequest({ id, at: Date.now() });
        },
      }),
    [runTask, api, select, shipsNow, setUnsavedOpen, setChangesRequest],
  );
  const { last: lastPutAway, show: offerUndo, close: closeUndo } = useUndoLine(api, sessions);
  const putAway = useCallback(
    async (id: string, kind: UnsavedTarget['kind'], anchor?: Element | null) => {
      const was = latestSessions.current.find((s) => s.id === id);
      let done = false;
      await runTask(
        id,
        async () => {
          const s = await askUnsaved(
            putAwayWork(was),
            () => api.stage(id, kind),
            localTarget(id, kind),
            () => api.changes(id, 'workspace'),
            anchor,
          );
          done = !!s;
          return s;
        },
        `${kind} the thread`,
      );
      // It ended a Ship, which was asked about: Undo would not start that again.
      if (done && was && !shipping(was)) offerUndo(kind, was);
    },
    [runTask, askUnsaved, api, localTarget, offerUndo, latestSessions],
  );
  /** Asks first where the dry run finds unsaved work, and where the Thread ships by then. */
  const checkedPutAway = useCallback(
    (id: string, kind: UnsavedTarget['kind']) =>
      askPutAway(
        id,
        () => api.archiveCheck(id),
        localTarget(id, kind),
        (anchor) => putAway(id, kind, anchor),
        () => shipsNow(id),
      ),
    [askPutAway, api, localTarget, putAway, shipsNow],
  );
  const putAwayActions = useMemo(
    () => ({
      // Known unsaved work goes straight to its confirmation, which says too that it ends the Ship.
      settle: (id: string) => {
        const s = latestSessions.current.find((x) => x.id === id);
        if (s && shipping(s) && !putAwayWork(s)) checkedPutAway(id, 'settle');
        else void putAway(id, 'settle').catch(() => {});
      },
      archive: (id: string) => {
        const s = latestSessions.current.find((x) => x.id === id);
        if (s && putAwayWork(s)) void putAway(id, 'archive').catch(() => {});
        else checkedPutAway(id, 'archive');
      },
    }),
    [latestSessions, putAway, checkedPutAway],
  );
  return { putAwayActions, lastPutAway, closeUndo };
}
