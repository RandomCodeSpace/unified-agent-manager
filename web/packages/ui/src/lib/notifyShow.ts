// Shows a `notify` event of the service in the browser (lib/notify.ts).
import { readOnly } from '../api';
import type { State } from '../state';
import { shipStuck } from './ship.ts';
import { loadNotifyMode, openTask, parseNotificationTarget, viewed, type Notice } from './notify.ts';

/** The notices a page already showed or skipped, by key, so other tabs skip them (`claimNotice`). */
export const SEEN_KEY = 'uam.notified';
const SEEN_FOR_MS = 10 * 60 * 1000;
/** How long an open page in push mode waits for the push before showing a notice itself. */
export const PUSH_GRACE_MS = 6000;

/** Takes `key` for this tab: the record to store (older entries dropped), or null when another tab took it. */
export function claimNotice(
  seen: Readonly<Record<string, number>>,
  key: string,
  now: number,
  retention = SEEN_FOR_MS,
): Record<string, number> | null {
  if (key in seen && now - seen[key] < retention) return null;
  const next: Record<string, number> = {};
  for (const [k, at] of Object.entries(seen)) if (now - at < retention) next[k] = at;
  next[key] = now;
  return next;
}

export async function claim(key: string): Promise<boolean> {
  const take = () => {
    try {
      const next = claimNotice(
        JSON.parse(localStorage.getItem(SEEN_KEY) ?? '{}') as Record<string, number>,
        key,
        Date.now(),
      );
      if (next) localStorage.setItem(SEEN_KEY, JSON.stringify(next));
      return next !== null;
    } catch {
      return true;
    }
  };
  // The lock makes check-and-take atomic across this browser's tabs.
  if (navigator.locks) return navigator.locks.request('uam-notify', take);
  return take();
}

/** Whether a notice is still true, by the rules that the service makes it with (internal/web/notify.go noticeKind). */
export function holds(n: Notice, { sessions, diskLow }: Pick<State, 'sessions' | 'diskLow'>): boolean {
  if (n.kind === 'disk') return !!diskLow;
  const s = sessions.find(({ id }) => id === n.session_id);
  if (!s || readOnly(s)) return false;
  switch (n.kind) {
    case 'question':
      return s.state === 'awaiting_answer';
    case 'permission':
      return s.state === 'awaiting_permission';
    case 'failed':
      return s.state === 'failed' && !s.retry;
    case 'ship':
      return shipStuck(s);
    case 'finished':
      return s.state === 'completed';
  }
}

/** A `notify` event: shown once across tabs (and the push), unless a visible page shows that Task. */
export async function showNotice(n: Notice): Promise<void> {
  const mode = loadNotifyMode();
  if (!mode) return;
  const disk = n.kind === 'disk';
  const target = disk ? null : parseNotificationTarget({ task: n.session_id });
  if (!target && !disk) return;
  const onScreen = () => document.visibilityState === 'visible' && (disk || viewed() === n.session_id);
  // A page that shows the Task claims the notice first, so other tabs skip it; one that opens it while waiting does too.
  if (!onScreen()) await new Promise((r) => setTimeout(r, mode === 'push' ? PUSH_GRACE_MS : 300));
  if (!loadNotifyMode() || !(await claim(n.key)) || onScreen()) return;
  const tag = target ? `uam-task-${n.session_id}` : `uam-${n.session_id}`;
  const options: NotificationOptions & { renotify?: boolean } = {
    tag,
    renotify: true,
    icon: '/icon-192.png',
    ...(n.body ? { body: n.body } : {}),
    data: { ...target, key: n.key },
  };
  try {
    const reg = await navigator.serviceWorker?.getRegistration('/');
    if (reg) return await reg.showNotification(n.title, options);
  } catch {
    // Fall back to a page notification.
  }
  try {
    const note = new Notification(n.title, options);
    note.onclick = () => {
      note.close();
      if (target) openTask(target);
      else window.focus();
    };
  } catch {
    // Notifications are unavailable here after all.
  }
}
