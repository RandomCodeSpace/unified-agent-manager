// The notifications about threads (lib/notify.ts), from the sign-in on, and which thread needs none as it is on screen.
import { useEffect, useLayoutEffect } from 'react';
import type { Auth } from '../state';
import { setViewing, startNotifications } from './notify';
import type { ViewState } from './useViewState';

export function useNotifications(
  auth: Auth,
  selectedId: string | null,
  { settingsOpen, routinesFor }: ViewState,
  /** The provider signed in as another account, which blocks the app. */
  mismatched: object | null,
) {
  useEffect(() => {
    if (auth === 'in') return startNotifications();
  }, [auth]);
  // The Task on screen is not announced while this page is visible; Settings and Routines cover it. It changes together
  // with the screen: a notice in between would count as seen, and no tab would tell it.
  useLayoutEffect(() => {
    if (auth === 'in') setViewing(settingsOpen || routinesFor || mismatched ? null : selectedId);
  }, [auth, selectedId, settingsOpen, routinesFor, mismatched]);
}
