// The sign-in screen: whether this browser is signed in, and the way back to that screen by Sign out or by a request
// that the service no longer accepts.
import { useEffect, useMemo, useState, type Dispatch } from 'react';
import { onUnauthorized, type ApiClient } from '../api';
import { loggedIn, type Action, type Auth } from '../state';
import type { ThreadMemory } from './useThreadMemory';
import type { ViewState } from './useViewState';

/** Asks the service once whether this browser is signed in. `authRequired`: the service has a sign-in at all. */
export function useSignIn(api: ApiClient) {
  const [auth, setAuth] = useState<Auth>('checking');
  const [authRequired, setAuthRequired] = useState(true);
  useEffect(() => {
    api
      .auth()
      .then((r) => {
        setAuthRequired(r.required !== false);
        setAuth(loggedIn(r) ? 'in' : 'out');
      })
      .catch(() => setAuth('out'));
  }, [api]);
  return { auth, setAuth, authRequired, setAuthRequired };
}

/** Sign out (`logout`, where the service has a sign-in), and the same after a request the service refused (`onAuthLost`): no thread and no view stays. */
export function useSignOut({
  api,
  signIn: { setAuth, authRequired, setAuthRequired },
  memory: { recentTasks, confirmedDetailRef },
  dispatch,
  view: { set },
}: {
  api: ApiClient;
  signIn: ReturnType<typeof useSignIn>;
  memory: ThreadMemory;
  dispatch: Dispatch<Action>;
  view: ViewState;
}) {
  const { setSettingsOpen, setRoutinesFor } = set;
  const { logout, onAuthLost } = useMemo(() => {
    const reset = () => {
      recentTasks.clear();
      confirmedDetailRef.current = null;
      dispatch({ type: 'reset' });
      setRoutinesFor(null);
      setSettingsOpen(false);
      setAuth('out');
    };
    return { logout: () => void api.logout().finally(reset), onAuthLost: reset };
  }, [api, recentTasks, confirmedDetailRef, dispatch, setRoutinesFor, setSettingsOpen, setAuth]);
  useEffect(() => {
    onUnauthorized(() => {
      setAuthRequired(true);
      onAuthLost();
    });
  }, [onAuthLost, setAuthRequired]);
  return { logout: authRequired ? logout : undefined, onAuthLost };
}
