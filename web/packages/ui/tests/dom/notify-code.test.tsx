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
const realTimeout = globalThis.setTimeout;
/** Moves the clock until `sent` ends. A module comes from the disk in its own time, so the real one goes on too. */
async function end(sent: Promise<void>) {
  let over = false;
  void sent.finally(() => (over = true));
  while (!over) {
    await vi.advanceTimersByTimeAsync(100);
    await new Promise((r) => realTimeout(r, 1));
  }
  await sent;
}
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
  await end(sent);
}

test('a notice whose code did not come at the first try is shown after the next one', async () => {
  await send(page('awaiting_permission'));
  expect(shown).toEqual(['Notice 1']);
});

test('one that is not true any more by then is not shown', async () => {
  await send(page('working'));
  expect(shown).toEqual([]);
});

/** A notice whose code is here at once, with what the page knows at the end of its last wait. */
async function after(kind: Notice['kind'], first: Partial<SessionSummary>, then: Partial<SessionSummary>) {
  refused = 0;
  vi.resetModules();
  const { handleNotice } = await import('../../src/lib/notify');
  // Here before the notice, so that only its last wait is left.
  await import('../../src/lib/notifyShow');
  let s = first;
  const now = () => ({ sessions: [{ id: 'a', ...s } as SessionSummary], diskLow: null });
  const sent = handleNotice({ ...notice(1), kind }, now);
  await vi.advanceTimersByTimeAsync(100);
  expect(shown).toEqual([]);
  s = then;
  await end(sent);
  return shown.length;
}
const idle = { subagents_running: 0, background_tasks_running: 0, queued: 0 };

test('a request that got its answer during the last wait is not shown', async () => {
  expect(await after('permission', { state: 'awaiting_permission' }, { state: 'working' })).toBe(0);
});

test.each([
  ['nothing of it runs or waits', idle, 1],
  ['messages wait in its queue', { ...idle, queued: 2 }, 0],
  ['a subagent runs', { ...idle, subagents_running: 1 }, 0],
  ['a command runs', { ...idle, background_tasks_running: 1 }, 0],
])('a thread is finished for a notice as for the service: %s', async (_, facts, times) => {
  const s = { state: 'completed' as const, ...facts };
  expect(await after('finished', s, s)).toBe(times);
});
