// The name of a thread: the rename in its row or header, and Regenerate title with the toasts that say how it ended.
import { useMemo, type Dispatch, type SetStateAction } from 'react';
import { taskName, type ApiClient } from '../api';
import type { Renaming } from '../components/taskActions';
import { useStore } from './page';
import type { RunTask } from './useRunTask';
import { useTitleToast } from './useTitleToast';

export function useThreadTitle({
  api,
  runTask,
  renaming,
  setRenaming,
}: {
  api: ApiClient;
  runTask: RunTask;
  renaming: Renaming | null;
  setRenaming: Dispatch<SetStateAction<Renaming | null>>;
}) {
  const store = useStore();
  const { toasts, told, start: watchTitle, watched: titleWatched } = useTitleToast(api);
  const titleToasts = useMemo(() => ({ toasts, told }), [toasts, told]);
  const titleActions = useMemo(() => {
    // Read at a press: the actions keep their identity as the Threads change.
    const threadNow = (id: string) => store.now().sessions.find((s) => s.id === id);
    return {
      startRename: (id: string, place: Renaming['place']) => setRenaming({ id, place }),
      renaming,
      cancelRename: () => setRenaming(null),
      rename: async (id: string, name: string) => {
        setRenaming(null);
        const current = threadNow(id);
        // The input opens with the shown name, so saving a generated title unchanged does not pin it as a name.
        if (!current || taskName(current) === name) return;
        await runTask(id, () => api.rename(id, name), 'rename the thread').catch(() => {});
      },
      regenerateTitle: (id: string) => {
        // The title is made in the background and the toast says how it ended. The reply is not upserted: the stream
        // alone carries title_pending, as the reply's could land after the frame that ended the job and undo it.
        const watch = watchTitle(id, threadNow(id) ?? {});
        runTask(id, () => api.regenerateTitle(id).then(watch.accepted), 'regenerate the title').catch(watch.rejected);
      },
      titling: titleWatched,
    };
  }, [api, store, runTask, renaming, setRenaming, watchTitle, titleWatched]);
  return { titleToasts, titleActions };
}
