import { waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { checked } from './render';
import { lastPatch, openSettings, savedSettings, setting } from './settings-page';

test('Event triggers for routines is off by default, saves on, and shows a stored on', async () => {
  const name = 'Event triggers for routines';
  const { user, page, unmount } = await openSettings('Features');
  const toggle = page.getByRole('switch', { name });
  expect(checked(toggle)).toBe('false');
  await user.click(within(setting('routine-events')).getByRole('button', { name: /^More/ }));
  expect(page.getByText(/every 5 minutes with gh or glab/)).toBeTruthy();
  const fetch = vi.spyOn(window, 'fetch');
  onTestFinished(() => fetch.mockRestore());
  await user.click(toggle);
  await waitFor(() => expect(lastPatch(fetch)).toBe('{"routine_events":true}'));
  await waitFor(() => expect(checked(toggle)).toBe('true'));
  fetch.mockRestore();
  unmount();

  savedSettings({ routine_events: true });
  expect(checked((await openSettings('Features')).page.getByRole('switch', { name }))).toBe('true');
});
