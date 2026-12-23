import { useCallback, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { THREAD_ACTIONS } from './overlays';

/** Whether the open Thread's Changes covers the whole page, which also makes the sidebar inert. */
export function useExpandedChanges(narrow: boolean, low: boolean) {
  const [expanded, setExpanded] = useState(false);
  // In a low window a file list over a change leaves the change a strip: Changes opens expanded there, unless the owner
  // chose otherwise in one before.
  const [chosen, setChosen] = useState<boolean | null>(null);
  if (expanded && narrow) setExpanded(false);
  const expand = useCallback(
    (next: boolean) => {
      setExpanded(next);
      if (low) setChosen(next);
    },
    [low],
  );
  const roomy = !narrow && low && (chosen ?? true);
  /** Changes covers the page, or not; as it opens (no value) the window decides. */
  const cover = useCallback((next = roomy) => setExpanded(next), [roomy]);
  return { expanded, expand, cover };
}

/** The open Thread's Changes: whether it covers the page as it comes to the front, and where focus goes back as it closes. */
export function useChangesSheet({
  open,
  by,
  expanded,
  onCover,
}: {
  /** Whether Changes is the panel in front. */
  open: boolean;
  /** What brought it in front: the owner opened it, or pressed its tab; neither when it came back with its Thread. */
  by?: 'panel' | 'tab';
  expanded: boolean;
  onCover: (cover?: boolean) => void;
}) {
  const wasExpanded = useRef(false);
  const shown = useEffectEvent((next: boolean) => {
    if (!next) wasExpanded.current = expanded;
    // By its tab it is as it was left. With its Thread it does not cover that.
    onCover(next && by === 'panel' ? undefined : next && by === 'tab' && wasExpanded.current);
  });
  useLayoutEffect(() => {
    if (!open) return;
    shown(true);
    return () => shown(false);
  }, [open]);
  // What had focus when Changes opened (the work column's head, a turn's "View changes"); focus goes back there on
  // close, or, once it is gone (the column's sheet closed), to the count line's Changes, else to the
  // Thread's actions menu.
  const opener = useRef<Element | null>(null);
  const remember = useCallback(() => {
    opener.current = document.activeElement;
  }, []);
  const giveBack = useCallback(() => {
    const from = opener.current;
    opener.current = null;
    const focus = () => {
      const back =
        from instanceof HTMLElement && from.isConnected && from !== document.body
          ? from
          : (document.getElementById('changes-link') ?? document.getElementById(THREAD_ACTIONS));
      // The work column, whose head opened it, is hidden under the panel until the panel's place is given back.
      if (back?.closest('[hidden]')) requestAnimationFrame(() => back.focus());
      else back?.focus();
    };
    // The opener is inert until the expanded panel gives the conversation back.
    if (from?.closest('[inert]')) requestAnimationFrame(focus);
    else focus();
  }, []);
  return { remember, giveBack };
}
