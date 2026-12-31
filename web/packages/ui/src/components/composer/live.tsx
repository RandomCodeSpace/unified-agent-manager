// The live head of the message field, as data for Nodaic's `Composer`: what the turn does now, what it works on, since
// when, and how far the todo list is. Where the work column is not on screen it counts what the column holds.

import type { ComposerLive } from '@nodaic/chat';
import { useMemo } from 'react';
import type { SessionDetail, Subagent, TurnActivity } from '../../api';
import { todoParts, TODO_STATES } from '../../lib/todoBar';
import { anyCount, Counts, type WorkCounts, type WorkSection } from '../StatusLine';
import { useDocked, type LiveDock, type LiveNow } from '../transcript/liveLine';

/** For a composer without a thread: no turn runs. */
const NOTHING = { now: null, open: null, sheet: null };
const NO_DOCK: LiveDock = {
  get: () => NOTHING,
  subscribe: () => () => {},
  say: () => {},
  offerSteps: () => () => {},
  openSteps: () => {},
  setSheet: () => {},
};

/**
 * The todo of now says more than the command that runs for it, which the steps have; without a todo, the line has the
 * command or the file.
 */
export function composerLive(now: LiveNow, todos?: TurnActivity['todos']) {
  const { counts } = todos ?? {};
  const todo = now.tone === 'activity' && todos?.now ? todos.todos.find((t) => t.id === todos.now)?.title : undefined;
  return {
    state: now.verb,
    text: todo ?? now.detail,
    code: !todo && now.mono,
    since: now.since,
    progress: counts?.total
      ? {
          label: 'Todos',
          text: `${counts.done ?? 0} of ${counts.total}`,
          states: TODO_STATES,
          items: [...todoParts(counts)],
        }
      : undefined,
  } satisfies ComposerLive;
}

export function useLiveHead({
  dock = NO_DOCK,
  session,
  subagent,
  counts,
  onOpenSection,
}: Readonly<{
  dock?: LiveDock;
  session: SessionDetail;
  /** The subagent that fills the pane: the line is its own, and it has no todo list. */
  subagent?: Subagent;
  counts?: WorkCounts;
  onOpenSection?: (section: WorkSection) => void;
}>): ComposerLive | undefined {
  const { now, open } = useDocked(dock);
  const todos = subagent ? undefined : session.turn_activity?.todos;
  return useMemo(() => {
    if (!now) return undefined;
    const live = composerLive(now, todos);
    const { todos: _todos, ...others } = counts ?? {};
    const head = {
      ...live,
      progress: live.progress && { ...live.progress, onOpen: () => onOpenSection?.('todos') },
      counts: onOpenSection && anyCount(others) ? <Counts counts={others} onOpen={onOpenSection} /> : undefined,
    };
    if (open === null) return { ...head, openLabel: 'Show the steps' };
    // The turn draws its steps here itself (TurnHead).
    return { ...head, detail: <div ref={dock.setSheet} data-live-steps="" />, open, onOpenChange: dock.openSteps };
  }, [now, open, todos, dock, counts, onOpenSection]);
}
