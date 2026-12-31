// The search also finds a setting and opens its page at it: last, and in five rows at most.
import { act, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import { openSearch, renderApp, sectionRows, wide } from './render';

// Loaded with the first word typed; read here once, it is there within a tick.
import '../../src/components/home/settingHits';

beforeEach(() => wide());

const found = () => sectionRows('Settings');
const words = () => found().map((row) => row.textContent.replace(/\s+/g, ' ').trim());

test('a setting stands under what else was found, and opens its page at that setting', async () => {
  const { user } = renderApp();
  const { box, page } = await openSearch(user);
  const fetch = vi.spyOn(window, 'fetch');
  onTestFinished(() => fetch.mockRestore());
  await user.type(box, 'merge when');
  await waitFor(() => expect(words()[0]).toBe('Merge when green Threads › Pipelines & reviews Off'));
  const heads = [...document.querySelectorAll('.nd-items-head .nd-items-title')].map(
    (el) => el.firstChild?.textContent,
  );
  expect(heads.at(-1)).toBe('Settings');
  // Only the search of the conversations asks the service.
  expect(fetch.mock.calls.filter(([url]) => !String(url).includes('/api/search'))).toEqual([]);

  await user.click(page.getByRole('button', { name: /^Merge when green/ }));
  const view = within(await screen.findByRole('dialog', { name: 'Settings' }));
  const toggle = await view.findByRole('switch', { name: 'Merge when green' });
  await waitFor(() => expect(document.activeElement).toBe(toggle));
  expect(toggle.closest('[data-setting-match]') ?? toggle).toBe(toggle);
  expect(screen.queryByRole('searchbox', { name: 'Search threads' })).toBeNull();
});

test('at most five, those named so first, and a page by its name', async () => {
  const { user } = renderApp();
  const { box } = await openSearch(user);
  await user.type(box, 'm');
  expect(found()).toEqual([]);
  await user.type(box, 'odel');
  await waitFor(() => expect(found()).toHaveLength(5));
  for (const text of words()) expect(text).toMatch(/model/i);
  await user.clear(box);
  await user.type(box, 'archived');
  await waitFor(() => expect(words()).toContain('Archived Threads'));
  await user.clear(box);
  await user.type(box, 'zzz');
  await waitFor(() => expect(found()).toEqual([]));
});

test('the arrow keys mark a setting and Enter opens it', async () => {
  const { user } = renderApp();
  const { box } = await openSearch(user);
  await user.type(box, 'motion animation');
  await waitFor(() => expect(found()).not.toEqual([]));
  const last = () => found().at(-1)!;
  for (let i = 0; i < 8 && !last().closest('[data-current]'); i++) await user.keyboard('{ArrowDown}');
  expect(last().closest('[data-current]')).not.toBeNull();
  // The words can still be changed: the field keeps the focus.
  expect(document.activeElement).toBe(box);
  await user.keyboard('{Enter}');
  const view = within(await screen.findByRole('dialog', { name: 'Settings' }));
  expect(await view.findByRole('heading', { name: 'Settings', level: 1 })).toBeTruthy();
  expect(document.querySelector('[data-settings-page="browser"][aria-current="page"]')).not.toBeNull();
});

test('a page and a setting on it of the same name are two rows, each its own', async () => {
  const { user } = renderApp();
  const { box } = await openSearch(user);
  // On, the feature has its own page beside its switch under Features.
  await act(() => api.updateWebSettings({ backups: true }));
  const error = vi.spyOn(console, 'error');
  onTestFinished(() => error.mockRestore());
  await user.type(box, 'backups');
  await waitFor(() => expect(found().filter((row) => row.textContent.startsWith('Backups'))).toHaveLength(2));
  expect(new Set(found().map((row) => row.dataset.key)).size).toBe(found().length);
  expect(error.mock.calls.filter(([text]) => String(text).includes('same key'))).toEqual([]);
});
