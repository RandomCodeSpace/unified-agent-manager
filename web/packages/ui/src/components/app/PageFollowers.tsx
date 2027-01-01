// What goes along with the page and shows nothing on it: its address, the title of the tab, the notifications, and the
// marks of when the owner last looked at a thread.
import { useLayoutEffect, useMemo } from 'react';
import type { Auth } from '../../state';
import { usePage } from '../../lib/page';
import { needsYouCount, threadActivity } from '../../lib/tasks';
import { useLookedMarks } from '../../lib/useLookedMarks';
import { useNotifications } from '../../lib/useNotifications';
import { paneName, usePageTitle } from '../../lib/usePageTitle';
import { useViewHistory } from '../../lib/useViewHistory';

export function PageFollowers({
  auth,
  mismatched,
  searchOpen,
  markLooked,
  ...history
}: Readonly<
  {
    auth: Auth;
    /** The provider signed in as another account, which blocks the app. */
    mismatched: object | null;
    /** The search has the page. */
    searchOpen: boolean;
    markLooked: (id: string) => void;
  } & Parameters<typeof useViewHistory>[0]
>) {
  const { view } = history;
  const { covered: coveredRef } = view;
  const selectedId = usePage((s) => s.selectedId);
  const covered = view.viewOpen || searchOpen || !!mismatched;
  useLayoutEffect(() => {
    coveredRef.current = covered;
  });
  useLookedMarks({ selectedId, viewOpen: covered, markLooked });
  useNotifications(auth, selectedId, covered);
  useViewHistory(history);
  const projects = usePage((s) => s.projects);
  const sessions = usePage((s) => s.sessions);
  const count = useMemo(() => needsYouCount(sessions), [sessions]);
  const { working } = useMemo(() => threadActivity(projects, sessions), [projects, sessions]);
  const name = usePage((s) => paneName(view, !!mismatched, s.sessions.find(({ id }) => id === s.selectedId) ?? null));
  // The sign-in screen has the plain title, also when the session ended under an open view.
  usePageTitle(count, name, auth === 'out', working.length);
  return null;
}
