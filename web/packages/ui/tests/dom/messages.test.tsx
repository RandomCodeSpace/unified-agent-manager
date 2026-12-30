import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { api, type Item, type SessionDetail, type SessionSummary, type Subagent, type TurnTiming } from '../../src/api';
import { SubagentScope } from '../../src/components/Subagents';
import { Transcript } from '../../src/components/Transcript';
import { TaskActionsContext, TaskList, type TaskActions } from '../../src/components/taskActions';
import { peerText } from '../../src/lib/transcript';
import { openDetails, shownText, stepName, titleOf } from './details';
import { joinedWords } from './look';

beforeEach(() => {
  vi.spyOn(api, 'receipts').mockResolvedValue({});
});

const T0 = '2026-11-06T00:00:00Z';
const at = (seconds: number) => new Date(Date.parse(T0) + seconds * 1000).toISOString();

function show(items: Item[], turnTimings: TurnTiming[] = [], subagents: Subagent[] = []) {
  return (
    <Transcript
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
])('a message of another thread is one quiet line (reply %s)', async (reply, line) => {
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
  openDetails();
  // The words of its first line, without Markdown marks.
  const rest = screen.getByRole('button', { name: stepName(new RegExp(`^Sender ${line.replace('?', '\\?')}`)) });
  expect(rest.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('Tell me the path.')).toBeNull();
  await userEvent.click(rest);
  expect(rest.getAttribute('aria-expanded')).toBe('true');
  expect(screen.queryByText(/\[uam\] Message from/)).toBeNull();
  expect(screen.getByText('Tell me the path.')).toBeTruthy();
  await userEvent.click(rest);
  expect(screen.queryByText('Tell me the path.')).toBeNull();
  // The name is a control of its own: it opens the thread.
  await userEvent.click(screen.getByRole('button', { name: 'Open Sender' }));
  expect(select).toHaveBeenCalledWith('a');
});

test('the answer to another thread is in the details with its question, and is no reply to the owner', () => {
  render(
    show(
      [
        { id: 'prompt', kind: 'user', time: T0, text: '[uam] Message.\n\n> status?' },
        { id: 'result', kind: 'assistant', time: at(1), text: 'Finished the review.' },
      ],
      [
        {
          id: 't',
          user_item_id: 'prompt',
          started_at: T0,
          ended_at: at(2),
          state: 'completed',
          peer: { message: 'm', from: 'a', from_name: 'Sender' },
        },
      ],
    ),
  );
  expect(screen.queryByText('Finished the review.')).toBeNull();
  const line = screen.getByRole('button', { name: /^Answered Sender · 2s ?\. Show this turn's details$/ });
  expect(shownText(line)).toBe('Answered Sender · 2s');
  openDetails();
  expect(screen.getByText('Finished the review.')).toBeTruthy();
  expect(screen.getByRole('button', { name: stepName(/^Sender asked: “status\?”/) })).toBeTruthy();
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
const lines = () => [...document.querySelectorAll<HTMLElement>('[data-arrival]')];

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
  const rest = within(line).getByRole('button', {
    name: stepName(/^Link check finished: 63 links, one is broken Done 1m 40s$/),
  });
  expect(joinedWords(rest)).toEqual([]);
  const text = container.textContent;
  // At its place among the steps: after the remark before it. The answer stays in the conversation.
  expect(text.indexOf('I started the check.')).toBeLessThan(text.indexOf('Link check'));
  expect(text.indexOf('One link is broken.')).toBeLessThan(text.indexOf('I started the check.'));
  await userEvent.click(rest);
  expect(within(line).getByText('The broken one is in the README.')).toBeTruthy();
  await userEvent.click(within(line).getByRole('button', { name: 'Open Link check' }));
  expect(onShow).toHaveBeenCalledWith('s1');
});

test('a failed subagent says so in the error colour, and a stopped one says stopped', () => {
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
  expect(titleOf(failed)).toBe('Link check failed: the model gave no answer');
  expect(failed.getAttribute('data-state')).toBe('failed');
  // Nothing to open: no control that does nothing.
  expect(titleOf(stopped)).toBe('Spelling stopped');
  expect(stopped.getAttribute('data-state')).toBe('done');
  expect(within(stopped).queryByRole('button', { name: /stopped/ })).toBeNull();
});

test('several subagents that ended together are one line, which opens to one each', async () => {
  const agents = [agent('s1', 'Links'), agent('s2', 'Spelling'), agent('s3', 'Images')];
  const ends = ['s1', 's2', 's3'].map((id, i) => news(`n${i}`, id, 102, `result ${id}`));
  const view = (status: Subagent['status']) =>
    withAgents([prompt, said, ...ends], [...agents.slice(0, 2), { ...agents[2], status }]);
  const { rerender } = render(view('completed'));
  openDetails();
  expect(lines()).toHaveLength(1);
  await userEvent.click(screen.getByRole('button', { name: stepName(/^3 subagents finished/) }));
  expect(lines()).toHaveLength(4);
  expect(screen.getByRole('button', { name: 'Open Spelling' })).toBeTruthy();
  expect(screen.getByRole('button', { name: stepName(/^Spelling finished: result s2/) })).toBeTruthy();
  rerender(view('failed'));
  expect(screen.getByRole('button', { name: stepName(/^3 subagents: 2 finished, 1 failed/) })).toBeTruthy();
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
