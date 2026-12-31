import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { api, type SessionDetail, type TaskUsageMetrics, type TimeSplit } from '../../src/api';
import { drawPage } from './pages';

afterEach(() => {
  vi.restoreAllMocks();
});
const session = {
  id: 'task-1',
  conversation_id: 'conv-1',
  provider: 'copilot',
  model: 'auto',
  state: 'idle',
  open: true,
  usage: { ai_units: 9 },
  context: { used: 50, limit: 200 },
  capabilities: { usage: true, usage_metrics: true },
} as unknown as SessionDetail;
const metrics: TaskUsageMetrics = {
  started_at: '2026-10-09T00:00:00Z',
  user_requests: 1,
  premium_request_cost: 0,
  api_duration_ms: 700,
  last_input: 1,
  last_output: 1,
  code_changes: { files: 0, added: 0, removed: 0 },
  token_details: [],
  models: [],
  agents: [],
};
const split: TimeSplit = {
  model_ms: 252_000,
  model_calls: 47,
  local_ms: 411_000,
  local_runs: 112,
  waiting_ms: 178_000,
  waits: 3,
  tools: [
    { name: 'bash', ms: 340_000, runs: 38 },
    { name: 'edit', ms: 38_000, runs: 41 },
    { name: 'view', ms: 21_000, runs: 27 },
    { name: 'uam_receipts', ms: 12_000, runs: 6 },
    { name: 'glob', ms: 4_000, runs: 3 },
    { name: 'web_fetch', ms: 2_000, runs: 1 },
    { name: 'web_search', ms: 1_000, runs: 1 },
  ],
};

/** A summary row's whole text: its label, figure and sub line. */
const tile = (label: string) => screen.getByText(label, { selector: 'dt *' }).closest('dt')!.parentElement!.textContent;

test('the time of the thread: the model, the tools and the waiting, in a bar and as rows, and each tool in a fold', async () => {
  const read = vi.spyOn(api, 'taskTimeSplit').mockResolvedValue(split);
  vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue(metrics);
  drawPage('usage', session);
  const part = await screen.findByRole('region', { name: 'This thread' });
  await waitFor(() => expect(tile('Model')).toBe('Model47 calls4m 12s'));
  expect(read).toHaveBeenCalledWith('task-1', expect.any(AbortSignal));
  expect(tile('Tools')).toBe('Tools112 runs6m 51s');
  expect(tile('Waited for you')).toBe('Waited for you3 requests2m 58s');
  expect(
    within(part)
      .getByRole('img', { name: /Time in this thread/ })
      .getAttribute('aria-label'),
  ).toMatch(/Model 4m 12s, Tools 6m 51s, Waited for you 2m 58s/);
  // What a fold holds is not drawn while it is closed.
  const fold = within(part).getByRole('button', { name: /^Time by tool/ });
  expect(fold.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByText('bash')).toBeNull();
  await userEvent.click(fold);
  expect(screen.getByText('bash').closest('li')!.textContent).toBe('bash38 runs5m 40s');
  expect(screen.getByText('web_fetch').closest('li')!.textContent).toBe('web_fetch1 run2s');
  expect(screen.queryByText('web_search')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: '1 more tool' }));
  expect(screen.getByText('web_search')).toBeTruthy();
});

test('a journal without model call records still shows the time of the tools and says that the one of the model is not recorded', async () => {
  vi.spyOn(api, 'taskTimeSplit').mockResolvedValue({
    ...split,
    model_ms: null,
    model_calls: 0,
    waiting_ms: 0,
    waits: 0,
    tools: [],
  });
  vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue(metrics);
  drawPage('usage', session);
  const part = await screen.findByRole('region', { name: 'This thread' });
  await waitFor(() => expect(tile('Model')).toBe('Model0 callsNot recorded'));
  expect(tile('Tools')).toBe('Tools112 runs6m 51s');
  expect(within(part).queryByRole('img')).toBeNull();
  expect(part.textContent).not.toContain('Waited for you');
  expect(screen.queryByRole('button', { name: /^Time by tool/ })).toBeNull();
});
