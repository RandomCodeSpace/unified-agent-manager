import { screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import * as mockData from '../../src/mock/data';
import { composer, fill, openTask } from './render';

/** Opens t3, a finished Thread; `ms` is when its prompt cache expires, from now, as the service reports it. */
async function openWithCache(ms?: number) {
  const state = mockData.seed();
  if (ms !== undefined)
    state.tasks.find((t) => t.id === 't3')!.compact_first_at = new Date(Date.now() + ms).toISOString();
  const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => spy.mockRestore());
  return openTask('t3');
}
const toggle = () => screen.queryByRole('switch', { name: 'Compact first' });
const sendButton = () => within(composer().form!).getByRole('button', { name: /^Send/ });
const promptBodies = (mock: Awaited<ReturnType<typeof openTask>>['mock']) =>
  mock.received.filter((r) => r.route === 'prompt').map((r) => r.body);

test('Compact first is not offered while the service reports no expired prompt cache', async () => {
  const { user, mock } = await openWithCache();
  expect(toggle()).toBeNull();
  await fill(user, composer(), 'a plain message');
  await user.click(sendButton());
  await waitFor(() => expect(promptBodies(mock)).toHaveLength(1));
  expect(promptBodies(mock)[0]).not.toHaveProperty('compact_first');
});

test('the switch appears when the cache expires while the composer is open: off, and it says what it costs', async () => {
  const state = mockData.seed();
  const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => spy.mockRestore());
  const { mock } = await openTask('t3');
  expect(toggle()).toBeNull();
  // The turn's last model call left a cache that expires in a moment: the summary says when, and no reload follows.
  const task = state.tasks.find((t) => t.id === 't3')!;
  task.compact_first_at = new Date(Date.now() + 300).toISOString();
  mock.broadcast('session', { session: task });
  expect(toggle()).toBeNull();
  const sw = await screen.findByRole('switch', { name: 'Compact first' });
  expect(Date.now()).toBeGreaterThanOrEqual(Date.parse(task.compact_first_at));
  expect(sw.getAttribute('aria-checked')).toBe('false');
  // The label alone: no note beside it.
  expect(sw.parentElement!.textContent).toBe('Compact first');
});

test('off, Send works as before; on, it asks the service to compact first, and the next message starts off again', async () => {
  const { user, mock } = await openWithCache(-60_000);
  const sw = await screen.findByRole('switch', { name: 'Compact first' });
  // A command takes no compaction of its own.
  await fill(user, composer(), '/context');
  await waitFor(() => expect(toggle()).toBeNull());
  await user.clear(composer());
  await fill(user, composer(), 'after the break');
  await user.click(await screen.findByRole('switch', { name: 'Compact first' }));
  expect(toggle()!.getAttribute('aria-checked')).toBe('true');
  await user.click(sendButton());
  await waitFor(() => expect(promptBodies(mock)).toHaveLength(1));
  expect(promptBodies(mock)[0]).toMatchObject({ text: 'after the break', mode: 'send', compact_first: true });
  expect(sw.isConnected).toBe(false);
  // The turn the message started hides the switch; once it ends the switch is back, off.
  const back = await screen.findByRole('switch', { name: 'Compact first' }, { timeout: 10_000 });
  expect(back.getAttribute('aria-checked')).toBe('false');
});

test('Compact first is not offered while the conversation compacts, even with no message waiting', async () => {
  const state = mockData.seed();
  const task = state.tasks.find((t) => t.id === 't3')!;
  task.compact_first_at = new Date(Date.now() - 60_000).toISOString();
  task.compacting = true;
  const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => spy.mockRestore());
  const { mock } = await openTask('t3');
  expect(toggle()).toBeNull();
  // Once the compaction ends, the expired cache offers it again.
  task.compacting = false;
  mock.broadcast('session', { session: task });
  expect(await screen.findByRole('switch', { name: 'Compact first' })).toBeTruthy();
});

test('a message waiting for its compaction says so, and Stop is there to hold it', async () => {
  const state = mockData.seed();
  const task = state.tasks.find((t) => t.id === 't3')!;
  task.compacting = true;
  task.queue = [
    {
      request_id: '6f1e7e0a-3c4b-4d5e-8f90-123456789abc',
      text: 'after the break',
      queued_at: new Date().toISOString(),
      compact_first: true,
    },
  ];
  const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => spy.mockRestore());
  await openTask('t3');
  const form = within(composer().form!);
  expect(await form.findByText('Sent after compacting')).toBeTruthy();
  expect(form.getByText('after the break')).toBeTruthy();
  expect(form.getByRole('button', { name: 'Stop turn' })).toBeTruthy();
  // Not offered again while a message waits.
  expect(toggle()).toBeNull();
});
