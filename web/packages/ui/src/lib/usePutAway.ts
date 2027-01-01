// Settle and Archive of a thread: the question where unsaved work or a Ship would end, and Undo for one that asked nothing.
import { useCallback, useMemo } from 'react';
import type { ApiClient } from '../api';
import { inRow } from '../components/ui/confirm';
import { leaveRow } from './rowLists';
import { useStore } from './page';
import { shipping } from './ship';
import { putAwayWork } from './tasks';
import { bringBack, PUT_AWAY, STAGE, useLastPutAway, type PutAway } from './undo';
import type { RunTask } from './useRunTask';
import type { Refused, UnsavedTarget, useUnsavedGuard } from './useUnsavedGuard';

export function usePutAway({
  api,
  runTask,
  select,
  setNotice,
  unsaved: { askUnsaved, askPutAway, setUnsavedOpen, setChangesRequest },
}: {
  api: ApiClient;
  runTask: RunTask;
  select: (id: string | null) => void;
  setNotice: (notice: string | null) => void;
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
  const { last, show: offerUndo, end: endUndo } = useLastPutAway(api);
  const undo = useCallback(
    (away: PutAway) => {
      const { id } = away.was;
      endUndo(away);
      // Another window brought it back.
      if (threadNow(id)?.stage !== STAGE[away.kind]) return;
      let missed: string | undefined;
      const back = async () => {
        const done = await bringBack(away);
        missed = done.missed;
        return done.back;
      };
      void runTask(id, back, 'bring the thread back').then(
        () => missed && setNotice(missed),
        // The red line says why, and Undo stands beside it.
        () => offerUndo(away),
      );
    },
    [endUndo, offerUndo, runTask, setNotice, threadNow],
  );
  const putAway = useCallback(
    async (id: string, kind: UnsavedTarget['kind'], anchor?: Element | null) => {
      const was = threadNow(id);
      const pressedRow = inRow(anchor);
      // Undo takes the place of the row before the row goes, and the news of the service can be here before its answer.
      // A Ship that ended was asked about: Undo would not start that again.
      let offered = !was || shipping(was);
      const offer = () => {
        if (offered || threadNow(id)?.stage !== STAGE[kind]) return;
        offered = true;
        const away: PutAway = { api, kind, was: was! };
        if (!(pressedRow && leaveRow(id, { ...PUT_AWAY[kind], onUndo: () => undo(away) }))) offerUndo(away);
      };
      const stop = store.subscribe(offer);
      try {
        await runTask(
          id,
          async () => {
            const s = await askUnsaved(
              id,
              putAwayWork(was),
              () => api.stage(id, kind),
              localTarget(id, kind),
              () => api.uncommitted(id),
              anchor,
            );
            if (!s) offered = true;
            return s;
          },
          `${kind} the thread`,
        );
      } finally {
        stop();
      }
    },
    [runTask, askUnsaved, api, localTarget, offerUndo, undo, store, threadNow],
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
  const undoLine = useMemo(() => ({ last, undo, end: endUndo }), [last, undo, endUndo]);
  return { putAwayActions, undoLine };
}
