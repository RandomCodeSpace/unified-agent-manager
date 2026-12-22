import { screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import * as mockData from '../../src/mock/data';
import { PHONE } from '../../src/components/ui/dialog';
import { composer, fill, openMenu, openTask } from './render';

/** Opens t3, a finished Thread; `ms` is when its prompt cache expires, from now, as the service reports it. */
async function openWithCache(ms?: number) {
  const state = mockData.seed();
  if (ms !== undefined)
    state.tasks.find((t) => t.id === 't3')!.compact_first_at = new Date(Date.now() + ms).toISOString();
  const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => spy.mockRestore());
  return openTask('t3');
}
/** The old switch row under the message box: gone, the choice lives in Send. */
const toggle = () => screen.queryByRole('switch', { name: 'Compact first' });
const compactSend = () => within(composer().form!).queryByRole('button', { name: /^Compact and send/ });
const moreOptions = () => within(composer().form!).queryByRole('button', { name: 'More send options' });
const sendButton = () => within(composer().form!).getByRole('button', { name: /^Send/ });
const promptBodies = (mock: Awaited<ReturnType<typeof openTask>>['mock']) =>
  mock.received.filter((r) => r.route === 'prompt').map((r) => r.body);

test('not offered, Send is the plain round Send with no menu and sends no compact_first', async () => {
  const { user, mock } = await openWithCache();
  expect(compactSend()).toBeNull();
  expect(moreOptions()).toBeNull();
  // The plain Send is an icon alone, and stays a circle.
  expect(sendButton().classList.contains('rounded-full')).toBe(true);
  await fill(user, composer(), 'a plain message');
  await user.click(sendButton());
  await waitFor(() => expect(promptBodies(mock)).toHaveLength(1));
  expect(promptBodies(mock)[0]).not.toHaveProperty('compact_first');
});

test('Send turns into Compact and send when the cache expires while the composer is open, with no switch row', async () => {
  const state = mockData.seed();
  const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => spy.mockRestore());
  const { mock } = await openTask('t3');
  expect(compactSend()).toBeNull();
  // The turn's last model call left a cache that expires in a moment: the summary says when, and no reload follows.
  const task = state.tasks.find((t) => t.id === 't3')!;
  task.compact_first_at = new Date(Date.now() + 300).toISOString();
  mock.broadcast('session', { session: task });
  expect(compactSend()).toBeNull();
  const main = await within(composer().form!).findByRole('button', { name: /^Compact and send/ });
  expect(Date.now()).toBeGreaterThanOrEqual(Date.parse(task.compact_first_at));
  // One round Send, named for what it does; its menu comes with text to send.
  expect(main.textContent).toBe('');
  expect(main.classList.contains('rounded-full')).toBe(true);
  expect(moreOptions()).toBeNull();
  expect(within(composer().form!).queryByRole('button', { name: /^Send/ })).toBeNull();
  expect(toggle()).toBeNull();
});

test('offered, the main part compacts first by default, and Send is plain again while the turn runs', async () => {
  const { user, mock } = await openWithCache(-60_000);
  // A command takes no compaction of its own.
  await fill(user, composer(), '/context');
  await waitFor(() => expect(compactSend()).toBeNull());
  await user.clear(composer());
  await fill(user, composer(), 'after the break');
  await user.click((await waitFor(() => compactSend()))!);
  await waitFor(() => expect(promptBodies(mock)).toHaveLength(1));
  expect(promptBodies(mock)[0]).toMatchObject({ text: 'after the break', mode: 'send', compact_first: true });
  await waitFor(() => expect(compactSend()).toBeNull());
  // Once the turn ends the offer is back, on again.
  await within(composer().form!).findByRole('button', { name: /^Compact and send/ }, { timeout: 10_000 });
});

test('Enter does what the main part does: compact, then send', async () => {
  const { user, mock } = await openWithCache(-60_000);
  await waitFor(() => expect(compactSend()).toBeTruthy());
  await fill(user, composer(), 'by the key');
  await user.keyboard('{Enter}');
  await waitFor(() => expect(promptBodies(mock)).toHaveLength(1));
  expect(promptBodies(mock)[0]).toMatchObject({ text: 'by the key', mode: 'send', compact_first: true });
});

test('the menu names Compact first and Send without compacting; the second skips the compaction for that message only', async () => {
  const { user, mock } = await openWithCache(-60_000);
  await waitFor(() => expect(compactSend()).toBeTruthy());
  await fill(user, composer(), 'the whole conversation');
  const menu = await openMenu(user, 'More send options');
  const items = menu.getAllByRole('menuitem');
  expect(items.map((it) => it.getAttribute('aria-label') ?? it.textContent)).toEqual([
    'Compact first↵',
    'Send without compacting',
  ]);
  expect(items[1].textContent).toContain('Sends the whole conversation again');
  await user.click(items[1]);
  await waitFor(() => expect(promptBodies(mock)).toHaveLength(1));
  expect(promptBodies(mock)[0]).toMatchObject({ text: 'the whole conversation', mode: 'send' });
  expect(promptBodies(mock)[0]).not.toHaveProperty('compact_first');

  // The turn the message started hides the offer; once it ends the offer is back, compacting again.
  await waitFor(() => expect(compactSend()).toBeNull());
  await waitFor(() => expect(compactSend()).toBeTruthy(), { timeout: 10_000 });
  await fill(user, composer(), 'by the main part');
  await user.click(compactSend()!);
  await waitFor(() => expect(promptBodies(mock)).toHaveLength(2));
  expect(promptBodies(mock)[1]).toMatchObject({ text: 'by the main part', compact_first: true });
});

test('Compact and send is the primary Send; with text, a chevron joined to it opens the menu', async () => {
  const { user } = await openWithCache(-60_000);
  const main = (await waitFor(() => compactSend()))!;
  expect(main.classList.contains('bg-accent-fill')).toBe(true);
  await fill(user, composer(), 'a message');
  const more = moreOptions()!;
  expect(more.classList.contains('bg-accent-fill')).toBe(true);
  expect(compactSend()!.classList.contains('rounded-r-none')).toBe(true);
  expect(more.classList.contains('rounded-l-none')).toBe(true);
});

test('on a phone the Send is the arrow alone, named Compact and send', async () => {
  const original = window.matchMedia.bind(window);
  const media = vi
    .spyOn(window, 'matchMedia')
    .mockImplementation((query) =>
      query === PHONE
        ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
        : original(query),
    );
  onTestFinished(() => media.mockRestore());
  const { user } = await openWithCache(-60_000);
  const main = await within(composer().form!).findByRole('button', { name: 'Compact and send' });
  expect(main.textContent).toBe('');
  expect(main.querySelector('svg')).toBeTruthy();
  await fill(user, composer(), 'a message');
  expect(moreOptions()).toBeTruthy();
});

test('Compact first is not offered while the conversation compacts, even with no message waiting', async () => {
  const state = mockData.seed();
  const task = state.tasks.find((t) => t.id === 't3')!;
  task.compact_first_at = new Date(Date.now() - 60_000).toISOString();
  task.compacting = true;
  const spy = vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => spy.mockRestore());
  const { mock } = await openTask('t3');
  expect(compactSend()).toBeNull();
  // Once the compaction ends, the expired cache offers it again.
  task.compacting = false;
  mock.broadcast('session', { session: task });
  expect(await within(composer().form!).findByRole('button', { name: /^Compact and send/ })).toBeTruthy();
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
  expect(compactSend()).toBeNull();
});
