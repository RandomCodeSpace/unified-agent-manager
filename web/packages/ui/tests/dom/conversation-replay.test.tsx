// Exercise the app's snapshot, stream and owner controls together. No provider or service.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import type { Interaction, Item } from '../../src/api';
import * as data from '../../src/mock/data';
import { actionsOf, contentOf, lineOf, openDetails, openerOf, resultOf, stepsIn } from './details';
import { composer, liveLines, log, openTask } from './render';
import { ascending, choose, ready } from './table';

function savedThread(id: string) {
  const state = data.seed();
  const task = state.tasks.find((t) => t.id === id)!;
  const seed = vi.spyOn(data, 'seed').mockReturnValue(state);
  onTestFinished(() => seed.mockRestore());
  return task;
}

test('a saved answer stays one answer when the stream replays it and the owner copies it', async () => {
  const task = savedThread('t-chart');
  const text = 'The release took 113 seconds.';
  const reply: Item = { id: 'duration', time: task.updated_at, kind: 'assistant', text };
  task.items = [{ ...task.items[0], text: 'How long did it take?' }, reply];
  const { user, mock } = await openTask(task.id);
  await log().findByText(text);
  act(() => mock.broadcast('item', { session_id: task.id, item: reply }));
  expect(log().getAllByText(text)).toHaveLength(1);
  expect(log().queryByRole('table')).toBeNull();
  expect(log().queryByRole('figure')).toBeNull();
  const line = lineOf(log().getByText(text))!;
  await user.click((await actionsOf(line)).getByRole('menuitem', { name: 'Copy message' }));
  expect(await navigator.clipboard.readText()).toBe(text);
  expect(mock.received).toEqual([]);
});

test('parallel work can retry and be interrupted without moving the draft or submitting it', async () => {
  // Keep the saved subagents and dependencies, without starting the demo timer tied to t8.
  const task = savedThread('t8');
  task.id = 'parallel';
  const { mock, user } = await openTask(task.id);
  const draft = composer();
  await user.click(draft);
  await user.paste('Keep this draft');
  const attempt = task.items.find((item) => item.id === 'i5')!;
  const retry: Item = {
    ...attempt,
    id: 'retry',
    time: new Date().toISOString(),
    tool: { name: 'task', title: attempt.tool!.title, status: 'running' },
  };
  for (const item of [attempt, retry, retry]) {
    act(() => mock.broadcast('item', { session_id: task.id, item }));
  }
  // What runs now is told in one place, over the message field.
  expect(liveLines()).toHaveLength(1);
  expect(log().getAllByText(/The contrast fixes change two theme tokens/)).toHaveLength(1);
  expect(document.activeElement).toBe(draft);
  act(() => mock.broadcast('session', { session: { ...task, state: 'interrupted', subagents_running: 0 } }));
  // The turn has its line again; the live line tells only of the subagents that work on.
  await waitFor(() =>
    expect(liveLines().map((line) => line.textContent)).toEqual([
      expect.stringMatching(/In the background: 3 subagents/),
    ]),
  );
  expect(screen.getAllByText('Interrupted').length).toBeGreaterThan(0);
  expect(composer().value).toBe('Keep this draft');
  expect(mock.received).toEqual([]);
});

test('an old decision stays inspectable through reload and cannot answer the next request', async () => {
  const task = savedThread('t6');
  const prior = task.interactions[0];
  const first = await openTask(task.id);
  const allow = await screen.findByRole('button', { name: 'Allow once' });
  allow.focus();
  const answered: Interaction = { ...prior, state: 'answered', resolution: 'Allow once' };
  act(() => first.mock.broadcast('interaction', { session_id: task.id, interaction: answered }));
  // It goes at once, so a press already on its way finds no button, and one on the old button does nothing.
  expect(allow.isConnected).toBe(false);
  fireEvent.click(allow);
  expect(first.mock.received).toEqual([]);
  await first.user.keyboard('{Enter}');
  expect(first.mock.received).toEqual([]);
  first.unmount();

  const next = { ...prior, id: 'next', detail: 'Read the remaining report', time: new Date().toISOString() };
  task.interactions = [answered, next];
  const { user, mock } = await openTask(task.id);
  act(() => {
    for (const interaction of [next, answered]) mock.broadcast('interaction', { session_id: task.id, interaction });
    // The delayed pending frame predates the snapshot that recorded the answer.
    mock.broadcast('interaction', { session_id: task.id, interaction: prior, seq: 0 });
    // Even a new frame repeating the old pending state cannot reopen a terminal request.
    mock.broadcast('interaction', { session_id: task.id, interaction: prior });
  });
  const card = within(await screen.findByRole('form', { name: /^Permission: / }));
  expect(card.getByText(next.detail)).toBeTruthy();
  const deny = card.getByRole('button', { name: 'Deny' });
  openDetails();
  const [decided] = stepsIn().filter((step) => resultOf(step) === 'allowed');
  fireEvent.click(openerOf(decided));
  expect(contentOf(decided)!.textContent).toMatch(/Answered · Allow once$/);
  expect(mock.received).toEqual([]);
  await user.click(deny);
  await waitFor(() => expect(deny.isConnected).toBe(false));
  expect(mock.received).toEqual([{ route: 'answer', session: task.id, body: { decision: 'deny' } }]);
  expect(task.interactions.find((request) => request.id === next.id)?.state).toBe('rejected');
});

test('a chart replay preserves the open data view, its focus and the original export without a new request', async () => {
  const task = savedThread('t-chart');
  const call = task.items.find((item) => item.id === 'call-chart-2')!;
  task.items = [
    task.items[0],
    call,
    { id: 'result', kind: 'assistant', time: task.updated_at, text: 'Go has the most lines.' },
  ];
  const { user, mock } = await openTask(task.id);
  const figure = within(await log().findByRole('figure', { name: 'Chart: Lines of code per file type' }));
  const fetch = vi.spyOn(window, 'fetch');
  onTestFinished(() => fetch.mockRestore());
  const tools = figure.getByRole('button', { name: 'Chart tools' });
  tools.focus();
  await user.keyboard('{Enter}');
  const menu = within(await screen.findByRole('dialog', { name: 'Chart tools' }));
  await user.click(menu.getByRole('button', { name: 'Table' }));
  await user.keyboard('{Escape}');
  // The plain table gives way to the sortable one when its code is here.
  await ready();
  const table = within(figure.getByRole('table'));
  await choose(user, 'lines', ascending, table);
  const labels = () => table.getAllByRole('rowheader').map((cell) => cell.textContent);
  await waitFor(() => expect(labels()[0]).toBe('yml'));
  tools.focus();
  act(() => mock.broadcast('item', { session_id: task.id, item: call }));
  expect(log().getAllByRole('figure')).toHaveLength(1);
  expect(document.activeElement).toBe(tools);
  expect(labels()).toEqual(['yml', 'css', 'md', 'ts', 'tsx', 'go']);
  await user.keyboard('{Enter}');
  await user.click(await screen.findByRole('button', { name: 'Copy CSV' }));
  expect(await navigator.clipboard.readText()).toBe(
    'type,lines\ngo,41280\ntsx,18950\nts,9120\nmd,4310\ncss,1180\nyml,640\n',
  );
  expect(mock.received).toEqual([]);
  expect(fetch.mock.calls.map(([url]) => String(url)).filter((url) => /\/chart\?/.test(url))).toEqual([]);
});
