import { act, fireEvent, renderHook, screen } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { api, type Meta } from '../../src/api';
import { useMeta } from '../../src/lib/useMeta';
import { useReadMarks } from '../../src/lib/useReadMarks';
import * as mockData from '../../src/mock/data';
import { composer, fill, openTask, withUam } from './render';

const { seed } = mockData;

test('uncovering a Thread reads its latest update without another frame', async () => {
  const session = { ...seed().tasks[0], updated_at: '2099-01-01T00:00:00Z' };
  const viewShown = { current: true };
  const props = {
    selectedId: session.id as string | null,
    sessions: [session],
    viewOpen: true,
    viewShown,
    LOOKED_KEY: 'uam.looked',
    VIEWED_KEY: 'uam.viewed',
  };
  const { result, rerender } = renderHook(useReadMarks, { initialProps: props });
  act(() => result.current.markViewed(session.id, session.updated_at));
  expect(localStorage.getItem(props.VIEWED_KEY)).toBeNull();
  viewShown.current = false;
  await act(async () => rerender({ ...props, viewOpen: false }));
  rerender({ ...props, viewOpen: false, selectedId: null });
  expect(result.current.hasNews(session)).toBe(false);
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

test('a new version with a draft open offers Reload in a toast with the popover corners, and Reload reloads', async () => {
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
  const toast = (await screen.findByText(withUam('UAM was updated.'))).closest('output')!;
  expect(toast.classList.contains('rounded-full')).toBe(false);
  const button = screen.getByRole('button', { name: 'Reload' });
  expect(button.classList.contains('rounded-full')).toBe(false);
  await user.click(button);
  expect(reload).toHaveBeenCalledTimes(1);
});
