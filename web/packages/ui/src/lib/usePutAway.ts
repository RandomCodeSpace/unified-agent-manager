// Settle and Archive of a thread: the question where unsaved work or a Ship would end, and the last one that asked nothing.
import { useCallback, useMemo } from 'react';
import type { ApiClient } from '../api';
import { useStore } from './page';
import { shipping } from './ship';
import { putAwayWork } from './tasks';
import { useLastPutAway } from './undo';
import type { RunTask } from './useRunTask';
import type { Refused, UnsavedTarget, useUnsavedGuard } from './useUnsavedGuard';

export function usePutAway({
  api,
  runTask,
  select,
  unsaved: { askUnsaved, askPutAway, setUnsavedOpen, setChangesRequest },
}: {
  api: ApiClient;
  runTask: RunTask;
  select: (id: string | null) => void;
  unsaved: ReturnType<typeof useUnsavedGuard>;
}) {
  const store = useStore();
  /** Read at a press: the actions keep their identity as the Threads change. */
  const threadNow = useCallback((id: string) => store.now().sessions.find((s) => s.id === id), [store]);
  const shipsNow = useCallback(
    (id: string) => {
      const thread = threadNow(id);
      return !!thread && shipping(thread);
    },
    [threadNow],
  );
  const openChanges = useCallback(
    (id: string) => {
      select(id);
      setChangesRequest({ id, at: Date.now() });
    },
    [select, setChangesRequest],
  );
  /** This machine's Thread in the confirmation: its forced request, and Open Changes. */
  const localTarget = useCallback(
    (id: string, kind: UnsavedTarget['kind']) =>
      (refused: Refused): UnsavedTarget => ({
        id,
        kind,
        ...refused,
        ships: shipsNow(id),
        force: () => runTask(id, () => api.stage(id, kind, { force: true }), `${kind} the thread`),
        openChanges: () => {
          setUnsavedOpen(false);
          openChanges(id);
        },
      }),
    [runTask, api, openChanges, shipsNow, setUnsavedOpen],
  );
  const { last: lastPutAway, show: offerUndo } = useLastPutAway(api);
  const putAway = useCallback(
    async (id: string, kind: UnsavedTarget['kind'], anchor?: Element | null) => {
      const was = threadNow(id);
      let done = false;
      await runTask(
        id,
        async () => {
          const s = await askUnsaved(
            putAwayWork(was),
            () => api.stage(id, kind),
            localTarget(id, kind),
            () => api.uncommitted(id),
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
    [runTask, askUnsaved, api, localTarget, offerUndo, threadNow],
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
      openChanges,
      // Known unsaved work goes straight to its confirmation, which says too that it ends the Ship.
      settle: (id: string) => {
        const s = threadNow(id);
        if (s && shipping(s) && !putAwayWork(s)) checkedPutAway(id, 'settle');
        else void putAway(id, 'settle').catch(() => {});
      },
      archive: (id: string) => {
        const s = threadNow(id);
        if (s && putAwayWork(s)) void putAway(id, 'archive').catch(() => {});
        else checkedPutAway(id, 'archive');
      },
    }),
    [openChanges, threadNow, putAway, checkedPutAway],
  );
  return { putAwayActions, lastPutAway };
}
