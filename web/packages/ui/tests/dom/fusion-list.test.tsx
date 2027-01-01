// The page Agents has the recorded steps of Copilot Fusion below the agents, each of which opens in its place, and the
// page Commands the background commands by the message that they started for (mock t8, given a recorded Critique turn and
// a background command in its latest reply).
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { joinedWords } from './look';
import { openPage, openTask } from './render';

afterEach(() => vi.restoreAllMocks());

test('the pages show the Fusion steps with the agents, and the commands; a step opens with its verdict', async () => {
  const state = data.seed();
  const task = state.tasks.find((t) => t.id === 't8')!;
  const last = [...task.items].reverse().find((i) => i.kind === 'user' && !i.agent_id)!;
  const after = (s: number) => new Date(Date.parse(last.time!) + s * 1000).toISOString();
  task.fusionTurns = [
    {
      id: 'f1',
      started_at: after(1),
      level: 'high',
      pattern: 'critique',
      hint: 'Using Critique: a solver will draft, a critic will review.',
      models: ['kimi-k3', 'gpt-5.6-luna'],
      phases: [
        {
          id: 'f1:phase:0',
          kind: 'draft',
          model: 'kimi-k3',
          status: 'succeeded',
          started_at: after(1),
          ended_at: after(60),
          tokens: 1200,
        },
        {
          id: 'f1:critic',
          kind: 'critic',
          model: 'gpt-5.6-luna',
          effort: 'high',
          status: 'succeeded',
          started_at: after(60),
          ended_at: after(80),
          tokens: 300,
          nano_aiu: 66136000,
          verdict: 'revise',
          note: 'Close races **Hit**.',
          defect: 'A hit after Close is counted.',
        },
        { kind: 'revision', status: 'planned', conditional: true },
      ],
    },
  ];
  task.background_tasks = {
    known: true,
    tasks: [
      {
        id: 'bg-1',
        command: 'go test -race ./...',
        description: 'Race tests',
        status: 'running',
        started_at: after(2),
      },
    ],
  };
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const { user } = await openTask('t8');
  const page = await openPage(user, 'Agents');
  const steps = within(await page.findByRole('region', { name: 'Fusion steps' }));
  expect(steps.getByText('2 models')).toBeTruthy();
  const rows = within(steps.getByRole('list', { name: 'Fusion steps' })).getAllByRole('button');
  expect(rows).toHaveLength(3);
  expect(rows.flatMap(joinedWords)).toEqual([]);
  expect(
    steps.getByRole('button', { name: /^Revision Revision: Runs only if the review asks for changes\s*, planned$/ }),
  ).toBeTruthy();
  const critic = steps.getByRole('button', { name: /^GPT-5\.6 Luna Critic: Asked for changes.*, finished$/ });
  await user.click(critic);
  const card = within(critic.closest<HTMLElement>('.nd-row')!);
  expect(card.getByText('Fusion High critic, high effort, 300 tokens, 0.07 AI credits')).toBeTruthy();
  expect(card.getByText('Hit').tagName).toBe('STRONG');
  expect(card.getByText('A hit after Close is counted.')).toBeTruthy();
  expect(card.getByRole('button', { name: 'Show in the conversation' })).toBeTruthy();
  await user.keyboard('{Escape}{Escape}');

  const commands = await openPage(user, 'Commands');
  const group = within(commands.getByRole('region', { name: /^“/ }));
  expect(
    group.getByRole('button', { name: /^Race tests go test -race .*, background command, running$/ }),
  ).toBeTruthy();
});

test('a Thread with commands and no subagent opens its page from the work column; a command opens with its output and Stop', async () => {
  const state = data.seed();
  const task = state.tasks.find((t) => t.id === 't1')!;
  task.subagents = [];
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const { user } = await openTask('t1');
  const page = await openPage(user, 'Commands');
  const counts = within(page.getByRole('group', { name: 'Show only' }));
  expect(counts.getAllByRole('button').map((b) => b.textContent)).toEqual(['1 running', '2 finished']);
  await user.click(counts.getByRole('button', { name: '2 finished' }));
  expect(page.queryByRole('button', { name: /^Repeat the redraw tests/ })).toBeNull();
  await user.click(counts.getByRole('button', { name: '2 finished' }));
  const row = page.getByRole('button', { name: /^Repeat the redraw tests go test .*, background command, running$/ });
  await user.click(row);
  const card = within(row.closest<HTMLElement>('.nd-row')!);
  expect(card.getByText('go test ./internal/vterm/... -run Redraw -count=200')).toBeTruthy();
  expect(card.getByRole('button', { name: 'Copy the command' })).toBeTruthy();
  await user.click(card.getByRole('button', { name: 'Stop background command: Repeat the redraw tests' }));
  expect(await screen.findByRole('alertdialog', { name: 'Stop “Repeat the redraw tests”?' })).toBeTruthy();
  // Its Escape is not for the page.
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  expect(row.getAttribute('aria-expanded')).toBe('true');
  await user.click(card.getByRole('button', { name: 'Show the output' }));
  expect(await screen.findByRole('heading', { level: 2, name: /Repeat the redraw tests/ })).toBeTruthy();
});
