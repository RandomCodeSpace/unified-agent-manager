// An open Thought row in a turn's steps stays open in this tab, the way the Thinking row does:
// through a reload and a Thread switch (session storage).
import { cleanup, waitFor } from '@testing-library/react';
import { expect, test } from 'vitest';
import { firstLine, openerOf, stepsIn, titleOf } from './details';
import { openTask, type User } from './render';
import { onScreen } from './look';

const thought = () => openerOf(stepsIn().find((step) => titleOf(step).startsWith('Thought'))!);

/** Opens the first turn's steps on t3 when they are closed, and returns its Thought row. */
async function thoughtRow(user: User) {
  await waitFor(() => expect(firstLine()).toBeTruthy());
  const head = openerOf(firstLine());
  if (head.getAttribute('aria-expanded') !== 'true') await user.click(head);
  await waitFor(() => expect(head.getAttribute('aria-expanded')).toBe('true'));
  return thought();
}

const row = (id: string) => onScreen(`nav[aria-label="Threads"] [data-key="${id}"]`)[0]!;

test('an open Thought row stays open after a reload', async () => {
  const { user } = await openTask('t3');
  await user.click(await thoughtRow(user));
  await waitFor(() => expect(thought().getAttribute('aria-expanded')).toBe('true'));
  cleanup();
  const again = await openTask('t3');
  expect((await thoughtRow(again.user)).getAttribute('aria-expanded')).toBe('true');
  // Closing it is remembered too.
  await again.user.click(thought());
  await waitFor(() => expect(thought().getAttribute('aria-expanded')).toBe('false'));
  cleanup();
  const third = await openTask('t3');
  expect((await thoughtRow(third.user)).getAttribute('aria-expanded')).toBe('false');
});

test('an open Thought row stays open after switching to another Thread and back', async () => {
  const { user } = await openTask('t3');
  await user.click(await thoughtRow(user));
  await waitFor(() => expect(thought().getAttribute('aria-expanded')).toBe('true'));
  await user.click(row('t1'));
  await waitFor(() => expect(row('t1').getAttribute('aria-current')).toBe('true'));
  await user.click(row('t3'));
  await waitFor(() => expect(row('t3').getAttribute('aria-current')).toBe('true'));
  expect((await thoughtRow(user)).getAttribute('aria-expanded')).toBe('true');
});
