// The notifications about threads (lib/notify.ts), from the sign-in on, and which thread needs none as it is on screen.
import { useEffect, useLayoutEffect } from 'react';
import type { Auth } from '../state';
import { setViewing, startNotifications } from './notify';

export function useNotifications(
  auth: Auth,
  selectedId: string | null,
  /** Something else has the page: a view over the thread, the search, or a provider signed in as another account. */
  covered: boolean,
) {
  useEffect(() => {
    if (auth === 'in') return startNotifications();
  }, [auth]);
  // The Task on screen is not announced while this page is visible. It changes together with the screen: a notice in
  // between would count as seen, and no tab would tell it.
  useLayoutEffect(() => {
    if (auth === 'in') setViewing(covered ? null : selectedId);
  }, [auth, selectedId, covered]);
}
