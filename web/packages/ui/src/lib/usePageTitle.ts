import { useEffect } from 'react';
import { taskName, type SessionSummary } from '../api';
import { BUDGET_REACHED, budgetHeld, pageTitle } from './tasks';
import { ADD_PROJECT } from './useHashRoute';
import type { ViewState } from './useViewState';

/** The title names what the pane shows, in the pane's own order; a new or untitled Task shows as "New task". Only real Tasks count as needing you. */
export function paneName(
  { page, newTask }: ViewState,
  blocked: boolean,
  selected: SessionSummary | null,
): string | null {
  if (page?.kind === 'settings') return 'Settings';
  if (blocked) return null;
  if (page?.kind === 'usage') return 'Usage';
  if (page?.kind === 'routines') return 'Routines';
  if (page) return page.project === ADD_PROJECT ? 'Add a project' : 'Edit project';
  if (newTask) return '';
  if (!selected) return null;
  return budgetHeld(selected) ? `${taskName(selected)} · ${BUDGET_REACHED}` : taskName(selected);
}

/** The tab shows activity. The installed app badge counts only threads needing attention. */
export function usePageTitle(attention: number, shownName: string | null, loggedOut: boolean, working: number) {
  useEffect(() => {
    document.title = loggedOut ? pageTitle(0, null) : pageTitle(attention, shownName, working);
  }, [attention, shownName, loggedOut, working]);

  useEffect(() => {
    // The badge is this page's count while it is visible; otherwise the service worker sets the service's count with each push (worker/sw.ts).
    const badge = () => {
      if (document.visibilityState !== 'visible') return;
      if (attention > 0) navigator.setAppBadge?.(attention).catch(() => {});
      else navigator.clearAppBadge?.().catch(() => {});
    };
    badge();
    document.addEventListener('visibilitychange', badge);
    return () => document.removeEventListener('visibilitychange', badge);
  }, [attention]);
}
