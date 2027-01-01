// Presses that stopped an agent or lost what the owner wrote (the review of 2026-12-31). The browser has the same cases in e2e/loss.spec.ts.
import { screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { composer, openTask, renderApp, sidebar, taskRow, withUam } from './render';

const box = () => within(composer().form!);

test('ArrowUp in an answer loads no old message', async () => {
  const { user, mock } = await openTask('t17');
  await user.click(composer());
  await user.keyboard('{ArrowUp}');
  expect(composer().value).toBe('');
  expect(mock.received).toEqual([]);
});

test('a press on a choice sends the choice and keeps the typed text in the field', async () => {
  const { user, mock } = await openTask('t17');
  await user.type(composer(), 'my own answer');
  await user.click(box().getByRole('button', { name: 'yarn' }));
  await waitFor(() => expect(mock.received).toHaveLength(1));
  expect(mock.received[0].body).toEqual({ answers: [['yarn']] });
  await waitFor(() => expect(box().queryByRole('button', { name: 'Decline' })).toBeNull());
  expect(composer().value).toBe('my own answer');
});

test('a Thread with a name of the wrong form is one row that still opens; the others stay', async () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  const state = data.seed();
  state.tasks.find((t) => t.id === 't4')!.name = {} as string;
  vi.spyOn(data, 'seed').mockReturnValue(state);
  renderApp('#task=t3');
  await sidebar();
  await waitFor(() => expect(taskRow('t4')?.textContent).toContain('Name not readable'));
  expect(taskRow('t3')?.textContent).toContain('Doctor');
  expect(screen.queryByText(withUam('UAM cannot draw this page'))).toBeNull();
  quiet.mockRestore();
});
