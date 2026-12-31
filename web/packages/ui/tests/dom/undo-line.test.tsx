// Settle and Archive with nothing to lose act at once, and a toast gives the way back (components/Toasts.tsx).
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { api, ApiError, type ApiClient, type SessionSummary } from '../../src/api';
import { useLastPutAway } from '../../src/lib/undo';
import * as data from '../../src/mock/data';
import { pass, stopClock } from './clock';
import { pageOf } from './page';
import { renderApp, rowAction, sidebar, type User } from './render';

// The toast stands for 10 seconds.
beforeEach(stopClock);
afterEach(() => vi.restoreAllMocks());

const PUT_AWAY = /^(Settled|Archived)$/;
/** The toast on screen, once it is there. */
const line = () => screen.findByRole('dialog', { name: PUT_AWAY });
const noLine = () => waitFor(() => expect(screen.queryByRole('dialog', { name: PUT_AWAY })).toBeNull());
const row = (id: string) => document.querySelector<HTMLElement>(`nav [data-key="${id}"]`);
const active = (id: string) => document.querySelector(`ul[aria-label="Unsettled threads"] [data-key="${id}"]`);
/** A thread that came back at the start of the list: while a person uses the list, and 10 seconds more, it keeps its place. */
const isBack = async (id: string) => {
  await pass(11_000);
  await waitFor(() => {
    // Without a layout, the list looks what is in view only when it scrolls.
    const list = document.querySelector('nav .nd-items')!;
    list.scrollTop = list.scrollTop ? 0 : 1;
    fireEvent.scroll(list);
    expect(active(id)).not.toBeNull();
  });
};

/** Starts the app with some Threads as `change` leaves them. */
function seeded(id: string, change: Partial<SessionSummary>) {
  const state = data.seed();
  Object.assign(
    state.tasks.find((t) => t.id === id)!,
    change,
  );
  vi.spyOn(data, 'seed').mockReturnValue(state);
}

/** The service's answers, but for one action, whose answer `then` gives. */
function answering(action: string, then: (id: string) => Promise<SessionSummary>) {
  const real = api.stage.bind(api);
  return vi
    .spyOn(api, 'stage')
    .mockImplementation((id, act, body) => (act === action ? then(id) : real(id, act, body)));
}

async function archive(user: User) {
  await user.click(await screen.findByRole('button', { name: 'Thread actions' }));
  await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Archive' }));
}

describe('nothing to lose', () => {
  test('Archive asks nothing; Undo brings the thread back where it was, pinned too', async () => {
    seeded('t10', { pinned: true });
    const { user } = renderApp('#task=t10');
    await sidebar();
    const now = data.seed().tasks.find((t) => t.id === 't10')! as SessionSummary;
    const stage = answering('pin', async () => ({ ...now, pinned: true }));
    await archive(user);
    const undo = within(await line());
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(undo.getByText('Archived')).toBeTruthy();
    expect(undo.getByText('Bump dependencies')).toBeTruthy();
    expect(await screen.findByText('This thread is read-only.')).toBeTruthy();
    await user.click(undo.getByRole('button', { name: 'Undo' }));
    await noLine();
    await waitFor(() =>
      expect(stage.mock.calls).toEqual([
        ['t10', 'archive'],
        ['t10', 'unarchive'],
        ['t10', 'pin'],
      ]),
    );
    await waitFor(() => expect(screen.queryByText('This thread is read-only.')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a settled thread that was archived is settled again', async () => {
    const { user } = renderApp('#task=t10');
    await sidebar();
    await user.click(await rowAction(user, 't10', 'Settle'));
    expect(within(await line()).getByText('Settled')).toBeTruthy();
    const stage = vi.spyOn(api, 'stage');
    await archive(user);
    // The line of the Settle gives way to this one.
    await waitFor(() => expect(screen.getByRole('dialog', { name: PUT_AWAY }).textContent).toContain('Archived'));
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(stage.mock.calls).toEqual([
        ['t10', 'archive'],
        ['t10', 'unarchive'],
        ['t10', 'settle', { force: true }],
      ]),
    );
  });

  test('Settle has the same line, and Undo reopens', async () => {
    const { user } = renderApp();
    await sidebar();
    await user.click(await rowAction(user, 't10', 'Settle'));
    await waitFor(() => expect(active('t10')).toBeNull());
    await user.click(within(await line()).getByRole('button', { name: 'Undo' }));
    await isBack('t10');
    await noLine();
  });

  test('the toast goes by itself, and with a thread that moved on', async () => {
    renderApp();
    await sidebar();
    /** As from another tab. */
    const reopened = async () => {
      const done = api.stage('t10', 'reopen');
      await pass(50);
      await done;
    };
    const settle = async () => {
      fireEvent.contextMenu(row('t10')!);
      fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Settle' }));
      return line();
    };
    const shown = await settle();
    await pass(4000);
    expect(shown.isConnected).toBe(true);
    await pass(1500);
    await noLine();

    await reopened();
    await isBack('t10');
    await settle();
    // Reopened in another tab: there is nothing left to undo.
    await reopened();
    await noLine();
  });

  test('two threads archived at the same time are both archived; the toast is about the last one', async () => {
    renderApp();
    await sidebar();
    const stage = vi.spyOn(api, 'stage');
    seedClean();
    for (const id of ['t10', 't5']) {
      fireEvent.contextMenu(row(id)!);
      fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Archive' }));
      await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
    }
    await waitFor(() => expect(stage.mock.calls.map(([id]) => id).toSorted()).toEqual(['t10', 't5']));
  });
});

/** Every dry run waits a moment, so the second Archive comes before the first one's answer. */
function seedClean() {
  const waiting: (() => void)[] = [];
  vi.spyOn(api, 'archiveCheck').mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        waiting.push(resolve);
        if (waiting.length === 2) for (const go of waiting) go();
      }),
  );
}

