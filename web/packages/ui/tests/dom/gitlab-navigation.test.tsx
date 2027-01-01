import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { firstLine, openerOf } from './details';
import { openMenu, openTask, renderApp } from './render';

afterEach(() => vi.restoreAllMocks());

test('the Thread header has no GitLab button or menu item; GitLab opens from the conversation', async () => {
  const read = vi
    .spyOn(api, 'gitlabPipeline')
    .mockResolvedValue({ supported: true, auto_investigate: false, can_investigate: false });
  const { user } = renderApp('?gitidle#task=t3');
  const header = (await screen.findByRole('heading', { level: 1 })).closest('header')!;
  expect(within(header).queryByRole('button', { name: /GitLab/ })).toBeNull();
  const menu = await openMenu(user, 'Thread actions');
  expect(menu.queryByRole('menuitem', { name: /GitLab/ })).toBeNull();
  // The conversation's own origin read (useGitLabOrigin) alone: the header reads nothing.
  expect(read).toHaveBeenCalledTimes(1);
});

test('a narrow header folds no GitLab item into the menu either', async () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.tagName === 'HEADER' ? 520 : 0;
  });
  const { user } = renderApp('?gitidle#task=t3');
  await screen.findByRole('region', { name: 'Conversation' });
  const menu = await openMenu(user, 'Thread actions');
  expect(menu.getByRole('menuitem', { name: 'Rename' })).toBeTruthy();
  expect(menu.queryByRole('menuitem', { name: /GitLab/ })).toBeNull();
});

test("a reply's GitLab items are direct links to GitLab in a new tab; no side panel opens", async () => {
  const { user } = await openTask('t20');
  // The turn's GitLab items are in the details its end line opens.
  await waitFor(() => expect(firstLine()).toBeTruthy());
  await user.click(openerOf(firstLine()));
  const strip = within(await screen.findByRole('group', { name: 'GitLab items in this turn' }));
  const link = strip.getByRole('link', { name: '!42' });
  expect(link.getAttribute('href')).toBe('https://gitlab.example.com/group/repo/-/merge_requests/42');
  expect(link.getAttribute('target')).toBe('_blank');
  expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  link.addEventListener('click', (e) => e.preventDefault());
  await user.click(link);
  expect(screen.queryByRole('complementary', { name: 'GitLab' })).toBeNull();
});
