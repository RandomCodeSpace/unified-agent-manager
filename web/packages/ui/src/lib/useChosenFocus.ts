// The cursor in the message box of a thread that was just created or chosen, once it is on screen.
import { useEffect, type RefObject } from 'react';
import { useTaskActions } from '../components/taskActions';
import { usePage } from './page';
import { COMPOSER_ID } from './useTypeToCompose';

export function useChosenFocus({
  focusTask: focusTaskRef,
  id,
  here,
  locked,
}: {
  /** The Thread that was chosen; none once its box had its turn. */
  focusTask: RefObject<string | null>;
  /** The Thread on screen. */
  id: string;
  /** It has come, and is not a copy from before. */
  here: boolean;
  /** It takes no message. */
  locked: boolean;
}) {
  // A rename that the choosing double-click started keeps its input.
  const renaming = !!useTaskActions().renaming;
  const chosen = usePage((s) => s.chosen);
  useEffect(() => {
    if (id !== focusTaskRef.current) return;
    const box = document.getElementById(COMPOSER_ID);
    if (!locked && !renaming) box?.focus();
    // A copy from before takes the focus too, and keeps it as the detail lands; one without a box leaves it to the detail.
    if (here || (box && document.activeElement === box)) focusTaskRef.current = null;
  }, [focusTaskRef, id, here, locked, chosen, renaming]);
}
