import { screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { api, DEFAULT_COMMIT_PROMPT, DEFAULT_MR_PROMPT } from '../../src/api';
import { checked } from './render';
import { openSettings, savedSettings, setting, toPage } from './settings-page';

const watch = () => {
  const save = vi.spyOn(api, 'updateWebSettings');
  onTestFinished(() => save.mockRestore());
  return save;
};

test.each([
  { title: 'Commit messages', fallback: DEFAULT_COMMIT_PROMPT, key: 'commit_prompt' },
  { title: 'Pull and merge requests', fallback: DEFAULT_MR_PROMPT, key: 'gitlab_mr_prompt' },
])('$title: the form opens under its row, shows the default until saved, and resets to it', async (row) => {
  const save = watch();
  const { user, page } = await openSettings('Git and pipelines');
  expect(page.queryByRole('textbox', { name: row.title })).toBeNull();
  const change = page.getByRole('button', { name: `Change ${row.title}` });
  await user.click(change);
  const form = within(page.getByRole('form', { name: row.title }));
  const field = form.getByRole<HTMLTextAreaElement>('textbox', { name: row.title });
  expect(field.value).toBe('');
  expect(field.placeholder).toBe(row.fallback);
  expect(form.queryByRole('button', { name: 'Reset to default' })).toBeNull();
  await user.type(field, '  Be brief.  ');
  await user.click(form.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({ [row.key]: 'Be brief.' }));
  // Saved, the form closes and the row shows its first line.
  await waitFor(() => expect(page.queryByRole('form', { name: row.title })).toBeNull());
  expect(page.getByText('Be brief.')).toBeTruthy();
  await user.click(change);
  await user.click(page.getByRole('button', { name: 'Reset to default' }));
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({ [row.key]: '' }));
  await waitFor(() => expect(page.queryByText('Be brief.')).toBeNull());
});

test('the co-author name appears once the switch is on, and an empty one leaves it to Copilot', async () => {
  const save = watch();
  const { user, page } = await openSettings('Git and pipelines');
  const toggle = page.getByRole('switch', { name: 'Co-author' });
  expect(checked(toggle)).toBe('false');
  expect(page.queryByRole('textbox', { name: 'Co-author name' })).toBeNull();
  await user.click(toggle);
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({ coauthor: { enabled: true, name: '' } }));
  const name = await page.findByRole<HTMLInputElement>('textbox', { name: 'Co-author name' });
  await user.type(name, ' Ada <ada@example.com> ');
  await user.click(within(name.closest('form')!).getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(save).toHaveBeenLastCalledWith({ coauthor: { enabled: true, name: 'Ada <ada@example.com>' } }),
  );
  await waitFor(() => expect(name.value).toBe('Ada <ada@example.com>'));
  await user.click(toggle);
  await waitFor(() =>
    expect(save).toHaveBeenLastCalledWith({ coauthor: { enabled: false, name: 'Ada <ada@example.com>' } }),
  );
  await waitFor(() => expect(page.queryByRole('textbox', { name: 'Co-author name' })).toBeNull());
});

test('the co-author switch goes back to off when turning it on fails, with a name kept from before', async () => {
  // The service leaves `enabled` out while it is off.
  savedSettings({ coauthor: { name: 'Ada' } });
  const save = watch().mockRejectedValueOnce(new Error('no room'));
  const { user, page } = await openSettings('Git and pipelines');
  const toggle = page.getByRole('switch', { name: 'Co-author' });
  expect(checked(toggle)).toBe('false');
  await user.click(toggle);
  await waitFor(() => expect(save).toHaveBeenCalledWith({ coauthor: { name: 'Ada', enabled: true } }));
  expect(await within(setting('git-coauthor')).findByText('Not saved. no room')).toBeTruthy();
  expect(checked(toggle)).toBe('false');
});

test('a refused text stays in the form, also while another page is open; saved, a later change of the service shows', async () => {
  savedSettings({ commit_prompt: 'Initial' });
  const save = watch().mockRejectedValueOnce(new Error('no room'));
  const { user, page } = await openSettings('Git and pipelines');
  const field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Commit messages' });
  await user.click(page.getByRole('button', { name: 'Change Commit messages' }));
  await user.clear(field());
  await user.type(field(), 'Draft v2');
  await user.click(page.getByRole('button', { name: 'Save' }));
  expect(await page.findByText('Not saved. no room')).toBeTruthy();
  expect(field().value).toBe('Draft v2');
  // Another page and back: nothing of it is lost.
  await toPage(user, 'Models');
  const git = await toPage(user, 'Git and pipelines');
  expect(field().value).toBe('Draft v2');
  await user.click(within(git.getByRole('form', { name: 'Commit messages' })).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(git.queryByRole('form', { name: 'Commit messages' })).toBeNull());
  expect(git.getByText('Draft v2')).toBeTruthy();
  save.mockRestore();
  await api.updateWebSettings({ commit_prompt: 'Changed in another window' });
  expect(await git.findByText('Changed in another window')).toBeTruthy();
});
