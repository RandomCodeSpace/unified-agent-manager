import { act, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { SessionSummary } from '../../src/api';
import { renderApp, sidebar, taskRow } from './render';
import { made } from './rowsMade';

vi.mock('../../src/components/sidebar/items', async (original) =>
  (await import('./rowsMade')).watched(await original()),
);

// happy-dom has no View Transitions API: this stand-in counts the transitions React starts and runs their update.
const startViewTransition = vi.fn(({ update }: { update: () => void }) => {
  const done = Promise.resolve().then(update);
  return { ready: done, finished: done, updateCallbackDone: done, skipTransition() {} };
});

beforeEach(() => {
  startViewTransition.mockClear();
  Object.defineProperty(document, 'startViewTransition', { configurable: true, value: startViewTransition });
});

afterEach(() => {
  delete (document as { startViewTransition?: unknown }).startViewTransition;
});

/** The app with the list beside a Thread, and a way to send Task list events down its stream. */
async function home() {
  renderApp('#task=t10');
  const Source = window.EventSource;
  let sessions: SessionSummary[] = [];
  let snapshot: Record<string, unknown> = {};
  let stream: EventSource | undefined;
  window.EventSource = class extends Source {
    constructor(url: string | URL, options?: EventSourceInit) {
      super(url, options);
      // The Task list's own stream; the connected-instances notification stream sends a snapshot too.
      if (String(url).startsWith('/api/events?'))
        this.addEventListener('snapshot', (e) => {
          stream = e.target as EventSource;
          snapshot = JSON.parse((e as MessageEvent).data) as Record<string, unknown>;
          sessions = snapshot.sessions as SessionSummary[];
        });
    }
  };
  await sidebar();
  await waitFor(() => expect(stream).toBeDefined());
  // Work the start left pending (a Task list update from the connected-instances registry) lands first.
  await act(async () => {});
  startViewTransition.mockClear();
  let seq = 1_000_000;
  const send = (name: string, payload: object) =>
    act(() => {
      stream!.dispatchEvent(new MessageEvent(name, { data: JSON.stringify({ seq: ++seq, ...payload }) }));
    });
  const active = sessions.find((s) => (s.stage ?? 'active') === 'active' && s.state !== 'failed')!;
  return { send, active, completed: sessions.find((s) => s.id === 't3')!, sessions, snapshot };
}

const row = (id: string) => document.querySelector(`nav[aria-label="Threads"] [data-key="${id}"]`);

describe('Task list quiet regrouping', () => {
  test('a minute refreshes an unchanged Task time without a view transition', async () => {
    const { send, completed: active } = await home();
    vi.useFakeTimers({ toFake: ['Date'] });
    const now = Date.now();
    try {
      const updatedAt = new Date(now - 3 * 60_000).toISOString();
      send('session', { session: { ...active, updated_at: updatedAt } });
      await waitFor(() => expect(row(active.id)?.querySelector('time')?.textContent).toBe('3m'));
      startViewTransition.mockClear();

      vi.setSystemTime(now + 60_000);
      // The clock of the page looks at the time when somebody sees the page again.
      act(() => void document.dispatchEvent(new Event('visibilitychange')));
      expect(row(active.id)?.querySelector('time')?.textContent).toBe('4m');
      expect(row(active.id)?.querySelector('time')?.getAttribute('datetime')).toBe(updatedAt);
      expect(startViewTransition).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  test('a Task changing in place (state, title, time) repaints its row without one', async () => {
    const { send, active } = await home();
    send('session', {
      session: { ...active, state: 'failed', name: 'Changed in place', updated_at: new Date().toISOString() },
    });
    await waitFor(() => expect(row(active.id)?.textContent).toMatch(/Changed in place.*Stopped with an error/));
    expect((row(active.id) as HTMLElement).dataset.tone).toBe('danger');
    await act(async () => {});
    expect(startViewTransition).not.toHaveBeenCalled();
  });

  test('an automatic Settled move takes the row to Settled at once, without an animation; resumed work brings it back', async () => {
    const { send, completed } = await home();
    const listed = () => document.querySelector(`ul[aria-label="Unsettled threads"] [data-key="${completed.id}"]`);
    send('session', {
      session: { ...completed, stage: 'settled', settled_by: 'auto', settled_at: new Date().toISOString() },
    });
    await waitFor(() => expect(listed()).toBeNull());
    send('session', { session: { ...completed, state: 'working' } });
    // In a group the point before the name has the state.
    await waitFor(() => expect(listed()?.querySelector('[data-tone="work"]')).toBeTruthy());
    expect(startViewTransition).not.toHaveBeenCalled();
  });

  test('the order by activity holds while the list is in use and lands ten seconds after the last use', async () => {
    const { send, sessions } = await home();
    const order = () =>
      [...document.querySelectorAll('ul[aria-label="Unsettled threads"] [data-key]')].map((r) =>
        r.getAttribute('data-key'),
      );
    const before = order();
    expect(before.length).toBeGreaterThan(2);
    const last = before.at(-1)!;
    const list = document.querySelector('ul[aria-label="Unsettled threads"]')!.parentElement!;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      // The pointer comes into the list and leaves it.
      list.dispatchEvent(new Event('pointerenter'));
      list.dispatchEvent(new Event('pointerleave'));
      await act(async () => {});
      // The last row works again: its row repaints in place at once, and the list keeps its order.
      const now = new Date(Date.now() + 60_000).toISOString();
      send('session', { session: { ...sessions.find((s) => s.id === last)!, state: 'failed', updated_at: now } });
      await act(async () => {});
      expect(row(last)?.textContent).toContain('Stopped with an error');
      expect(order()).toEqual(before);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      // A key in the list starts the ten seconds again.
      list.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9900);
      });
      expect(order()).toEqual(before);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(200);
      });
      expect(order()[0]).toBe(last);
    } finally {
      vi.useRealTimers();
    }
  });

  test('a Thread listed twice renders one row and keeps the page up', async () => {
    const { send, sessions, snapshot } = await home();
    const twice = sessions[0];
    send('snapshot', { ...snapshot, sessions: [...sessions, { ...twice }] });
    await waitFor(() => expect(document.querySelectorAll(`[data-key="${twice.id}"]`)).toHaveLength(1));
    expect(document.body.textContent).not.toContain('UAM cannot draw this page');
  });

  test('a Task entering the list appears immediately without an animation', async () => {
    const { send, active } = await home();
    send('session', { session: { ...active, id: 'entering', name: 'Entering', created_at: new Date().toISOString() } });
    await waitFor(() => expect(row('entering')).not.toBeNull());
    expect(startViewTransition).not.toHaveBeenCalled();
  });

  test('a Task leaving the list disappears immediately without an animation', async () => {
    const { send, active } = await home();
    send('session_removed', { session_id: active.id });
    await waitFor(() => expect(row(active.id)).toBeNull());
    expect(startViewTransition).not.toHaveBeenCalled();
  });

  test('a manually settled Task moves immediately without a view transition', async () => {
    const { send, active } = await home();
    send('session', { session: { ...active, stage: 'settled', settled_at: new Date().toISOString() } });
    await waitFor(() =>
      expect(document.querySelector(`ul[aria-label="Unsettled threads"] [data-key="${active.id}"]`)).toBeNull(),
    );
    expect(startViewTransition).not.toHaveBeenCalled();
  });
});

describe('Task list rendering', () => {
  test('opening a Thread changes the data of its own row and of the one before at most, though its stream starts with a new snapshot', async () => {
    const { user } = renderApp('#task=t10');
    const side = await sidebar();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    made.length = 0;
    await user.click(side.getByRole('button', { name: /Set up the dependency lockfile/ }));
    await waitFor(() => expect(document.querySelector('main section[aria-label="Conversation"]')).not.toBeNull());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(taskRow('t17')!.getAttribute('aria-current')).toBe('true');
    expect(new Set(made).difference(new Set(['t10', 't17']))).toEqual(new Set());
  });
});
