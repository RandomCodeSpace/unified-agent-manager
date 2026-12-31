// Threads from before the agent cards were removed (2026-12-24): the call that drew one, and the owner's press of its button.
import { screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import type { Item } from '../../src/api';
import { parseCardPress } from '../../src/lib/cardPress';
import * as data from '../../src/mock/data';
import { log, openTask } from './render';
import { titleOf } from './details';

const PRESS =
  '[uam_surface action] {"version":"1.0","action":{"name":"run","surfaceId":"load","sourceComponentId":"run","timestamp":"2026-11-13T18:20:00Z","label":"Run","title":"Load test","context":{"users":250,"env":["staging","canary"],"traces":false,"note":""},"fields":{"users":"Concurrent users","traces":"Record traces","env":" "}}}';

function oldThread(items: (time: string) => Item[]) {
  const state = data.seed();
  const task = state.tasks.find((t) => t.id === 't-chart')!;
  task.items = items(task.updated_at);
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  return task;
}

test('an old card is a line in the steps of its turn, without an error', async () => {
  const task = oldThread((time) => [
    { id: 'ask', kind: 'user', time, text: 'Set up a load test I can tune.' },
    {
      id: 'draw',
      kind: 'tool',
      time,
      tool: { name: 'uam_surface', title: 'uam_surface', status: 'completed', has_input: true, has_output: true },
    },
    { id: 'said', kind: 'assistant', time, text: 'Set the load and press Run.' },
  ]);
  const { user } = await openTask(task.id);
  await log().findByText('Set the load and press Run.');
  expect(log().queryByText('Card')).toBeNull();
  await user.click(log().getByRole('button', { name: /this turn's details$/ }));
  const row = (await log().findByText('Card')).closest('button')!;
  expect(titleOf(row.closest('.nd-work')!).trim()).toBe('UAM Card');
  expect(screen.queryByRole('alert')).toBeNull();
});

test('an old button press reads as the button, its card and what it sent, and copies as the model got it', async () => {
  const task = oldThread((time) => [
    { id: 'press', kind: 'user', time, text: PRESS },
    { id: 'said', kind: 'assistant', time, text: 'The load test runs.' },
  ]);
  const { user } = await openTask(task.id);
  const chip = await log().findByRole('article', { name: 'Your message' });
  expect(within(chip).getByText(/^Pressed/).textContent).toBe('Pressed Run · Load test');
  const rows = [...chip.querySelectorAll('dt')].map((dt) => `${dt.textContent}=${dt.nextElementSibling!.textContent}`);
  expect(rows).toEqual(['Concurrent users=250', 'env=staging, canary', 'Record traces=false', 'note=—']);
  expect(log().queryByText(/uam_surface action/)).toBeNull();
  const message = within(chip.closest<HTMLElement>('[data-history-anchor]')!);
  // It was never typed, so it cannot be edited.
  expect(message.queryByRole('button', { name: /^Edit message/ })).toBeNull();
  await user.click(message.getByRole('button', { name: 'Copy message' }));
  await waitFor(async () => expect(await navigator.clipboard.readText()).toBe(PRESS));
});

test('a press from before uam wrote its words shows the action name; any other text is no press', () => {
  const press = (action: unknown) =>
    parseCardPress(`[uam_surface action] ${JSON.stringify({ version: '1.0', action })}`);
  expect(press({ name: 'approve', context: { releaseAt: '2026-11-20', plan: { days: 2 }, by: null } })).toEqual({
    button: 'approve',
    card: '',
    values: [
      { label: 'releaseAt', value: '2026-11-20' },
      { label: 'plan', value: '{"days":2}' },
      { label: 'by', value: '—' },
    ],
  });
  expect(press({ name: 'retry' })).toEqual({ button: 'retry', card: '', values: [] });
  expect(press({ context: {} })).toBeNull();
  expect(press(null)).toBeNull();
  expect(parseCardPress('[uam_surface action] {"version":')).toBeNull();
  expect(parseCardPress('What does [uam_surface action] mean?')).toBeNull();
});
