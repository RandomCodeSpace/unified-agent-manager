// A hit of the conversation search opens its Thread at the turn, reading older pages when it has to.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import * as mockData from '../../src/mock/data';
import { composer, log, openSearch, renderApp } from './render';

afterEach(() => vi.restoreAllMocks());

/** Search's hit for `words`, in Thread t3 unless the answer is given. */
async function pick(user: ReturnType<typeof renderApp>['user'], words: string) {
  const { box, dialog } = await openSearch(user);
  await user.type(box, words);
  const hits = within(await dialog.findAllByRole('list', { name: 'In conversations' }).then((all) => all[0]));
  const hit = await waitFor(() => {
    const found = hits.getAllByRole('button')[0];
    expect(found).toBeTruthy();
    return found;
  });
  await user.click(hit);
}

const landed = () => document.querySelector('[data-nd-flash]')?.closest('[data-reply]')?.getAttribute('data-reply');

test('a hit opens the Thread at the reply of its turn, also when the Thread is on screen', async () => {
  const state = mockData.seed();
  const task = state.tasks.find((t) => t.id === 't3')!;
  const users = task.items.filter((i) => i.kind === 'user' && !i.agent_id);
  const first = users[0];
  first.text = 'Where is the zebra crossing?';
  // Away from the names Search lists first.
  const seed = vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  const { user } = renderApp('#task=t1');
  await waitFor(() => expect(composer()?.disabled).toBe(false));
  await pick(user, 'zebra');
  await waitFor(() => expect(window.location.hash).toBe('#task=t3'));
  await waitFor(() => expect(landed()).toBe(first.id));
  await waitFor(() => expect(landed()).toBeUndefined(), { timeout: 3000 });
  await pick(user, 'zebra');
  await waitFor(() => expect(landed()).toBe(first.id));
});

test('a turn the conversation no longer holds opens the Thread as ever, without an error', async () => {
  vi.spyOn(api, 'search').mockResolvedValue({
    available: true,
    hits: [
      {
        thread_id: 't3',
        snippet: [{ text: 'taken', match: true }],
        turn: { message: 'A message a rewind took', ended_at: new Date().toISOString() },
      },
    ],
  });
  const { user } = renderApp('#task=t1');
  await waitFor(() => expect(composer()?.disabled).toBe(false));
  await pick(user, 'taken');
  await waitFor(() => expect(window.location.hash).toBe('#task=t3'));
  await waitFor(() => expect(composer()?.disabled).toBe(false));
  await waitFor(() => expect(log()).toBeTruthy());
  await new Promise((r) => setTimeout(r, 300));
  expect(landed()).toBeUndefined();
  expect(screen.queryByText(/not in the retained history/)).toBeNull();
});
