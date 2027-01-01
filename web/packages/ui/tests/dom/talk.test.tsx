// What agents say to each other, in the thread that reads it: the fixtures of `?mock&talk` (src/mock/data.ts talkTasks).
import { screen, within } from '@testing-library/react';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { actionsOf, openDetails, resultOf, stepsIn, titleOf } from './details';
import { renderApp } from './render';

afterEach(() => vi.restoreAllMocks());

/** Opens a thread of the fixtures, `change`d before the page reads it. */
async function open(hash: string, change?: (task: data.MockTask) => void) {
  const tasks = data.talkTasks('/home/user/projects/uam');
  change?.(tasks[0]);
  const spy = vi.spyOn(data, 'talkTasks').mockReturnValue(tasks);
  onTestFinished(() => spy.mockRestore());
  const rendered = renderApp(`?talk#task=${hash}`);
  await screen.findByRole('region', { name: hash.includes('agent') ? /^Transcript of/ : 'Conversation' });
  return rendered;
}

test('each arrival is one line in its place in the details, in simple words', async () => {
  const { user } = await open('t-talk');
  await screen.findByText('A subagent writes the summary.');
  const words = (step: Element) => [titleOf(step), resultOf(step)].filter(Boolean).join(' ');
  /** The steps that tell what came from a subagent or from another thread: some of them began a turn. */
  const arrivals = () =>
    stepsIn().filter((step) => /finished|failed: |stopped$|asked: |answered: |did not answer/.test(words(step)));
  expect(arrivals()).toEqual([]);
  openDetails();
  const lines = arrivals();
  expect(lines.map(words)).toEqual([
    'Link check finished: 63 links, one is broken',
    '3 subagents finished',
    'Start time failed: the model gave no answer for 90 seconds',
    'Old releases stopped',
    'Write the preview docs asked: “Which port does the API use now?”',
    'Move the API to a new port answered: “Port 8080 is free, use that one.”',
    'Write the release notes finished: The notes are in docs/releases/next.md.',
    'Check the installer did not answer: its budget is reached',
  ]);
  // Its menu opens the subagent's view, and the thread.
  await user.click((await actionsOf(lines[0])).getByRole('menuitem', { name: 'Open the subagent' }));
  await screen.findByRole('region', { name: 'Transcript of Link check' });
  await user.click(within(screen.getByRole('navigation', { name: 'Trail' })).getAllByRole('button')[0]);
  openDetails();
  const asked = arrivals().find((step) => titleOf(step).startsWith('Write the preview docs asked'))!;
  await user.click((await actionsOf(asked)).getByRole('menuitem', { name: 'Open the thread' }));
  expect(window.location.hash).toBe('#task=t-docs');
});

test('a message to a working subagent shows in its view at once, and waits for its next step', async () => {
  await open('t-talk&agent=s-summary');
  expect(await screen.findByText('Preview port')).toBeTruthy();
  const message = screen.getByRole('article', { name: 'Thread · Move the preview to its own port' });
  expect(within(message).getByText(/ · waits for its next step$/)).toBeTruthy();
});

test('a message that the subagent read is only in its transcript', async () => {
  const { user } = await open('t-talk&agent=s-summary', (task) => {
    task.agentItems['s-summary'].push({
      id: 'm3',
      subagent_message: { id: 'main', thread: true },
      kind: 'user',
      agent_id: 's-summary',
      time: new Date().toISOString(),
      text: 'Name the new setting as well: **Preview port**.',
    });
  });
  expect(await screen.findAllByText('Preview port')).toHaveLength(1);
  expect(screen.queryByText(/waits for its next step/)).toBeNull();
  const message = screen.getByRole('article', { name: 'Thread · Move the preview to its own port' });
  await user.click(within(message).getByRole('button', { name: 'Thread · Move the preview to its own port' }));
  await screen.findByRole('region', { name: 'Conversation' });
  expect(window.location.hash).toBe('#task=t-talk');
});

test('a message to another subagent, one from before this run and one that cannot be read are not shown', async () => {
  await open('t-talk&agent=s-summary', (task) => {
    const sent = task.items.find((item) => item.id === 'w1')!;
    sent.time = task.items[0].time;
    task.items.push({
      ...sent,
      id: 'w4',
      time: new Date().toISOString(),
      tool: { ...sent.tool!, display_arg: 's-summary', input: '{"agent_id":"s-summary","message":"cut' },
    });
    task.items.push({
      ...sent,
      id: 'w3',
      time: new Date().toISOString(),
      tool: { ...sent.tool!, input: '{"agent_id":"s-go","message":"Other"}' },
    });
  });
  await screen.findByText('Write a summary of the change in three sentences.');
  expect(screen.queryByText(/waits for its next step/)).toBeNull();
  expect(screen.queryByText('Other')).toBeNull();
});

test('a message to a subagent that is gone counts as a failed step of the turn', async () => {
  await open('t-talk', (task) => {
    task.state = 'completed';
    task.items.push({ id: 'f2', kind: 'assistant', time: new Date().toISOString(), text: 'I told it.' });
    Object.assign(task.turn_timings!.at(-1)!, { state: 'completed', ended_at: new Date().toISOString() });
  });
  await screen.findByText('I told it.');
  openDetails();
  const answer = screen.getByText('I told it.').closest('.nd-talk-message')!;
  expect(stepsIn(answer).filter((step) => step.dataset.state === 'failed')).toHaveLength(1);
});
