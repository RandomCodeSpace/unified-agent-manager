import {
  startTransition,
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from 'react';
import { inReach, isBehind } from './behind';
import { editing, keysTaken } from './overlays';

/** Where focus lands when the view it came from is gone: the open Task's conversation, else the main pane (also while a view covers the Thread), or Home. */
export const conversation = () => {
  const section = document.querySelector<HTMLElement>('main section[aria-label="Conversation"]');
  return section && !isBehind(section) ? section : (inReach('main') ?? document.getElementById('home-view'));
};

/**
 * Focus around Settings, Routines and the page of a Project, the views that open over the Thread: `noteOpener` remembers what opened one,
 * and `closeView` (their ×, or Esc) closes it and gives that element focus back once the view has left the screen.
 */
export function useViewFocus({
  viewOpen,
  viewShown,
  pushView: pushViewRef,
  setUsageOpen,
  setSettingsOpen,
  setRoutinesFor,
  setProjectPage,
}: {
  viewOpen: boolean;
  /** The same, as of the last commit. */
  viewShown: RefObject<boolean>;
  /** Set by a move between views (see useHashRoute). */
  pushView: RefObject<boolean>;
  setUsageOpen: Dispatch<SetStateAction<boolean>>;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  setRoutinesFor: Dispatch<SetStateAction<string | null>>;
  setProjectPage: Dispatch<SetStateAction<string | null>>;
}) {
  // What opened the view: closing the view gives it focus back.
  const opener = useRef<HTMLElement | null>(null);
  const noteOpener = useCallback(
    (el = document.activeElement) => {
      pushViewRef.current = true;
      // A move inside the open view keeps the button that opened it.
      if (viewShown.current && el?.closest('main')) return;
      opener.current = el instanceof HTMLElement && el !== document.body ? el : null;
    },
    [pushViewRef, viewShown],
  );
  // What gets focus back once a closed view has left the screen (undefined: no close pending).
  const restoreTo = useRef<HTMLElement | null | undefined>(undefined);
  /** Closes the view (its ×, or Esc): focus goes back to what opened the view, or to the Task's conversation once that is gone. */
  const closeView = useCallback(() => {
    pushViewRef.current = true;
    // A second Esc before the close commits keeps the first one's target.
    restoreTo.current ??= opener.current;
    opener.current = null;
    // Now, if it is on screen beside the view: a view that goes with the focus in it costs a layout.
    restoreTo.current?.focus({ preventScroll: true });
    startTransition(() => {
      setUsageOpen(false);
      setSettingsOpen(false);
      setRoutinesFor(null);
      setProjectPage(null);
    });
  }, [pushViewRef, setUsageOpen, setSettingsOpen, setRoutinesFor, setProjectPage]);
  // After the close commits: until then the Thread is still inert under the view.
  useEffect(() => {
    if (viewOpen || restoreTo.current === undefined) return;
    const was = restoreTo.current;
    restoreTo.current = undefined;
    // Home left the screen with the view that came from it: its controls are new, with the same ids.
    const back = was && !was.isConnected && was.id ? inReach(was.id) : was;
    back?.focus();
    // An opener that cannot take focus (gone, inert, in the closed drawer) gives way to the conversation.
    if (!back || document.activeElement !== back) conversation()?.focus();
  }, [viewOpen]);
  // Esc closes the view, like its ×; not while typing, in the terminal, or with a popup open (it closes that).
  useEffect(() => {
    if (!viewOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || keysTaken() || editing()) return;
      if (e.target instanceof Element && e.target.closest('[data-terminal]')) return;
      closeView();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [viewOpen, closeView]);
  return { noteOpener, closeView };
}
