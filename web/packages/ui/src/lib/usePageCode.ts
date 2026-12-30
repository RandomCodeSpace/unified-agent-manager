// The code that comes after the page: that of a thread and of the dialogs. A dialog pressed before it is here opens when
// it comes; Esc or a move to another view drops it, and a load that fails is told or tried again.
import { useCallback } from 'react';
import type { useThreadDialogs } from '../components/app/ThreadDialogs';
import type { State } from '../state';
import { hashNewTask } from './useHashRoute';
import type { usePalettes } from './usePalettes';
import { useDropWaiting, useThreadViews } from './useThreadViews';
import type { ViewState } from './useViewState';

export function usePageCode({
  state: { selectedId, loaded, connection },
  view: { newTask, shownAgent, settingsOpen, routinesFor },
  palettes: { paletteOpen, searchOpen, closePalettes },
  threadDialogs: { question, tryModel, unsaved, shipConfirm, dropThreadDialogs },
  onCodeLost,
}: {
  state: State;
  view: ViewState;
  palettes: ReturnType<typeof usePalettes>;
  threadDialogs: ReturnType<typeof useThreadDialogs>;
  /** Says that the code did not come, or gives way to a new version of the page. */
  onCodeLost: () => void;
}) {
  const dialogWaits =
    paletteOpen || searchOpen || question.taskDialogOpen || !!tryModel || unsaved.guard.open || shipConfirm.open;
  const viewWaits = selectedId ?? (newTask ? `new ${newTask.tick}` : hashNewTask());
  const dropDialogs = useCallback(() => {
    closePalettes();
    dropThreadDialogs();
  }, [closePalettes, dropThreadDialogs]);
  // A dialog that waits for the code closes unseen, so that the next press asks for it again.
  const onViewsLost = useCallback(() => {
    dropDialogs();
    onCodeLost();
  }, [dropDialogs, onCodeLost]);
  const {
    views,
    failed: viewsFailed,
    retry: retryViews,
  } = useThreadViews({
    wanted: viewWaits,
    dialog: dialogWaits,
    loaded,
    connected: connection === 'connected',
    onLost: onViewsLost,
  });
  useDropWaiting({
    waits: dialogWaits,
    here: !!views,
    place: `${selectedId ?? newTask?.projectId ?? hashNewTask()} ${shownAgent} ${settingsOpen} ${routinesFor}`,
    drop: dropDialogs,
  });
  return { views, viewsFailed, retryViews, dropDialogs };
}

export type PageCode = ReturnType<typeof usePageCode>;
