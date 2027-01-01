// The code that comes after the page: that of a thread and of the dialogs. A dialog pressed before it is here opens when
// it comes; Esc or a move to another view drops it, and a load that fails is told or tried again.
import { useCallback, useMemo, useState } from 'react';
import type { useThreadDialogs } from '../components/app/useThreadDialogs';
import { usePage } from './page';
import { hashNewTask } from './useHashRoute';
import { codeHere, useDropWaiting, useThreadViews } from './useThreadViews';
import { agentOf, projectOf, type ViewState } from './useViewState';

export function usePageCode({
  view: { page, newTask, agentView },
  threadDialogs: { question, tryModel, unsaved, shipConfirm, dropThreadDialogs },
  onCodeLost,
}: {
  view: ViewState;
  threadDialogs: ReturnType<typeof useThreadDialogs>;
  /** Says that the code did not come, or gives way to a new version of the page. */
  onCodeLost: () => void;
}) {
  // The code comes once for the page: from then on nothing here asks what is on the screen.
  const selectedId = usePage((s) => (codeHere() ? null : s.selectedId));
  const loaded = usePage((s) => s.loaded);
  const connected = usePage((s) => codeHere() || s.connection === 'connected');
  const dialogWaits = question.taskDialogOpen || !!tryModel || unsaved.asks || shipConfirm.open;
  // A search lies over the thread, and each new one is a reason to ask again.
  const [searchWaits, onSearchWaits] = useState(false);
  const viewWaits = searchWaits ? 'search' : (selectedId ?? (newTask ? `new ${newTask.tick}` : hashNewTask()));
  // A dialog that waits for the code closes unseen, so that the next press asks for it again.
  const onViewsLost = useCallback(() => {
    dropThreadDialogs();
    onCodeLost();
  }, [dropThreadDialogs, onCodeLost]);
  const {
    views,
    failed: viewsFailed,
    retry: retryViews,
  } = useThreadViews({
    wanted: viewWaits,
    dialog: dialogWaits,
    loaded,
    connected,
    onLost: onViewsLost,
  });
  useDropWaiting({
    waits: dialogWaits,
    here: !!views,
    place: `${selectedId ?? newTask?.projectId ?? hashNewTask()} ${agentOf({ agentView }, selectedId)} ${page?.kind} ${page?.kind === 'settings' ? page.at.page : projectOf(page)}`,
    drop: dropThreadDialogs,
  });
  return useMemo(
    () => ({ views, viewsFailed, retryViews, onSearchWaits, dropDialogs: dropThreadDialogs }),
    [views, viewsFailed, retryViews, dropThreadDialogs],
  );
}

export type PageCode = ReturnType<typeof usePageCode>;
