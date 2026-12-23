import { useCallback, useEffect, useRef, useState } from 'react';
import { THREAD_ACTIONS, popupOpen, threadCovered } from './overlays';

/** The open Thread's Changes sheet: whether it is open, its Esc, and where focus goes back as it closes. */
export function useChangesSheet(narrow: boolean, low: boolean) {
  const [sheetOpen, setSheetOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  // In a low window a file list over a change leaves the change a strip: Changes opens expanded there, unless the owner
  // chose otherwise in one before.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [wasOpen, setWasOpen] = useState(false);
  if (sheetOpen !== wasOpen) {
    setWasOpen(sheetOpen);
    setExpanded(sheetOpen && !narrow && low && (chosen ?? true));
  } else if (expanded && narrow) setExpanded(false);
  const expand = useCallback(
    (next: boolean) => {
      setExpanded(next);
      if (low) setChosen(next);
    },
    [low],
  );
  // What had focus when Changes opened (the work column's head, a turn's "View changes"); focus goes back there on
  // close, or, once it is gone (the column's sheet closed), to the count line's Changes, else to the
  // Thread's actions menu.
  const changesOpener = useRef<Element | null>(null);
  const focusChangesOpener = () => {
    const opener = changesOpener.current;
    changesOpener.current = null;
    // Another panel opens and Changes was not there: the focus is that panel's.
    if (!opener) return;
    const back =
      opener instanceof HTMLElement && opener.isConnected && opener !== document.body
        ? opener
        : (document.getElementById('changes-link') ?? document.getElementById(THREAD_ACTIONS));
    // The work column, whose head opened it, is hidden under the panel until the panel's place is given back.
    if (back?.closest('[hidden]')) requestAnimationFrame(() => back.focus());
    else back?.focus();
  };

  // Esc closes the Changes sheet when no popup owns the key (popups and the drawer handle their own), and only
  // from inside the panel or with nothing focused: Esc in the conversation or the composer is theirs.
  useEffect(() => {
    if (!sheetOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || popupOpen() || threadCovered()) return;
      const at = document.activeElement;
      if (at && at !== document.body && !at.closest('[aria-label="Changes"]')) return;
      if (expanded) {
        e.preventDefault();
        expand(false);
        return;
      }
      setSheetOpen(false);
      focusChangesOpener();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [sheetOpen, expanded, expand]);

  const onSheet = useCallback((open: boolean, restoreFocus = true) => {
    if (open) changesOpener.current = document.activeElement;
    setSheetOpen(open);
    if (!open && restoreFocus) {
      // The opener is inert until the expanded panel gives the conversation back.
      if (changesOpener.current?.closest('[inert]')) requestAnimationFrame(focusChangesOpener);
      else focusChangesOpener();
    }
  }, []);
  return { sheetOpen, setSheetOpen, onSheet, expanded, expand };
}
