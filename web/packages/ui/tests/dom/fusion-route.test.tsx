// A Copilot Fusion turn shows its route in the running turn's details (a Standard turn, the model it picked), which its live
// line opens, the reviewing phase on its live line, and a row per phase in the work column's Agents (mock t8, a working
// Thread, given the route of a recorded Critique turn). The transcript draws no phase rows.
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { log, openTask, wide } from './render';

afterEach(() => vi.restoreAllMocks());

const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();

test('a Critique turn names its route in its details, its reviewing phase on its live line and a row per phase in the work column', async () => {
  const state = data.seed();
  const task = state.tasks.find((t) => t.id === 't8')!;
  task.turn_activity = {
    ...task.turn_activity!,
    fusion: {
      level: 'high',
      pattern: 'critique',
      hint: 'Using Critique: a solver will draft a result, a critic will review it.',
      models: ['kimi-k3', 'gpt-5.6-luna'],
      phases: [
        {
          id: 'f:phase:0',
          kind: 'draft',
          role: 'solver',
          model: 'kimi-k3',
          status: 'succeeded',
          started_at: ago(90),
          ended_at: ago(20),
          tokens: 148298,
        },
        {
          id: 'f:critic',
          kind: 'critic',
          role: 'critic',
          model: 'gpt-5.6-luna',
          effort: 'high',
          status: 'running',
          started_at: ago(20),
        },
        { kind: 'revision', role: 'solver', status: 'planned', conditional: true },
      ],
    },
  };
  vi.spyOn(data, 'seed').mockReturnValue(state);
  wide();
  const { user } = await openTask('t8');
  // The work column's Agents: one row per step, in plan order, each with its model and what it did or does.
  const steps = within(await screen.findByRole('list', { name: 'Fusion steps' }));
  const rows = steps.getAllByRole('listitem');
  expect(rows.map((r) => r.querySelector('.nd-row-title')!.textContent.trim())).toEqual([
    'Draft · Kimi K3',
    'Critic · GPT-5.6 Luna · high',
    'Revision',
  ]);
  expect(rows[0].textContent).toMatch(/Finished/);
  expect(rows[1].textContent).toMatch(/Reviewing/);
  // The step to come has no time and reads faint; the done one keeps how long it took.
  expect(rows[2].textContent).toContain('Runs only if the review asks for changes');
  expect(rows[2].firstElementChild!.getAttribute('data-look')).toBe('quiet');
  expect(rows[0].textContent).toMatch(/Finished\s+1m 10s\s*$/);
  await user.click(await waitFor(() => log().getByRole('button', { name: /the steps so far$/ })));
  const route = await waitFor(() => log().getByText('Fusion High · Critique · 2 models'));
  expect(route.getAttribute('title')).toMatch(/^Using Critique/);
  expect(screen.queryByRole('region', { name: /at work$/ })).toBeNull();
  await waitFor(() => expect(log().getByText('Critic reviewing').closest('[data-live-line]')).not.toBeNull());
});

test('a Fusion Thread with no agents keeps a Fusion steps row that opens the agents sheet', async () => {
  const state = data.seed();
  const task = state.tasks.find((t) => t.id === 't8')!;
  task.subagents = [];
  task.background_tasks = { known: true, tasks: [] };
  task.turn_activity = { ...task.turn_activity!, fusion: undefined };
  task.model = 'auto';
  vi.spyOn(data, 'seed').mockReturnValue(state);
  wide();
  const { user } = await openTask('t8');
  const agents = within(await screen.findByRole('region', { name: 'Agents' }));
  expect(agents.getByRole('button', { name: /^Agents ?\. Show the Fusion steps$/ })).toBeTruthy();
  await user.click(agents.getByRole('button', { name: 'Fusion steps' }));
  expect(await screen.findByRole('dialog', { name: 'Agents and commands' })).toBeTruthy();
});

test('a Fusion Standard turn names the model it picked and why in its details, with no phase rows', async () => {
  const state = data.seed();
  const task = state.tasks.find((t) => t.id === 't8')!;
  task.turn_activity = {
    ...task.turn_activity!,
    fusion: {
      level: 'standard',
      pattern: 'single',
      hint: 'Copilot Fusion selected Kimi K3 since the task has medium complexity.',
      models: ['kimi-k3'],
      phases: [],
    },
  };
  vi.spyOn(data, 'seed').mockReturnValue(state);
  wide();
  const { user } = await openTask('t8');
  // One model draws no step rows: its route is said in the turn's details alone.
  await screen.findByRole('region', { name: 'Agents' });
  expect(screen.queryByRole('list', { name: 'Fusion steps' })).toBeNull();
  await user.click(await waitFor(() => log().getByRole('button', { name: /the steps so far$/ })));
  const route = await waitFor(() => log().getByText('Fusion Standard · Kimi K3'));
  expect(route.getAttribute('title')).toMatch(/^Copilot Fusion selected Kimi K3/);
  expect(screen.queryByRole('region', { name: 'Fusion at work' })).toBeNull();
});
