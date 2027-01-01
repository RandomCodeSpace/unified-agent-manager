// A new thread from an old one: Run again, the same with another model, and Continue from a handoff.
import { useCallback, useMemo, type RefObject } from 'react';
import { newRequestId, type ApiClient } from '../api';
import { useStore } from './page';
import type { RunTask } from './useRunTask';
import { loadThreadViews } from './useThreadViews';

export function useRunAgain({
  api,
  runTask,
  select,
  latestOpenDraft,
  catalog: { onCodeLost },
}: {
  api: ApiClient;
  runTask: RunTask;
  select: (id: string | null) => void;
  /** Opens the draft of a new Thread (useNewTask). */
  latestOpenDraft: RefObject<(place: string) => void>;
  catalog: { onCodeLost: () => void };
}) {
  const { dispatch } = useStore();
  /** Run again, with the same model or with another: the new Task opens; a refusal becomes the notice line. */
  const rerun = useCallback(
    (id: string, model?: string) =>
      runTask(
        id,
        async () => {
          const s = await api.rerun(id, { model, request_id: newRequestId() });
          dispatch({ type: 'upsert_session', session: s });
          select(s.id);
        },
        'run the thread again',
      ),
    [api, runTask, select, dispatch],
  );
  const againActions = useMemo(
    () => ({
      runAgain: (id: string) => void rerun(id).catch(() => {}),
      // A handoff's Continue: a new draft in the Project gets the handoff, then opens.
      continueFrom: (projectId: string, text: string) =>
        void loadThreadViews().then((code) => latestOpenDraft.current(code.newDraft(projectId, text)), onCodeLost),
      openDraft: (place: string) => latestOpenDraft.current(place),
      discardDraft: (place: string) => void loadThreadViews().then((code) => code.discardDraft(place), onCodeLost),
    }),
    [rerun, latestOpenDraft, onCodeLost],
  );
  return { rerun, againActions };
}
