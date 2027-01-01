// Turns the notifications of this browser on and off, and offers them: its push subscription and the stored mode.
import { api } from '../api';
import { saveNotifyMode, type NotifyMode } from './notify.ts';

/** Set once the owner answered the offer (components/NotifyOffer.tsx) or used the Settings switch: it never comes again. */
export const NOTIFY_OFFERED_KEY = 'uam.notifyOffered';
const SUBSCRIBE_WAIT_MS = 15_000;

/** An iPhone or iPad browser tab, where notifications need the Home Screen app. */
export function needsHomeScreen(ua: string, touchPoints: number, standalone: boolean): boolean {
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touchPoints > 1);
  return ios && !standalone;
}

export type NotifySupport = 'ok' | 'home-screen' | 'none';

export function notifySupport(): NotifySupport {
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    (navigator as { standalone?: boolean }).standalone === true;
  if (needsHomeScreen(navigator.userAgent, navigator.maxTouchPoints ?? 0, standalone)) return 'home-screen';
  return typeof Notification === 'undefined' ? 'none' : 'ok';
}

/**
 * What to offer this browser: turning notifications on, or on an iPhone or iPad the Home Screen app they need. Null
 * when it cannot show them (also over plain HTTP), when the owner or the browser already decided, and when the answer
 * could not be remembered.
 */
export function notifyOffer(): 'turn-on' | 'home-screen' | null {
  if (!window.isSecureContext) return null;
  try {
    if (localStorage.getItem(NOTIFY_OFFERED_KEY)) return null;
  } catch {
    return null;
  }
  const support = notifySupport();
  if (support === 'ok') return Notification.permission === 'default' ? 'turn-on' : null;
  return support === 'home-screen' ? 'home-screen' : null;
}

/** The owner answered the offer, or used the Settings switch: it does not come again. */
export function closeNotifyOffer(): void {
  try {
    localStorage.setItem(NOTIFY_OFFERED_KEY, '1');
  } catch {
    // Storage refused: without it nothing is offered.
  }
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = base64url.replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function sameKey(a: ArrayBuffer | null | undefined, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.length) return false;
  const x = new Uint8Array(a);
  return x.every((v, i) => v === b[i]);
}

function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out')), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** The service worker's registration, registering it first; null where there is none (or it is refused). */
async function worker(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    return await within(navigator.serviceWorker.ready, SUBSCRIBE_WAIT_MS);
  } catch {
    return null;
  }
}

/** Subscribes this browser to the service's pushes (again: the call is idempotent); false where push is unavailable. */
export async function subscribePush(): Promise<boolean> {
  const reg = await worker();
  if (!reg || !('pushManager' in reg)) return false;
  try {
    const key = keyBytes((await api.pushKey()).public_key);
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub.options.applicationServerKey, key)) {
      await sub.unsubscribe();
      sub = null;
    }
    sub ??= await within(
      reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }),
      SUBSCRIBE_WAIT_MS,
    );
    await api.pushSubscribe(sub.toJSON());
    return true;
  } catch {
    return false;
  }
}

export type EnableResult = { mode: NotifyMode } | { error: string };

/** The Settings switch or the offer turned them on: asks for permission (only here), then prefers push. */
export async function enableNotifications(): Promise<EnableResult> {
  if (typeof Notification === 'undefined') return { error: 'This browser cannot show notifications.' };
  closeNotifyOffer();
  let permission: NotificationPermission;
  try {
    permission = await Notification.requestPermission();
  } catch {
    permission = Notification.permission;
  }
  if (permission === 'denied')
    return {
      error: 'Notifications are blocked for this site. Allow them in the browser’s site settings, then try again.',
    };
  if (permission !== 'granted')
    return {
      error: 'Notifications were not allowed. Allow them for this site in the browser’s site settings, then try again.',
    };
  const mode: NotifyMode = (await subscribePush()) ? 'push' : 'page';
  saveNotifyMode(mode);
  return { mode };
}

async function pushSubscription(): Promise<PushSubscription | null | undefined> {
  return (await navigator.serviceWorker?.getRegistration('/'))?.pushManager.getSubscription();
}

/** This browser's push subscription as the service names it, "" when it has none. */
export async function pushEndpoint(): Promise<string> {
  try {
    return (await pushSubscription())?.endpoint ?? '';
  } catch {
    return '';
  }
}

/** The switch turned off: this browser's push subscription goes too. */
export async function disableNotifications(): Promise<void> {
  saveNotifyMode(null);
  try {
    const sub = await pushSubscription();
    if (!sub) return;
    await api.pushUnsubscribe(sub.endpoint).catch(() => {});
    await sub.unsubscribe();
  } catch {
    // Nothing to undo, or the browser refused: the service forgets it once the push service says it is gone.
  }
}
