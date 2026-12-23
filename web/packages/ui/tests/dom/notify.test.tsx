import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  handleNotice,
  NOTIFY_KEY,
  PUSH_GRACE_MS,
  SEEN_KEY,
  setViewing,
  startNotifications,
  streamOpened,
  type Notice,
} from '../../src/lib/notify';
import { withUam, renderApp, sidebar } from './render';

/** A browser's Notification API: permission granted (or not) on request, and every notification shown. */
function fakeNotifications(answer: NotificationPermission) {
  const shown: { title: string; options?: NotificationOptions & { renotify?: boolean } }[] = [];
  class FakeNotification {
    static permission: NotificationPermission = 'default';
    static requestPermission = vi.fn(async () => {
      FakeNotification.permission = answer;
      return answer;
    });
    onclick: (() => void) | null = null;
    constructor(title: string, options?: NotificationOptions) {
      shown.push({ title, options });
    }
    close() {}
  }
  vi.stubGlobal('Notification', FakeNotification);
  return { shown, FakeNotification };
}

async function notifySwitch() {
  const { user } = renderApp('#settings');
  await user.click(await screen.findByRole('button', { name: 'Appearance & notifications', exact: true }));
  const card = within(await screen.findByRole('region', { name: 'Appearance & notifications' }));
  return { card, toggle: card.getByRole('switch', { name: 'Notify me when a thread needs me or finishes' }) };
}

const notice = (over: Partial<Notice> = {}): Notice => {
  const n = {
    seq: 1,
    session_id: 'task-b',
    kind: 'question' as const,
    title: 'Fix it: Needs answer',
    body: 'Which colour?',
    ...over,
  };
  return { key: `${n.session_id}:${n.kind}:${n.seq}`, ...n };
};

