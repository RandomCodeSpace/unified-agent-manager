import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { SessionSummary } from '../../src/api';
import { NoticeLine } from '../../src/components/app/PageNotices';
import { CATCH_UP_MS, NotifyOffer, type Offer } from '../../src/components/NotifyOffer';
import { NOTIFY_KEY } from '../../src/lib/notify';
import { NOTIFY_OFFERED_KEY } from '../../src/lib/notifyPush';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
const LINE = 'Get a notification when a thread needs you or finishes?';

/** The browser's Notification API, undecided until asked; `answer` is what the owner then chooses. */
function browser(answer: NotificationPermission = 'granted', permission: NotificationPermission = 'default') {
  const api = {
    permission,
    requestPermission: vi.fn(async () => (api.permission = answer)),
  };
  vi.stubGlobal('Notification', api);
  return api;
}

const thread = (over: Partial<SessionSummary> = {}) =>
  ({ id: 'a', stage: 'active', state: 'working', subagents_running: 0, ...over }) as SessionSummary;

function Offered(props: Omit<Parameters<typeof NotifyOffer>[0], 'onOffer'>) {
  const [offer, setOffer] = useState<Offer | null>(null);
  return (
    <>
      <NotifyOffer {...props} onOffer={setOffer} />
      {offer && (
        <NoticeLine
          line={{
            tone: 'neutral',
            text: offer.text,
            action: (
              <>
                <button onClick={offer.later}>Not now</button>
                {offer.turnOn && <button onClick={offer.turnOn}>Turn on</button>}
              </>
            ),
          }}
        />
      )}
    </>
  );
}

function page(first: SessionSummary[] = [thread()]) {
  const props = { sessions: first, connected: true, onError: vi.fn() };
  const view = render(<Offered {...props} />);
  return {
    onError: props.onError,
    set(next: Partial<typeof props>) {
      Object.assign(props, next);
      view.rerender(<Offered {...props} />);
    },
  };
}

function hide(hidden: boolean) {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden);
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
}

const offer = () => screen.queryByRole('status');

describe('the offer to turn notifications on', () => {
  beforeEach(() => {
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('fetch', async () => new Response(null, { status: 204 }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test.each([
    ['asks a question', { state: 'awaiting_answer' }],
    ['asks for permission', { state: 'awaiting_permission' }],
    ['fails', { state: 'failed' }],
    ['finishes', { state: 'completed' }],
  ] as const)('comes when a Thread %s while the page is hidden', (_, end) => {
    browser();
    const p = page();
    hide(true);
    p.set({ sessions: [thread(end)] });
    hide(false);
    expect(offer()?.textContent).toContain(LINE);
  });

  test.each([
    ['still runs a subagent', { state: 'completed', subagents_running: 1 }],
    ['still runs a background task', { state: 'completed', background_tasks_running: 1 }],
    ['sends a queued message next', { state: 'completed', queued: 1 }],
    ['is put away', { state: 'completed', stage: 'settled' }],
    ['goes on working', { state: 'working' }],
    ['failed and is tried again', { state: 'failed', retry: { at: '2026-10-01T12:01:00Z', attempt: 1, of: 3 } }],
  ] as const)('does not come when a Thread %s', (_, end) => {
    browser();
    const p = page();
    hide(true);
    p.set({ sessions: [thread(end)] });
    hide(false);
    expect(offer()).toBeNull();
  });

  test('does not come for what happens on screen, or was so before the page was hidden', () => {
    browser();
    vi.useFakeTimers();
    const p = page();
    p.set({ sessions: [thread({ state: 'completed' })] });
    hide(true);
    p.set({ sessions: [thread({ state: 'completed', title: 'New title' })] });
    hide(false);
    act(() => void vi.advanceTimersByTime(CATCH_UP_MS));
    p.set({ sessions: [thread()] });
    p.set({ sessions: [thread({ state: 'completed' })] });
    expect(offer()).toBeNull();
  });

  test('comes for what a suspended page missed, once it is connected again', () => {
    browser();
    vi.useFakeTimers();
    const p = page();
    hide(true);
    hide(false);
    // The phone cut the connection while the page was away: the list is old until the next snapshot.
    p.set({ connected: false });
    act(() => void vi.advanceTimersByTime(3 * CATCH_UP_MS));
    expect(offer()).toBeNull();
    p.set({ connected: true, sessions: [thread({ state: 'completed' })] });
    expect(offer()?.textContent).toContain(LINE);
  });

  test('does not come where the browser cannot notify, or the owner or the browser decided', () => {
    const away = () => {
      const p = page();
      hide(true);
      p.set({ sessions: [thread({ state: 'completed' })] });
      hide(false);
    };
    vi.stubGlobal('Notification', undefined);
    away();
    browser('granted', 'granted');
    away();
    browser('granted', 'denied');
    away();
    browser();
    vi.stubGlobal('isSecureContext', false);
    away();
    vi.stubGlobal('isSecureContext', true);
    localStorage.setItem(NOTIFY_OFFERED_KEY, '1');
    away();
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Access is denied.', 'SecurityError');
    });
    away();
    expect(offer()).toBeNull();
  });

  test('Turn on asks the browser and turns notifications on; a refusal is said', async () => {
    const user = userEvent.setup();
    const api = browser('denied');
    const p = page();
    hide(true);
    p.set({ sessions: [thread({ state: 'completed' })] });
    hide(false);
    expect(api.requestPermission).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(api.requestPermission).toHaveBeenCalledTimes(1);
    expect(p.onError).toHaveBeenCalledWith(expect.stringMatching(/blocked for this site/));
    expect(offer()).toBeNull();
    expect(localStorage.getItem(NOTIFY_OFFERED_KEY)).toBe('1');
    expect(localStorage.getItem(NOTIFY_KEY)).toBeNull();
  });

  test('Not now is for good, and asks nothing', async () => {
    const user = userEvent.setup();
    const api = browser();
    const p = page();
    hide(true);
    p.set({ sessions: [thread({ state: 'completed' })] });
    hide(false);
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    expect(offer()).toBeNull();
    p.set({ sessions: [thread()] });
    hide(true);
    p.set({ sessions: [thread({ state: 'completed' })] });
    hide(false);
    expect(offer()).toBeNull();
    expect(api.requestPermission).not.toHaveBeenCalled();
  });

  test('an iPhone tab is told about the installed app instead', () => {
    vi.stubGlobal('Notification', undefined);
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE);
    const p = page();
    hide(true);
    p.set({ sessions: [thread({ state: 'awaiting_answer' })] });
    hide(false);
    expect(offer()?.textContent).toContain('Notifications work here only in the installed app');
    expect(screen.queryByRole('button', { name: 'Turn on' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy();
  });
});
