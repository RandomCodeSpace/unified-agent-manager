// A subagent's own conversation in the place of its thread's: it opens from the thread, and ← or Esc goes back.
import { useCallback, useEffect, type RefObject } from 'react';
import { editing, keysTaken } from './overlays';
import type { ViewState } from './useViewState';

/** Opens one of the selected Thread's subagents in its Conversation pane, or (null) goes back to the Thread: a move between views. */
export function useSubagentPane({
  selectedId,
  view: { shownAgent, viewOpen, set },
  pushView: pushViewRef,
  aside,
}: {
  selectedId: string | null;
  view: ViewState;
  /** Set by a move between views (see useHashRoute). */
  pushView: RefObject<boolean>;
  /** The sidebar. */
  aside: RefObject<HTMLElement | null>;
}) {
  const { setAgentView } = set;
  const showAgent = useCallback(
    (agent: string | null) => {
      pushViewRef.current = true;
      setAgentView(agent && selectedId ? { task: selectedId, agent } : null);
    },
    [selectedId, pushViewRef, setAgentView],
  );
  // Esc goes back from a subagent to its Thread, as ← does; not while typing, in the terminal, in a side panel or with a popup open.
  useEffect(() => {
    if (!shownAgent || viewOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || keysTaken() || editing()) return;
      // The sidebar is an aside too, but not a side panel: Esc there still goes back.
      const owner = e.target instanceof Element ? e.target.closest('[data-command-runner], aside') : null;
      if (owner && owner !== aside.current) return;
      showAgent(null);
    };
    // On the window, so a side panel's own Esc (on the document) goes first.
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shownAgent, viewOpen, showAgent, aside]);
  return showAgent;
}
