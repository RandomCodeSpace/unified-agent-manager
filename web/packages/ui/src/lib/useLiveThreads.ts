// What changes on the page by itself: the threads, as the service's stream sends them, and the open thread after its own
// requests.
import { useCallback, type Dispatch, type SetStateAction } from 'react';
import type { ApiClient, Interaction, SessionSummary } from '../api';
import { useStore } from './page';
import { useEventStream } from './useEventStream';
import { LOOKED_KEY, useMarkLooked } from './useLookedMarks';
import { FILTER_KEY } from './useProjectFilter';
import type { useSignIn } from './useSignIn';
import type { ThreadMemory } from './useThreadMemory';
import type { ViewState } from './useViewState';

export function useLiveThreads({
  api,
  signIn: { auth, setAuth },
  memory: { recentTasks, sweptMembershipRef },
  view: { viewShown },
  checkVersion,
  setNotice,
  setFilter,
}: {
  api: ApiClient;
  signIn: ReturnType<typeof useSignIn>;
  memory: ThreadMemory;
  view: ViewState;
  /** Reads the service's version again once the stream is back. */
  checkVersion: (force: boolean) => void;
  setNotice: Dispatch<SetStateAction<string | null>>;
  setFilter: Dispatch<SetStateAction<string | null>>;
}) {
  const store = useStore();
  const { dispatch } = store;
  const markLooked = useMarkLooked(viewShown);
  const setStreamKey = useEventStream({
    api,
    auth,
    store,
    recentTasks,
    sweptMembership: sweptMembershipRef,
    checkVersion,
    markLooked,
    setAuth,
    setNotice,
    setFilter,
    FILTER_KEY,
    LOOKED_KEY,
  });
  /** Reads the open Thread's history again, from a new stream. */
  const resetHistory = useCallback(
    (id: string) => {
      recentTasks.remove(id);
      // What the page holds of it is old: not connected, it is not kept (useThreadMemory keepLeft).
      dispatch({ type: 'connection', status: 'connecting' });
      setStreamKey((k) => k + 1);
    },
    [dispatch, recentTasks, setStreamKey],
  );
  const onSessionUpdate = useCallback(
    (s: SessionSummary) => dispatch({ type: 'upsert_session', session: s }),
    [dispatch],
  );
  const onInteractionUpdate = useCallback(
    (sessionId: string, interaction: Interaction) => dispatch({ type: 'upsert_interaction', sessionId, interaction }),
    [dispatch],
  );
  return { markLooked, resetHistory, onSessionUpdate, onInteractionUpdate };
}
