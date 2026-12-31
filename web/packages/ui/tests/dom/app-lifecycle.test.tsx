import { act, fireEvent, renderHook, screen } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { api, type Meta } from '../../src/api';
import { useMeta } from '../../src/lib/useMeta';
import { LOOKED_KEY, useLookedMarks, useMarkLooked } from '../../src/lib/useLookedMarks';
import * as mockData from '../../src/mock/data';
import { composer, fill, openTask } from './render';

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
