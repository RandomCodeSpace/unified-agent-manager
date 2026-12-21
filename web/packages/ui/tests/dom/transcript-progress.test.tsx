import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import { api, type Interaction, type Item, type SessionDetail, type Todo, type TurnTiming } from '../../src/api';
import { InteractionCard } from '../../src/components/Interactions';
import { LiveTodosContext } from '../../src/components/Todos';
import { Transcript } from '../../src/components/Transcript';
import { mergeItems } from '../../src/lib/historyWindow';

const at = (s: number) => new Date(Date.UTC(2026, 11, 18, 12, 0, s)).toISOString();
const user: Item = { id: 'u', kind: 'user', text: 'Check the build.', time: at(0) };
const say = (id: string, text: string): Item => ({ id, kind: 'assistant', text, time: at(3) });
const run = (id: string, s: number, command: string): Item => ({
  id,
  kind: 'tool',
  time: at(s),
  tool: { name: 'bash', status: 'running', display_arg: command },
});
const timing: TurnTiming = { id: 't', user_item_id: user.id, started_at: at(0), state: 'working' };
const props = {
  sessionId: 'replay',
  workdir: '/w',
  provider: 'copilot',
  interactions: [],
  subagents: [],
  liveCard: true,
};
const activity = /activity of this turn/;

test('one live call slot survives parallel events and replay, and Activity owns the open call only once', () => {
  const build = run('build', 1, 'build project');
  const check = run('check', 2, 'check project');
  const items = [user, build, check, say('note', 'The preview still uses the old cache.')];
  const draw = (list: Item[]) => <Transcript {...props} items={list} turnTimings={[timing]} working live />;
  const view = render(draw(items));
  const progress = view.container.querySelector('[data-turn-progress]');
  expect(progress?.textContent).toContain('2 open calls');
  expect(view.getByText('check project')).toBeTruthy();
  const button = view.getByRole('button', { name: activity });
  fireEvent.click(button);
  expect(view.container.querySelectorAll('#item-check')).toHaveLength(1);
  expect(view.getByText('Running build project')).toBeTruthy();
  expect(view.getByText('Running check project')).toBeTruthy();
  const failure: Item = { ...check, tool: { ...check.tool!, status: 'failed', output: 'error: missing config' } };
  const settled = [user, build, failure, items[3]];
  view.rerender(draw(mergeItems(settled, items, 'older')));
  expect(view.container.querySelector('[data-turn-progress]')).toBe(progress);
  expect(view.getByRole('button', { name: activity })).toBe(button);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(view.getByText('1 failed: error: missing config')).toBeTruthy();
  expect(view.queryByText('Running check project')).toBeNull();
  fireEvent.click(button);
  expect(view.container.querySelectorAll('#item-build')).toHaveLength(1);
  expect(view.getByText('build project')).toBeTruthy();
  expect(view.getByText('The preview still uses the old cache.')).toBeTruthy();
});

test('a new background call does not restart a cut-off call, including in expanded Activity', () => {
  const stopped: TurnTiming = { ...timing, state: 'cancelled', ended_at: at(4) };
  const follow: TurnTiming = { id: 'background', started_at: at(6), state: 'working' };
  const items = [user, run('old', 1, 'old build'), say('prior', 'A report is available.'), run('next', 7, 'new build')];
  const view = render(<Transcript {...props} items={items} turnTimings={[stopped, follow]} working live />);
  expect(view.getByText('new build')).toBeTruthy();
  expect(view.queryByText('old build')).toBeNull();
  fireEvent.click(view.getByRole('button', { name: activity }));
  expect(view.getByText('no result')).toBeTruthy();
  expect(view.queryByText('Running old build')).toBeNull();
  expect(view.getByText('Running new build')).toBeTruthy();
  view.rerender(
    <Transcript
      {...props}
      items={items}
      turnTimings={[stopped, { ...follow, state: 'cancelled', ended_at: at(11) }]}
      working={false}
      live={false}
    />,
  );
  expect(view.container.textContent).toContain('Stopped after 11s');
  expect(view.queryByText('Running new build')).toBeNull();
  expect(view.getByRole('button', { name: activity }).getAttribute('aria-expanded')).toBe('true');
});

