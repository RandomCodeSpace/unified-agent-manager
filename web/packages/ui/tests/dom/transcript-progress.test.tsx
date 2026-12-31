import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import { api, type Interaction, type Item, type SessionDetail, type TurnTiming } from '../../src/api';
import { InteractionCard } from '../../src/components/Interactions';
import { Transcript } from '../../src/components/Transcript';
import { mergeItems } from '../../src/lib/historyWindow';
import { countsOf, stepCalled } from './details';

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
/** The control that opens a turn's steps: its live line while it runs, else its end line. */
const activity = /the steps so far$|this turn's details$/;

test('the live line keeps its place through parallel events and replay, and its steps hold each open call once', () => {
  const build = run('build', 1, 'build project');
  const check = run('check', 2, 'check project');
  const items = [user, build, check, say('note', 'The preview still uses the old cache.')];
  const draw = (list: Item[]) => <Transcript {...props} items={list} turnTimings={[timing]} working live />;
  const view = render(draw(items));
  const progress = view.container.querySelector('[data-turn-progress]');
  // No row for either call and no count of open calls: the live line alone.
  expect(progress?.textContent).not.toMatch(/open calls|check project|build project/);
  const button = view.getByRole('button', { name: activity });
  expect(progress?.contains(button)).toBe(true);
  fireEvent.click(button);
  expect(view.container.querySelectorAll('#item-check')).toHaveLength(1);
  expect(stepCalled('Running build project')).toBeTruthy();
  expect(stepCalled('Running check project')).toBeTruthy();
  expect(countsOf()).toBe('2 steps');
  const failure: Item = { ...check, tool: { ...check.tool!, status: 'failed', output: 'error: missing config' } };
  const settled = [user, build, failure, items[3]];
  view.rerender(draw(mergeItems(settled, items, 'older')));
  expect(view.container.querySelector('[data-turn-progress]')).toBe(progress);
  expect(view.getByRole('button', { name: activity })).toBe(button);
  expect(button.getAttribute('aria-expanded')).toBe('true');
  expect(countsOf()).toBe('2 steps, 1 failed');
  expect(stepCalled('Ran check project')!.textContent).toContain('error: missing config');
  expect(stepCalled('Running check project')).toBeNull();
  expect(view.container.querySelectorAll('#item-build')).toHaveLength(1);
  expect(view.getByText('The preview still uses the old cache.')).toBeTruthy();
});

test('a new background call does not restart a cut-off call, including in the steps', () => {
  const stopped: TurnTiming = { ...timing, state: 'cancelled', ended_at: at(4) };
  const follow: TurnTiming = { id: 'background', started_at: at(6), state: 'working' };
  const items = [user, run('old', 1, 'old build'), say('prior', 'A report is available.'), run('next', 7, 'new build')];
  const view = render(<Transcript {...props} items={items} turnTimings={[stopped, follow]} working live />);
  // Neither call is a row in the words: the live line opens them.
  expect(view.queryByText(/new build|old build/)).toBeNull();
  fireEvent.click(view.getByRole('button', { name: activity }));
  expect(view.getByText('No result')).toBeTruthy();
  expect(stepCalled('Running old build')).toBeNull();
  expect(stepCalled('Running new build')).toBeTruthy();
  view.rerender(
    <Transcript
      {...props}
      items={items}
      turnTimings={[stopped, { ...follow, state: 'cancelled', ended_at: at(11) }]}
      working={false}
      live={false}
    />,
  );
  expect(view.container.querySelector('[data-turn-end]')!.textContent).toMatch(/^Stopped · 11s/);
  expect(stepCalled('Running new build')).toBeNull();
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

test('test failures stay in the steps while work continues, and the end line is no place for them', () => {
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
  expect(view.queryByText(/3 failed/)).toBeNull();
  fireEvent.click(view.getByRole('button', { name: activity }));
  expect(view.getByTitle('3 failed, 2 passed')).toBeTruthy();
  // A new attempt starts: the failed run stays a step.
  view.rerender(draw([user, failure, run('retry', 4, 'go test ./...')]));
  expect(view.getByTitle('3 failed, 2 passed')).toBeTruthy();
  expect(view.queryByRole('button', { name: /3 failed\. Show the command/ })).toBeNull();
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
  fireEvent.click(view.getByRole('button', { name: activity }));
  // The steps count it and hold it, as the agent wrote it.
  expect(countsOf()).toBe('1 step');
  expect(view.getByText('First pass done.').closest('li')).toBeTruthy();
});
