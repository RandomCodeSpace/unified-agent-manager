// Settings → Archived threads: the archived Tasks the sidebar no longer shelves (mock t12, archived a day ago, and t13, five days ago).
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { pageMatches, SETTINGS_PAGES } from '../../src/components/SettingsNav';
import * as data from '../../src/mock/data';
import { openMenu, openSearch, renderApp, sidebar } from './render';
import { openSettings, toPage } from './settings-page';

afterEach(() => vi.restoreAllMocks());

async function openArchived() {
  const rendered = await openSettings('Archived threads');
  return { ...rendered, list: within(await screen.findByRole('list', { name: 'Archived threads' })) };
}

const titles = (list: ReturnType<typeof within>) => list.getAllByRole('listitem').map((li) => li.textContent);

describe('Settings → Archived threads', () => {
  test('lists the archived Tasks newest archived first, each with its Project and when', async () => {
    const { list } = await openArchived();
    const rows = titles(list);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatch(/Pin GitHub Actions to Node 24.*1d ago/);
    expect(rows[1]).toMatch(/Migrate the RSS template to Atom.*5d ago/);
  });

  test('the name in a row opens its Task and closes Settings', async () => {
    const { user, list } = await openArchived();
    await user.click(list.getByRole('button', { name: 'Pin GitHub Actions to Node 24' }));
    await waitFor(() =>
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Pin GitHub Actions to Node 24'),
    );
    expect(window.location.hash).toBe('#task=t12');
    expect(await screen.findByText('This thread is read-only.')).toBeTruthy();
  });

  test("a row's menu holds the Task actions; Delete confirms, then the row leaves", async () => {
    const { user, list } = await openArchived();
    const menu = await openMenu(user, 'More actions for Pin GitHub Actions to Node 24');
    expect(menu.getAllByRole('menuitem').map((row) => row.textContent)).toEqual([
      'Rename',
      'Run again',
      'Export as Markdown',
      'Unarchive',
      'Delete',
    ]);
    await user.click(menu.getByRole('menuitem', { name: 'Delete' }));
    const confirm = await screen.findByRole('alertdialog', { name: /Delete “Pin GitHub Actions to Node 24”\?/ });
    await user.click(within(confirm).getByRole('button', { name: 'Delete thread' }));
    await waitFor(() => expect(list.queryByRole('button', { name: 'Pin GitHub Actions to Node 24' })).toBeNull());
    expect(await screen.findByRole('heading', { level: 1, name: 'Archived threads' })).toBeTruthy();
  });

  test('Find a setting finds Archived by what can be done there', () => {
    const page = SETTINGS_PAGES.find((p) => p.id === 'archived')!;
    expect(pageMatches(page, 'unarchive')).toBe(true);
  });

  test('Unarchive opens the same Task as Finished without sending a prompt', async () => {
    const { user, mock } = await openArchived();
    await user.click(screen.getByRole('button', { name: 'Unarchive Pin GitHub Actions to Node 24' }));
    await waitFor(() => expect(window.location.hash).toBe('#task=t12'));
    const side = await sidebar();
    // At rest, a row has no word for its state.
    await side.findByRole('button', { name: /^Pin GitHub Actions to Node 24/ });
    expect(await screen.findByRole('group', { name: /^State: Finished/ })).toBeTruthy();
    expect(screen.queryByText('This thread is read-only.')).toBeNull();
    expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveProperty('disabled', false);
    expect(mock.received).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Settings', exact: true }));
    // Settings opens on the page that was open last.
    const list = within(await screen.findByRole('list', { name: 'Archived threads' }));
    expect(list.queryByRole('button', { name: 'Pin GitHub Actions to Node 24' })).toBeNull();
  });

  test('the filter finds a thread by its name, and keeps its words while another page is open', async () => {
    const state = data.seed();
    const base = state.tasks.find((t) => t.id === 't13')!;
    for (let i = 0; i < 9; i++)
      state.tasks.push({
        ...base,
        id: `x${i}`,
        name: `Old chore ${i}`,
        title: '',
        archived_at: new Date(Date.now() - (10 + i) * 86400000).toISOString(),
      });
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user, list } = await openArchived();
    expect(titles(list)).toHaveLength(11);
    const filter = screen.getByRole('searchbox', { name: 'Filter archived threads' });
    await user.type(filter, 'Atom');
    await waitFor(() => expect(titles(list)).toHaveLength(1));
    expect(screen.getByRole('heading', { name: '1 of 11 threads' })).toBeTruthy();
    await toPage(user, 'Features');
    await toPage(user, 'Archived threads');
    const again = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Filter archived threads' });
    expect(again.value).toBe('Atom');
    await user.clear(again);
    await user.type(again, 'zzzz');
    expect(await screen.findByText('No archived threads match “zzzz”.')).toBeTruthy();
  });

  test('the sidebar has no Archived shelf, and its search still finds an archived Task', async () => {
    const { user } = renderApp();
    const side = await sidebar();
    expect(side.queryByRole('button', { name: /^Archived/ })).toBeNull();
    expect(side.queryByRole('button', { name: /Pin GitHub Actions to Node 24/ })).toBeNull();
    const { box, dialog } = await openSearch(user);
    await user.type(box, 'Node 24');
    const found = await dialog.findByRole('list', { name: 'Matching threads' });
    // One thread; the group that names the state holds it.
    expect(found.querySelectorAll('[data-key]')).toHaveLength(1);
    await user.click(dialog.getByRole('button', { name: /Pin GitHub Actions to Node 24/ }));
    await waitFor(() => expect(window.location.hash).toBe('#task=t12'));
  });
});
