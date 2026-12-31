import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import * as data from '../../src/mock/data';
import { renderApp, rowAction, sidebar } from './render';

const { seed } = data;

afterEach(() => vi.restoreAllMocks());

const REASON = 'The work you asked for looks finished, and nothing waits on you.';
// t21, "Sign the release archives": a finished Thread in the mock.
const ID = 't21';
const row = () => document.querySelector<HTMLElement>(`nav [data-key="${ID}"]`)!;
/** The quiet words of its second line. */
const words = () => row().querySelector('.nd-items-detail')?.textContent;

test('a Thread the service suggests settling says "can settle" beside its Project, with the reason in its tip, and its Settle settles it', async () => {
  const { user, mock } = renderApp('#task=t10');
  const side = await sidebar();
  const summary = (await api.sessions()).find((s) => s.id === ID)!;
  // Absent: a Thread that rests says its Project alone.
  expect(words()).toBe('unified-agent-manager');

  // Present: two more words in the same line, without a colour: nothing waits.
  mock.broadcast('session', { session: { ...summary, settle_suggestion: REASON } });
  await waitFor(() => expect(words()).toBe('unified-agent-manager, can settle'));
  expect(row().dataset.tone).toBeUndefined();
  expect(row().querySelector('.nd-spinner')).toBeNull();

  // Tooltip: the row's own tip gives the reason.
  await user.hover(side.getByRole('button', { name: /^Sign the release archives.*can settle/ }));
  await waitFor(() => expect(screen.getByRole('tooltip').textContent).toContain(`Can settle: ${REASON}`));
  await user.unhover(row());

  // Acting on it is the row's own Settle, which comes with the pointer.
  const stage = vi.spyOn(api, 'stage');
  await user.click(await rowAction(user, ID, 'Settle'));
  await waitFor(() => expect(stage.mock.calls).toEqual([[ID, 'settle']]));
});

test('the suggestion leaves the row when the service drops it, and the open Thread says it once in its header state', async () => {
  const { mock } = renderApp(`#task=${ID}`);
  await sidebar();
  const summary = (await api.sessions()).find((s) => s.id === ID)!;
  const header = () => document.querySelector('main [role="group"][aria-label^="State: "]');
  await waitFor(() => expect(header()?.getAttribute('aria-label')).toBe('State: Finished'));

  mock.broadcast('session', { session: { ...summary, settle_suggestion: REASON } });
  await waitFor(() => expect(words()).toBe('unified-agent-manager, can settle'));
  await waitFor(() => expect(header()?.getAttribute('aria-label')).toBe('State: Can settle'));
  expect(header()!.querySelector('[data-rung]')?.getAttribute('title')).toBe(REASON);

  // A new turn clears the verdict: the service sends the summary without it.
  mock.broadcast('session', { session: { ...summary, state: 'working' } });
  await waitFor(() => expect(row().dataset.tone).toBe('work'));
  mock.broadcast('session', { session: summary });
  await waitFor(() => expect(words()).toBe('unified-agent-manager'));
  expect(header()?.getAttribute('aria-label')).toBe('State: Finished');
});

test('"1 can settle" is a line above Settled, not a mark on New thread; a press shows only these, and all again when the last one is settled', async () => {
  // Nothing of it is unsaved, so Settle asks nothing.
  const state = seed();
  state.tasks.find((t) => t.id === ID)!.git_pending = undefined;
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const { user, mock } = renderApp('#task=t10');
  const side = await sidebar();
  const summary = (await api.sessions()).find((s) => s.id === ID)!;
  expect(side.queryByRole('button', { name: /can settle$/ })).toBeNull();

  mock.broadcast('session', { session: { ...summary, settle_suggestion: REASON } });
  const line = await side.findByRole('button', { name: '1 can settle' });
  // The line stands right above Settled's own.
  const buttons = side.getAllByRole('button');
  expect(buttons[buttons.indexOf(line) + 1].textContent).toMatch(/^Settled/);
  expect(side.getByRole('button', { name: 'New thread' }).parentElement!.contains(line)).toBe(false);

  await user.click(line);
  expect(line.getAttribute('aria-pressed')).toBe('true');
  const listed = () => [...document.querySelectorAll<HTMLElement>('nav ul [data-key]')].map((el) => el.dataset.key);
  await waitFor(() => expect(listed()).toEqual([ID]));
  // Beside a view the thread on it stays where it is.
  expect(window.location.hash).toBe('#task=t10');
  const stage = vi.spyOn(api, 'stage');
  await user.click(await rowAction(user, ID, 'Settle'));
  await waitFor(() => expect(stage.mock.calls).toEqual([[ID, 'settle']]));
  await waitFor(() => expect(listed().length).toBeGreaterThan(2));
  expect(side.queryByRole('button', { name: /can settle$/ })).toBeNull();
});

test('on the rail the number opens the list with only these', async () => {
  localStorage.setItem('uam.sidebar', 'false');
  const state = seed();
  state.tasks.find((t) => t.id === ID)!.settle_suggestion = REASON;
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const { user } = renderApp('#task=t10');
  const rail = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
  await user.click(await rail.findByRole('button', { name: '1 can settle' }));
  await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('1 can settle'));
  expect(window.location.hash).toBe('');
});
