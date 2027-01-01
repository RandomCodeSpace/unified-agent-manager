import { about } from './about';
import { withUam } from './render';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { shownText } from './details';
import { afterEach, expect, test, vi } from 'vitest';
import { api, type SessionDetail, type TaskUsageMetrics, type TimeSplit, type UsageMetricModel } from '../../src/api';
import { drawPage } from './pages';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const session = {
  id: 'task-1',
  conversation_id: 'conv-1',
  provider: 'copilot',
  model: 'auto',
  open: true,
  usage: { ai_units: 9 },
  context: { used: 50, limit: 200 },
  capabilities: { usage: true, usage_metrics: true },
} as unknown as SessionDetail;
const model: UsageMetricModel = {
  model: 'model-a',
  requests: 3,
  premium_request_cost: 0.5,
  input: 100,
  output: 20,
  cache_read: 80,
  cache_write: 10,
  token_details: [{ type: 'future', tokens: 11 }],
};
const metrics: TaskUsageMetrics = {
  started_at: '2026-10-09T00:00:00Z',
  current_model: 'native-current',
  user_requests: 1,
  premium_request_cost: 0.5,
  api_duration_ms: 700,
  ai_units: 2,
  last_input: 100,
  last_output: 20,
  code_changes: { files: 1, added: 5, removed: 2 },
  token_details: [],
  models: [model],
  agents: [{ id: 'main', ai_units: 2, api_duration_ms: 700, models: [model] }],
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
  ],
};

/** A summary row's whole text: its label, figure and sub line. */
const tile = (label: string) => screen.getByText(label, { selector: 'dt' }).parentElement!.textContent;

const draw = (selected = session, client = api) => drawPage('usage', selected, client);
/** The words of a control, one space between two. */
const words = (el: Element) => shownText(el).replaceAll(/\s+/g, ' ').trim();
const part = () => screen.getByRole('region', { name: 'This thread' });
const fold = (name: RegExp) => within(part()).getByRole('button', { name });
/** The page has the native numbers: the row that opens the table of the models stands only then. */
const tablesReady = () => screen.findByRole('button', { name: /^By model/ });
const rows = (table: string) =>
  within(screen.getByRole('table', { name: table }))
    .getAllByRole('row')
    .map((row) => [...row.children].map((c) => c.textContent));

