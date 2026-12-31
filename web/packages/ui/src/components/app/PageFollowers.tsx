// What goes along with the page and shows nothing on it: its address, the title of the tab, the notifications, and the
// marks of when the owner last looked at a thread.
import { useMemo } from 'react';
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
  markLooked,
  ...history
}: Readonly<
  {
    auth: Auth;
    /** The provider signed in as another account, which blocks the app. */
    mismatched: object | null;
    markLooked: (id: string) => void;
  } & Parameters<typeof useViewHistory>[0]
>) {
  const { view } = history;
  const selectedId = usePage((s) => s.selectedId);
  useLookedMarks({ selectedId, viewOpen: view.viewOpen, markLooked });
  useNotifications(auth, selectedId, view, mismatched);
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