test('pending permission A and answered question B survive replay with the same agent-local tool ID', async () => {
  const pending: Interaction = {
    id: 'p',
    time: at(2),
    agent_id: 'A',
    tool_call_id: 'call',
    kind: 'permission',
    state: 'pending',
    title: 'Publish report',
    options: [
      { id: 'once', label: 'Allow once' },
      { id: 'deny', label: 'Deny', reject: true },
    ],
  };
  const question: Interaction = {
    id: 'q',
    time: at(3),
    agent_id: 'B',
    tool_call_id: 'call',
    kind: 'question',
    state: 'answered',
    title: 'Which folder?',
    questions: [{ text: 'Which folder?', choices: ['docs', 'src'], custom: false }],
    resolution: 'Answered: docs',
  };
  const session = {
    id: props.sessionId,
    workdir: props.workdir,
    capabilities: { permissions: true },
    subagents: [],
  } as SessionDetail;
  const respond = vi.fn(async () => ({ ...pending, state: 'rejected' as const }));
  const update = vi.fn();
  const draw = (interactions: Interaction[]) => (
    <ApiContext.Provider value={{ ...api, respond }}>
      <Transcript
        {...props}
        items={[user, say('m', 'The deploy key has expired.')]}
        interactions={interactions}
        live
        working={false}
        turnTimings={[timing]}
      />
      {interactions
        .filter((ix) => ix.state === 'pending')
        .map((ix) => (
          <InteractionCard key={ix.id} interaction={ix} session={session} onUpdate={update} />
        ))}
      <textarea aria-label="Draft" />
    </ApiContext.Provider>
  );
  const view = render(draw([pending, question]));
  const answer = within(view.getByRole('region', { name: 'Question' })).getByRole('button', { name: /Which folder/ });
  fireEvent.click(answer);
  fireEvent.click(view.getByRole('button', { name: activity }));
  const draft = view.getByRole('textbox') as HTMLTextAreaElement;
  draft.value = 'Keep my draft';
  draft.focus();
  view.rerender(draw([{ ...question }, { ...pending }]));
  expect(document.activeElement).toBe(draft);
  expect(draft.value).toBe('Keep my draft');
  expect(answer.getAttribute('aria-expanded')).toBe('true');
  expect(view.getByRole('button', { name: activity }).getAttribute('aria-expanded')).toBe('true');
  expect(view.getAllByRole('region', { name: 'Question' })).toHaveLength(1);
  expect(view.getByRole('button', { name: 'Allow once' })).toBeTruthy();
  expect(view.getByText('The deploy key has expired.')).toBeTruthy();
  expect(respond).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole('button', { name: 'Deny' }));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(respond).toHaveBeenCalledTimes(1);
  expect(respond).toHaveBeenCalledWith(props.sessionId, pending.id, { decision: 'deny' });
  view.rerender(draw([question, { ...pending, state: 'rejected' }]));
  expect(view.queryByRole('button', { name: 'Allow once' })).toBeNull();
  expect(respond).toHaveBeenCalledTimes(1);
});

