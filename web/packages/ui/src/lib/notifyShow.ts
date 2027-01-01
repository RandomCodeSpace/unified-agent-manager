// Shows a `notify` event of the service in the browser (lib/notify.ts).
import { readOnly, type SessionSummary } from '../api';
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

/** What the page knows of the threads and the disk. */
type Known = Pick<State, 'sessions' | 'diskLow'>;

/** What a thread calls for now, by the rules of the service (internal/web/notify.go noticeKind). */
function callOf(s: SessionSummary): Notice['kind'] | undefined {
  if (readOnly(s)) return undefined;
  if (s.state === 'awaiting_permission') return 'permission';
  if (s.state === 'awaiting_answer') return 'question';
  if (s.state === 'failed') return s.retry ? undefined : 'failed';
  if (shipStuck(s)) return 'ship';
  const rests = !s.subagents_running && !s.background_tasks_running && !s.queued;
  return s.state === 'completed' && rests ? 'finished' : undefined;
}

/** The notice as it is true now, or null: another request can wait in the place of the one that it names, without a notice of its own. */
function trueNow(n: Notice, { sessions, diskLow }: Known): Notice | null {
  if (n.kind === 'disk') return diskLow && n;
  const s = sessions.find(({ id }) => id === n.session_id);
  if (!s || callOf(s) !== n.kind) return null;
  return n.ask && s.ask && s.ask.id !== n.ask ? { ...n, body: s.ask.title } : n;
}

/** The newest notice of each thread: an older one that still waits gives way to it. */
const newest = new Map<string, number>();

/**
 * A `notify` event: shown once across tabs (and the push), unless a visible page shows that Task. It can wait
 * before that, so it is shown only if it is still true then, by what the page knows (`now`).
 */
export async function showNotice(n: Notice, now?: () => Known): Promise<void> {
  const mode = loadNotifyMode();
  if (!mode) return;
  const disk = n.kind === 'disk';
  const target = disk ? null : parseNotificationTarget({ task: n.session_id });
  if (!target && !disk) return;
  newest.set(n.session_id, n.seq);
  const onScreen = () => document.visibilityState === 'visible' && (disk || viewed() === n.session_id);
  // A page that shows the Task claims the notice first, so other tabs skip it; one that opens it while waiting does too.
  if (!onScreen()) await new Promise((r) => setTimeout(r, mode === 'push' ? PUSH_GRACE_MS : 300));
  if (!loadNotifyMode() || !(await claim(n.key))) return;
  /** Read directly before it shows: every step before that can take a while. */
  const say = () => {
    const is = onScreen() || newest.get(n.session_id) !== n.seq ? null : now ? trueNow(n, now()) : n;
    const options: NotificationOptions & { renotify?: boolean } = {
      tag: target ? `uam-task-${n.session_id}` : `uam-${n.session_id}`,
      renotify: true,
      icon: '/icon-192.png',
      ...(is?.body ? { body: is.body } : {}),
      data: { ...target, key: n.key },
    };
    return is && ([is.title, options] as const);
  };
  try {
    const reg = await navigator.serviceWorker?.getRegistration('/');
    const said = reg && say();
    if (reg) return said ? await reg.showNotification(...said) : undefined;
  } catch {
    // Fall back to a page notification.
  }
  const said = say();
  if (!said) return;
  try {
    const note = new Notification(...said);
    note.onclick = () => {
      note.close();
      if (target) openTask(target);
      else window.focus();
    };
  } catch {
    // Notifications are unavailable here after all.
  }
}