describe('something to lose keeps its question', () => {
  test('unsaved work asks, and Archive anyway offers no Undo', async () => {
    const { user } = renderApp('#task=t15');
    await sidebar();
    await archive(user);
    const guard = within(await screen.findByRole('alertdialog', { name: 'Archive with unsaved work?' }));
    await user.click(guard.getByRole('button', { name: 'Archive anyway' }));
    expect(await screen.findByText('This thread is read-only.')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: PUT_AWAY })).toBeNull();
  });

  const shipping = { ship: { state: 'checks', base: 'main' } } as Partial<SessionSummary>;

  test.each([
    ['Archive', 'Archive', 'archive', 'This ends its Ship. Unarchive does not start it again.'],
    ['Settle', 'Settle…', 'settle', 'This ends its Ship. Reopen does not start it again.'],
  ])('%s of a thread that ships asks and says so; no Undo after it', async (verb, item, action, says) => {
    seeded('t10', shipping);
    const { user } = renderApp('#task=t10');
    await sidebar();
    const stage = vi.spyOn(api, 'stage');
    await user.click(await screen.findByRole('button', { name: 'Thread actions' }));
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: item }));
    const plain = within(await screen.findByRole('alertdialog', { name: `${verb} this thread?` }));
    expect(plain.getByText((text) => text.endsWith(says))).toBeTruthy();
    expect(stage).not.toHaveBeenCalled();
    await user.click(plain.getByRole('button', { name: `${verb} thread` }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(stage.mock.calls).toEqual([['t10', action]]);
    expect(active('t10')).toBeNull();
    expect(screen.queryByRole('dialog', { name: PUT_AWAY })).toBeNull();
  });

  test('a thread that ships and has unsaved work asks once, and says both', async () => {
    seeded('t15', shipping);
    const { user } = renderApp('#task=t15');
    await sidebar();
    await user.click(await rowAction(user, 't15', 'Settle…'));
    const guard = within(await screen.findByRole('alertdialog', { name: 'Settle with unsaved work?' }));
    expect(
      guard.getByText(/not saved anywhere else\. This ends its Ship\. Reopen does not start it again\.$/),
    ).toBeTruthy();
  });

  test('a dry run that fails for another reason asks plainly', async () => {
    vi.spyOn(api, 'archiveCheck').mockRejectedValue(new ApiError(405, 'method not allowed'));
    const { user } = renderApp('#task=t10');
    await sidebar();
    await archive(user);
    expect(await screen.findByRole('alertdialog', { name: 'Archive this thread?' })).toBeTruthy();
  });

  test('an Undo that fails says so and leaves the thread where it is, and offers Undo again', async () => {
    const { user } = renderApp();
    await sidebar();
    await user.click(await rowAction(user, 't10', 'Settle'));
    let fail!: (e: unknown) => void;
    vi.spyOn(api, 'stage').mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    await user.click(within(await line()).getByRole('button', { name: 'Undo' }));
    // One request at a time.
    await noLine();
    await act(async () => fail(new ApiError(503, 'UAM is stopping')));
    expect(await screen.findByText(/Could not bring the thread back: UAM is stopping/)).toBeTruthy();
    expect(active('t10')).toBeNull();
    await user.click(within(await line()).getByRole('button', { name: 'Undo' }));
    await isBack('t10');
    await noLine();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a thread that came back without its pin is shown so, and the notice says exactly that', async () => {
    seeded('t10', { pinned: true });
    const { user } = renderApp('#task=t10');
    await sidebar();
    expect(row('t10')).not.toBeNull();
    answering('pin', async () => Promise.reject(new ApiError(503, 'UAM is stopping')));
    await archive(user);
    await user.click(within(await line()).getByRole('button', { name: 'Undo' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The thread is back. It was not pinned again: UAM is stopping',
    );
    await waitFor(() => expect(row('t10')).not.toBeNull());
    await noLine();
  });

  test('an archived thread that came back and was not settled again is active, and the notice says so', async () => {
    const { user } = renderApp('#task=t10');
    await sidebar();
    await user.click(await rowAction(user, 't10', 'Settle'));
    await line();
    await archive(user);
    await waitFor(() => expect(screen.getByRole('dialog', { name: PUT_AWAY }).textContent).toContain('Archived'));
    answering('settle', async () => Promise.reject(new ApiError(503, 'UAM is stopping')));
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The thread is back and active. It was not settled again: UAM is stopping',
    );
    await isBack('t10');
  });
});

test('another instance ends the offer, and an answer of the old one brings none', () => {
  const [here, there] = [{}, {}] as ApiClient[];
  const was = { id: 'a', stage: 'active' } as SessionSummary;
  const sessions = [{ ...was, stage: 'settled' }] as SessionSummary[];
  const { result, rerender } = renderHook((api: ApiClient) => useLastPutAway(api), {
    initialProps: here,
    wrapper: pageOf({ sessions }).wrapper,
  });
  const late = result.current.show;
  act(() => late('settle', was));
  expect(result.current.last?.was).toBe(was);
  rerender(there);
  expect(result.current.last).toBeNull();
  act(() => late('settle', was));
  expect(result.current.last).toBeNull();
  act(() => result.current.show('settle', was));
  expect(result.current.last?.was).toBe(was);
});
