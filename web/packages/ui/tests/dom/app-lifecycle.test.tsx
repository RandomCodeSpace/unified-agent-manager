import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api, type Meta } from '../../src/api';
import { useMeta } from '../../src/lib/useMeta';
import { LOOKED_KEY, useLookedMarks, useMarkLooked } from '../../src/lib/useLookedMarks';
import * as mockData from '../../src/mock/data';
import { composer, fill, openSearch, openTask, renderApp, taskRow } from './render';

const { seed } = mockData;

test('a Thread under Settings is not looked at, and uncovering it is a look without another frame', async () => {
  const viewShown = { current: true };
  const { result, rerender } = renderHook(
    (viewOpen: boolean) => {
      const markLooked = useMarkLooked(viewShown);
      useLookedMarks({ selectedId: 't1', viewOpen, markLooked });
      return markLooked;
    },
    { initialProps: true },
  );
  act(() => result.current('t1'));
  expect(localStorage.getItem(LOOKED_KEY)).toBeNull();
  viewShown.current = false;
  await act(async () => rerender(false));
  expect(Object.keys(JSON.parse(localStorage.getItem(LOOKED_KEY) ?? '{}') as object)).toEqual(['t1']);
});

describe('a Thread that something covers is not looked at', () => {
  const OLD = '2026-01-01T00:00:00.000Z';
  const look = () => (JSON.parse(localStorage.getItem(LOOKED_KEY) ?? '{}') as Record<string, string>).t1;
  /** Its turn ends, with an old look in the store so that a new one shows. */
  const ends = (mock: ReturnType<typeof renderApp>['mock']) => {
    localStorage.setItem(LOOKED_KEY, JSON.stringify({ t1: OLD }));
    const summary = seed().tasks.find((t) => t.id === 't1')!;
    act(() => mock.broadcast('session', { session: { ...summary, state: 'completed' } }));
  };

  test('by the search, also as another Thread opens from it', async () => {
    const { user, mock } = await openTask('t1');
    ends(mock);
    expect(look()).not.toBe(OLD);
    const { box } = await openSearch(user);
    await user.type(box, 'zsh');
    ends(mock);
    expect(look()).toBe(OLD);
    await user.click(taskRow('t6')!);
    await waitFor(() => expect(window.location.hash).toBe('#task=t6'));
    await waitFor(() => expect(screen.queryByRole('searchbox', { name: 'Search threads' })).toBeNull());
    expect(look()).toBe(OLD);
  });

  test('by the search, until it ends', async () => {
    const { user, mock } = await openTask('t1');
    await openSearch(user);
    ends(mock);
    expect(look()).toBe(OLD);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(look()).not.toBe(OLD));
  });

  test('by the page that says that the account is another one', async () => {
    onTestFinished(() => history.replaceState(null, '', '/'));
    const { mock, unmount } = renderApp('?mismatch=1#task=t1');
    await screen.findByRole('heading', { name: 'Copilot is signed in to another account' });
    ends(mock);
    expect(look()).toBe(OLD);
    unmount();
    expect(look()).toBe(OLD);
  });
});

test.each(['success', 'failure'])('a late metadata %s cannot replace the reconnect catalog', async (outcome) => {
  const current = seed().meta;
  let finish!: () => void;
  const pending = new Promise<Meta>((resolve, reject) => {
    finish = () => (outcome === 'success' ? resolve({ ...current, providers: [] }) : reject(new Error('offline')));
  });
  const meta = vi
    .fn()
    .mockResolvedValueOnce({ ...current, providers: [] })
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce(current);
  const client = { ...api, meta };
  const { result, rerender } = renderHook((customModels) => useMeta({ api: client, auth: 'in', customModels }), {
    initialProps: '[]',
  });
  await act(async () => {});
  rerender('["custom"]');
  await act(async () => result.current.checkVersion(true));
  expect(meta).toHaveBeenCalledTimes(3);
  await act(async () => finish());
  expect(result.current.meta).toBe(current);
  expect(result.current.metaError).toBeNull();
});

test('a new version with a draft open offers Reload in a corner notice, and Reload reloads', async () => {
  const state = seed();
  const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => spy.mockRestore());
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  onTestFinished(() => reload.mockRestore());
  const { user } = await openTask('t3');
  await fill(user, composer(), 'unsent words');
  state.meta = { ...state.meta, version: 'dev-mock-2' };
  // Coming back into view checks the version at most once a minute.
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 120_000);
  fireEvent(document, new Event('visibilitychange'));
  clock.mockRestore();
  expect((await screen.findByText('UAM was updated.')).closest('[role=status]')?.textContent).toContain('Reload');
  const button = screen.getByRole('button', { name: 'Reload' });
  await user.click(button);
  expect(reload).toHaveBeenCalledTimes(1);
});
