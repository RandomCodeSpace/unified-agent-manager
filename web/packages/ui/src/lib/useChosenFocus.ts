// The cursor in the message box of a thread that was just created or chosen, once it is on screen.
import { useEffect, type RefObject } from 'react';
import { COMPOSER_FORM } from '../components/composer/shared';
import { focusField } from '../components/composer/useRequest';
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
  // The name of the Thread is a field in the header.
  const renaming = !!useTaskActions().renaming;
  // After a quick way to another Thread and back, only this tells the choice: it never left the screen.
  const chosen = usePage((s) => s.chosen);
  useEffect(() => {
    if (id !== focusTaskRef.current) return;
    const form = document.getElementById(COMPOSER_FORM);
    const box = document.getElementById(COMPOSER_ID);
    // A double click on its row chose it and opened the field for its name there: what is typed is the name.
    const naming = document.activeElement?.matches('[data-nd-row] input');
    if (!locked && !renaming && !naming) {
      // A request can have a form in place of the box. The one in a copy from before takes nothing.
      if (here && form instanceof HTMLFormElement) focusField(form);
      else box?.focus();
    }
    // A copy from before takes the focus too, and keeps it as the detail lands; one without a box leaves it to the detail.
    if (here || (box && document.activeElement === box)) focusTaskRef.current = null;
  }, [focusTaskRef, id, here, locked, chosen, renaming]);
}
