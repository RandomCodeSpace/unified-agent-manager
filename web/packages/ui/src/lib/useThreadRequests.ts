// The actions of a thread's menu that are one request and ask nothing: reopen, pin, unarchive, check whether it can
// settle, settle suggestions, stop shipping and the Markdown download.
import { useMemo } from 'react';
import { describeError, type ApiClient } from '../api';
import { saveBlob } from './assist';
import { useStore } from './page';
import { showPinned } from './rowLists';
import { groupNames } from './tasks';
import type { RunTask } from './useRunTask';

export function useThreadRequests({
  api,
  runTask,
  select,
  markLooked,
}: {
  api: ApiClient;
  runTask: RunTask;
  select: (id: string | null) => void;
  markLooked: (id: string) => void;
}) {
  const store = useStore();
  return useMemo(
    () => ({
      groups: () => groupNames(store.now().sessions),
      moveToGroup: (id: string, group: string | null) => {
        const own = store.now().sessions.find((s) => s.id === id)?.thread_group?.id;
        const edit = group === null ? { id: own, remove: [id] } : { id: group, add: [id] };
        void runTask(id, () => api.editGroup(edit).then(() => {}), 'change the group').catch(() => {});
      },
      dropGroup: (group: string) =>
        void runTask(group, () => api.dropGroup(group), 'ungroup the threads').catch(() => {}),
      checkSettle: (id: string) => void runTask(id, () => api.checkSettle(id), 'check the thread').catch(() => {}),
      settleSuggestions: (id: string, on: boolean) =>
        void runTask(
          id,
          () => api.settleSuggestions(id, on),
          on ? 'turn settle suggestions on' : 'turn settle suggestions off',
        ).catch(() => {}),
      reopen: (id: string) => void runTask(id, () => api.stage(id, 'reopen'), 'reopen the thread').catch(() => {}),
      shipNow: (id: string, merge: boolean, accept?: string) =>
        runTask(id, () => api.ship(id, merge, accept), 'ship the thread'),
      stopShip: (id: string) => void runTask(id, () => api.stopShip(id), 'stop shipping').catch(() => {}),
      pin: (id: string, pinned: boolean) => {
        if (pinned) showPinned(id);
        void runTask(id, () => api.stage(id, pinned ? 'pin' : 'unpin'), `${pinned ? 'pin' : 'unpin'} the thread`).catch(
          () => showPinned(null),
        );
      },
      unarchive: (id: string) =>
        void runTask(
          id,
          async () => {
            const s = await api.stage(id, 'unarchive');
            markLooked(id);
            select(id);
            return s;
          },
          'unarchive the thread',
        ).catch(() => {}),
      exportMarkdown: (id: string) =>
        void runTask(
          id,
          async () => {
            const f = await api.exportMarkdown(id);
            saveBlob(f.blob, f.name);
          },
          'export the thread',
        ).catch(() => {}),
    }),
    [api, store, runTask, select, markLooked],
  );
}

/** Starts the settle check of every finished Thread not checked yet (the logo's right-click menu); how many it checks. */
export const suggestSettle = (api: ApiClient, setNotice: (notice: string) => void) =>
  api.suggestSettle().then(
    (r) => r.threads,
    (e: unknown) => {
      setNotice(`Could not suggest auto settle: ${describeError(e)}`);
      throw e;
    },
  );
