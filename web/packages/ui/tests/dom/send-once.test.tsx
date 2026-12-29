// A message whose reply was lost: the service can have it, so the same message goes again under the same request ID,
// which the service does once. Another message, and one whose outcome is known, gets an ID of its own.
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import * as data from '../../src/mock/data';
import { composer, fill, openTask, renderApp, type User } from './render';

const DRAFT = 'uam.draft.t3';
const LOST = /^the connection was lost\. Nothing will be retried automatically\./;

afterEach(() => vi.restoreAllMocks());

/** The next prompt or command reaches the service, and its reply is lost. */
function loseReply(kind: 'prompt' | 'command') {
  const real = api[kind] as (...args: unknown[]) => Promise<never>;
  return vi.spyOn(api, kind).mockImplementationOnce(async (...args: unknown[]) => {
    await real(...args);
    throw new Error('the connection was lost');
  });
}

async function goTo(id: string, title: string) {
  act(() => void (window.location.hash = `#task=${id}`));
  await waitFor(() => expect(document.querySelector('main h1')?.textContent).toBe(title));
}
const awayAndBack = async () => {
  await goTo('t4', 'Bump GitHub Actions pins');
  await goTo('t3', 'Doctor: add terminal line');
};

/** Loads the page again: of the old one only `held`, what the storage had at that moment, is there. */
async function reload(view: { unmount: () => void }, held = localStorage.getItem(DRAFT)) {
  view.unmount();
  if (held) localStorage.setItem(DRAFT, held);
  return openTask('t3');
}

const press = async (user: User) => {
  await waitFor(() => expect(composer().disabled).toBe(false));
  await user.click(composer());
  await user.keyboard('{Enter}');
};
/** The request ID of each call; it is the fourth argument of a command. */
const ids = (call: { mock: { calls: unknown[][] } }, at = 2) => call.mock.calls.map((args) => args[at]);

test('a message whose reply was lost goes again under its own ID, after a switch and after a reload', async () => {
  const view = await openTask('t3');
  const prompt = loseReply('prompt');
  await fill(view.user, composer(), 'Cover vt100 too');
  await press(view.user);
  expect(await screen.findByText(LOST)).toBeTruthy();
  await awayAndBack();
  await awayAndBack();
  const { user } = await reload(view);
  await waitFor(() => expect(composer().value).toBe('Cover vt100 too'));
  await press(user);
  await waitFor(() => expect(composer().value).toBe(''));
  expect(prompt).toHaveBeenCalledTimes(2);
  expect(new Set(ids(prompt)).size).toBe(1);
  expect(localStorage.getItem(DRAFT)).toBeNull();
  // It went: the same words again are another message.
  await fill(user, composer(), 'Cover vt100 too');
  await press(user);
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(3));
  expect(new Set(ids(prompt)).size).toBe(2);
});

test('a reload during the send keeps the ID of the message', async () => {
  const view = await openTask('t3');
  let lose: (e: Error) => void = () => {};
  const prompt = vi.spyOn(api, 'prompt').mockImplementationOnce(() => new Promise((_, reject) => (lose = reject)));
  await fill(view.user, composer(), 'Cover vt100 too');
  await press(view.user);
  await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
  const held = localStorage.getItem(DRAFT);
  view.unmount();
  await act(async () => lose(new Error('the page went')));
  const { user } = await reload(view, held);
  await waitFor(() => expect(composer().value).toBe('Cover vt100 too'));
  await press(user);
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
  expect(new Set(ids(prompt)).size).toBe(1);
});

test('a reply lost while another thread shows: the message comes back with its ID and its settings', async () => {
  const settings = { model: 'claude-haiku-4.5', effort: '', context_size: 'default' };
  localStorage.setItem(DRAFT, JSON.stringify({ text: 'Cover vt100 too', files: [], attachments: [], settings }));
  const { user } = await openTask('t3');
  let lose: (e: Error) => void = () => {};
  const prompt = vi.spyOn(api, 'prompt').mockImplementation(() => new Promise((_, reject) => (lose = reject)));
  await press(user);
  await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
  await awayAndBack();
  expect(composer().value).toBe('');
  await act(async () => lose(new Error('the connection was lost')));
  await waitFor(() => expect(composer().value).toBe('Cover vt100 too'));
  await press(user);
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
  // Lost again with nobody on the thread: the storage has it.
  await goTo('t4', 'Bump GitHub Actions pins');
  await act(async () => lose(new Error('the connection was lost')));
  await goTo('t3', 'Doctor: add terminal line');
  await waitFor(() => expect(composer().value).toBe('Cover vt100 too'));
  await press(user);
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(3));
  expect(new Set(ids(prompt)).size).toBe(1);
  expect(prompt.mock.calls.map((args) => args[4]?.settings)).toEqual([settings, settings, settings]);
});

test('a message that waits behind a question keeps its ID, and Queue it sends it under that', async () => {
  const kept = 'uam.draft.t17';
  const draft = { text: 'Also total the returns', files: [], attachments: [], sentAs: 'r-1' };
  localStorage.setItem(kept, JSON.stringify(draft));
  const before = await openTask('t17');
  await screen.findByText('Draft kept: Also total the returns');
  before.unmount();
  expect(JSON.parse(localStorage.getItem(kept)!)).toEqual(draft);
  const { user } = await openTask('t17');
  const prompt = vi.spyOn(api, 'prompt');
  await user.click(await screen.findByRole('button', { name: 'Queue it' }));
  await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
  expect(ids(prompt)).toEqual(['r-1']);
  await waitFor(() => expect(localStorage.getItem(kept)).toBeNull());
});

