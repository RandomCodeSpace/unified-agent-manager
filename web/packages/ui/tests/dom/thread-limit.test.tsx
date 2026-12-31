// Threads that wait to start: the row, the header and the queue strip say so once, with why and Start now; the draft's choice
// to start after another Thread; and the limit in Settings.
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, type WaitingToStart } from '../../src/api';
import * as data from '../../src/mock/data';
import { checked, composer, offered, openTask, pickOption, projectRow, renderApp, shown, sidebar } from './render';

afterEach(() => vi.restoreAllMocks());

/** The finished Thread `t-chart` with a message that waits to start its next turn. */
function seedWaiting(waiting: WaitingToStart, more: object = {}) {
  const state = data.seed();
  const task = state.tasks.find((t) => t.id === 't-chart')!;
  task.queued = 1;
  task.queue = [{ request_id: 'q-waits', text: 'Then run the smoke test.', queued_at: task.updated_at, waits: true }];
  Object.assign(task, { waiting }, more);
  vi.spyOn(data, 'seed').mockReturnValue(state);
  return state;
}

const row = async () => (await sidebar()).getAllByRole('button', { name: /Chart this month's commits/ })[0];

describe('a Thread that waits to start', () => {
  test('says Waiting to start on its row and in its header, without a ring or a colour, and why in the tip and beside its message', async () => {
    seedWaiting({ reason: 'limit', limit: 4 });
    const { user } = await openTask('t-chart');
    expect(within(await row()).getByText('unified-agent-manager, waiting to start: 4 of 4 threads work')).toBeTruthy();
    expect((await row()).dataset.tone).toBeUndefined();
    const bar = screen.getByRole('group', { name: 'State: Waiting to start' });
    expect(within(bar).getByText('Waiting to start').title).toBe('4 of 4 threads work');
    expect(screen.getAllByText('4 of 4 threads work')).toHaveLength(1);
    await user.hover(await row());
    expect(await screen.findByText('Waiting to start · 4 of 4 threads work')).toBeTruthy();
  });

  test('starts with Start now, which goes once and takes the waiting state away', async () => {
    seedWaiting({ reason: 'thread', thread: 't1', title: 'Fix the build', ended: 'failed' });
    const start = vi.spyOn(api, 'steerQueued');
    const { user } = await openTask('t-chart');
    expect(await screen.findByText('Waits for Fix the build, which failed')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Start now' }));
    expect(start.mock.calls).toEqual([['t-chart', 'q-waits']]);
    await waitFor(() => expect(screen.queryByRole('group', { name: 'State: Waiting to start' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Start now' })).toBeNull();
  });

  test('signed out, offers the sign-in in place of a start that cannot work', async () => {
    seedWaiting({ reason: 'account' });
    const { user } = await openTask('t-chart');
    expect(await screen.findByText('Its account is signed out')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start now' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy();
  });

  test('is not paused when a paused message waits behind its own', async () => {
    seedWaiting({ reason: 'limit', limit: 1 }, { queue_paused: true });
    await openTask('t-chart');
    expect(await screen.findByText('1 of 1 thread works')).toBeTruthy();
    expect(within(await row()).queryByText(/Queue paused/)).toBeNull();
    expect(screen.queryByText('Paused')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  });
});

describe('the start of a new Thread', () => {
  async function draft(project: RegExp) {
    const r = renderApp();
    await r.user.click((await sidebar()).getAllByRole('button', { name: 'New thread' })[0]);
    await r.user.click(await projectRow(project));
    await screen.findByRole('textbox', { name: 'Message' });
    return r;
  }

  test('is now, or after an unfinished Thread of the Project, and goes with the first message', async () => {
    const create = vi.spyOn(api, 'createSession').mockRejectedValue(new Error('refused'));
    const { user } = await draft(/unified-agent-manager/);
    const send = async (calls: number) => {
      await user.click(screen.getByRole('button', { name: 'Send' }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(calls));
      return create.mock.lastCall![0];
    };
    await user.click(screen.getByRole('button', { name: 'Start: now' }));
    const menu = within(await screen.findByRole('menu'));
    // Each name with what the Thread does now, under it.
    const names = menu.getAllByRole('menuitemradio').map((el) => el.textContent);
    expect(names[0]).toBe('Now');
    expect(menu.getByRole('menuitemradio', { checked: true }).textContent).toBe('Now');
    // One heading on screen, and each choice keeps the complete name for screen readers.
    expect(menu.getByRole('group', { name: 'When this thread has finished' })).toBeTruthy();
    expect(names.some((name) => /^After Fix re-attach redraw regression *Working$/.test(name))).toBe(true);
    expect(names.some((name) => /^After Draft the release note for v0\.12 *Needs answer$/.test(name))).toBe(true);
    // A finished Thread, or one of another Project, is no choice.
    expect(names.join()).not.toContain("Chart this month's commits");
    await user.click(menu.getByRole('menuitemradio', { name: /^After Fix re-attach redraw regression/ }));
    expect(screen.getByRole('button', { name: 'Start: after Fix re-attach redraw regression' })).toBeTruthy();
    await user.type(composer(), 'then this');
    expect(await send(1)).toMatchObject({ start_after: 't1' });

    await user.click(screen.getByRole('button', { name: /^Start: after/ }));
    const reopened = within(await screen.findByRole('menu'));
    expect(reopened.getByRole('menuitemradio', { checked: true }).textContent).toMatch(
      /^After Fix re-attach redraw regression/,
    );
    await user.click(reopened.getByRole('menuitemradio', { name: 'Now' }));
    expect(await send(2)).not.toHaveProperty('start_after');
  });

  test('is now again once the chosen Thread is deleted', async () => {
    const seed = data.seed();
    vi.spyOn(data, 'seed').mockReturnValue(seed);
    const create = vi.spyOn(api, 'createSession').mockRejectedValue(new Error('refused'));
    const { user, mock } = await draft(/unified-agent-manager/);
    await user.click(screen.getByRole('button', { name: 'Start: now' }));
    const title = 'Fix re-attach redraw regression';
    const chosen = within(await screen.findByRole('menu')).getByRole('menuitemradio', { name: new RegExp(title) });
    await user.click(chosen);
    await screen.findByRole('button', { name: `Start: after ${title}` });
    const { id } = seed.tasks.find((t) => (t.name || t.title) === title)!;
    act(() => mock.broadcast('session_removed', { session_id: id }));
    await waitFor(() => expect(screen.queryByRole('button', { name: `Start: after ${title}` })).toBeNull());
    await user.type(composer(), 'Go');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.lastCall![0]).not.toHaveProperty('start_after');
  });

  test('offers only now and a routine in a Project where nothing works', async () => {
    const state = data.seed();
    const project = state.projects.find((p) => p.name === 'notes-site')!;
    state.tasks = state.tasks.filter((t) => t.project_id !== project.id);
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = await draft(/notes-site/);
    await user.click(screen.getByRole('button', { name: 'Start: now' }));
    const menu = within(await screen.findByRole('menu'));
    expect(menu.getAllByRole('menuitemradio').map((el) => el.textContent)).toEqual(['Now']);
    expect(menu.getByRole('menuitem', { name: /^On a schedule/ })).toBeTruthy();
  });
});

test('Settings limits the Threads that work at the same time: off, then 4, then the chosen number', async () => {
  const { user } = renderApp('#settings');
  await user.click(await screen.findByRole('button', { name: 'Conversation', exact: true }));
  const saved = () => fetch.mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([, init]) => init!.body);
  const fetch = vi.spyOn(window, 'fetch');
  const toggle = await screen.findByRole('switch', { name: 'Limit the threads that work at the same time' });
  expect(checked(toggle)).toBe('false');
  const number = () => screen.queryByRole('combobox', { name: 'Threads that work at the same time' });
  expect(number()).toBeNull();
  await user.click(toggle);
  await waitFor(() => expect(number() && shown(number()!)).toBe('4'));
  const options = offered(number()!);
  expect([options.length, options[0], options[19]]).toEqual([20, '1', '20']);
  await pickOption(user, number()!, '2');
  await waitFor(() => expect(number() && shown(number()!)).toBe('2'));
  await user.click(toggle);
  await waitFor(() => expect(number()).toBeNull());
  expect(saved()).toEqual(['{"thread_limit":4}', '{"thread_limit":2}', '{"thread_limit":null}']);
});
