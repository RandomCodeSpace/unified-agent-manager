// What the header and the line over the composer say of the thread: working, compacting, finished, with what failed.

import type { Changes, Item, SessionDetail } from '../../api';
import { backgroundCommands, commandRunning } from '../../lib/subagents';
import { outcomeFailures, showsFinish, shownState } from '../../lib/tasks';
import { useTurnEvidence } from '../Finish';
import { statusLine } from '../StatusLine';

export function useTaskStatus({
  session,
  live,
  working,
  liveItems,
  connected,
  changes,
}: {
  session: SessionDetail;
  live: boolean;
  working: boolean;
  liveItems: Item[];
  connected: boolean;
  changes: Changes | null;
}) {
  // Recorded history still on its way with nothing to show yet: a skeleton, not the "New task" intro.
  const historyLoading = session.history === 'loading' && session.items.length === 0;
  // A subagent still running after the turn, or compacting, keeps the Task Working (lib/tasks shownState).
  const state = shownState(session);
  const compacting = !!session.compacting && state === 'working';
  const finished = !historyLoading && showsFinish(session, liveItems, live);
  const turnEvidence = useTurnEvidence(session, changes, finished);
  // The outcome line's failures, and a reply claim the turn's record contradicts (its receipts), for the header's state.
  const contradicted = state === 'completed' && turnEvidence.evidence?.contradicted;
  const failures = [outcomeFailures(session.outcome), contradicted ? 'a claim contradicted' : '']
    .filter(Boolean)
    .join(', ');
  // Then the status line keeps its exceptional states too, for a background command still running.
  const commandsLeft = live ? [] : backgroundCommands(session.background_tasks).filter(commandRunning);
  const labelled = working || state === 'working' || commandsLeft.length > 0;
  const line = statusLine(session, labelled, compacting, connected);
  return { historyLoading, state, compacting, turnEvidence, failures, line };
}