test('files go again under the ID of their message, and one more makes it another message', async () => {
  const { user } = await openTask('t3');
  const attach = (name: string) =>
    user.upload(
      document.querySelector<HTMLInputElement>('form input[type="file"]')!,
      new File([`${name}\n`], name, { type: 'text/plain' }),
    );
  const uploaded = (name: string) =>
    waitFor(() => expect(localStorage.getItem(DRAFT)).toMatch(new RegExp(`"name":"${name}"`)));
  const prompt = vi.spyOn(api, 'prompt').mockRejectedValue(new Error('the connection was lost'));
  await fill(user, composer(), 'See the log');
  await attach('build.log');
  await uploaded('build.log');
  await press(user);
  expect(await screen.findByText(LOST)).toBeTruthy();
  await awayAndBack();
  await screen.findByRole('button', { name: 'Remove build.log' });
  await press(user);
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
  expect(prompt.mock.calls[1][4]).toMatchObject({ attachments: prompt.mock.calls[0][4]!.attachments });
  expect(new Set(ids(prompt)).size).toBe(1);
  await attach('more.log');
  await uploaded('more.log');
  await awayAndBack();
  await press(user);
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(3));
  expect(ids(prompt)[2]).not.toBe(ids(prompt)[0]);
});

test('other words or another model make it another message', async () => {
  const { user } = await openTask('t3');
  const prompt = vi.spyOn(api, 'prompt').mockRejectedValue(new Error('the connection was lost'));
  await fill(user, composer(), 'Cover vt100 too');
  await press(user);
  expect(await screen.findByText(LOST)).toBeTruthy();
  await user.type(composer(), ', please');
  await awayAndBack();
  await press(user);
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
  await act(() => api.settings('t3', { model: 'claude-haiku-4.5' }));
  await awayAndBack();
  await press(user);
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(3));
  expect(new Set(ids(prompt)).size).toBe(3);
});

test('a command whose reply was lost goes again under its own ID', async () => {
  const { user } = await openTask('t3');
  const command = loseReply('command');
  await fill(user, composer(), '/compact keep the plan');
  await press(user);
  expect(await screen.findByText(LOST)).toBeTruthy();
  await awayAndBack();
  await waitFor(() => expect(composer().value).toBe('/compact keep the plan'));
  await waitFor(async () => {
    await press(user);
    expect(command).toHaveBeenCalledTimes(2);
  });
  expect(new Set(ids(command, 3)).size).toBe(1);
});

test('a message that compacts first keeps its ID also when compacting is not offered any more', async () => {
  const state = data.seed();
  const task = state.tasks.find((t) => t.id === 't3')!;
  task.compact_first_at = new Date(Date.now() - 60_000).toISOString();
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const { user } = await openTask('t3');
  await within(composer().form!).findByRole('button', { name: /^Compact and send/ });
  const prompt = loseReply('prompt');
  await fill(user, composer(), 'After the break');
  await press(user);
  expect(await screen.findByText(LOST)).toBeTruthy();
  expect(prompt.mock.calls[0][4]).toMatchObject({ compact_first: true });
  // The service has it: its turn runs, which offers no compaction.
  await waitFor(() => expect(screen.getByRole('button', { name: 'Stop turn' })).toBeTruthy());
  await awayAndBack();
  await press(user);
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
  expect(prompt.mock.calls[1][4]).not.toHaveProperty('compact_first');
  expect(new Set(ids(prompt)).size).toBe(1);
});

test('the first message of a thread keeps its ID after a switch, but not with another model', async () => {
  const view = renderApp('#new=p3');
  await screen.findByText('New thread in notes-site');
  const prompt = vi.spyOn(api, 'prompt').mockRejectedValue(new Error('the connection was lost'));
  await view.user.type(composer(), 'List the drafts');
  await view.user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(window.location.hash).toMatch(/^#task=t\d+$/));
  const id = window.location.hash.slice('#task='.length);
  await goTo('t4', 'Bump GitHub Actions pins');
  act(() => void (window.location.hash = `#task=${id}`));
  await waitFor(() => expect(composer().value).toBe('List the drafts'));
  await press(view.user);
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
  expect(new Set(ids(prompt)).size).toBe(1);
  await act(() => api.settings(id, { model: 'claude-haiku-4.5' }));
  await press(view.user);
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(3));
  expect(ids(prompt)[2]).not.toBe(ids(prompt)[0]);
});

test('a message the service refused gets a new ID, so that it is tried again', async () => {
  const { user } = await openTask('t3');
  const answer = (status: 'rejected' | 'uncertain') => ({ request_id: '', status, time: new Date().toISOString() });
  const prompt = vi.spyOn(api, 'prompt').mockResolvedValue(answer('uncertain'));
  await fill(user, composer(), 'Cover vt100 too');
  await press(user);
  await waitFor(() => expect(prompt).toHaveBeenCalledOnce());
  await awayAndBack();
  prompt.mockResolvedValue(answer('rejected'));
  await press(user);
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
  await awayAndBack();
  await press(user);
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(3));
  const [uncertain, again, refused] = ids(prompt);
  expect(again).toBe(uncertain);
  expect(refused).not.toBe(again);
});
