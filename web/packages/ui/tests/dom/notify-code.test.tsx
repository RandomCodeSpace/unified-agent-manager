// A notice of the service while the code that shows it does not come at once (lib/notify.ts).
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { SessionSummary } from '../../src/api';
import { NOTIFY_KEY, SHOW_RETRY_MS, type Notice } from '../../src/lib/notify';

const shown: string[] = [];
class FakeNotification {
  static permission = 'granted';
  constructor(title: string) {
    shown.push(title);
  }
}
const path = '../../src/lib/notifyShow.ts';
let refused = 0;

beforeEach(() => {
  shown.length = 0;
  vi.stubGlobal('Notification', FakeNotification);
  localStorage.setItem(NOTIFY_KEY, 'page');
  vi.useFakeTimers();
  vi.doMock(path, () => (refused-- > 0 ? Promise.reject(new Error('offline')) : vi.importActual(path)));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const notice = (seq: number): Notice => ({
  seq,
  session_id: 'a',
  kind: 'permission',
  title: `Notice ${seq}`,
  key: `a:permission:${seq}`,
});
const page = (state: string) => () => ({ sessions: [{ id: 'a', state } as SessionSummary], diskLow: null });

/** A page whose first load of that code fails, as it gets the notice. */
async function send(now: ReturnType<typeof page>) {
  vi.resetModules();
  refused = 1;
  const { handleNotice } = await import('../../src/lib/notify');
  const sent = handleNotice(notice(1), now);
  await vi.advanceTimersByTimeAsync(SHOW_RETRY_MS[0] - 100);
  expect(refused).toBe(0);
  expect(shown).toEqual([]);
  // The second load comes from the disk here, so the clock goes on in steps.
  for (let i = 0; i < 20; i++) {
    await vi.advanceTimersByTimeAsync(200);
    await vi.importActual(path);
  }
  await sent;
}

test('a notice whose code did not come at the first try is shown after the next one', async () => {
  await send(page('awaiting_permission'));
  expect(shown).toEqual(['Notice 1']);
});

test('one that is not true any more by then is not shown', async () => {
  await send(page('working'));
  expect(shown).toEqual([]);
});
