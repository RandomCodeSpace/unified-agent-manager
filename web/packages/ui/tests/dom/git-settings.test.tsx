import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { api, DEFAULT_COMMIT_PROMPT, DEFAULT_MR_PROMPT, type Settings } from '../../src/api';
import { GitSettings } from '../../src/components/settings/git';
import { renderApp } from './render';

async function openPage() {
  const { user } = renderApp('#settings');
  const rail = within(await screen.findByRole('navigation', { name: 'Settings sections' }));
  await user.click(rail.getByRole('button', { name: 'Commits & pull requests' }));
  return user;
}

test.each([
  { name: 'Commit messages', fallback: DEFAULT_COMMIT_PROMPT, key: 'commit_prompt' },
  { name: 'Pull and merge requests', fallback: DEFAULT_MR_PROMPT, key: 'gitlab_mr_prompt' },
])('$name instructions show the default until saved, and reset to it', async ({ name, fallback, key }) => {
  const save = vi.spyOn(api, 'updateWebSettings');
  try {
    const user = await openPage();
    const prompt = await screen.findByRole<HTMLTextAreaElement>('textbox', { name });
    expect(prompt.value).toBe('');
    expect(prompt.placeholder).toBe(fallback);
    const form = within(prompt.closest('form')!);
    await user.type(prompt, '  Be brief.  ');
    await user.click(form.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ [key]: 'Be brief.' }));
    const reset = form.getByRole('button', { name: 'Reset to default' });
    await waitFor(() =>
      expect(reset.hasAttribute('disabled') || reset.getAttribute('aria-disabled') === 'true').toBe(false),
    );
    await user.click(reset);
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ [key]: '' }));
    await waitFor(() => expect(prompt.value).toBe(''));
  } finally {
    save.mockRestore();
  }
});

test('the co-author name appears once the switch is on, and an empty one leaves it to Copilot', async () => {
  const save = vi.spyOn(api, 'updateWebSettings');
  try {
    const user = await openPage();
    const toggle = await screen.findByRole('switch', { name: 'Co-author' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByRole('textbox', { name: 'Co-author name' })).toBeNull();
    await user.click(toggle);
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({ coauthor: { enabled: true, name: '' } }));
    const name = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Co-author name' });
    await waitFor(() => expect(name.readOnly).toBe(false));
    await user.type(name, ' Ada <ada@example.com> ');
    await user.click(within(name.closest('form')!).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith({ coauthor: { enabled: true, name: 'Ada <ada@example.com>' } }),
    );
    await waitFor(() => expect(toggle.hasAttribute('data-disabled')).toBe(false));
    await user.click(toggle);
    await waitFor(() =>
      expect(save).toHaveBeenLastCalledWith({ coauthor: { enabled: false, name: 'Ada <ada@example.com>' } }),
    );
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Co-author name' })).toBeNull());
  } finally {
    save.mockRestore();
  }
});

test('the co-author switch stays off when turning it on fails, with a name kept from before', async () => {
  // The service leaves `enabled` out while it is off.
  const onSave = vi.fn(() => Promise.reject(new Error('not saved')).catch(() => undefined));
  const user = userEvent.setup();
  render(<GitSettings settings={{ coauthor: { name: 'Ada' } } as Settings} saving={false} onSave={onSave} />);
  const toggle = screen.getByRole('switch', { name: 'Co-author' });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  await user.click(toggle);
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ coauthor: { name: 'Ada', enabled: true } }));
  expect(toggle.getAttribute('aria-checked')).toBe('false');
});

test('saved drafts clear after a successful save so later server updates show, while failures keep edits and never mask a failed reset', async () => {
  const user = userEvent.setup();
  const onSave = vi
    .fn()
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true)
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);
  const base = { commit_prompt: 'Initial', coauthor: { enabled: true, name: 'Ada <ada@example.com>' } } as Settings;
  const { rerender } = render(<GitSettings settings={base} saving={false} onSave={onSave} />);

  const commit = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Commit messages' });
  const commitForm = within(commit.closest('form')!);

  // Failed save keeps the user's draft for retry.
  await user.clear(commit);
  await user.type(commit, 'Draft v2');
  await user.click(commitForm.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  expect(commit.value).toBe('Draft v2');

  // Successful save clears the local draft so subsequent server updates (e.g. SSE) are not masked.
  await user.click(commitForm.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2));
  rerender(<GitSettings settings={{ ...base, commit_prompt: 'Updated elsewhere' }} saving={false} onSave={onSave} />);
  expect(commit.value).toBe('Updated elsewhere');

  // Failed Reset to default restores the saved value instead of masking the failure with an empty draft.
  await user.click(commitForm.getByRole('button', { name: 'Reset to default' }));
  await waitFor(() => expect(onSave).toHaveBeenLastCalledWith({ commit_prompt: '' }));
  expect(commit.value).toBe('Updated elsewhere');

  // Co-author name also clears its local draft on successful save.
  const coauthor = screen.getByRole<HTMLInputElement>('textbox', { name: 'Co-author name' });
  await user.clear(coauthor);
  await user.type(coauthor, 'Grace <grace@example.com>');
  await user.click(within(coauthor.closest('form')!).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(onSave).toHaveBeenCalledTimes(4));
  rerender(
    <GitSettings
      settings={{ ...base, commit_prompt: 'Updated elsewhere', coauthor: { enabled: true, name: 'Remote Coauthor' } }}
      saving={false}
      onSave={onSave}
    />,
  );
  expect(coauthor.value).toBe('Remote Coauthor');
});
