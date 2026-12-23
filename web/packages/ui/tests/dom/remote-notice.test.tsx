// The line that says, before UAM deletes the first merged branch on origin, that it does (components/RemoteNotice.tsx).
import { act, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import * as data from '../../src/mock/data';
import { renderApp, sidebar } from './render';

afterEach(() => vi.restoreAllMocks());

const LINE = /it now deletes it on origin too\. New threads now start in a worktree from origin\./;

function due() {
  const state = data.seed();
  state.settings.remote_notice = true;
  vi.spyOn(data, 'seed').mockReturnValue(state);
}

test('nothing shows and nothing is told while UAM has nothing to delete on origin', async () => {
  const told = vi.spyOn(api, 'remoteNotice');
  renderApp();
  await sidebar();
  expect(screen.queryByText(LINE)).toBeNull();
  expect(told).not.toHaveBeenCalled();
});

test('the line tells the service that it shows, opens the switch, and goes when it is closed', async () => {
  due();
  const told = vi.spyOn(api, 'remoteNotice');
  const { user } = renderApp();
  expect((await screen.findByText(LINE)).closest('output')).toBeTruthy();
  await waitFor(() => expect(told.mock.calls).toEqual([[false]]));

  await user.click(screen.getByRole('button', { name: 'Open the settings' }));
  const row = await screen.findByRole('switch', { name: 'Delete merged branches on the remote too' });
  await waitFor(() => expect(document.activeElement).toBe(row));
  expect(row.getAttribute('aria-checked')).toBe('true');
  // Beside it, where new threads start: the line tells of both.
  expect(screen.getByRole('radiogroup', { name: 'New threads start in' })).toBeTruthy();
  await user.keyboard('{Escape}');

  await user.click(await screen.findByRole('button', { name: 'Dismiss' }));
  await waitFor(() => expect(screen.queryByText(LINE)).toBeNull());
  expect(told.mock.calls).toEqual([[false], [true]]);
});

test('a page in the background has shown nothing until somebody looks at it', async () => {
  due();
  const told = vi.spyOn(api, 'remoteNotice');
  const looked = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  renderApp();
  await screen.findByText(LINE);
  expect(told).not.toHaveBeenCalled();
  looked.mockReturnValue('visible');
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  await waitFor(() => expect(told.mock.calls).toEqual([[false]]));
});
