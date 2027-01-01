import { useCallback, useEffect, useEffectEvent, type RefObject } from 'react';
import { readJSON } from './storage';

/** When the owner last had each Thread on screen, by this browser's clock. */
export const LOOKED_KEY = 'uam.looked';

/** The owner's last look at the Thread that opens now, read before this visit marks it: "Since you left" starts there. */
export const lookedAt = (id: string | null): string | undefined =>
  id ? readJSON<Record<string, string>>(LOOKED_KEY, {})[id] : undefined;

function mark(id: string) {
  try {
    localStorage.setItem(
      LOOKED_KEY,
      JSON.stringify({ ...readJSON<Record<string, string>>(LOOKED_KEY, {}), [id]: new Date().toISOString() }),
    );
  } catch {
    // Storage unavailable: no mark, so no "Since you left".
  }
}

/**
 * Every frame of the open Thread counts as a look, while it is on screen. A hidden page, or what lies over the Thread
 * (`covered`), shows nothing: what the Thread does meanwhile is unseen until the page is back. What is unread is the
 * service's (`SessionSummary.unread`), which this page tells what it shows (lib/notify.ts).
 */
export const useMarkLooked = (covered: RefObject<boolean>) =>
  useCallback(
    (id: string) => {
      if (document.visibilityState === 'visible' && !covered.current) mark(id);
    },
    [covered],
  );

/** Marks the open Thread as it is left, and as it comes on screen again. */
export function useLookedMarks({
  selectedId,
  viewOpen,
  markLooked,
}: {
  selectedId: string | null;
  /** Something covers the selected Thread: Settings, Routines, the search or the wrong account. */
  viewOpen: boolean;
  markLooked: (id: string) => void;
}) {
  useEffect(() => {
    try {
      // The read marks an older version kept here: the service holds them now.
      for (const key of ['uam.viewed', 'uam.viewedSince']) localStorage.removeItem(key);
    } catch {
      // Storage unavailable: nothing to remove.
    }
  }, []);

  // Leaving a Task, hiding the page or closing it ends the look at the Task on screen; so does opening Settings over it.
  useEffect(() => {
    const id = selectedId;
    if (!id || viewOpen) return;
    const onHide = () => mark(id);
    const onVisibility = () => {
      if (document.hidden) mark(id);
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onHide);
      // A hidden page recorded the leave when it hid; it shows nothing since.
      if (!document.hidden) mark(id);
    };
  }, [selectedId, viewOpen]);
  const markShown = useEffectEvent(() => {
    if (selectedId) markLooked(selectedId);
  });
  useEffect(() => {
    if (!viewOpen) queueMicrotask(markShown);
  }, [viewOpen]);
  useEffect(() => {
    document.addEventListener('visibilitychange', markShown);
    return () => document.removeEventListener('visibilitychange', markShown);
  }, []);
}
