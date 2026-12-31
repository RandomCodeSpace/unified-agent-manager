// Presses that stopped an agent or lost what the owner wrote (the review of 2026-12-31). The browser has the same cases in e2e/loss.spec.ts.
import { screen, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { ARRIVAL_GUARD_MS } from '../../src/lib/arrivalGuard';
import { checked, composer, openTask, renderApp, sidebar, taskRow, withUam } from './render';

const readIt = () => new Promise((r) => setTimeout(r, ARRIVAL_GUARD_MS + 50));
const box = () => within(composer().form!);

test('ArrowUp in an answer loads no old message, and the recommended choice stays', async () => {
  const { user } = await openTask('t17');
  const before = box()
    .getAllByRole('radio')
    .map((radio) => checked(radio));
  await user.click(composer());
  await user.keyboard('{ArrowUp}');
  expect(composer().value).toBe('');
  expect(
    box()
      .getAllByRole('radio')
      .map((radio) => checked(radio)),
  ).toEqual(before);
});

test('a choice keeps the typed answer, the last one of the two is sent, and a deleted text gives the choice back', async () => {
  const { user, mock } = await openTask('t17');
  const [first, second] = box().getAllByRole('radio');
  await user.click(second);
  await user.type(composer(), 'my own answer');
  expect(checked(second)).toBe('false');
  await user.clear(composer());
  expect(checked(second)).toBe('true');
  await user.type(composer(), 'my own answer');
  await user.click(first);
  expect(composer().value).toBe('my own answer');
  expect(checked(first)).toBe('true');
  expect(box().getByText('Your text stays here. The choice above is sent, not the text.')).toBeTruthy();
  await user.type(composer(), ', longer');
  expect(checked(first)).toBe('false');
  await readIt();
  await user.click(box().getByRole('button', { name: 'Answer' }));
  await waitFor(() => expect(mock.received).toHaveLength(1));
  expect(mock.received[0].body).toEqual({ answers: [['my own answer, longer']] });
});

test('a Thread that cannot be drawn is one row that still opens; the others stay', async () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  const state = data.seed();
  state.tasks.find((t) => t.id === 't4')!.name = {} as string;
  vi.spyOn(data, 'seed').mockReturnValue(state);
  renderApp('#task=t3');
  await sidebar();
  await waitFor(() => expect(taskRow('t4')?.textContent).toContain('This thread could not be shown'));
  expect(taskRow('t3')?.textContent).toContain('Doctor');
  expect(screen.queryByText(withUam('UAM could not show this page'))).toBeNull();
  quiet.mockRestore();
});
