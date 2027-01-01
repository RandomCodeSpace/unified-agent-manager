import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { readOnly, type SessionSummary } from '../api';
import { closeNotifyOffer, enableNotifications, notifyOffer } from '../lib/notifyPush';

/** After a hidden page is back, how long a cut connection may take to show: what comes then happened while it was away. */
export const CATCH_UP_MS = 5000;

/** What a Thread calls its owner for, as the service's notices do (`noticeKind` in internal/web/notify.go); '' for nothing. */
function call(s: SessionSummary): string {
  if (readOnly(s) || s.retry) return '';
  if (s.state === 'completed') return s.subagents_running || s.background_tasks_running || s.queued ? '' : s.state;
  return s.state === 'awaiting_permission' || s.state === 'awaiting_answer' || s.state === 'failed' ? s.state : '';
}

export interface Offer {
  text: string;
  /** Not now. */
  later: () => void;
  /** None where only the installed app can have them. */
  turnOn?: () => void;
}

/**
 * Shows nothing: `onOffer` gets the line (app/PageNotices.tsx). Offers notifications once, when a Thread needed the owner or finished while the page was hidden: the moment they
 * would have helped. A phone suspends a hidden page, so what it missed counts too, once it is connected again.
 */
export function NotifyOffer({
  sessions,
  connected,
  onError,
  onOffer,
}: Readonly<{
  sessions: readonly SessionSummary[];
  connected: boolean;
  onError: (message: string) => void;
  onOffer: (offer: Offer | null) => void;
}>) {
  const [due, setDue] = useState(false);
  // What each Thread called for when the page was hidden, kept until the page has caught up; null while it is on screen.
  const away = useRef<Map<string, string> | null>(null);

  const compare = useEffectEvent(() => {
    const before = away.current;
    if (!before) return;
    for (const s of sessions) {
      const now = call(s);
      if (now && now !== before.get(s.id)) setDue(true);
      before.set(s.id, now);
    }
  });
  useEffect(() => compare(), [sessions]);

  const leave = useEffectEvent(() => {
    away.current ??= new Map(sessions.map((s) => [s.id, call(s)]));
  });
  const caughtUp = useEffectEvent(() => connected);
  useEffect(() => {
    let timer = 0;
    const back = () => {
      if (caughtUp()) away.current = null;
      else timer = window.setTimeout(back, CATCH_UP_MS);
    };
    const onVisibility = () => {
      window.clearTimeout(timer);
      if (document.hidden) leave();
      else timer = window.setTimeout(back, CATCH_UP_MS);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const turnOn = useEffectEvent(async () => {
    setDue(false);
    const result = await enableNotifications();
    if ('error' in result) onError(result.error);
  });
  const offer = useEffectEvent(onOffer);
  useEffect(() => {
    const kind = due ? notifyOffer() : null;
    if (!kind) return;
    const later = () => {
      setDue(false);
      closeNotifyOffer();
    };
    offer(
      kind === 'home-screen'
        ? { text: 'Notifications work here only in the installed app: tap Share, then Add to Home Screen.', later }
        : {
            text: 'Get a notification when a thread needs you or finishes?',
            later,
            turnOn: () => void turnOn(),
          },
    );
    return () => offer(null);
  }, [due]);
  return null;
}
