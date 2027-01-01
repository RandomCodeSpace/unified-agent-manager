// Notifications when a Task needs you or finishes, turned on per browser in Settings or from the offer (`uam.notify`).
// Where Web Push works the service worker (worker/sw.ts) shows them, with no page open too:
// mode `push`; an open page still shows a notice whose push has not come within PUSH_GRACE_MS
// (the service may not reach the push service). Where push does not work an open page shows the
// service's `notify` events itself: mode `page`. Either way the open Task on a visible page is
// not announced (the page tells the service which Task it shows, so no push goes out for it),
// each notice shows once across tabs, and nothing here surfaces an error beyond the Settings switch.
// Here is what each page does from its start; lib/notifyShow.ts shows a notice, and lib/notifyPush.ts turns them on and off.
import { api } from '../api';
import type { State } from '../state';

export const NOTIFY_KEY = 'uam.notify';

export type NotifyMode = 'push' | 'page';

/** The service's `notify` event: a Task moved into needing you, or finished. */
export interface Notice {
  seq: number;
  session_id: string;
  /** `disk` is of no Thread: a disk is nearly full, which an open page says in a line (lib/usePageLines.ts). */
  kind: 'question' | 'permission' | 'failed' | 'finished' | 'ship' | 'disk';
  title: string;
  /** The question or request a Thread that needs you shows. */
  body?: string;
  /** The notice's name in every tab and in its push, made by the service. */
  key: string;
}

export interface NotificationTarget {
  task: string;
}

export function parseNotificationTarget(value: unknown): NotificationTarget | null {
  if (!value || typeof value !== 'object') return null;
  const n = value as Record<string, unknown>;
  if (typeof n.task !== 'string' || !n.task || n.task.length > 128) return null;
  return { task: n.task };
}

export function notificationHash(target: NotificationTarget): string {
  return `#${new URLSearchParams({ task: target.task })}`;
}

/** A stored value as a mode; anything else is off. */
export function parseNotifyMode(raw: string | null): NotifyMode | null {
  return raw === 'push' || raw === 'page' ? raw : null;
}

/** The stored mode while the browser still allows notifications; null when off. */
export function loadNotifyMode(): NotifyMode | null {
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return null;
    return parseNotifyMode(localStorage.getItem(NOTIFY_KEY));
  } catch {
    return null;
  }
}

export function saveNotifyMode(mode: NotifyMode | null): void {
  try {
    if (mode) localStorage.setItem(NOTIFY_KEY, mode);
    else localStorage.removeItem(NOTIFY_KEY);
  } catch {
    // Storage refused: notifications stay as they were for this page.
  }
}

let viewing: string | null = null;
/**
 * Where this tab reports what it shows: this instance's event stream (POST /api/viewing). The service keeps a report
 * only for an open stream of the tab, so none goes before its stream opens; `heard` is what it last heard, undefined
 * before the first report and after a failed one.
 */
const reports: { open: boolean; heard?: string } = { open: false };

/** Tells the service whether this tab is visible and the Task it then shows ("" otherwise), when what it holds changed or its stream just `opened`. */
function report(opened = false): void {
  const visible = document.visibilityState === 'visible';
  const task = visible ? (viewing ?? '') : '';
  const state = `${visible}:${task}`;
  if (reports.open && (opened || reports.heard !== state)) {
    reports.heard = state;
    void api.viewing(task, visible).catch(() => {
      reports.heard = undefined;
    });
  }
}

/** The Task this page shows, if any; it is not announced while the page is visible, and the service pushes nothing for it. */
export function setViewing(id: string | null): void {
  viewing = id;
  report();
}

/** A new event stream opened: the service learns again what this tab shows, for that stream. */
export function streamOpened(): void {
  reports.open = true;
  report(true);
}

export function openTask(target: NotificationTarget): void {
  window.focus();
  const hash = notificationHash(target);
  if (window.location.hash !== hash) window.location.hash = hash;
}

/** Answers the service worker (is the Task on screen? open a Task) and keeps a push subscription current. */
export function startNotifications(): () => void {
  const container = 'serviceWorker' in navigator ? navigator.serviceWorker : null;
  const onMessage = (event: MessageEvent) => {
    const data = event.data as { type?: string; task?: unknown; key?: unknown } | null;
    if (data?.type === 'uam-viewing')
      event.ports[0]?.postMessage({ task: viewing, visible: document.visibilityState === 'visible' });
    else if (data?.type === 'uam-open') {
      const target = parseNotificationTarget(data);
      if (target) openTask(target);
    } else if (data?.type === 'uam-shown' && typeof data.key === 'string')
      void loadShow().then((show) => show?.claim(String(data.key)));
  };
  container?.addEventListener('message', onMessage);
  container?.startMessages();
  const onVisibility = () => report();
  document.addEventListener('visibilitychange', onVisibility);
  // A subscription the push service rotated, or a service that lost it, is sent again; where push stopped working, the page takes over.
  if (loadNotifyMode() === 'push')
    void import('./notifyPush.ts')
      .then((push) => push.subscribePush())
      .then(
        (ok) => !ok && loadNotifyMode() === 'push' && saveNotifyMode('page'),
        () => {},
      );
  return () => {
    container?.removeEventListener('message', onMessage);
    document.removeEventListener('visibilitychange', onVisibility);
    // Signed out (or gone), this tab's stream closes with it: the next sign-in reports afresh.
    reports.open = false;
    reports.heard = undefined;
  };
}

/** How long after each try that failed the next one comes: a connection that is back after a moment loses no notice. */
export const SHOW_RETRY_MS = [1000, 3000, 8000];

/** The page has it with the code of a Thread (components/behindHome.ts), so a notice does not wait for it. Null: it did not come. */
async function loadShow() {
  for (const wait of SHOW_RETRY_MS) {
    try {
      return await import('./notifyShow.ts');
    } catch {
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  return import('./notifyShow.ts').catch(() => null);
}

/** The Task that a visible page shows. */
export const viewed = () => (document.visibilityState === 'visible' ? viewing : null);

/**
 * A `notify` event: shown once across tabs (and the push), unless a visible page shows that Task. `now`: what the page knows.
 * After a wait for the code it is shown only if it still holds.
 */
export async function handleNotice(n: Notice, now?: () => Pick<State, 'sessions' | 'diskLow'>): Promise<void> {
  if (!loadNotifyMode()) return;
  const at = Date.now();
  const show = await loadShow();
  const late = Date.now() - at >= SHOW_RETRY_MS[0];
  if (show && !(late && now && !show.holds(n, now()))) await show.showNotice(n);
}
