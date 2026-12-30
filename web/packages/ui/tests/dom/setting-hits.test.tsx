// The search of the sidebar also finds a setting and opens its page at it: last, and in five rows at most.
import { act, screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import { openSearch, renderApp } from './render';

// Loaded with the first word typed; read here once, it is there within a tick.
import '../../src/components/sidebar/settingHits';

const rows = (section: HTMLElement) =>
  within(section)
    .getAllByRole('button')
    .map((b) => b.textContent!.replace(/\s+/g, ' ').trim());

test('a setting stands under what else was found, and opens its page at that setting', async () => {
  const { user } = renderApp();
  const { box, dialog } = await openSearch(user);
  const fetch = vi.spyOn(window, 'fetch');
  onTestFinished(() => fetch.mockRestore());
  await user.type(box, 'merge when');
  const settings = await dialog.findAllByRole('list', { name: 'Settings' }).then((all) => all[0]);
  expect(rows(settings)[0]).toBe('Merge when green Threads › Pipelines & reviews Off');
  const regions = dialog.getAllByRole('list').map((r) => r.getAttribute('aria-label'));
  expect(regions.at(-1)).toBe('Settings');
  // Only the search of the conversations asks the service.
  expect(fetch.mock.calls.filter(([url]) => !String(url).includes('/api/search'))).toEqual([]);

  await user.click(within(settings).getByRole('button', { name: /^Merge when green/ }));
  const view = within(await screen.findByRole('dialog', { name: 'Settings' }));
  const toggle = await view.findByRole('switch', { name: 'Merge when green' });
  await waitFor(() => expect(document.activeElement).toBe(toggle));
  expect(toggle.closest('[data-setting-match]') ?? toggle).toBe(toggle);
  expect(screen.queryByRole('dialog', { name: 'Search threads' })).toBeNull();
});

test('at most five, those named so first, and a page by its name', async () => {
  const { user } = renderApp();
  const { box, dialog } = await openSearch(user);
  await user.type(box, 'm');
  expect(dialog.queryAllByRole('list', { name: 'Settings' })[0] ?? null).toBeNull();
  await user.type(box, 'odel');
  const settings = await dialog.findAllByRole('list', { name: 'Settings' }).then((all) => all[0]);
  expect(rows(settings)).toHaveLength(5);
  for (const text of rows(settings)) expect(text).toMatch(/model/i);
  await user.clear(box);
  await user.type(box, 'archived');
  await waitFor(() => expect(rows(dialog.getAllByRole('list', { name: 'Settings' })[0])).toContain('Archived Threads'));
  await user.clear(box);
  await user.type(box, 'zzz');
  await waitFor(() => expect(dialog.queryAllByRole('list', { name: 'Settings' })[0] ?? null).toBeNull());
});

test('the arrow keys reach a setting and Enter opens it', async () => {
  const { user } = renderApp();
  const { box, dialog } = await openSearch(user);
  await user.type(box, 'motion animation');
  const settings = await dialog.findAllByRole('list', { name: 'Settings' }).then((all) => all[0]);
  const last = within(settings).getAllByRole('button').at(-1)!;
  for (let i = 0; i < 8 && document.activeElement !== last; i++) await user.keyboard('{ArrowDown}');
  expect(document.activeElement).toBe(last);
  await user.keyboard('{Enter}');
  const view = within(await screen.findByRole('dialog', { name: 'Settings' }));
  expect(await view.findByRole('heading', { name: 'Settings', level: 1 })).toBeTruthy();
  expect(document.querySelector('[data-settings-page="browser"][aria-current="page"]')).not.toBeNull();
});

test('a page and a setting on it of the same name are two rows, each its own', async () => {
  const { user } = renderApp();
  const { box, dialog } = await openSearch(user);
  // On, the feature has its own page beside its switch under Features.
  await act(() => api.updateWebSettings({ backups: true }));
  const error = vi.spyOn(console, 'error');
  onTestFinished(() => error.mockRestore());
  await user.type(box, 'backups');
  await waitFor(() => {
    const settings = within(dialog.getAllByRole('list', { name: 'Settings' })[0]);
    const pages = settings.getAllByRole('button', { name: /^Backups/ }).map((b) => b.dataset.scope);
    expect(pages).toEqual(expect.arrayContaining(['features', 'backups']));
  });
  expect(error.mock.calls.filter(([text]) => String(text).includes('same key'))).toEqual([]);
});
