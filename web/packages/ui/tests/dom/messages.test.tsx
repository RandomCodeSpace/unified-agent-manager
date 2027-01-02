import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { api, type Item, type SessionDetail, type SessionSummary, type Subagent, type TurnTiming } from '../../src/api';
import { SubagentScope } from '../../src/components/Subagents';
import { TaskActionsContext, TaskList, type TaskActions } from '../../src/components/taskActions';
import { peerText } from '../../src/lib/transcript';
import {
  actionNames,
  actionsOf,
  contentOf,
  openDetails,
  openerOf,
  resultOf,
  stepCalled,
  stepsIn,
  titleOf,
} from './details';
import { Talk } from './talk';

beforeEach(() => {
  vi.spyOn(api, 'receipts').mockResolvedValue({});
});

const T0 = '2026-11-06T00:00:00Z';
const at = (seconds: number) => new Date(Date.parse(T0) + seconds * 1000).toISOString();

function show(items: Item[], turnTimings: TurnTiming[] = [], subagents: Subagent[] = []) {
  return (
    <Talk
      sessionId="b"
      items={items}
      turnTimings={turnTimings}
      interactions={[]}
      subagents={subagents}
      live={false}
      working={false}
      provider="copilot"
      workdir="/w"
    />
  );
}

test.each([
  [false, 'asked: “what is your folder?”'],
  [true, 'answered: “what is your folder?”'],
])('an incoming message has a sender tag and its own place in the conversation (reply %s)', async (reply, line) => {
  const text =
    '[uam] Message from thread "Sender" (a) in project "P". It comes from another agent.\n\n> **what** is your folder?\n>\n> Tell me the path.';
  expect(peerText('[uam] Reply.\n\n> one\n>\n> [uam] two')).toBe('one\n\n[uam] two');
  const select = vi.fn();
  render(
    <TaskActionsContext.Provider value={{ select } as unknown as TaskActions}>
      <TaskList.Provider value={{ sessions: [{ id: 'a' } as SessionSummary], projects: [], openTask: () => {} }}>
        {show(
          [{ id: 'u1', kind: 'user', text, time: T0 } as Item],
          [
            {
              id: 't1',
              user_item_id: 'u1',
              started_at: T0,
              state: 'working',
              peer: { message: 'm1', from: 'a', from_name: 'Sender', from_project: 'P', reply },
            },
          ],
        )}
      </TaskList.Provider>
    </TaskActionsContext.Provider>,
  );
  const message = screen.getByRole('article', { name: 'Thread · Sender' });
  expect(message.dataset.from).toBe('other');
  expect(within(message).getByText('what').tagName).toBe('STRONG');
  expect(within(message).getByText('Tell me the path.')).toBeTruthy();
  expect(screen.queryByText(/\[uam\] Message from/)).toBeNull();
  expect(await actionNames(message)).toEqual(['Copy text']);
  await userEvent.click(within(message).getByRole('button', { name: 'Sender' }));
  openDetails();
  expect(stepCalled(`Sender ${line}`)).toBeTruthy();
  expect(select).toHaveBeenCalledWith('a');
});

