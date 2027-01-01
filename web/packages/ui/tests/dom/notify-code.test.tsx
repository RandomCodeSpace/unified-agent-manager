// A notice of the service while the code that shows it does not come at once (lib/notify.ts).
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { SessionSummary } from '../../src/api';
import { NOTIFY_KEY, SHOW_RETRY_MS, type Notice } from '../../src/lib/notify';

const shown: string[] = [];
class FakeNotification {
  static permission = 'granted';
  constructor(title: string, { body }: NotificationOptions = {}) {
    shown.push(body ? `${title}: ${body}` : title);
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

/** The notices of one thread, and what the page knows of it by the time that each one shows. */
async function asked(notices: Partial<Notice>[], ask: { id: string; title: string } | undefined) {
  refused = 0;
  vi.resetModules();
  const { handleNotice } = await import('../../src/lib/notify');
  await import('../../src/lib/notifyShow');
  const s = { id: 'a', state: ask ? 'awaiting_answer' : 'working', ask } as SessionSummary;
  const now = () => ({ sessions: [s], diskLow: null });
  await end(
    Promise.all(
      notices.map((n, i) =>
        handleNotice({ ...notice(i + 1), key: `${i}`, kind: 'question', title: 'Fix it', ...n }, now),
      ),
    ).then(() => {}),
  );
  return shown;
}
const [first, second] = [
  { ask: 'q1', body: 'Which colour?' },
  { ask: 'q2', body: 'Which size?' },
];

test('a notice names the request that waits as it shows', async () => {
  expect(await asked([first], { id: 'q1', title: 'Which colour?' })).toEqual(['Fix it: Which colour?']);
});

test('one whose request is answered names the next one that waited already, which has no notice of its own', async () => {
  expect(await asked([first], { id: 'q2', title: 'Which size?' })).toEqual(['Fix it: Which size?']);
});

test('the notice of a newer request takes the place of the one before', async () => {
  expect(await asked([first, second], { id: 'q2', title: 'Which size?' })).toEqual(['Fix it: Which size?']);
});

test('a request that is answered while the browser looks for its service worker is not shown', async () => {
  refused = 0;
  vi.resetModules();
  const { handleNotice } = await import('../../src/lib/notify');
  await import('../../src/lib/notifyShow');
  let state = 'awaiting_answer';
  const showNotification = vi.fn(async () => {});
  vi.stubGlobal('navigator', {
    serviceWorker: {
      getRegistration: async () => {
        state = 'working';
        return { showNotification };
      },
    },
  });
  await end(handleNotice({ ...notice(9), kind: 'question' }, () => page(state)()));
  expect(showNotification).not.toHaveBeenCalled();
  expect(shown).toEqual([]);
});
