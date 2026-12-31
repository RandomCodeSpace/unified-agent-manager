import { waitFor } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { checked } from './render';
import { lastPatch, openSettings, pageList, savedSettings } from './settings-page';

const name = 'Retitle threads as they change';

test('Retitle threads as they change is off by default in Background AI, saves on, and shows a stored on', async () => {
  const { user, page, unmount } = await openSettings('Background AI');
  const toggle = page.getByRole('switch', { name });
  expect(checked(toggle)).toBe('false');
  expect(document.getElementById(toggle.getAttribute('aria-describedby')!)?.textContent).toMatch(
    /Checks the title at every third reply/,
  );
  const fetch = vi.spyOn(window, 'fetch');
  onTestFinished(() => fetch.mockRestore());
  await user.click(toggle);
  await waitFor(() => expect(lastPatch(fetch)).toBe('{"retitle_threads":true}'));
  await waitFor(() => expect(checked(toggle)).toBe('true'));
  fetch.mockRestore();
  unmount();

  savedSettings({ retitle_threads: true });
  expect(checked((await openSettings('Background AI')).page.getByRole('switch', { name }))).toBe('true');
});

test('Find a setting finds the switch on the Background AI page', async () => {
  const { user } = await openSettings();
  const list = await pageList();
  await user.type(list.getByRole('searchbox', { name: 'Find a setting' }), 'retitle');
  expect(await list.findByRole('option', { name: `Background AI ${name} Now: Off` })).toBeTruthy();
  expect(list.queryByRole('option', { name: /^Conversation/ })).toBeNull();
});
