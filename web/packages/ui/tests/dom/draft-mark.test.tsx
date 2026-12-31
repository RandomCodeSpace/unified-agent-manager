// A thread with a message typed and not sent has a quiet pencil on its row; its state stays beside it.
import { screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { DRAFT_DELAY } from '../../src/components/composer/shared';
import { draftKey } from '../../src/lib/drafts';
import { composer, openSearch, openTask, sidebar } from './render';
import { made } from './rowsMade';

vi.mock('../../src/components/sidebar/items', async (original) =>
  (await import('./rowsMade')).watched(await original()),
);

const stored = (id: string) => localStorage.getItem(draftKey(id)) ?? '';
const row = async (name: RegExp) => (await sidebar()).getAllByRole('button', { name })[0];
/** The rows with the mark. */
const marked = () =>
  screen
    .queryAllByRole('img', { name: /\bDraft\b/ })
    .map((mark) => mark.closest<HTMLElement>('[data-key]')!.dataset.key);

test('a thread left with a draft is marked in the sidebar until the draft goes, and typing draws no row', async () => {
  const { user } = await openTask('t8');
  await row(/Accessibility pass/);
  made.length = 0;
  await user.type(composer(), 'Not sent');
  await waitFor(() => expect(stored('t8')).toContain('Not sent'), { timeout: DRAFT_DELAY + 2000 });
  expect(made).toEqual([]);
  // The open thread shows its box: no mark.
  expect(marked()).toEqual([]);

  await user.click(await row(/Bump dependencies/));
  expect(made).toContain('t8');
  await waitFor(() => expect(marked()).toEqual(['t8']));

  await user.click(await row(/Accessibility pass.* Draft/));
  await waitFor(() => expect(composer().value).toBe('Not sent'));
  expect(marked()).toEqual([]);
  await user.clear(composer());
  await user.click(await row(/Bump dependencies/));
  await waitFor(() => expect(stored('t8')).toBe(''));
  expect(marked()).toEqual([]);
});

test('the mark stands beside a state that waits for the owner, also from another tab', async () => {
  // Tidy zsh startup, which waits for a permission.
  const waiting = 't6';
  const draft = (text: string) => localStorage.setItem(draftKey(waiting), JSON.stringify({ text }));
  draft('later');
  await openTask('t8');
  await waitFor(() => expect(marked()).toEqual([waiting]));
  expect(await row(/^Tidy zsh startup Needs permission, .* Draft/)).toBeTruthy();
  localStorage.removeItem(draftKey(waiting));
  window.dispatchEvent(new StorageEvent('storage', { key: draftKey(waiting) }));
  await waitFor(() => expect(marked()).toEqual([]));
});

test('an archived thread that Search finds has no mark: it has no box for the draft', async () => {
  // Node 24 upgrade, archived; Bump dependencies, active.
  for (const id of ['t12', 't10']) localStorage.setItem(draftKey(id), JSON.stringify({ text: 'later' }));
  const { user } = await openTask('t8');
  const { box, dialog } = await openSearch(user);
  await user.type(box, 'node 24');
  const [found] = await dialog.findAllByRole('button', { name: /Node 24/ });
  expect(within(found).queryByRole('img', { name: /Draft/ })).toBeNull();
  await user.clear(box);
  await user.type(box, 'bump dep');
  const [active] = await dialog.findAllByRole('button', { name: /Bump dependencies/ });
  expect(within(active).getByRole('img', { name: /Draft/ })).toBeTruthy();
});
