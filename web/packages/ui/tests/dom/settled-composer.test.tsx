// A settled thread keeps its message box: what is sent from it reopens the thread with the message, in one step.
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { ApiError, api } from '../../src/api';
import { DRAFT_DELAY } from '../../src/components/composer/shared';
import { draftKey } from '../../src/lib/drafts';
import { composer, openTask } from './render';

/** A settled thread of the mock. */
const SETTLED = 't11';
const reopen = () => screen.queryByRole('button', { name: 'Reopen' });
const sendButton = () => screen.getByRole('button', { name: /^Send\b/ });

test('typing keeps a settled thread settled, and Send reopens it with the message', async () => {
  const { user, mock } = await openTask(SETTLED);
  expect(composer().placeholder).toBe('Write to reopen this thread');
  const fetch = vi.spyOn(window, 'fetch');
  onTestFinished(() => fetch.mockRestore());
  const written = () => fetch.mock.calls.filter(([, init]) => init?.method && init.method !== 'GET');
  await user.type(composer(), 'One more thing');
  await waitFor(() => expect(localStorage.getItem(draftKey(SETTLED))).toContain('One more thing'), {
    timeout: DRAFT_DELAY + 2000,
  });
  expect(reopen()).not.toBeNull();
  expect(written()).toEqual([]);

  await user.keyboard('{Enter}');
  await waitFor(() => expect(reopen()).toBeNull());
  // One request, which says both.
  expect(written()).toHaveLength(1);
  expect(mock.received.at(-1)).toMatchObject({
    route: 'prompt',
    session: SETTLED,
    body: { text: 'One more thing', reopen: true },
  });
  await waitFor(() => expect(composer().value).toBe(''));
  expect(localStorage.getItem(draftKey(SETTLED))).toBeNull();
  // The next one goes to an open thread.
  await waitFor(() => expect(composer().placeholder).not.toBe('Write to reopen this thread'));
});

test('a refused message stays in the box with the reason, and the thread stays settled', async () => {
  const { user } = await openTask(SETTLED);
  const prompt = vi
    .spyOn(api, 'prompt')
    .mockRejectedValueOnce(new ApiError(409, "could not restore this thread's worktree: its branch is gone"));
  onTestFinished(() => prompt.mockRestore());
  await user.type(composer(), 'Go on{Enter}');
  expect(await screen.findByText(/could not restore this thread's worktree: its branch is gone/)).toBeTruthy();
  expect(composer().value).toBe('Go on');
  expect(composer().disabled).toBe(false);
  expect(reopen()).not.toBeNull();
});

test('a command and a side question wait for an open thread, and say so', async () => {
  const { user } = await openTask(SETTLED);
  const commands = vi.spyOn(api, 'commands');
  const prompt = vi.spyOn(api, 'prompt');
  onTestFinished(() => {
    commands.mockRestore();
    prompt.mockRestore();
  });
  for (const text of ['/btw why this way?', '/review']) {
    fireEvent.change(composer(), { target: { value: text, selectionStart: text.length } });
    expect(sendButton().getAttribute('aria-label')).toBe('Send. Reopen the thread first to run a command');
    await user.type(composer(), '{Enter}');
  }
  expect(screen.queryByRole('listbox')).toBeNull();
  expect(commands).not.toHaveBeenCalled();
  expect(prompt).not.toHaveBeenCalled();
  expect(reopen()).not.toBeNull();
});

test('an archived thread has no box', async () => {
  const { mock } = await openTask(SETTLED);
  expect(mock).toBeTruthy();
  window.location.hash = '#task=t12';
  await screen.findByRole('button', { name: 'Unarchive' });
  expect(composer()).toBeNull();
});