test('the numbers are read as the page opens, at each new report and at Refresh; what is reported is not added to what is counted', async () => {
  const read = vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue(metrics);
  vi.spyOn(api, 'taskTimeSplit').mockResolvedValue(split);
  const view = draw();
  // The model that runs is on the fold, the choice that led to it inside, and the raw id is the tip.
  expect(words(await tablesReady())).toBe('By model native-current');
  expect(within(part()).getByText('native-current').title).toBe('native-current');
  expect(shownText(part())).toContain('9.0 AI credits, 1 request');
  await userEvent.click(fold(/^By model/));
  expect(screen.getByText('auto, now native-current')).toBeTruthy();
  expect(
    screen.getByText(
      (_, el) => el?.textContent === 'Native AI credits 2.0, premium request cost 0.5, model API time 700 ms ',
    ),
  ).toBeTruthy();
  // What the model did not report stays unknown.
  expect(rows('Usage by model')).toEqual([
    ['Model', 'Requests', 'Premium', 'AI credits', 'In', 'Out'],
    ['model-a', '3', '0.5', 'Not reported', '100', '20'],
  ]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(read.mock.calls[0][0]).toBe('task-1');
  // A new report reads again while the page stays open; no clock does.
  view.select({ ...session, usage: { ai_units: 10 }, context: { used: 60, limit: 200 } });
  expect(shownText(part())).toContain('10 AI credits, 1 request');
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  vi.useFakeTimers();
  act(() => vi.advanceTimersByTime(60_000));
  expect(read).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
  await userEvent.click(fold(/^By agent/));
  expect(read).toHaveBeenCalledTimes(2);
  await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
});

test('the budget comes first, then the numbers of this thread, then four folded tables', async () => {
  const rich: UsageMetricModel = {
    model: 'model-b',
    requests: 40,
    premium_request_cost: 1.5,
    ai_units: 7.5,
    input: 1_180_000,
    output: 41_900,
    cache_read: 900_000,
    cache_write: 20_000,
    reasoning: 12_000,
    cache_expires_at: '2026-10-22T10:00:00Z',
    token_details: [{ type: 'image', tokens: 4_321 }],
  };
  vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue({
    ...metrics,
    user_requests: 12,
    token_details: [{ type: 'prompt', tokens: 1_234_567 }],
    code_changes: { files: 4, added: 120, removed: 33 },
    models: [model, rich],
    agents: [
      { id: 'main', ai_units: 2, api_duration_ms: 58_200, models: [model] },
      { id: 'agent-1', name: 'explore', ai_units: 7.5, api_duration_ms: 5_000, models: [rich] },
    ],
  });
  vi.spyOn(api, 'taskTimeSplit').mockResolvedValue(split);
  draw({
    ...session,
    state: 'working',
    budget: { credits: 20, spent: 12.4, quota_percent: 80, quota_used: 41 },
  } as SessionDetail);
  await tablesReady();
  // The first region is the page, named by its title.
  const parts = screen.getAllByRole('region').map((r) => r.querySelector('h3')?.textContent);
  expect(parts.slice(1)).toEqual(['Context', 'Budget', 'This thread']);
  // The budget is a meter with its line, and the form waits behind Change.
  const budget = within(screen.getByRole('region', { name: 'Budget' }));
  expect(budget.getByText('stops at 20').parentElement!.textContent).toBe(
    '12.4 of 20 AI credits since set · 62%stops at 20',
  );
  expect(budget.getByText('stops at 80%').parentElement!.textContent).toBe('Account quota 41% usedstops at 80%');
  expect(budget.queryByLabelText(/Stop after/)).toBeNull();
  await userEvent.click(budget.getByRole('button', { name: 'Change' }));
  expect((budget.getByLabelText(/Stop after/) as HTMLInputElement).value).toBe('20');
  expect(budget.getByRole('button', { name: 'Set budget' })).toBeTruthy();
  // The counts, in order, with token counts in the one format and the code delta in two tones (css.test.ts).
  expect([...part().querySelectorAll('dl > *')].map(shownText)).toEqual([
    'Model47 calls 4m 12s',
    'Tools112 runs 6m 51s',
    'Waited for you3 requests 2m 58s',
    'Tokens in900.1K from cache 1.2M',
    'Tokens out12K reasoning 41.9K',
    'Code4 files +120−33',
  ]);
  const folds = within(part()).getAllByRole('button');
  expect(folds.map((d) => [words(d), d.getAttribute('aria-expanded')])).toEqual([
    ['Time by tool runs, time', 'false'],
    ['By model native-current', 'false'],
    ['By agent 2 agents', 'false'],
    ['Tokens by model and type', 'false'],
  ]);
  // A closed fold draws no table.
  expect(screen.queryByRole('table')).toBeNull();
  for (const head of folds) await userEvent.click(head);
  expect(rows('Usage by model')).toEqual([
    ['Model', 'Requests', 'Premium', 'AI credits', 'In', 'Out'],
    ['model-a', '3', '0.5', 'Not reported', '100', '20'],
    ['model-b', '40', '1.5', '7.5', '1.2M', '41.9K'],
  ]);
  expect(part().textContent).toContain('model-b: last reported prompt cache expiry');
  expect(rows('Usage by agent')).toEqual([
    ['Agent', 'AI credits', 'Model time', 'Model'],
    ['Main agent', '2.0', '58s', 'model-a'],
    ['explore(agent-1)', '7.5', '5s', 'model-b'],
  ]);
  expect(rows('Tokens by model and type')).toEqual([
    ['Model', 'In', 'Out', 'Cache read', 'Cache write', 'Reasoning'],
    ['model-a', '100', '20', '80', '10', 'Not reported'],
    ['model-b', '1.2M', '41.9K', '900K', '20K', '12K'],
  ]);
  // Compact counts keep their exact value in the title.
  expect(part().querySelector('[title="1,180,000"]')?.textContent).toBe('1.2M');
  expect([...part().querySelectorAll('dl > *')].slice(6).map((el) => el.textContent)).toEqual([
    'prompt1.2M',
    'model-a, future11',
    'model-b, image4,321',
    'Latest main input tokens100',
    'Latest main output tokens20',
  ]);
});

test('requests answered at once (approved by themselves, under a second in all) put no waiting line on This thread', async () => {
  vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue(metrics);
  vi.spyOn(api, 'taskTimeSplit').mockResolvedValue({ ...split, waiting_ms: 400, waits: 8 });
  draw();
  await waitFor(() => expect(tile('Tools')).toContain('112 runs'));
  expect(part().textContent).not.toContain('Waited for you');
});

test('a subagent row is named by what it was asked to do, with its kind, not its ID', async () => {
  vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue({
    ...metrics,
    agents: [
      { id: 'agent-1', name: 'general-purpose', ai_units: 1, api_duration_ms: 5, models: [] },
      { id: 'agent-2', name: 'explore', ai_units: 1, api_duration_ms: 5, models: [] },
    ],
  });
  draw({
    ...session,
    subagents: [{ id: 'agent-1', name: 'general-purpose', description: 'Explore the auth flow', status: 'completed' }],
  } as unknown as SessionDetail);
  await tablesReady();
  await userEvent.click(fold(/^By agent/));
  // Without a recorded subagent the reported name and ID stay the only identity.
  expect(rows('Usage by agent').map(([name]) => name)).toEqual([
    'Agent',
    'Explore the auth flow(general-purpose)',
    'explore(agent-2)',
  ]);
});

test('a row Copilot keys by subagent type is named once by its type, and a note says the type is grouped', async () => {
  vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue({
    ...metrics,
    agents: [
      { id: 'general-purpose', name: 'general-purpose', ai_units: 2, api_duration_ms: 5, models: [] },
      { id: 'agent-2', name: 'explore', ai_units: 1, api_duration_ms: 5, models: [] },
    ],
  });
  draw({
    ...session,
    subagents: [
      { id: 'sub-1', name: 'general-purpose', description: 'List the text files', status: 'completed' },
      { id: 'sub-2', name: 'general-purpose', description: 'List them again', status: 'completed' },
    ],
  } as unknown as SessionDetail);
  await tablesReady();
  await userEvent.click(fold(/^By agent/));
  expect(rows('Usage by agent').map(([name]) => name)).toEqual(['Agent', 'general-purpose', 'explore(agent-2)']);
  expect(await about(userEvent.setup(), 'subagents by type')).toBe(
    'Copilot reports all subagents of one type together, in one row.',
  );
});

test('closed and settled threads read no native numbers and open nothing; a provider without them keeps the quick report', async () => {
  const read = vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue(metrics);
  vi.spyOn(api, 'taskTimeSplit').mockResolvedValue(split);
  const view = draw({ ...session, open: false });
  expect(await screen.findByText('The provider reports no usage of a closed thread.')).toBeTruthy();
  // The rows that need the native read say so, the others keep their numbers.
  await waitFor(() => expect(tile('Tools')).toBe('Tools112 runs 6m 51s'));
  expect(screen.getAllByText('Not available')).toHaveLength(3);
  expect(shownText(part())).toContain('9.0 AI credits');
  expect(screen.queryByRole('button', { name: /^By model/ })).toBeNull();
  view.select({ ...session, stage: 'settled' });
  await screen.findByText('The provider reports no usage of a closed thread.');
  // A settled thread takes no budget.
  expect(screen.queryByRole('region', { name: 'Budget' })).toBeNull();
  view.select({ ...session, capabilities: { ...session.capabilities, usage_metrics: undefined } });
  await waitFor(() => expect(screen.queryByText(/The provider reports no usage/)).toBeNull());
  expect(shownText(part())).toContain('9.0 AI credits');
  expect(read).not.toHaveBeenCalled();
});

test('numbers read while the thread was open do not stay once it closes', async () => {
  vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue(metrics);
  const view = draw();
  await tablesReady();
  view.select({ ...session, open: false });
  expect(await screen.findByText('The provider reports no usage of a closed thread.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^By model/ })).toBeNull();
});

test('a closed Thread takes its tokens from the session log, with cache and reasoning only where recorded; Code stays unavailable', async () => {
  const read = vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue(metrics);
  vi.spyOn(api, 'taskTimeSplit').mockResolvedValue({
    ...split,
    tokens: { input: 1_500_000, output: 42_000, cache_read: 900_000 },
  });
  draw({ ...session, open: false });
  expect(
    await screen.findByText('The provider reports no usage of a closed thread. The tokens are from the session log.'),
  ).toBeTruthy();
  expect(tile('Tokens in')).toBe('Tokens in900K from cache 1.5M');
  expect(tile('Tokens out')).toBe('Tokens out42K');
  expect(tile('Code')).toBe('CodeNot available');
  expect(read).not.toHaveBeenCalled();
});

test('native optional counters remain unknown and failures never become zero totals', async () => {
  const read = vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue({
    ...metrics,
    ai_units: undefined,
    premium_request_cost: 0.000001,
    agents: [],
    truncated: true,
  });
  // Models that report no AI units leave the Thread's AI units not reported.
  const view = draw({ ...session, usage: undefined, models_used: [{ model: 'ollama/qwen3', requests: 3 }] });
  await userEvent.click(await tablesReady());
  expect(screen.getByText(/^Native AI credits Not reported, premium request cost 0\.000001, /)).toBeTruthy();
  expect(shownText(part())).toContain('No AI credits reported yet, 1 request');
  expect(screen.queryByText('0')).toBeNull();
  expect(screen.getByText(/^Some rows of the tables are not shown/)).toBeTruthy();
  view.unmount();
  read.mockRejectedValue(new Error('Native metrics unavailable'));
  draw({ ...session, usage: undefined });
  expect(await screen.findByText('Native metrics unavailable')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^By model/ })).toBeNull();
});

test('another selection and the end of the page end the read; a late answer shows nothing', async () => {
  let deliver!: (data: TaskUsageMetrics) => void;
  const read = vi
    .spyOn(api, 'taskUsageMetrics')
    .mockImplementationOnce(() => new Promise((resolve) => (deliver = resolve)))
    .mockResolvedValue(metrics);
  const view = draw();
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  view.select({ ...session, model: 'next' });
  expect(read.mock.calls[0][1]!.aborted).toBe(true);
  await act(async () => deliver({ ...metrics, current_model: 'obsolete-snapshot' }));
  expect(screen.queryByText('obsolete-snapshot')).toBeNull();
  expect((await tablesReady()).textContent).toContain('native-current');
  view.unmount();
  expect(read.mock.calls[1][1]!.aborted).toBe(true);
});

test('the numbers come from the service that has the thread', async () => {
  const local = vi.spyOn(api, 'taskUsageMetrics');
  const remote = vi.fn(async () => metrics);
  draw(session, { ...api, taskUsageMetrics: remote });
  await tablesReady();
  expect(remote).toHaveBeenCalledTimes(1);
  expect(local).not.toHaveBeenCalled();
});

test('a very long error of the service is cut, and the next read takes it away', async () => {
  const message = 'Connected failure: ' + 'x'.repeat(2_000_000);
  const read = vi.spyOn(api, 'taskUsageMetrics').mockRejectedValueOnce(new Error(message)).mockResolvedValue(metrics);
  draw({ ...session, stage: 'active' });
  const error = await screen.findByText(/^Connected failure: /);
  expect(error.getAttribute('role')).toBe('status');
  expect(error.textContent).toHaveLength(512);
  expect(read).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await tablesReady();
  expect(screen.queryByText(/^Connected failure: /)).toBeNull();
});

test('a running Thread takes a budget in AI credits and quota percent, shows what is spent, and can drop it', async () => {
  vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue(metrics);
  const settings = vi.spyOn(api, 'settings').mockResolvedValue(session);
  const view = draw({ ...session, state: 'working' } as SessionDetail);
  // Without a budget: one line and Set a budget, which opens the form at its first field; a saved budget closes it again.
  expect(await screen.findByText('No limit')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Set budget' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Set a budget' }));
  expect(document.activeElement).toBe(screen.getByLabelText(/Stop after/));
  const setBudget = screen.getByRole('button', { name: 'Set budget' }) as HTMLButtonElement;
  expect(setBudget.disabled).toBe(true);
  await userEvent.type(screen.getByLabelText(/Stop after/), '2.5');
  await userEvent.type(screen.getByLabelText(/Stop at/), '80');
  await userEvent.click(setBudget);
  expect(settings).toHaveBeenCalledWith('task-1', { budget: { credits: 2.5, quota_percent: 80 } });
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Set budget' })).toBeNull());
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Set a budget' }));

  // At the limit a running turn wraps up first, then its handoff ends the conversation.
  view.select({
    ...session,
    state: 'working',
    budget: { credits: 2.5, spent: 2.6, reached: true, wrapping_up: true },
  } as SessionDetail);
  expect(
    screen.getByText(
      withUam(
        /Budget reached: the thread is wrapping up\. A tool already running finishes; UAM denies new ones and has the agent write a handoff\./,
      ),
    ),
  ).toBeTruthy();
  view.select({
    ...session,
    state: 'completed',
    budget: { credits: 2.5, spent: 2.6, reached: true },
    handoff: { at: '2026-10-17T00:00:00Z', reply_id: 'r', facts: '## Facts' },
  } as SessionDetail);
  expect(
    screen.getByText(
      /Budget reached: the handoff is at the end of the conversation\. Raise or remove the budget to send more\./,
    ),
  ).toBeTruthy();

  view.select({
    ...session,
    state: 'cancelled',
    budget: { credits: 2.5, spent: 2.6, quota_percent: 80, reached: true },
  } as SessionDetail);
  expect(screen.getByText('stops at 2.5').parentElement!.textContent).toBe(
    '2.6 of 2.5 AI credits since set · 104%stops at 2.5',
  );
  expect(screen.getByText('stops at 80%').parentElement!.textContent).toBe('Account quota not read yetstops at 80%');
  expect(screen.getByText(withUam(/Budget reached: UAM stopped this thread/))).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Change' }));
  await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
  expect(settings).toHaveBeenLastCalledWith('task-1', { budget: { credits: 0, quota_percent: 0 } });
});
