// What this page keeps of the threads it showed, so that going back to one shows it at once; a sign-out, a delete and a
// removed project take it away.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SessionDetail } from '../api';
import type { Auth, State } from '../state';
import { clearArchive, forgetArchive } from './historyArchive';
import { recentProjection } from './historyState';
import { forgetFiles } from './filesAway';
import { clearKept } from './kept';
import { RecentTasks } from './recentTasks';
import type { SweptMembership } from './useEventStream';

export function useThreadMemory(auth: Auth, state: State) {
  const latestSessions = useRef(state.sessions);
  useLayoutEffect(() => {
    latestSessions.current = state.sessions;
  }, [state.sessions]);
  const [recentTasks] = useState(() => new RecentTasks());
  // Each reopened stream starts with a snapshot; only a changed membership needs another full storage sweep.
  const sweptMembershipRef = useRef<SweptMembership>(null);
  const confirmedDetailRef = useRef<SessionDetail | null>(null);
  useLayoutEffect(() => {
    confirmedDetailRef.current =
      auth === 'in' && state.connection === 'connected' ? state.detail && recentProjection(state.detail) : null;
  }, [auth, state.connection, state.detail]);

  useEffect(() => {
    if (auth !== 'in') recentTasks.clear();
  }, [auth, recentTasks]);
  // Signed out for any reason (sign-out, a 401, sign-in required): no transcript stays in this browser, nor what the page remembers of one.
  useEffect(() => {
    if (auth === 'out') {
      sweptMembershipRef.current = null;
      clearArchive();
      clearKept();
      forgetFiles();
    }
  }, [auth]);
  /** The page leaves its thread for `next`: it keeps the thread as `latest` has it, with the words that React did not draw yet. */
  const keepLeft = useCallback(
    (next: string | null, latest: SessionDetail | null) => {
      const current = confirmedDetailRef.current;
      if (current && current.id !== next) recentTasks.remember(latest?.id === current.id ? latest : current);
    },
    [recentTasks],
  );
  return { latestSessions, recentTasks, sweptMembershipRef, confirmedDetailRef, keepLeft };
}

export type ThreadMemory = ReturnType<typeof useThreadMemory>;

/** A deleted Thread. */
export function forgetThread({ recentTasks, sweptMembershipRef, confirmedDetailRef }: ThreadMemory, id: string) {
  sweptMembershipRef.current = null;
  recentTasks.remove(id);
  forgetArchive(id);
  if (confirmedDetailRef.current?.id === id) confirmedDetailRef.current = null;
}

/** The Threads of a removed Project. */
export function forgetProject({ recentTasks, sweptMembershipRef, confirmedDetailRef }: ThreadMemory, id: string) {
  sweptMembershipRef.current = null;
  recentTasks.removeProject(id);
  if (confirmedDetailRef.current?.project_id === id) confirmedDetailRef.current = null;
}
