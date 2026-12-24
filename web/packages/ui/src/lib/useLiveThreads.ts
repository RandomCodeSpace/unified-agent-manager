// What changes on the page by itself: the threads, as the service's stream sends them, the open thread after its own
// requests, and the mark "Since you left".
import { useCallback, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import type { ApiClient, Interaction, SessionSummary } from '../api';
import type { Action, State } from '../state';
import { useEventStream } from './useEventStream';
import { useLookedMarks } from './useLookedMarks';
import { FILTER_KEY } from './useProjectFilter';
import type { useSignIn } from './useSignIn';
import type { ThreadMemory } from './useThreadMemory';
import type { ViewState } from './useViewState';

/** When the owner last had each Task on screen, by this browser's clock: "Since you left" counts from it. */
const LOOKED_KEY = 'uam.looked';

export function useLiveThreads({
  api,
  signIn: { auth, setAuth },
  state: { sessions, selectedId },
  dispatch,
  memory: { recentTasks, sweptMembershipRef, confirmedDetailRef },
  view: { viewOpen, viewShown },
  checkVersion,
  setNotice,
  setFilter,
}: {
  api: ApiClient;
  signIn: ReturnType<typeof useSignIn>;
  state: State;
  dispatch: Dispatch<Action>;
  memory: ThreadMemory;
  view: ViewState;
  /** Reads the service's version again once the stream is back. */
  checkVersion: (force: boolean) => void;
  setNotice: Dispatch<SetStateAction<string | null>>;
  setFilter: Dispatch<SetStateAction<string | null>>;
}) {
  const { markLooked, opened } = useLookedMarks({ selectedId, viewOpen, viewShown, LOOKED_KEY });
  const listed = useRef(sessions);
  useLayoutEffect(() => {
    listed.current = sessions;
  }, [sessions]);
  const setStreamKey = useEventStream({
    api,
    auth,
    selectedId,
    listed,
    dispatch,
    recentTasks,
    sweptMembership: sweptMembershipRef,
    confirmedDetail: confirmedDetailRef,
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
      confirmedDetailRef.current = null;
      setStreamKey((k) => k + 1);
    },
    [recentTasks, confirmedDetailRef, setStreamKey],
  );
  const onSessionUpdate = useCallback(
    (s: SessionSummary) => dispatch({ type: 'upsert_session', session: s }),
    [dispatch],
  );
  const onInteractionUpdate = useCallback(
    (sessionId: string, interaction: Interaction) => dispatch({ type: 'upsert_interaction', sessionId, interaction }),
    [dispatch],
  );
  return { markLooked, opened, resetHistory, onSessionUpdate, onInteractionUpdate };
}