test('live dependencies use IDs and open rows stay visible when completed work folds', () => {
  const rows: Todo[] = [
    { id: 'done', title: 'Install', status: 'done', changed_at: at(1) },
    { id: 'build', title: 'Build', status: 'done', changed_at: at(2) },
    { id: 'test', title: 'Test', status: 'in_progress', changed_at: at(3) },
    {
      id: 'publish',
      title: 'Publish',
      status: 'blocked',
      changed_at: at(4),
      note: 'Missing key',
      depends_on: ['test', 'missing', 'publish', 'done', 'test'],
    },
  ];
  const draw = (todos: Todo[]) => (
    <LiveTodosContext.Provider value={{ known: true, touched: true, counts: {}, todos }}>
      <Transcript {...props} items={[user, run('test', 2, 'check')]} turnTimings={[timing]} live working />
    </LiveTodosContext.Provider>
  );
  const view = render(draw(rows));
  const list = view.getByRole('region', { name: 'Todo for this turn' });
  expect(list.textContent).toContain('Missing key');
  expect(within(list).getByText('Depends on Test')).toBeTruthy();
  expect(within(list).queryByText('Install')).toBeNull();
  fireEvent.click(within(list).getByRole('button', { name: 'Show 2 completed' }));
  expect(within(list).getByText('Install')).toBeTruthy();
  view.rerender(draw(rows.map((t) => ({ ...t, status: 'done' }))));
  expect(within(list).getByText('Install')).toBeTruthy();
  expect(within(list).queryByText('Depends on Test')).toBeNull();
  fireEvent.click(within(list).getByRole('button', { name: /4 of 4 done/ }));
  expect(within(list).queryByText('Install')).toBeNull();
  view.rerender(draw(rows));
  expect(within(list).getByText('Missing key')).toBeTruthy();
});

test('a dense queue leaves a late blocker visible and expands on demand', () => {
  const queue: Todo[] = Array.from({ length: 18 }, (_, i) => ({
    id: String(i),
    title: 'Step ' + i,
    status: 'pending',
    changed_at: at(1),
  }));
  queue.push({ id: 'blocked', title: 'Publish', status: 'blocked', changed_at: at(2), note: 'Missing access' });
  const view = render(
    <LiveTodosContext.Provider value={{ known: true, touched: true, counts: {}, todos: queue }}>
      <Transcript {...props} items={[user, run('call', 2, 'check')]} turnTimings={[timing]} live working />
    </LiveTodosContext.Provider>,
  );
  expect(view.getByText('Missing access')).toBeTruthy();
  expect(view.queryByText('Step 17')).toBeNull();
  fireEvent.click(view.getByRole('button', { name: 'Show 14 more' }));
  expect(view.getByText('Step 17')).toBeTruthy();
});

test('test failures stay visible while work continues and a new attempt takes their place', () => {
  const failure: Item = {
    id: 'test',
    time: at(1),
    kind: 'tool',
    tool: {
      name: 'bash',
      status: 'completed',
      exit_code: 1,
      display_arg: 'go test ./...',
      tests: { passed: 2, failed: 3 },
    },
  };
  const draw = (items: Item[]) => <Transcript {...props} items={items} turnTimings={[timing]} live working />;
  const view = render(draw([user, failure]));
  const receipt = /3 failed\. Show the command/;
  expect(view.getByRole('button', { name: receipt })).toBeTruthy();
  view.rerender(draw([user, failure, run('retry', 4, 'go test ./...')]));
  expect(view.queryByRole('button', { name: receipt })).toBeNull();
  fireEvent.click(view.getByRole('button', { name: activity }));
  expect(view.getByText('2 passed · 3 failed')).toBeTruthy();
});

test('a native continuation keeps the first checkpoint inspectable and the last reply visible', () => {
  const checkpoint = say('first', 'First pass done.');
  const items: Item[] = [
    user,
    checkpoint,
    { id: 'n', kind: 'notice', text: 'Autopilot continued.', time: at(4) },
    say('answer', 'Both passes done.'),
  ];
  const view = render(
    <Transcript
      {...props}
      items={items}
      turnTimings={[{ ...timing, state: 'completed', ended_at: at(8) }]}
      live={false}
      working={false}
    />,
  );
  expect(view.queryByText('First pass done.')).toBeNull();
  expect(view.getByText('Both passes done.')).toBeTruthy();
  fireEvent.click(view.getByText('Progress update'));
  expect(view.getByText('First pass done.')).toBeTruthy();
});
