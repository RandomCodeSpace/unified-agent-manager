// A thread with a message typed and not sent has a quiet pencil on its row; its state stays beside it.
import { screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { DRAFT_DELAY } from '../../src/components/composer/shared';
import { draftKey } from '../../src/lib/drafts';
import { composer, openSearch, openTask, sidebar } from './render';

// Which rows were drawn: each builds its menu items once per render.
const drawn = vi.hoisted(() => [] as string[]);
vi.mock('../../src/components/taskActions', async (original) => {
  const actual = await original<typeof import('../../src/components/taskActions')>();
  return {
    ...actual,
    taskMenuItems: (...args: Parameters<typeof actual.taskMenuItems>) => {
      if (args[2] === 'row') drawn.push(args[0].id);
      return actual.taskMenuItems(...args);
    },
  };
});

const stored = (id: string) => localStorage.getItem(draftKey(id)) ?? '';
const row = async (name: RegExp) => (await sidebar()).getAllByRole('button', { name })[0];

test('a thread left with a draft is marked in the sidebar until the draft goes, and typing draws no row', async () => {
  const { user } = await openTask('t8');
  await row(/Accessibility pass/);
  drawn.length = 0;
  await user.type(composer(), 'Not sent');
  await waitFor(() => expect(stored('t8')).toContain('Not sent'), { timeout: DRAFT_DELAY + 2000 });
  expect(drawn).toEqual([]);
  // The open thread shows its box: no mark.
  expect(document.querySelector('[data-draft-mark]')).toBeNull();

  await user.click(await row(/Bump dependencies/));
  expect(drawn).toContain('t8');
  const marked = await row(/Accessibility pass.*, Draft/);
  expect(within(marked).getByText(', Draft').classList.contains('sr-only')).toBe(true);
  expect(document.querySelectorAll('[data-draft-mark]')).toHaveLength(1);

  await user.click(marked);
  await waitFor(() => expect(composer().value).toBe('Not sent'));
  expect(document.querySelector('[data-draft-mark]')).toBeNull();
  await user.clear(composer());
  await user.click(await row(/Bump dependencies/));
  await waitFor(() => expect(stored('t8')).toBe(''));
  expect(document.querySelector('[data-draft-mark]')).toBeNull();
});

test('the mark stands beside a state that waits for the owner, also from another tab', async () => {
  // Tidy zsh startup, which waits for a permission.
  const waiting = 't6';
  const draft = (text: string) => localStorage.setItem(draftKey(waiting), JSON.stringify({ text }));
  draft('later');
  await openTask('t8');
  const mark = (await screen.findByText(', Draft')).closest<HTMLElement>('[data-task-row]')!;
  expect(mark.dataset.taskRow).toBe(waiting);
  expect(within(mark).getByText('Needs permission')).toBeTruthy();
  localStorage.removeItem(draftKey(waiting));
  window.dispatchEvent(new StorageEvent('storage', { key: draftKey(waiting) }));
  await waitFor(() => expect(document.querySelector('[data-draft-mark]')).toBeNull());
});

test('an archived thread that Search finds has no mark: it has no box for the draft', async () => {
  // Node 24 upgrade, archived; Bump dependencies, active.
  for (const id of ['t12', 't10']) localStorage.setItem(draftKey(id), JSON.stringify({ text: 'later' }));
  const { user } = await openTask('t8');
  const { box, dialog } = await openSearch(user);
  await user.type(box, 'node 24');
  const [found] = await dialog.findAllByRole('button', { name: /Node 24/ });
  expect(found.querySelector('[data-draft-mark]')).toBeNull();
  await user.clear(box);
  await user.type(box, 'bump dep');
  const [active] = await dialog.findAllByRole('button', { name: /Bump dependencies/ });
  expect(active.querySelector('[data-draft-mark]')).not.toBeNull();
});
