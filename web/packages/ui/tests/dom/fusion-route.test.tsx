// A Copilot Fusion turn shows its route in the running turn's details (a Standard turn, the model it picked), which its live
// line opens, and the reviewing phase on its
// live line and on the strip (mock t8, a working Thread, given the route of a recorded Critique turn). A row per phase is the
// work column's now: the transcript draws none.
import { screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import * as data from '../../src/mock/data';
import { log, openTask } from './render';

afterEach(() => vi.restoreAllMocks());

const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();

test('a Critique turn names its route in its details and its reviewing phase on its live line, with no phase rows in the transcript', async () => {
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
  const { user } = await openTask('t8');
  await user.click(await waitFor(() => log().getByRole('button', { name: /Show the steps so far$/ })));
  const route = await waitFor(() => log().getByText('Fusion High · Critique · 2 models'));
  expect(route.getAttribute('title')).toMatch(/^Using Critique/);
  expect(screen.queryByRole('region', { name: /at work$/ })).toBeNull();
  await waitFor(() => expect(log().getByText('Critic reviewing').closest('[data-live-line]')).not.toBeNull());
  await waitFor(() => expect(screen.getByText(/^Critic reviewing, /, { selector: '.sr-only' })).toBeTruthy());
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
  const { user } = await openTask('t8');
  await user.click(await waitFor(() => log().getByRole('button', { name: /Show the steps so far$/ })));
  const route = await waitFor(() => log().getByText('Fusion Standard · Kimi K3'));
  expect(route.getAttribute('title')).toMatch(/^Copilot Fusion selected Kimi K3/);
  expect(screen.queryByRole('region', { name: 'Fusion at work' })).toBeNull();
});
