// The cursor in the message box of a thread that was just created or chosen, once it is on screen.
import { useCallback, useEffect, useRef, useState } from 'react';
import { readOnly, type SessionDetail } from '../api';
import type { usePaneLoad } from '../components/Panes';
import type { Renaming } from '../components/taskActions';
import type { ThreadViews } from './useThreadViews';
import { COMPOSER_ID } from './useTypeToCompose';

export function useChosenFocus({
  views,
  load: { mountedId, detailId },
  detail,
  renaming,
}: {
  /** The code of a Thread, once it is here. */
  views: ThreadViews | null;
  load: ReturnType<typeof usePaneLoad>;
  detail: SessionDetail | null;
  renaming: Renaming | null;
}) {
  // Task whose composer takes focus once its detail arrives (a Task just created, or one chosen
  // from the list on a fine pointer); `selectTick` re-runs the focus when the open Task is chosen again.
  const focusTask = useRef<string | null>(null);
  const [selectTick, setSelectTick] = useState(0);
  // Focus the composer of a Task that was just created or chosen, once it is on screen; a read-only Task has nothing to type into,
  // and a rename the choosing double-click started keeps its input.
  const detailLocked = !!detail && readOnly(detail);
  useEffect(() => {
    if (!views || !mountedId || mountedId !== focusTask.current) return;
    const box = document.getElementById(COMPOSER_ID);
    if (!detailLocked && !renaming) box?.focus();
    // A copy from before takes the focus too, and keeps it as the detail lands; one without a box leaves it to the detail.
    if (detailId || (box && document.activeElement === box)) focusTask.current = null;
  }, [views, mountedId, detailId, detailLocked, selectTick, renaming]);
  const focusChosen = useCallback((id: string) => {
    focusTask.current = id;
    setSelectTick((t) => t + 1);
  }, []);
  return { focusTask, focusChosen };
}
