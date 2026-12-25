// What agents say to each other, in the thread that reads it: the fixtures of `?mock&talk` (src/mock/data.ts talkTasks).
import { screen, within } from '@testing-library/react';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { openDetails } from './details';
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
  expect(document.querySelector('[data-arrival]')).toBeNull();
  openDetails();
  const lines = [...document.querySelectorAll<HTMLElement>('[data-arrival]')];
  expect(lines.map((line) => line.textContent.replace(/ \d+m \d+s$/, ''))).toEqual([
    'Link checkfinished: 63 links, one is broken',
    '3 subagents finished',
    'Start timefailed: the model gave no answer for 90 seconds',
    'Old releasesstopped',
    'Write the preview docsasked: “Which port does the API use now?”',
    'Move the API to a new portanswered: “Port 8080 is free, use that one.”',
    'Write the release notesfinished: The notes are in docs/releases/next.md.',
    'Check the installerdid not answer: its budget is reached',
  ]);
  // The name opens the subagent's view, and the thread.
  await user.click(within(lines[0]).getByRole('button', { name: 'Link check' }));
  await screen.findByRole('region', { name: 'Transcript of Link check' });
  await user.click(within(screen.getByRole('navigation', { name: 'Trail' })).getAllByRole('button')[0]);
  openDetails();
  await user.click(screen.getByRole('button', { name: 'Write the preview docs' }));
  expect(window.location.hash).toBe('#task=t-docs');
});

test('a message to a working subagent shows in its view at once, and waits for its next step', async () => {
  await open('t-talk&agent=s-summary');
  expect(await screen.findByText('Preview port')).toBeTruthy();
  expect(screen.getByText(/^From Move the preview to its own port · .* · waits for its next step$/)).toBeTruthy();
});

test('a message that the subagent read is only in its transcript', async () => {
  await open('t-talk&agent=s-summary', (task) => {
    task.agentItems['s-summary'].push({
      id: 'm3',
      kind: 'user',
      agent_id: 's-summary',
      time: new Date().toISOString(),
      text: 'Name the new setting as well: **Preview port**.',
    });
  });
  expect(await screen.findAllByText('Preview port')).toHaveLength(1);
  expect(screen.queryByText(/waits for its next step/)).toBeNull();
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
  const { user } = await open('t-talk', (task) => {
    task.state = 'completed';
    task.items.push({ id: 'f2', kind: 'assistant', time: new Date().toISOString(), text: 'I told it.' });
    Object.assign(task.turn_timings!.at(-1)!, { state: 'completed', ended_at: new Date().toISOString() });
  });
  await screen.findByText('I told it.');
  await user.click(screen.getAllByRole('button', { name: /Show this turn's details$/ }).at(-1)!);
  expect(screen.getByText(/^1 failed/)).toBeTruthy();
});
