// The last reply of a working Thread has its marks at once: one that arrives whole while a critic still reviews it
// (mock t8), and one that still arrives in deltas.
import { waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { log, openTask } from './render';

afterEach(() => vi.restoreAllMocks());

const REPLY = 'Done.\n\n> [!WARNING]\n> Check the dark theme after.';

async function openWithReply(partial: boolean) {
  const state = data.seed();
  const task = state.tasks.find((t) => t.id === 't8')!;
  task.items = [
    ...(task.items ?? []),
    { id: 'r-last', kind: 'assistant', time: new Date().toISOString(), text: REPLY, ...(partial ? { partial } : {}) },
  ];
  vi.spyOn(data, 'seed').mockReturnValue(state);
  await openTask('t8');
  return waitFor(() => log().getByText(/Check the dark theme after\./));
}

test.each([
  ['a whole reply', false],
  ['a reply still arriving', true],
])('%s at the foot of a working turn shows its alert as a callout', async (_, partial) => {
  const line = await openWithReply(partial);
  expect(line.closest<HTMLElement>('blockquote')?.dataset.tone).toBe('warning');
  expect(log().queryByText(/\[!WARNING\]/)).toBeNull();
});
