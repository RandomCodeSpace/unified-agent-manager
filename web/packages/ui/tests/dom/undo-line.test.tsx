// Settle and Archive with nothing to lose act at once. The way back stands where the press was: in the row of the list
// (lib/rowLists.ts), or on the line above the message field for a press elsewhere (components/app/PageNotices.tsx).
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { api, ApiError, type ApiClient, type SessionSummary } from '../../src/api';
import { useLastPutAway } from '../../src/lib/undo';
import * as data from '../../src/mock/data';
import { pass, stopClock } from './clock';
import { pageOf } from './page';
import { openHome, renderApp, rowAction, sidebar, type User } from './render';
import { onScreen } from './look';

// The way back stands for 8 seconds.
beforeEach(stopClock);
afterEach(() => vi.restoreAllMocks());

/** Undo on the line above the message field, and Undo in the place of the row, each once it is there. */
const line = (what = 'Settled') => screen.findByRole('button', { name: `Undo: ${what}` });
const inRow = (name = 'Bump dependencies', what = 'Settled') =>
  screen.findByRole('button', { name: `Undo: ${name}, ${what}` });
const undos = () => screen.queryAllByRole('button', { name: /^Undo: / });
const noUndo = () => waitFor(() => expect(undos()).toEqual([]));
const row = (id: string) => document.querySelector<HTMLElement>(`nav [data-key="${id}"]`);
const active = (id: string) => document.querySelector(`ul[aria-label="Unsettled threads"] [data-key="${id}"]`);
/** A thread that came back stands at the start of the list, which goes there. */
const isBack = (id: string) => waitFor(() => expect(active(id)).not.toBeNull());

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
    const undo = await line('Archived');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(undo.closest('.nd-list-item')?.textContent).toContain('Bump dependencies');
    expect(await screen.findByText('This thread is read-only.')).toBeTruthy();
    await user.click(undo);
    await noUndo();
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
    await inRow();
    const stage = vi.spyOn(api, 'stage');
    await archive(user);
    await user.click(await line('Archived'));
    await waitFor(() =>
      expect(stage.mock.calls).toEqual([
        ['t10', 'archive'],
        ['t10', 'unarchive'],
        ['t10', 'settle', { force: true }],
      ]),
    );
  });

  test('Settle in the list keeps the place of the row for Undo, which reopens', async () => {
    const { user } = renderApp();
    await sidebar();
    await user.click(await rowAction(user, 't10', 'Settle'));
    const undo = await inRow();
    expect(onScreen('nav').some((nav) => nav.contains(undo))).toBe(true);
    expect(undos()).toHaveLength(1);
    await user.click(undo);
    await isBack('t10');
    await noUndo();
  });

  test('Undo in a row leaves the line of another thread, whose own Undo still works', async () => {
    seeded('t21', { git_pending: undefined });
    const { user } = renderApp('#task=t10');
    await sidebar();
    const stage = vi.spyOn(api, 'stage');
    await user.click(await screen.findByRole('button', { name: 'Thread actions' }));
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Settle' }));
    await line();
    await user.click(await rowAction(user, 't21', 'Settle'));
    await user.click(await inRow('Sign the release archives'));
    await waitFor(() => expect(undos()).toHaveLength(1));
    await user.click(await line());
    await noUndo();
    expect(stage.mock.calls).toEqual([
      ['t10', 'settle'],
      ['t21', 'settle'],
      ['t21', 'reopen'],
      ['t10', 'reopen'],
    ]);
  });

  test('the line goes by itself, and with a thread that moved on', async () => {
    const { user } = renderApp('#task=t10');
    await sidebar();
    /** As from another tab. */
    const reopened = async () => {
      const done = api.stage('t10', 'reopen');
      await pass(50);
      await done;
    };
    const settle = async () => {
      await user.click(await screen.findByRole('button', { name: 'Thread actions' }));
      fireEvent.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Settle' }));
      return line();
    };
    const shown = await settle();
    // A button that has the focus from a key stays: here nothing has it.
    act(() => shown.blur());
    await pass(7000);
    expect(shown.isConnected).toBe(true);
    await pass(1500);
    await noUndo();

    await reopened();
    await isBack('t10');
    await settle();
    // Reopened in another tab: there is nothing left to undo.
    await reopened();
    await noUndo();
  });

  test('from the keyboard, Undo in the row takes the focus', async () => {
    const { user } = renderApp();
    await sidebar();
    await user.click(await rowAction(user, 't10', 'Settle'));
    const undo = await inRow();
    await waitFor(() => expect(document.activeElement).toBe(undo));
    await user.keyboard('{Enter}');
    await isBack('t10');
  });

  test('the row keeps its place for 8 seconds, then the next one takes it', async () => {
    const { user } = renderApp();
    await sidebar();
    await user.click(await rowAction(user, 't10', 'Settle'));
    const undo = await inRow();
    act(() => undo.blur());
    fireEvent.pointerLeave(undo.closest('nav')!);
    await pass(7000);
    expect(undos()).toHaveLength(1);
    await pass(10_000);
    await noUndo();
    expect(active('t10')).toBeNull();
  });

  test('two threads archived at the same time are both archived', async () => {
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
    expect(undos()).toEqual([]);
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
    expect(undos()).toEqual([]);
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
    await user.click(await inRow());
    await act(async () => fail(new ApiError(503, 'UAM is stopping')));
    expect(await screen.findByText(/Could not bring the thread back: UAM is stopping/)).toBeTruthy();
    expect(active('t10')).toBeNull();
    // Also beside the red line: the row can be gone by then.
    await user.click(await line());
    await isBack('t10');
    await noUndo();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('a thread that came back without its pin is shown so, and the notice says exactly that', async () => {
    seeded('t10', { pinned: true });
    const { user } = renderApp('#task=t10');
    await sidebar();
    expect(row('t10')).not.toBeNull();
    answering('pin', async () => Promise.reject(new ApiError(503, 'UAM is stopping')));
    await archive(user);
    await user.click(await line('Archived'));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The thread is back. It was not pinned again: UAM is stopping',
    );
    await waitFor(() => expect(row('t10')).not.toBeNull());
    await noUndo();
  });

  test('an archived thread that came back and was not settled again is active, and the notice says so', async () => {
    const { user } = renderApp('#task=t10');
    await sidebar();
    await user.click(await rowAction(user, 't10', 'Settle'));
    await inRow();
    await archive(user);
    const undo = await line('Archived');
    answering('settle', async () => Promise.reject(new ApiError(503, 'UAM is stopping')));
    await user.click(undo);
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The thread is back and active. It was not settled again: UAM is stopping',
    );
    // The list beside the thread keeps its place, as nobody pressed in it: Home starts at the top.
    await openHome(user);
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
  const away = (api: ApiClient) => ({ api, kind: 'settle' as const, was });
  act(() => late(away(here)));
  expect(result.current.last?.was).toBe(was);
  rerender(there);
  expect(result.current.last).toBeNull();
  act(() => late(away(here)));
  expect(result.current.last).toBeNull();
  act(() => result.current.show(away(there)));
  expect(result.current.last?.was).toBe(was);
});
