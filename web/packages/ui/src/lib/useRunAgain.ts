// A new thread from an old one: Run again, the same with another model, and Continue from a handoff.
import { useCallback, useMemo, type Dispatch, type RefObject } from 'react';
import { newRequestId, type ApiClient } from '../api';
import type { Action } from '../state';
import { newTaskKey, parseDraft, serializeDraft } from './drafts';
import type { RunTask } from './useRunTask';

export function useRunAgain({
  api,
  runTask,
  dispatch,
  select,
  latestStartTask,
}: {
  api: ApiClient;
  runTask: RunTask;
  dispatch: Dispatch<Action>;
  select: (id: string | null) => void;
  /** Opens the new Thread draft of a Project (useNewTask). */
  latestStartTask: RefObject<(projectId: string) => void>;
}) {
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
      // A handoff's Continue: the Project's new-Thread draft gets the handoff (after any text already in it), then opens.
      continueFrom: (projectId: string, text: string) => {
        const key = newTaskKey(projectId);
        try {
          const old = parseDraft(localStorage.getItem(key));
          const raw = serializeDraft({
            ...old,
            text: old?.text.trim() ? `${old.text}\n\n${text}` : text,
            files: old?.files ?? [],
            attachments: old?.attachments ?? [],
          });
          if (raw) localStorage.setItem(key, raw);
        } catch {
          /* Without storage the draft opens empty. */
        }
        latestStartTask.current(projectId);
      },
    }),
    [rerun, latestStartTask],
  );
  return { rerun, againActions };
}
