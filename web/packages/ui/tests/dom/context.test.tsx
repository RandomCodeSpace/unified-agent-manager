import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  api,
  type ContextAttribution,
  type ContextBreakdown,
  type ContextInfo,
  type SessionDetail,
} from '../../src/api';
import type { AppContextValue } from '../../src/components/common';
import { drawTools, toolsApp, toolsTree } from './tools';

beforeEach(() => {
  vi.spyOn(api, 'contextHeaviest').mockResolvedValue(null);
  vi.spyOn(api, 'contextPrefix').mockResolvedValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

const session = {
  id: 'task-1',
  conversation_id: 'conv-1',
  provider: 'copilot',
  model: 'auto',
  open: true,
  context: { used: 50, limit: 200 },
  capabilities: { context_breakdown: true },
} as unknown as SessionDetail;
const info: ContextInfo = {
  model: 'resolved-model',
  total_tokens: 75,
  limit: 200,
  prompt_token_limit: 160,
  compaction_threshold: 128,
  buffer_tokens: 40,
  system_tokens: 10,
  conversation_tokens: 50,
  tool_definition_tokens: 15,
  mcp_tools_tokens: 5,
};
const attribution: ContextAttribution = {
  model: 'resolved-model',
  model_source: 'autoResolved',
  total_tokens: 75,
  limit: 200,
  prompt_token_limit: 160,
  compaction_threshold: 128,
  buffer_tokens: 40,
  compactions: 2,
  categories: {
    system_prompt: 5,
    custom_instructions: 5,
    system_tools: 10,
    mcp_tools: 5,
    messages: 50,
    free_space: 85,
    buffer: 40,
  },
  entries: [
    { id: 'plugin:tools', kind: 'plugin', label: 'Shared tools', tokens: 30 },
    { id: 'future:child', kind: 'future-kind', label: 'Nested tool', parent_id: 'plugin:tools', tokens: 20 },
  ],
};

const draw = (selected = session, client = api) => drawTools(selected, client);
const LABEL =
  'Total of the breakdown below. The meter and the Tools button count from the latest usage report, so they can differ.';

test('context categories and sources read only when requested and never sum capacity or parents', async () => {
  const read = vi
    .spyOn(api, 'contextBreakdown')
    .mockImplementation(async (_id, sources) => (sources ? { attribution } : { info }));
  const view = draw({ ...session, context: { used: 50, limit: 200, prompt: 60, cached: 20 } });
  expect(read).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  expect(await screen.findByRole('dialog', { name: 'Tools' })).toBeTruthy();
  expect(await screen.findByText('75 of 200 tokens')).toBeTruthy();
  // The headline is the breakdown's own count, labelled apart from the meter's 50 (the button's 25%).
  expect(screen.getByText(LABEL)).toBeTruthy();
  expect(screen.getByText('Latest prompt: 60 tokens')).toBeTruthy();
  expect(screen.getByText('Cached in latest call: 20 tokens')).toBeTruthy();
  // One Context section: no second "Latest report" disagreeing with the breakdown.
  expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual([
    'Context',
    'Capacity',
    'Sources',
    'Largest messages',
  ]);
  expect(screen.queryByText(/not reported yet|occupied|MCP tools are included/)).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
  expect(read.mock.calls[0].slice(0, 2)).toEqual(['task-1', false]);
  // Token churn without a new context report neither polls nor restarts the open reader.
  view.select({ ...session, context: { used: 50, limit: 200, prompt: 61, cached: 20 } });
  expect(screen.getByRole('dialog', { name: 'Tools' })).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(1);
  // A new context report reads the breakdown again while the reader stays open, keeping the last counts meanwhile.
  view.select({ ...session, context: { used: 51, limit: 204, prompt: 61, cached: 20 } });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(screen.getByRole('dialog', { name: 'Tools' })).toBeTruthy();
  // The headline's window is the live report's, the one the composer's meter counts against.
  expect(screen.getByText('75 of 204 tokens')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Show sources' }));
  expect(await screen.findByText('Included in Shared tools')).toBeTruthy();
  expect(screen.getByText('auto → resolved-model')).toBeTruthy();
  expect(screen.getByText('Free space')).toBeTruthy();
  expect(screen.getByText('85 tokens')).toBeTruthy();
  expect(screen.getByText(/Source counts can overlap/)).toBeTruthy();
  expect(screen.queryByText(/^125 of|^50 of/)).toBeNull();
  await userEvent.click(screen.getByText('future-kind', { exact: false }));
  expect(read).toHaveBeenCalledTimes(3);
  expect(read.mock.calls[2].slice(0, 2)).toEqual(['task-1', true]);
  await userEvent.click(screen.getByRole('button', { name: 'Close', exact: true }));
  expect(screen.queryByText('Nested tool')).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Tools' })));
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  await screen.findByText('Including MCP tools');
  expect(read).toHaveBeenCalledTimes(4);
});

test('the model is named as the picker names it, with the route that chose it, and compaction uses the CLI threshold', async () => {
  vi.spyOn(api, 'contextBreakdown').mockResolvedValue({ info });
  const meta = {
    providers: [
      {
        name: 'copilot',
        models: [
          { id: 'auto', name: 'Auto' },
          { id: 'resolved-model', name: 'Resolved-Model' },
        ],
      },
    ],
  };
  render(toolsTree({ session, app: { ...toolsApp, meta } as unknown as AppContextValue }));
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  const name = await screen.findByText('Auto → Resolved-Model');
  expect(name.getAttribute('title')).toBe('resolved-model');
  // One compaction number: the CLI's (128), not 80% of the 200-token limit (160).
  expect(screen.getByText('Compacts at 128 tokens')).toBeTruthy();
  expect(screen.queryByText(/Compacts at 80%/)).toBeNull();
});

test('closed and unsupported providers keep quick totals without resuming or requesting metadata', async () => {
  const read = vi.spyOn(api, 'contextBreakdown').mockResolvedValue({ info });
  const view = draw({ ...session, open: false });
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  expect(await screen.findByText('Context breakdown is unavailable for a closed thread.')).toBeTruthy();
  expect(screen.queryByText(LABEL)).toBeNull();
  expect(read).not.toHaveBeenCalled();
  // Tools stays open while the Thread opens; the tab follows the open state.
  view.select({ ...session, capabilities: {} as SessionDetail['capabilities'] });
  expect(await screen.findByText(/Compacts at 80%/)).toBeTruthy();
  expect(screen.queryByText('Show sources')).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

test('a draft Thread is not closed: its context waits for the Thread to start', async () => {
  const read = vi.spyOn(api, 'contextBreakdown').mockResolvedValue({ info });
  draw({ ...session, id: '', conversation_id: '', open: false, context: undefined });
  await userEvent.click(screen.getByRole('button', { name: /^Tools/ }));
  expect(await screen.findByText('Context breakdown is reported once the thread starts.')).toBeTruthy();
  expect(screen.queryByText(/closed thread/)).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

test('missing native context is unavailable and an error remains an error', async () => {
  const read = vi.spyOn(api, 'contextBreakdown').mockResolvedValue({});
  const view = draw({ ...session, context: undefined });
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  expect(await screen.findByText('Context breakdown has not been initialized by this conversation.')).toBeTruthy();
  expect(screen.queryByText(/^0 of/)).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Close', exact: true }));
  read.mockRejectedValue(new Error('Context service unavailable'));
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  expect(await screen.findByText('Context service unavailable')).toBeTruthy();
  view.unmount();
});

test('selection changes and closing abort reads and ignore late results', async () => {
  let deliver!: (data: ContextBreakdown) => void;
  const read = vi
    .spyOn(api, 'contextBreakdown')
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          deliver = resolve;
        }),
    )
    .mockResolvedValue({ info });
  const view = draw();
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  const signal = read.mock.calls[0][2]!;
  view.select({ ...session, model: 'different' });
  expect(signal.aborted).toBe(true);
  await act(async () => deliver({ attribution }));
  expect(screen.queryByText('Shared tools')).toBeNull();
  expect(screen.queryByRole('dialog', { name: 'Tools' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  await screen.findByText('Including MCP tools');
  const secondSignal = read.mock.calls[1][2]!;
  await userEvent.click(screen.getByRole('button', { name: 'Close', exact: true }));
  expect(secondSignal.aborted).toBe(true);
});

test('a phone opens the shared sheet and reads from its owning API client', async () => {
  const media = { matches: true, addEventListener: () => {}, removeEventListener: () => {} };
  vi.spyOn(window, 'matchMedia').mockReturnValue(media as unknown as MediaQueryList);
  const localRead = vi.spyOn(api, 'contextBreakdown');
  const remoteRead = vi.fn(async () => ({ info }));
  draw(session, { ...api, contextBreakdown: remoteRead });
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  expect(await screen.findByRole('dialog', { name: 'Tools' })).toBeTruthy();
  await screen.findByText('75 of 200 tokens');
  expect(remoteRead).toHaveBeenCalledTimes(1);
  expect(localRead).not.toHaveBeenCalled();
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tools' })).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Tools' })));
});

test('changing the owning API closes and disposes the old reader before another source read', async () => {
  const local = vi.spyOn(api, 'contextBreakdown').mockResolvedValue({ info });
  const remote = vi.fn(async () => ({ info: { ...info, model: 'remote-model' } }));
  const view = draw();
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  await screen.findByText('Including MCP tools');
  const previousSignal = local.mock.calls[0][2]!;
  view.selectOwner({ ...api, contextBreakdown: remote });
  expect(previousSignal.aborted).toBe(true);
  expect(screen.queryByRole('dialog', { name: 'Tools' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  await screen.findByText('auto → remote-model');
  expect(remote).toHaveBeenCalledTimes(1);
  expect(local).toHaveBeenCalledTimes(1);
});

test('the largest messages read once per opening, again when a turn ends and after Compact now, which runs only between turns', async () => {
  const command = vi.spyOn(api, 'command').mockResolvedValue({ request_id: 'r', status: 'accepted', time: '' });
  vi.spyOn(api, 'contextBreakdown').mockImplementation(async () => ({
    info: { ...info, total_tokens: command.mock.calls.length ? 30 : 75 },
  }));
  const heaviest = vi
    .spyOn(api, 'contextHeaviest')
    .mockResolvedValue({ total_tokens: 75, messages: [{ id: 'm1', role: 'tool', label: 'tool: bash', tokens: 40 }] });
  const view = draw({ ...session, state: 'working' } as SessionDetail);
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  expect(await screen.findByText('tool: bash')).toBeTruthy();
  expect(screen.getByText('tool: bash').closest('li')?.textContent).toBe('tool: bash40 tokens');
  expect(heaviest).toHaveBeenCalledTimes(1);
  const compact = screen.getByRole('button', { name: 'Compact now' });
  expect(compact.hasAttribute('disabled')).toBe(true);
  expect(screen.getByText(/uses model tokens/)).toBeTruthy();
  // Token churn while open does not poll the list; the end of the turn reads it again.
  view.select({ ...session, state: 'working', context: { used: 45, limit: 200, prompt: 55 } } as SessionDetail);
  expect(heaviest).toHaveBeenCalledTimes(1);
  view.select({ ...session, state: 'completed', context: { used: 50, limit: 200, prompt: 61 } } as SessionDetail);
  await waitFor(() => expect(heaviest).toHaveBeenCalledTimes(2));
  await userEvent.click(screen.getByRole('button', { name: 'Compact now' }));
  expect(command.mock.calls[0].slice(0, 3)).toEqual(['task-1', 'compact', '']);
  expect(await screen.findByText('Compacted: 75 → 30 tokens in context.')).toBeTruthy();
  await waitFor(() => expect(heaviest).toHaveBeenCalledTimes(3));
  command.mockResolvedValue({ request_id: 'r', status: 'rejected', error: 'compaction failed', time: '' });
  await userEvent.click(screen.getByRole('button', { name: 'Compact now' }));
  expect(await screen.findByText('compaction failed')).toBeTruthy();
});

test('the prompt prefix lists MCP tool cost by server and the loaded instruction files, and leaves out what the runtime cannot report', async () => {
  vi.spyOn(api, 'contextBreakdown').mockResolvedValue({ info });
  const prefix = vi.spyOn(api, 'contextPrefix').mockResolvedValue({
    mcp_servers: [
      {
        name: 'docs',
        tokens: 1200,
        tools: [
          { name: 'search', tokens: 1200 },
          { name: 'fetch', tokens: 0, deferred: true },
        ],
      },
      { name: 'tiny', tokens: 30, tools: [{ name: 'ping', tokens: 30 }] },
    ],
    instructions: [
      { label: 'AGENTS.md', path: 'AGENTS.md', location: 'repository', chars: 2400 },
      {
        label: 'go',
        path: '.github/instructions/go.instructions.md',
        location: 'future-place',
        chars: 80,
        conditional: true,
      },
    ],
  });
  const view = draw();
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  const cost = await screen.findByRole('region', { name: 'MCP tool cost' });
  expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual([
    'Context',
    'Capacity',
    'Sources',
    'MCP tool cost',
    'Instruction files',
    'Largest messages',
  ]);
  const servers = [...cost.querySelectorAll('[data-panel-fold] button')];
  expect(servers.map((s) => s.textContent!.replace(/\s+/g, ' ').trim())).toEqual([
    'docs (2) 1,200 tokens',
    'tiny (1) 30 tokens',
  ]);
  expect(servers[0].getAttribute('aria-expanded')).toBe('false');
  await userEvent.click(screen.getByText('docs'));
  expect(
    [...screen.getByRole('list', { name: 'docs tools' }).querySelectorAll('li')].map((li) => li.textContent),
  ).toEqual(['search1,200 tokens', 'fetchOn demand']);
  const files = screen.getByRole('region', { name: 'Instruction files' });
  expect([...files.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
    'AGENTS.mdRepository2,400 chars',
    '.github/instructions/go.instructions.mdfuture-place · only for matching files80 chars',
  ]);
  // Read once per opening: token churn does not poll it.
  view.select({ ...session, context: { used: 60, limit: 200 } } as SessionDetail);
  expect(prefix).toHaveBeenCalledTimes(1);

  // An older CLI reports one half only: the other section is absent, and an empty half says so.
  const reopen = async (next: Awaited<ReturnType<typeof api.contextPrefix>>) => {
    prefix.mockResolvedValue(next);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tools' })).toBeNull());
    await userEvent.click(screen.getByRole('button', { name: /^Tools/ }));
  };
  await reopen({ mcp_servers: null, instructions: [] });
  expect(await screen.findByText('No instruction files loaded.')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'MCP tool cost' })).toBeNull();
  await reopen({ mcp_servers: [], instructions: null });
  expect(await screen.findByText("No MCP tools in this thread's tool set.")).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Instruction files' })).toBeNull();
  await reopen(undefined);
  await screen.findByRole('region', { name: 'Largest messages' });
  expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual([
    'Context',
    'Capacity',
    'Sources',
    'Largest messages',
  ]);
});
