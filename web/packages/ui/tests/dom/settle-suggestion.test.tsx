import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { api } from '../../src/api';
import { renderApp, sidebar } from './render';

afterEach(() => vi.restoreAllMocks());

const REASON = 'The work you asked for looks finished, and nothing waits on you.';
// t21, "Sign the release archives": a finished Thread in the mock.
const ID = 't21';
const row = () => document.querySelector<HTMLElement>(`nav [data-task-row="${ID}"]`)!;
const label = () => row().querySelector<HTMLElement>('[data-rung]')!;

test('a Thread the service suggests settling says "Can settle" where it said Finished, with the reason in its tip, and its Settle settles it', async () => {
  const { user, mock } = renderApp();
  const side = await sidebar();
  const summary = (await api.sessions()).find((s) => s.id === ID)!;
  // Absent: a finished Thread says Finished.
  expect(label().textContent).toBe('Finished');
  const height = row().getBoundingClientRect().height;

  // Present: the state word is the mark, in the same label, so the row keeps its lines.
  mock.broadcast('session', { session: { ...summary, settle_suggestion: REASON } });
  await waitFor(() => expect(label().textContent).toBe('Can settle'));
  expect(label().dataset.rung).toBe('done');
  // The row shows the time alone, as every rested Thread; Settle carries the suggestion's mark under the pointer.
  expect(label().classList.contains('sr-only')).toBe(true);
  const action = side.getByRole('button', { name: 'Settle Sign the release archives' });
  expect(action.dataset.variant).toBe('quiet');
  expect(action.querySelector('.lucide-check-check')).not.toBeNull();
  expect(row().querySelectorAll('[data-rung]')).toHaveLength(1);
  expect(row().querySelector('.nd-spinner')).toBeNull();
  expect(row().getBoundingClientRect().height).toBe(height);

  // Tooltip: the row's own tip gives the reason.
  await user.hover(side.getByRole('button', { name: /^Sign the release archives.*Can settle/ }));
  expect((await screen.findByRole('tooltip')).textContent).toContain(`Can settle: ${REASON}`);
  await user.unhover(row());

  // Acting on it is the row's existing Settle.
  const stage = vi.spyOn(api, 'stage');
  await user.click(side.getByRole('button', { name: 'Settle Sign the release archives' }));
  await waitFor(() => expect(stage.mock.calls).toEqual([[ID, 'settle']]));
});

test('the suggestion leaves the row when the service drops it, and the open Thread says it once in its header state', async () => {
  const { mock } = renderApp(`#task=${ID}`);
  await sidebar();
  const summary = (await api.sessions()).find((s) => s.id === ID)!;
  const header = () => document.querySelector('main [role="group"][aria-label^="State: "]');
  await waitFor(() => expect(header()?.getAttribute('aria-label')).toBe('State: Finished'));

  mock.broadcast('session', { session: { ...summary, settle_suggestion: REASON } });
  await waitFor(() => expect(label().textContent).toBe('Can settle'));
  await waitFor(() => expect(header()?.getAttribute('aria-label')).toBe('State: Can settle'));
  expect(header()!.querySelector('[data-rung]')?.getAttribute('title')).toBe(REASON);

  // A new turn clears the verdict: the service sends the summary without it.
  mock.broadcast('session', { session: { ...summary, state: 'working' } });
  await waitFor(() => expect(label().textContent).toBe('Working'));
  mock.broadcast('session', { session: summary });
  await waitFor(() => expect(label().textContent).toBe('Finished'));
  expect(header()?.getAttribute('aria-label')).toBe('State: Finished');
});

test('"1 can settle" is a line above Settled, not a mark on New thread; its list settles, and the arrow keys in it leave the Thread rows alone', async () => {
  const { user, mock } = renderApp();
  const side = await sidebar();
  const summary = (await api.sessions()).find((s) => s.id === ID)!;
  expect(side.queryByRole('button', { name: /can settle$/ })).toBeNull();

  mock.broadcast('session', { session: { ...summary, settle_suggestion: REASON } });
  const line = await side.findByRole('button', { name: '1 can settle' });
  // The line stands right above Settled's own.
  const buttons = side.getAllByRole('button');
  expect(buttons[buttons.indexOf(line) + 1].closest('#sidebar-shelf')).toBeTruthy();
  expect(side.getByRole('button', { name: 'New thread' }).parentElement!.contains(line)).toBe(false);

  await user.click(line);
  const list = within(await screen.findByRole('dialog', { name: 'Can settle' }));
  const settle = list.getByRole('button', { name: 'Settle Sign the release archives' });
  settle.focus();
  await user.keyboard('{ArrowDown}');
  expect(document.activeElement).toBe(settle);
  const stage = vi.spyOn(api, 'stage');
  await user.click(settle);
  await waitFor(() => expect(stage.mock.calls).toEqual([[ID, 'settle']]));
});