describe('notifications', () => {
  beforeEach(() => {
    // The page reports the Task it shows (POST /api/viewing); tests without the mock service answer it here.
    vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
    setViewing(null);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('the switch asks for permission only when turned on, and works without push', async () => {
    const { FakeNotification } = fakeNotifications('granted');
    const { card, toggle } = await notifySwitch();
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    toggle.click();
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    // happy-dom has no service worker: the open page shows them.
    expect(localStorage.getItem(NOTIFY_KEY)).toBe('page');
    expect(card.getByText(withUam(/only while UAM is open in a tab/))).toBeTruthy();
    toggle.click();
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(localStorage.getItem(NOTIFY_KEY)).toBeNull();
  });

  test('a refusal leaves the switch off and says how to allow them', async () => {
    fakeNotifications('denied');
    const { toggle } = await notifySwitch();
    toggle.click();
    expect((await screen.findByRole('alert')).textContent).toMatch(/blocked for this site/);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(localStorage.getItem(NOTIFY_KEY)).toBeNull();
  });

  test('a dismissed prompt leaves the switch off and says how to allow them', async () => {
    fakeNotifications('default');
    const { toggle } = await notifySwitch();
    toggle.click();
    expect((await screen.findByRole('alert')).textContent).toMatch(/not allowed.*site settings/);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(localStorage.getItem(NOTIFY_KEY)).toBeNull();
  });

  test('an iPhone tab explains the Home Screen app instead', async () => {
    fakeNotifications('granted');
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
    );
    const { card, toggle } = await notifySwitch();
    expect(card.getByText(/Add to Home Screen/)).toBeTruthy();
    expect(toggle.hasAttribute('data-disabled') || toggle.getAttribute('aria-disabled') === 'true').toBe(true);
  });

  test('a notice shows once across tabs, never for the Task on screen, and not while off', async () => {
    const { shown, FakeNotification } = fakeNotifications('granted');
    await handleNotice(notice());
    expect(shown).toHaveLength(0); // off
    FakeNotification.permission = 'granted';
    localStorage.setItem(NOTIFY_KEY, 'page');
    setViewing('task-a');
    await handleNotice(notice({ session_id: 'task-a', seq: 2 }));
    expect(shown).toHaveLength(0);
    await handleNotice(notice({ seq: 3 }));
    expect(shown).toEqual([
      {
        title: 'Fix it: Needs answer',
        options: expect.objectContaining({
          body: 'Which colour?',
          tag: 'uam-task-task-b',
          data: { task: 'task-b', key: 'task-b:question:3' },
        }),
      },
    ]);
    // Another tab got the same event: it is already taken.
    await handleNotice(notice({ seq: 3 }));
    expect(shown).toHaveLength(1);
  });

  test('in push mode a page shows a notice only when its push has not come', async () => {
    const { shown, FakeNotification } = fakeNotifications('granted');
    FakeNotification.permission = 'granted';
    localStorage.setItem(NOTIFY_KEY, 'push');
    vi.useFakeTimers();
    try {
      // The service worker showed this one and told the page (uam-shown): it is taken.
      localStorage.setItem(SEEN_KEY, JSON.stringify({ [notice({ seq: 5 }).key]: Date.now() }));
      let pending = handleNotice(notice({ seq: 5 }));
      await vi.advanceTimersByTimeAsync(PUSH_GRACE_MS);
      await pending;
      expect(shown).toHaveLength(0);
      pending = handleNotice(notice({ seq: 6 }));
      await vi.advanceTimersByTimeAsync(PUSH_GRACE_MS - 100);
      expect(shown).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(100);
      await pending;
      expect(shown).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a full disk is announced by a hidden page only: a visible one has the line', async () => {
    const { shown, FakeNotification } = fakeNotifications('granted');
    FakeNotification.permission = 'granted';
    localStorage.setItem(NOTIFY_KEY, 'page');
    const full = (seq: number) =>
      notice({
        seq,
        session_id: 'disk-worktrees',
        kind: 'disk',
        title: 'Disk nearly full: 90 MB left',
        body: undefined,
      });
    await handleNotice(full(1));
    expect(shown).toHaveLength(0);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await handleNotice(full(2));
    expect(shown.map((n) => n.title)).toEqual(['Disk nearly full: 90 MB left']);
    expect(shown[0].options?.tag).toBe('uam-disk-worktrees');
    expect(shown[0].options?.data).not.toHaveProperty('task');
  });

  test('a Task opened while its notice waits for the push is not announced', async () => {
    const { shown, FakeNotification } = fakeNotifications('granted');
    FakeNotification.permission = 'granted';
    localStorage.setItem(NOTIFY_KEY, 'push');
    setViewing('task-a');
    vi.useFakeTimers();
    try {
      const pending = handleNotice(notice({ seq: 7 }));
      await vi.advanceTimersByTimeAsync(1000);
      setViewing('task-b'); // the owner opens it from Needs you
      await vi.advanceTimersByTimeAsync(PUSH_GRACE_MS);
      await pending;
      expect(shown).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test('the selected Task hidden behind Routines is announced', async () => {
    const { shown, FakeNotification } = fakeNotifications('granted');
    FakeNotification.permission = 'granted';
    localStorage.setItem(NOTIFY_KEY, 'page');
    const { user } = renderApp('#task=t3');
    const side = await sidebar();
    // The notice comes the moment Routines is drawn, before anything else runs.
    const told = new Promise<void>((resolve, reject) => {
      new MutationObserver((_, drawn) => {
        if (![...document.querySelectorAll('h1')].some((h) => h.textContent === 'Routines')) return;
        drawn.disconnect();
        handleNotice(notice({ session_id: 't3', seq: 8 })).then(resolve, reject);
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    await user.click(side.getByRole('button', { name: 'Search threads' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Routines of unified-agent-manager' }),
    );
    await screen.findByRole('heading', { level: 1, name: 'Routines' });
    await told;
    expect(shown.map((n) => n.title)).toEqual(['Fix it: Needs answer']);
  });
  test('the service hears what the tab shows once its stream is open, and again only when that changes', async () => {
    const posts: unknown[] = [];
    vi.stubGlobal('fetch', async (_input: string, init: RequestInit) => {
      const { task, visible } = JSON.parse(init.body as string) as Record<string, unknown>;
      posts.push({ task, visible });
      return new Response(null, { status: 204 });
    });
    const stop = startNotifications();
    const settled = async (expected: unknown[]) => {
      await new Promise((r) => setTimeout(r, 0));
      expect(posts.splice(0)).toEqual(expected);
    };
    try {
      // Before a stream opens the service has nowhere to keep it.
      setViewing('task-a');
      await settled([]);
      streamOpened();
      await settled([{ task: 'task-a', visible: true }]);
      setViewing('task-b');
      await settled([{ task: 'task-b', visible: true }]);
      setViewing('task-b');
      await settled([]);
      // A visible page without a Thread is not a hidden one.
      setViewing(null);
      await settled([{ task: '', visible: true }]);
      const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      await settled([{ task: '', visible: false }]);
      state.mockRestore();
      document.dispatchEvent(new Event('visibilitychange'));
      await settled([{ task: '', visible: true }]);
    } finally {
      stop();
    }
  });
});
