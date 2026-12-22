// Exercise the app's snapshot, stream and owner controls together. No provider or service.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, onTestFinished, test, vi } from 'vitest';
import { api, type Interaction, type Item, type Surface } from '../../src/api';
import * as data from '../../src/mock/data';
import { composer, log, openTask } from './render';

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
  await user.click(
    within(log().getByText(text).closest<HTMLElement>('[data-reply]')!).getByRole('button', { name: 'Copy message' }),
  );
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
  // At most one live mark: the live step is drawn once, in the transcript.
  expect(document.querySelectorAll('[data-live-progress]').length).toBeLessThanOrEqual(1);
  expect(log().getAllByText(/The contrast fixes change two theme tokens/)).toHaveLength(1);
  expect(document.activeElement).toBe(draft);
  act(() => mock.broadcast('session', { session: { ...task, state: 'interrupted', subagents_running: 0 } }));
  await waitFor(() => expect(document.querySelector('[data-live-progress]')).toBeNull());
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
  // A key already on its way can activate the focused button while it fades out.
  expect(allow.closest('[data-state="closing"]')).toBeTruthy();
  fireEvent.click(allow);
  expect(first.mock.received).toEqual([]);
  await waitFor(() => expect(allow.isConnected).toBe(false));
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
  const card = within(await screen.findByRole('group', { name: next.title }));
  const deny = card.getByRole('button', { name: 'Deny' });
  await user.click(log().getByRole('button', { name: /Show this turn's details$/ }));
  expect(await log().findByText(/Answered .*Allow once/i)).toBeTruthy();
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
  const table = within(await figure.findByRole('table'));
  await user.click(table.getByRole('button', { name: /Sort or filter lines/i }));
  await user.click(await screen.findByRole('button', { name: 'Sort ascending' }));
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
  expect(fetch.mock.calls.map(([url]) => String(url)).filter((url) => /\/chart\?|\/diagram-graph/.test(url))).toEqual(
    [],
  );
});

// Start with the same creation call the transcript restores from history. Only a
// version event may fetch another surface. Picking a row must never press a card.
async function openPipeline(callId: string, question = 'Compare the stages.') {
  const task = savedThread('t-cards');
  const call: Item = {
    id: callId,
    kind: 'tool',
    time: task.updated_at,
    tool: { name: 'uam_surface', title: 'Pipeline', status: 'completed', surface_id: 'run' },
  };
  task.items = [{ ...task.items[0], text: question }, call];
  const stages = [
    { id: 'install', label: 'Install', status: 'passed', start: 0, duration: 8 },
    { id: 'build', label: 'Build', status: 'passed', start: 8, duration: 29, needs: ['install'] },
    { id: 'test', label: 'Test', status: 'passed', start: 37, duration: 64, needs: ['build'] },
    {
      id: 'publish',
      label: 'Publish',
      status: 'passed',
      start: 101,
      duration: 12,
      needs: [{ id: 'test', label: 'Pass', route: 'taken' }],
    },
  ];
  const surface: Surface = {
    call_id: call.id,
    surface_id: 'run',
    catalog_id: 'urn:uam:catalog:v1',
    version: 1,
    deleted: false,
    components: [
      { id: 'root', component: 'List', children: { componentId: 'label', path: '/stages' } },
      { id: 'label', component: 'Text', text: { '@path': 'label' } },
    ],
    data_model: { uam_view: { list: 'root', view: 'inline' }, stages },
  };
  const read = vi.spyOn(api, 'surface').mockResolvedValue(surface);
  const action = vi.spyOn(api, 'surfaceAction');
  const convert = vi.spyOn(api, 'diagramGraph');
  onTestFinished(() => {
    read.mockRestore();
    action.mockRestore();
    convert.mockRestore();
  });
  const { user, mock } = await openTask(task.id);
  const update = (newStages: object[]) => {
    const version = surface.version + 1;
    read.mockResolvedValue({ ...surface, version, data_model: { ...surface.data_model, stages: newStages } });
    act(() =>
      mock.broadcast('surface', { session_id: task.id, call_id: call.id, surface_id: surface.surface_id, version }),
    );
  };
  const checkLocal = () => {
    expect(read).toHaveBeenCalledTimes(2);
    expect(action).not.toHaveBeenCalled();
    expect(convert).not.toHaveBeenCalled();
    expect(mock.received).toEqual([]);
  };
  await log().findByRole('table');
  return { user, mock, stages, update, checkLocal };
}

test('the original turn can request a timeline over an authored Inline view', async () => {
  const { mock, stages, update, checkLocal } = await openPipeline('requested-timeline', 'Show the run as a timeline.');
  expect(log().getByRole('table', { name: 'Elapsed time by row' })).toBeTruthy();
  act(() =>
    mock.broadcast('item', {
      session_id: 't-cards',
      item: { id: 'follow-up', kind: 'user', text: 'Give me a table.', time: new Date().toISOString() },
    }),
  );
  update(stages.map((row) => (row.id === 'build' ? { ...row, label: 'Compile' } : row)));
  await log().findByText('Compile');
  expect(log().getByRole('radio', { name: 'Timeline', checked: true })).toBeTruthy();
  checkLocal();
});

test('selection follows the saved ID through sort, a new run, a rename and a view change', async () => {
  const { user, stages, update, checkLocal } = await openPipeline('completed-run', 'Show the stages as a table.');
  expect(log().getByRole('table', { name: 'Duration by row' })).toBeTruthy();
  const table = () => within(log().getByRole('table'));
  const selected = (name: RegExp) => table().getByRole('button', { name, pressed: true });
  expect(await log().findByText(/Total\s+113 s/)).toBeTruthy();
  table().getByRole('button', { name: /Build/ }).focus();
  await user.keyboard('{Enter}');
  await user.click(table().getByRole('button', { name: 'Duration' }));
  expect(table().getAllByRole('row')[1].textContent).toContain('Test');
  expect(selected(/Build/)).toBeTruthy();

  const [install, build, testStage] = stages;
  update([
    { ...build, label: 'Compile' },
    { ...install, label: 'Build' },
    { ...testStage, status: 'failed' },
    { id: 'publish', label: 'Publish', status: 'skipped', needs: [{ id: 'test', label: 'Pass', route: 'inactive' }] },
  ]);
  await log().findByText(/Total\s+101 s/);
  expect(selected(/Compile/)).toBeTruthy();
  expect(table().getByRole('row', { name: /Test.*Failed/i })).toBeTruthy();
  const skipped = table().getByRole('button', { name: 'Publish, Skipped' }).closest('tr')!;
  expect(skipped.textContent).not.toMatch(/\b0 s\b/);
  const views = within(log().getByRole('radiogroup', { name: 'View' }));
  await user.click(views.getByRole('radio', { name: 'Timeline' }));
  expect(selected(/Compile/)).toBeTruthy();
  checkLocal();
});

test('missing timing and route evidence stays unknown when a result updates', async () => {
  const { stages, update, checkLocal } = await openPipeline('partial-run');
  expect(log().getByRole('radio', { name: 'Timeline', checked: true })).toBeTruthy();
  expect(log().queryByRole('radio', { name: 'Inline' })).toBeNull();
  const [install, build] = stages;
  update([
    install,
    { ...build, start: undefined },
    { id: 'retry', label: 'Cached', duration: 0, status: 'passed', needs: [{ id: 'build', label: 'Retry' }] },
  ]);
  const cached = await log().findByRole('row', { name: /Cached/ });
  expect(cached.textContent).toContain('0 s');
  expect(log().queryByRole('radio', { name: 'Timeline' })).toBeNull();
  expect(log().queryByText(/Total\s+\d/)).toBeNull();
  const route = await log().findByText(/Retry/, { selector: '[data-connected-routes] li' });
  expect(route.hasAttribute('data-route-state')).toBe(false);
  checkLocal();
});
