import { useEffect, useRef, type RefObject } from 'react';
import { useTaskActions } from '../taskActions';
import type { ComposerTask } from './shared';

/**
 * A settled Task reopens from its notice (the same action as the Task menu's Reopen), an archived one unarchives (the
 * menu's Unarchive); the composer then takes focus.
 */
export function useReopen(
  { session, locked }: ComposerTask,
  textarea: RefObject<HTMLTextAreaElement | null>,
): { busy: boolean; reopen: () => void } {
  const actions = useTaskActions();
  const reopening = useRef(false);
  useEffect(() => {
    if (locked || !reopening.current) return;
    reopening.current = false;
    textarea.current?.focus();
  }, [locked, textarea]);
  return {
    busy: !!actions.busy[session.id],
    reopen: () => {
      reopening.current = true;
      if (session.stage === 'archived') actions.unarchive?.(session.id);
      else actions.reopen(session.id);
    },
  };
}
