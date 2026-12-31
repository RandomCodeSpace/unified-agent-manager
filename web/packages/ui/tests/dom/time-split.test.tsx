import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import { api, type SessionDetail, type TaskUsageMetrics, type TimeSplit } from '../../src/api';
import { AppProvider, type AppContextValue } from '../../src/components/common';
import { ComposerTools } from '../../src/components/ComposerTools';
import { toolsButton } from './tools';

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
const app = { settings: {} } as unknown as AppContextValue;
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
  ],
};

/** A summary row's whole text: its label, figure and sub line. */
const tile = (label: string) => screen.getByText(label, { selector: 'dt' }).parentElement!.textContent;

test('the Usage tab shows the split as the model and local tiles, the waiting in the section line, and each tool folded', async () => {
  const read = vi.spyOn(api, 'taskTimeSplit').mockResolvedValue(split);
  vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue(metrics);
  render(
    <ApiContext.Provider value={api}>
      <AppProvider value={app}>
        <ComposerTools session={session} onAgent={() => {}}>
          {toolsButton}
        </ComposerTools>
      </AppProvider>
    </ApiContext.Provider>,
  );
  await userEvent.click(screen.getByRole('button', { name: /^Tools/ }));
  await userEvent.click(await screen.findByRole('tab', { name: 'Usage' }));
  const time = await screen.findByRole('region', { name: 'This thread' });
  await waitFor(() => expect(tile('Model time')).toBe('Model time4m 12s47 calls · 38%'));
  expect(read).toHaveBeenCalledWith('task-1', expect.any(AbortSignal));
  expect(tile('Local time')).toBe('Local time6m 51s112 runs · 62%');
  expect(tile('Waited for you')).toBe('Waited for you2m 58s3 requests');
  expect(time.textContent).toContain('The percentages exclude time waiting for you.');
  const tools = screen.getByText('Local time by tool').closest<HTMLElement>('[data-panel-fold]')!;
  const head = tools.querySelector('button')!;
  expect(head.getAttribute('aria-expanded')).toBe('false');
  expect(head.textContent!.replace(/\s+/g, ' ').trim()).toBe('Local time by tool 6 tools');
  expect(within(tools).getByText('bash')).toBeTruthy();
  expect(within(tools).getByText('5m 40s')).toBeTruthy();
  expect(within(tools).getByText('38 runs')).toBeTruthy();
  expect(within(tools).getByText('1 more tool')).toBeTruthy();
  expect(within(tools).getByText('web_fetch').closest('[data-panel-fold]')).not.toBe(tools);
  expect(within(tools).getByText('glob').closest('[data-panel-fold]')).toBe(tools);
});

test('a journal without model call records still shows local time and says model time is not recorded', async () => {
  vi.spyOn(api, 'taskTimeSplit').mockResolvedValue({
    ...split,
    model_ms: null,
    model_calls: 0,
    waiting_ms: 0,
    waits: 0,
    tools: [],
  });
  vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue(metrics);
  render(
    <ApiContext.Provider value={api}>
      <AppProvider value={app}>
        <ComposerTools session={session} onAgent={() => {}}>
          {toolsButton}
        </ComposerTools>
      </AppProvider>
    </ApiContext.Provider>,
  );
  await userEvent.click(screen.getByRole('button', { name: /^Tools/ }));
  await userEvent.click(await screen.findByRole('tab', { name: 'Usage' }));
  const time = await screen.findByRole('region', { name: 'This thread' });
  await waitFor(() => expect(tile('Model time')).toBe('Model timeNot recorded0 calls'));
  expect(tile('Local time')).toBe('Local time6m 51s112 runs');
  expect(time.textContent).not.toContain('%');
  expect(time.textContent).not.toContain('Waited for you');
  expect(screen.queryByText('Local time by tool')).toBeNull();
});
