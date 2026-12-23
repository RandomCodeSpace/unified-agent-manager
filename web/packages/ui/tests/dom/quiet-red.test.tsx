// A destructive button is red only inside its confirm step. On the page, and in a menu, it looks as the buttons beside
// it. Stop for a running turn is the one exception (composer.test.tsx).
import { screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import { openMenu, openTask, renderApp } from './render';

const RED = /^(\[&_svg\]:)?(text-error|bg-error|bg-destructive)/;
const isRed = (el: Element) => el.className.split(/\s+/).some((c) => RED.test(c));
/** A button with a fill of its own at rest. */
const isFilled = (el: Element) => el.className.split(/\s+/).some((c) => c.startsWith('bg-'));

const openPage = (user: ReturnType<typeof renderApp>['user'], label: string) =>
  user.click(screen.getByRole('button', { name: label, exact: true }));
/** What the red buttons on screen say. */
const redButtons = () =>
  screen
    .getAllByRole('button')
    .filter(isRed)
    .map((b) => b.getAttribute('aria-label') ?? b.textContent);

test('Permissions: a button that removes, unlinks or signs out is not red until its confirm step', async () => {
  const { user } = renderApp('?mismatch=1#settings');
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  await api.updateWebSettings({
    trusted_domains: ['cdn.example.com'],
    output_styles: [{ name: 'Terse', text: 'Be brief.' }],
    commit_prompt: 'Short.',
  });
  for (const [label, name] of [
    ['GitHub Copilot', 'Sign out'],
    ['GitHub Copilot', 'Change account'],
    ['Projects & worktrees', /^Remove worktree /],
    ['Custom providers', /^Remove provider /],
    ['Output styles', 'Remove Terse'],
    ['UAM and access', 'Remove cdn.example.com'],
    ['Commits & pull requests', 'Reset to default'],
  ] as const) {
    await openPage(user, label);
    await waitFor(() => expect(screen.getAllByRole('button', { name }).length).toBeGreaterThan(0));
    expect(redButtons(), label).toEqual([]);
    expect(screen.getAllByRole('button', { name }).filter(isFilled), `${name}`).toEqual([]);
  }
  await openPage(user, 'GitHub Copilot');
  await user.click(await screen.findByRole('button', { name: 'Sign out' }));
  const confirm = within(await screen.findByRole('alertdialog'));
  expect(confirm.getAllByRole('button').filter(isRed)).toHaveLength(1);
});

test('Permissions: Log out, Sign out all other browsers and Make a new access token are quiet until their confirm step', async () => {
  vi.spyOn(api, 'auth').mockResolvedValue({ authenticated: true, required: true });
  onTestFinished(() => void vi.restoreAllMocks());
  const { user } = renderApp('#settings');
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  await openPage(user, 'UAM and access');
  for (const name of ['Log out', 'Sign out all other browsers', 'Make a new access token']) {
    const button = await screen.findByRole('button', { name });
    expect(isRed(button) || isFilled(button), name).toBe(false);
  }
  await user.click(screen.getByRole('button', { name: 'Sign out all other browsers' }));
  const confirm = within(await screen.findByRole('alertdialog'));
  expect(confirm.getAllByRole('button').filter(isRed)).toHaveLength(1);
});

test('a menu’s Delete is as quiet as the entries beside it; its confirm step is red', async () => {
  const { user } = renderApp('#settings');
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  await openPage(user, 'Archived');
  await screen.findByRole('list', { name: 'Archived threads' });
  const menu = await openMenu(user, 'Actions for Pin GitHub Actions to Node 24');
  expect(menu.getAllByRole('menuitem').filter(isRed)).toEqual([]);
  await user.click(menu.getByRole('menuitem', { name: 'Delete' }));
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
