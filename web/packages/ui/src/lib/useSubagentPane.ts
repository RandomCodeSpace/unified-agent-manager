// A subagent's own conversation in the place of its thread's: it opens from the thread, and ← or Esc goes back.
import { startTransition, useCallback, useEffect, type RefObject } from 'react';
import { editing, keysTaken } from './overlays';
import { useStore } from './page';
import { agentOf, type ViewState } from './useViewState';

/** Opens one of the selected Thread's subagents in its Conversation pane, or (null) goes back to the Thread: a move between views. */
export function useSubagentPane({
  view: { agentView, viewOpen, set },
  pushView: pushViewRef,
}: {
  view: ViewState;
  /** Set by a move between views (see useHashRoute). */
  pushView: RefObject<boolean>;
}) {
  const store = useStore();
  const { setAgentView } = set;
  const showAgent = useCallback(
    (agent: string | null) => {
      pushViewRef.current = true;
      // In a transition, like a Thread switch: the thread stays on screen until the code of the view is here.
      const { selectedId } = store.now();
      startTransition(() => setAgentView(agent && selectedId ? { task: selectedId, agent } : null));
    },
    [store, pushViewRef, setAgentView],
  );
  // Esc goes back from a subagent to its Thread, as ← does; not while typing, in the terminal, in a side panel or with a popup open.
  useEffect(() => {
    if (!agentView || viewOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !agentOf({ agentView }, store.now().selectedId)) return;
      if (keysTaken() || editing()) return;
      if (e.target instanceof Element && e.target.closest('[data-command-runner], aside')) return;
      // A side panel closes first, by a listener of its own on the window, which can come after this one.
      window.setTimeout(() => e.defaultPrevented || showAgent(null));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [store, agentView, viewOpen, showAgent]);
  return showAgent;
}
