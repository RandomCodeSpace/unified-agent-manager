import { useEffect } from 'react';
import { pageTitle } from './tasks';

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
