// What this page keeps of the threads it showed, so that going back to one shows it at once; a sign-out, a delete and a
// removed project take it away.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Auth } from '../state';
import { clearArchive, forgetArchive } from './historyArchive';
import { forgetFiles } from './filesAway';
import { callBodies, gitLabSignIn } from './gitlabMemory';
import { clearKept } from './kept';
import { usePage, useStore } from './page';
import { RecentTasks } from './recentTasks';
import type { SweptMembership } from './useEventStream';

export function useThreadMemory(auth: Auth) {
  const store = useStore();
  const [recentTasks] = useState(() => new RecentTasks());
  // Each reopened stream starts with a snapshot; only a changed membership needs another full storage sweep.
  const sweptMembershipRef = useRef<SweptMembership>(null);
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
  const signIn = usePage((s) => gitLabSignIn(s.settings));
  useEffect(() => callBodies.clear(), [signIn]);
  /** The page leaves its thread for `next`: it keeps the thread to its last word, also one that React did not draw yet. */
  const keepLeft = useCallback(
    (next: string | null) => {
      const { connection, detail, detailGeneration: generation, agentSteps } = store.now();
      if (connection === 'connected' && detail && detail.id !== next)
        recentTasks.remember(detail, { generation, agentSteps });
    },
    [store, recentTasks],
  );
  return { recentTasks, sweptMembershipRef, keepLeft };
}

export type ThreadMemory = ReturnType<typeof useThreadMemory>;

/** A deleted Thread. */
export function forgetThread({ recentTasks, sweptMembershipRef }: ThreadMemory, id: string) {
  sweptMembershipRef.current = null;
  recentTasks.remove(id);
  forgetArchive(id);
}

/** The Threads of a removed Project. */
export function forgetProject({ recentTasks, sweptMembershipRef }: ThreadMemory, id: string) {
  sweptMembershipRef.current = null;
  recentTasks.removeProject(id);
}
