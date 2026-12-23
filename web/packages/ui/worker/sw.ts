// UAM's service worker: Web Push notices and notification clicks, nothing else. It has
// no fetch handler and caches nothing, so the app, its assets and the API always come
// from the service (src/lib/notify.ts registers it; docs/guide/running-the-service.md, Notifications).

// Every push is shown: a push without a notification makes Safari revoke the subscription
// and Chrome show its own "updated in the background" notice. The service sends none for a
// Task a visible page shows (POST /api/viewing), so nothing here asks the pages first.

const worker = self as ServiceWorkerGlobalScope & typeof self;

interface Notice {
  /** `disk`: a disk is nearly full. Its `task` names the disk, and there is none to open, only UAM. */
  kind?: string;
  task?: string;
  title?: string;
  badge?: number;
  key?: string;
  body?: string;
}

worker.addEventListener('install', () => worker.skipWaiting());

async function setBadge(count: number | undefined) {
  if (!worker.navigator.setAppBadge || typeof count !== 'number') return;
  try {
    if (count > 0) await worker.navigator.setAppBadge(count);
    else await worker.navigator.clearAppBadge();
  } catch {
    // The badge is a hint; a platform that refuses it changes nothing else.
  }
}

function targetOf(notice: Notice | null) {
  if (!notice || notice.kind === 'disk' || typeof notice.task !== 'string' || !notice.task) return null;
  return { task: notice.task };
}

function targetURL(target: { task: string }) {
  return `/#${new URLSearchParams({ task: target.task })}`;
}

worker.addEventListener('push', (event) => {
  let notice: Notice | null = null;
  try {
    notice = event.data ? event.data.json() : null;
  } catch {
    notice = null;
  }
  const target = targetOf(notice);
  if ((!target && notice?.kind !== 'disk') || typeof notice?.title !== 'string') return;
  const title = notice.title;
  event.waitUntil(
    (async () => {
      const windows = await worker.clients.matchAll({ type: 'window', includeUncontrolled: true });
      // A visible page keeps the badge at its own count (it knows this browser's unread marks); otherwise the service's applies.
      if (!windows.some((c) => c.visibilityState === 'visible')) await setBadge(notice.badge);
      const tag = target ? `uam-task-${target.task}` : `uam-${notice.task}`;
      const existing = (await worker.registration.getNotifications?.({ tag })) ?? [];
      const repeated = typeof notice.key === 'string' && existing.some((note) => note.data?.key === notice.key);
      const options: NotificationOptions & { renotify: boolean } = {
        tag,
        renotify: !repeated,
        icon: '/icon-192.png',
        ...(typeof notice.body === 'string' && notice.body ? { body: notice.body } : {}),
        data: { ...target, ...(typeof notice.key === 'string' ? { key: notice.key } : {}) },
      };
      await worker.registration.showNotification(title, options);
      // Open pages wait a moment for the push before showing a notice themselves: it came.
      if (typeof notice.key === 'string')
        for (const c of windows) c.postMessage({ type: 'uam-shown', key: notice.key });
    })(),
  );
});

worker.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = targetOf(event.notification.data);
  event.waitUntil(
    (async () => {
      const windows = (await worker.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter(
        (c) => c.frameType !== 'nested',
      );
      const client = windows.find((c) => c.focused) || windows[0];
      if (client) {
        try {
          await client.focus();
        } catch {
          // Focus is the browser's call; the Task still opens in that window.
        }
        if (target) client.postMessage({ type: 'uam-open', ...target });
        return;
      }
      await worker.clients.openWindow(target ? targetURL(target) : '/');
    })(),
  );
});