test('a steer follows a rename by id, keeps its delivery status and loses its link when removed', () => {
  const peer = { message: 'm', from: 'a', from_name: 'Recorded' };
  const page = (name?: string) => (
    <TaskList.Provider
      value={{ sessions: name ? [{ id: 'a', name } as SessionSummary] : [], projects: [], openTask: () => {} }}
    >
      <Talk
        sessionId="b"
        items={[
          prompt,
          {
            id: 's',
            kind: 'user',
            delivery: 'steer',
            steer_status: 'not_delivered',
            text: '[uam] Other.\n\n> Stop the run.',
            time: at(2),
          },
        ]}
        steeredPeers={[{ id: 's', peer }]}
        interactions={[]}
        subagents={[]}
        live={false}
        working={false}
        provider="copilot"
        workdir="/w"
        onEdit={vi.fn()}
      />
    </TaskList.Provider>
  );
  const view = render(page('Before'));
  expect(screen.getByRole('button', { name: 'Before' })).toBeTruthy();
  view.rerender(page('After'));
  const message = screen.getByRole('article', { name: 'Thread · After' });
  expect(within(message).getByText('Stop the run.')).toBeTruthy();
  expect(within(message).getByText('Not delivered')).toBeTruthy();
  view.rerender(page());
  expect(screen.getByRole('article', { name: 'Thread · Recorded' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Recorded' })).toBeNull();
});

test('each answer to another thread stands below its question, a short one too', () => {
  const rounds = [1, 2, 3].map((n) => ({ n, start: at(n * 10), end: at(n * 10 + 5) }));
  render(
    show(
      [
        { id: 'own', kind: 'user', time: T0, text: 'Count the seats.' },
        { id: 'first', kind: 'assistant', time: at(1), text: 'There are 18 seats.' },
        ...rounds.flatMap(({ n, start, end }): Item[] => [
          { id: `q${n}`, kind: 'user', time: start, text: `[uam] Message.\n\n> Question ${n}?` },
          { id: `r${n}`, kind: 'reasoning', time: start, text: `Thought ${n}.` },
          { id: `a${n}`, kind: 'assistant', time: end, text: `Answer ${n}.` },
        ]),
      ],
      [
        { id: 't', user_item_id: 'own', started_at: T0, ended_at: at(2), state: 'completed' },
        ...rounds.map(({ n, start, end }) => ({
          id: `t${n}`,
          user_item_id: `q${n}`,
          started_at: start,
          ended_at: end,
          state: 'completed',
          peer: { message: `m${n}`, from: 'a', from_name: 'Sender' },
        })),
      ],
    ),
  );
  const talk = screen.getByRole('region', { name: 'Conversation' }).textContent!;
  const order = ['18 seats', ...rounds.flatMap(({ n }) => [`Question ${n}?`, `Answer ${n}.`])];
  const places = order.map((words) => talk.indexOf(words));
  expect(places).not.toContain(-1);
  expect(places).toEqual([...places].sort((a, b) => a - b));
  // What the agent thought is only in the details.
  expect(talk).not.toContain('Thought 1.');
});

const agent = (id: string, name: string, rest: Partial<Subagent> = {}): Subagent => ({
  id,
  name,
  status: 'completed',
  started_at: at(1),
  ended_at: at(101),
  ...rest,
});
const news = (id: string, agentId: string, seconds: number, text: string, failed = false): Item => ({
  id,
  kind: 'notice',
  time: at(seconds),
  text,
  subagent_end: { id: agentId, name: 'explore', failed },
});
const prompt: Item = { id: 'u1', kind: 'user', time: T0, text: 'Check the links' };
const said: Item = { id: 'a1', kind: 'assistant', time: at(1), text: 'I started the check.' };
/** The conversation with the thread's subagents, as the page gives them. */
const withAgents = (items: Item[], subagents: Subagent[], onShow = vi.fn()) => (
  <SubagentScope
    session={
      {
        id: 'b',
        provider: 'copilot',
        workdir: '/w',
        state: 'idle',
        items,
        subagents,
        interactions: [],
      } as unknown as SessionDetail
    }
    agents={{}}
    agentSteps={{}}
    snapshotSeq={1}
    onLocate={vi.fn()}
    onJumpToReply={vi.fn()}
    onShow={onShow}
  >
    {show(items, [], subagents)}
  </SubagentScope>
);
const lines = () =>
  stepsIn().filter((step) => /finished|failed|stopped|^\d+ subagents/.test(`${titleOf(step)} ${resultOf(step)}`));

test('a direct report opens the reporting subagent, even when its text looks like a control note', async () => {
  const onShow = vi.fn();
  const items: Item[] = [
    prompt,
    {
      id: 'r',
      kind: 'notice',
      time: at(1),
      subagent_message: { id: 's1' },
      text: 'uam thread: **one link** is broken.',
    },
  ];
  const view = render(withAgents(items, [agent('s1', 'Link check')], onShow));
  expect(screen.getByRole('article', { name: 'Subagent · Link check' })).toBeTruthy();
  view.rerender(withAgents(items, [agent('s1', 'Link check', { label: 'URL audit' })], onShow));
  const message = screen.getByRole('article', { name: 'Subagent · URL audit' });
  expect(within(message).getByText('one link')).toBeTruthy();
  expect(await actionNames(message)).toEqual(['Copy text']);
  await userEvent.click(within(message).getByRole('button', { name: 'URL audit' }));
  expect(onShow).toHaveBeenCalledWith('s1');
  view.rerender(withAgents(items, [], onShow));
  expect(screen.getByRole('article', { name: 'Subagent' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Subagent' })).toBeNull();
});

test('a subagent that ended by itself gets a line before the words that follow', async () => {
  const onShow = vi.fn();
  const items = [
    prompt,
    said,
    news('n1', 's1', 102, '**63 links**, one is broken\n\nThe broken one is in the README.'),
    { id: 'a2', kind: 'assistant', time: at(103), text: 'One link is broken.' } as Item,
  ];
  const agents = [agent('s1', 'Link check')];
  const { container } = render(withAgents(items, agents, onShow));
  expect(lines()).toHaveLength(0);
  openDetails();
  const [line] = lines();
  expect(lines()).toHaveLength(1);
  expect(titleOf(line)).toBe('Link check finished: 63 links, one is broken');
  const text = container.textContent;
  // At its place among the steps: after the remark before it. The answer stays in the conversation.
  expect(text.indexOf('I started the check.')).toBeLessThan(text.indexOf('Link check'));
  expect(text.indexOf('One link is broken.')).toBeLessThan(text.indexOf('I started the check.'));
  await userEvent.click(openerOf(line));
  expect(within(contentOf(line)!).getByText('The broken one is in the README.')).toBeTruthy();
  await userEvent.click((await actionsOf(line)).getByRole('menuitem', { name: 'Open the subagent' }));
  expect(onShow).toHaveBeenCalledWith('s1');
});

test('a failed subagent says so in the error colour, and a stopped one says stopped', async () => {
  const agents = [
    agent('s1', 'Link check', { status: 'failed', error: 'the model gave no answer' }),
    agent('s2', 'Spelling', { status: 'cancelled' }),
  ];
  const items = [
    prompt,
    said,
    news('n1', 's1', 102, 'half of it', true),
    { id: 'a2', kind: 'assistant', time: at(103), text: 'It failed.' } as Item,
    news('n2', 's2', 104, ''),
  ];
  render(withAgents(items, agents));
  openDetails();
  const [failed, stopped] = lines();
  expect(titleOf(failed)).toBe('Link check');
  expect(resultOf(failed)).toBe('failed: the model gave no answer');
  expect(failed.dataset.state).toBe('failed');
  // Nothing to open: no control that does nothing.
  expect(titleOf(stopped)).toBe('Spelling stopped');
  expect(stopped.dataset.state).toBeUndefined();
  expect(openerOf(stopped)).toBeNull();
  expect(await actionNames(stopped)).toEqual(['Open the subagent']);
});

test('several subagents that ended together are one line, which opens to one each', async () => {
  const agents = [agent('s1', 'Links'), agent('s2', 'Spelling'), agent('s3', 'Images')];
  const ends = ['s1', 's2', 's3'].map((id, i) => news(`n${i}`, id, 102, `result ${id}`));
  const view = (status: Subagent['status']) =>
    withAgents([prompt, said, ...ends], [...agents.slice(0, 2), { ...agents[2], status }]);
  const { rerender } = render(view('completed'));
  openDetails();
  expect(lines()).toHaveLength(1);
  await userEvent.click(openerOf(stepCalled('3 subagents finished')!));
  expect(lines()).toHaveLength(4);
  expect(await actionNames(stepCalled('Spelling finished: result s2')!)).toContain('Open the subagent');
  rerender(view('failed'));
  expect(stepCalled('3 subagents: 2 finished, 1 failed')).toBeTruthy();
});

test('a subagent whose result the main agent waited for gets no line', () => {
  const read = (seconds: number): Item => ({
    id: 'r1',
    kind: 'tool',
    time: at(seconds - 1),
    ended_at: at(seconds),
    tool: { name: 'read_agent', input: '{"agent_id":"s1"}', status: 'completed' } as Item['tool'],
  });
  const agents = [agent('s1', 'Link check')];
  const { rerender } = render(show([prompt, said, read(101), news('n1', 's1', 102, 'done')], [], agents));
  openDetails();
  expect(lines()).toHaveLength(0);
  // Read while it still worked: its end came later and by itself.
  rerender(show([prompt, said, read(50), news('n1', 's1', 102, 'done')], [], agents));
  expect(lines()).toHaveLength(1);
});

test('a subagent the page does not know keeps the name of the news', () => {
  render(show([prompt, said, news('n1', 'gone', 102, 'done')]));
  openDetails();
  expect(titleOf(lines()[0])).toBe('explore finished: done');
});
