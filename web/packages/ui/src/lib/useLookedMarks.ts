import { useCallback, useEffect, useEffectEvent, useState, type RefObject } from 'react';
import { readJSON } from './storage';

/**
 * When the owner last looked at each Thread in this browser (`opened.mark`, where "Since you left" starts). The open
 * Thread is marked while the page is visible and no view covers it (`viewShown`). What is unread is the service's
 * (`SessionSummary.unread`), which this page tells what it shows (lib/notify.ts).
 */
export function useLookedMarks({
  selectedId,
  viewOpen,
  viewShown,
  LOOKED_KEY,
}: {
  selectedId: string | null;
  /** Settings or Routines cover the selected Thread. */
  viewOpen: boolean;
  /** The same, as of the last commit: read when a frame arrives. */
  viewShown: RefObject<boolean>;
  LOOKED_KEY: string;
}) {
  const mark = useCallback(
    (id: string) => {
      try {
        localStorage.setItem(
          LOOKED_KEY,
          JSON.stringify({ ...readJSON<Record<string, string>>(LOOKED_KEY, {}), [id]: new Date().toISOString() }),
        );
      } catch {
        // Storage unavailable: no mark, so no "Since you left".
      }
    },
    [LOOKED_KEY],
  );
  useEffect(() => {
    try {
      // The read marks an older version kept here: the service holds them now.
      for (const key of ['uam.viewed', 'uam.viewedSince']) localStorage.removeItem(key);
    } catch {
      // Storage unavailable: nothing to remove.
    }
  }, []);

  // Every frame of the open Task counts as a look, while it is on screen. A hidden page, or Settings
  // over the Task, shows nothing: what the Task does meanwhile is unseen until the page is back.
  const markLooked = useCallback(
    (id: string) => {
      if (document.visibilityState === 'visible' && !viewShown.current) mark(id);
    },
    [mark, viewShown],
  );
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
  }, [selectedId, viewOpen, mark]);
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
  // The owner's last look at the Task just opened, read before this visit marks it: "Since you left" starts there.
  // A Settings or Routines visit is not leaving: the Thread stays mounted under it and comes back as it was.
  const [opened, setOpened] = useState<{ id: string | null; mark?: string }>({ id: null });
  if (opened.id !== selectedId)
    setOpened({
      id: selectedId,
      mark: selectedId ? readJSON<Record<string, string>>(LOOKED_KEY, {})[selectedId] : undefined,
    });
  return { markLooked, opened };
}
