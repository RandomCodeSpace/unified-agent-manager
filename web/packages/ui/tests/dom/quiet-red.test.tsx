// On the page a destructive button is red only inside its confirm step; before, it looks as the buttons beside it. Stop
// for a running turn is the one exception (composer.test.tsx). In a menu, where it stands directly below the others,
// Delete is red and has a line before it.
import { screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import { isBehind, isRed, weightOf } from './look';
import { openMenu, openTask } from './render';
import { openSettings, toPage, toList } from './settings-page';

/** What the red buttons on screen say. */
const redButtons = () =>
  screen
    .getAllByRole('button')
    .filter((b) => isRed(b) && !isBehind(b) && !b.closest('nav'))
    .map((b) => b.getAttribute('aria-label') ?? b.textContent);

test('Permissions: a button that removes, unlinks or signs out is not red until its question', async () => {
  const { user } = await openSettings('Accounts', '?mismatch=1');
  await api.updateWebSettings({
    trusted_domains: ['cdn.example.com'],
    output_styles: [{ name: 'Terse', text: 'Be brief.' }],
    commit_prompt: 'Short.',
  });
  for (const [page, name] of [
    ['Accounts', 'Sign out…'],
    ['Accounts', 'Change account…'],
    ['Projects and worktrees', /^Remove worktree /],
    ['Models', /^Remove openrouter/],
    ['New threads', 'Remove Terse'],
    ['Access', 'Remove cdn.example.com'],
  ] as const) {
    await toPage(user, page);
    if (page === 'Access') await toList(user, 'Trusted domains');
    await waitFor(() => expect(screen.getAllByRole('button', { name }).length).toBeGreaterThan(0));
    expect(redButtons(), page).toEqual([]);
    expect(new Set(screen.getAllByRole('button', { name }).map(weightOf)), `${name}`).toEqual(new Set(['neutral']));
  }
  await toPage(user, 'Accounts');
  await user.click(await screen.findByRole('button', { name: 'Sign out…' }));
  expect(redButtons()).toEqual(['Sign out']);
});

test('Permissions: Log out, Sign out all others and Make a new token are quiet until their question', async () => {
  vi.spyOn(api, 'auth').mockResolvedValue({ authenticated: true, required: true });
  onTestFinished(() => void vi.restoreAllMocks());
  const { user } = await openSettings('Access');
  for (const name of ['Log out', 'Sign out all others…', 'Make a new token…']) {
    const button = await screen.findByRole('button', { name });
    expect([isRed(button), weightOf(button)], name).toEqual([false, 'neutral']);
  }
  await user.click(screen.getByRole('button', { name: 'Sign out all others…' }));
  expect(redButtons()).toHaveLength(1);
});

test('a menu’s Delete is the only red entry and has a line before it; its confirm step is red too', async () => {
  const { user } = await openSettings('Archived threads');
  const menu = await openMenu(user, 'More actions for Pin GitHub Actions to Node 24');
  const remove = menu.getByRole('menuitem', { name: 'Delete' });
  expect(menu.getAllByRole('menuitem').filter(isRed)).toEqual([remove]);
  expect(remove.previousElementSibling?.getAttribute('role')).toBe('separator');
  await user.click(remove);
  const confirm = within(await screen.findByRole('alertdialog'));
  expect(isRed(confirm.getByRole('button', { name: 'Delete thread' }))).toBe(true);
});

test('Clear and a waiting message’s Cancel are quiet; the confirm step is red', async () => {
  const { user } = await openTask('t1');
  expect(isRed(screen.getByRole('button', { name: 'Clear' }))).toBe(false);
  await user.click(screen.getByRole('button', { name: '1 waiting' }));
  expect(isRed(await screen.findByRole('button', { name: /^Cancel waiting message/ }))).toBe(false);
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'Clear' }));
  const confirm = within(await screen.findByRole('alertdialog'));
  expect(isRed(confirm.getByRole('button', { name: 'Clear all' }))).toBe(true);
});
