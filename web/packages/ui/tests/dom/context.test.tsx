import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api, type ContextAttribution, type ContextBreakdown, type SessionDetail } from '../../src/api';
import type { AppContextValue } from '../../src/components/common';
import { about } from './about';
import { shownText } from './details';
import { drawPage, pageApp } from './pages';
import { off } from './render';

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

const draw = (selected = session, client = api) => drawPage('usage', selected, client);
const press = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }));
const context = () => screen.getByRole('region', { name: 'Context' });
const facts = () =>
  [...context().querySelectorAll('dl')].flatMap((list) =>
    [...list.children].map((row) => shownText(row as HTMLElement)),
  );

test('the parts of the context are read as the page opens and at each new report; the details wait for their folds', async () => {
  const read = vi.spyOn(api, 'contextBreakdown').mockResolvedValue({ attribution });
  const view = draw({ ...session, context: { used: 50, limit: 200, prompt: 60, cached: 20 } });
  await waitFor(() => expect(shownText(context())).toContain('75 of 200 tokens'));
  // The five parts, what grows last, in the bar and below it.
  expect(facts()).toEqual(['System prompt5', 'Custom instructions5', 'System tools10', 'MCP tools5', 'Messages50']);
  expect(within(context()).getByRole('img').getAttribute('aria-label')).toContain(
    'System prompt 5, Custom instructions 5, System tools 10, MCP tools 5, Messages 50, Free 125',
  );
  expect(shownText(context())).toContain('Compacts at 128. Latest prompt 60, 20 of it from the cache.');
  expect(read).toHaveBeenCalledTimes(1);
  expect(read.mock.calls[0].slice(0, 2)).toEqual(['task-1', true]);
  // A new prompt count without a new context report reads nothing.
  view.select({ ...session, context: { used: 50, limit: 200, prompt: 61, cached: 20 } });
  expect(read).toHaveBeenCalledTimes(1);
  // A new report reads the parts again; the last ones stay meanwhile, against the window that the ring counts with.
  view.select({ ...session, context: { used: 51, limit: 204, prompt: 61, cached: 20 } });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  expect(shownText(context())).toContain('75 of 204 tokens');

  // The sources came with the parts: a child names its parent, and nothing adds the two together.
  await press(/^Context in detail/);
  expect(facts()).toContain('Free space85');
  await press(/^Sources/);
  expect(await about(userEvent.setup(), 'why the rows overlap')).toMatch(/the sum is more than the total/);
  expect(screen.queryByText('Included in Shared tools')).toBeNull();
  await press(/^future-kind/);
  expect(screen.getByText('Included in Shared tools')).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
  await press('Refresh');
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
});

test('the model is named as the picker names it, with the choice that led to it', async () => {
  vi.spyOn(api, 'contextBreakdown').mockResolvedValue({ attribution });
  const models = [
    { id: 'auto', name: 'Auto' },
    { id: 'resolved-model', name: 'Resolved-Model' },
  ];
  const app = { ...pageApp, meta: { providers: [{ name: 'copilot', models }] } } as unknown as AppContextValue;
  drawPage('usage', session, api, app);
  await userEvent.click(await screen.findByRole('button', { name: /^Context in detail/ }));
  expect(screen.getByText('Auto → Resolved-Model').getAttribute('title')).toBe('resolved-model');
});

test('it compacts at the threshold of the open conversation, else at the one of the settings; the count of the CLI wins', async () => {
  const at = async (settings: object, over: object = {}) => {
    const app = { ...pageApp, settings } as unknown as AppContextValue;
    const quick = { ...session, context: { used: 50_000, limit: 200_000 }, capabilities: {} };
    const view = drawPage('usage', { ...quick, ...over } as SessionDetail, api, app);
    const words = (await screen.findByText(/^Compacts at/)).textContent;
    view.unmount();
    return words;
  };
  expect(await at({ compact_threshold: 60 })).toBe('Compacts at 120K. ');
  expect(await at({})).toBe('Compacts at 160K. ');
  // The settings say 50% now; the conversation opened at 80% and keeps it until it opens again.
  expect(await at({ compact_threshold: 50 }, { compact_threshold: 80 })).toBe('Compacts at 160K. ');
});

test('a closed conversation and a provider without parts keep the quick total, and nothing is read or opened', async () => {
  const read = vi.spyOn(api, 'contextBreakdown').mockResolvedValue({ attribution });
  const view = draw({ ...session, open: false });
  expect(await screen.findByText('The parts are not available for a closed conversation.')).toBeTruthy();
  expect(shownText(context())).toContain('50 of 200 tokens');
  expect(screen.queryByRole('button', { name: 'Compact now' })).toBeNull();
  view.select({ ...session, capabilities: {} as SessionDetail['capabilities'] });
  expect(await screen.findByText(/^Compacts at/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Context in detail/ })).toBeNull();
  expect(read).not.toHaveBeenCalled();
  // The page stays while the conversation opens, and reads then.
  view.select(session);
  await waitFor(() => expect(shownText(context())).toContain('75 of 200 tokens'));
});

test('without a report the page says so, and an error stays an error', async () => {
  const read = vi.spyOn(api, 'contextBreakdown').mockResolvedValue({});
  draw({ ...session, context: undefined });
  expect(await screen.findByText('This conversation has not reported its context yet.')).toBeTruthy();
  expect(screen.queryByText(/^0 of/)).toBeNull();
  read.mockRejectedValue(new Error('Context service unavailable'));
  await press('Refresh');
  expect(await screen.findByText('Context service unavailable')).toBeTruthy();
});

test('another selection and the end of the page end the read; a late answer shows nothing', async () => {
  let deliver!: (data: ContextBreakdown) => void;
  const read = vi
    .spyOn(api, 'contextBreakdown')
    .mockImplementationOnce(() => new Promise((resolve) => (deliver = resolve)))
    .mockResolvedValue({ attribution });
  const view = draw();
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  view.select({ ...session, model: 'different' });
  expect(read.mock.calls[0][2]!.aborted).toBe(true);
  await act(async () => deliver({ attribution: { ...attribution, total_tokens: 199 } }));
  expect(shownText(context())).not.toContain('199');
  await waitFor(() => expect(shownText(context())).toContain('75 of 200 tokens'));
  // The parts of the last conversation do not stay for the next one.
  read.mockReturnValue(new Promise(() => {}));
  view.select({ ...session, model: 'different', conversation_id: 'conv-2' });
  expect(await screen.findByText('Reading the parts…')).toBeTruthy();
  expect(facts()).toEqual([]);
  view.unmount();
  expect(read.mock.calls[2][2]!.aborted).toBe(true);
});

test('the parts come from the service that has the thread', async () => {
  const local = vi.spyOn(api, 'contextBreakdown');
  const remote = vi.fn(async () => ({ attribution }));
  draw(session, { ...api, contextBreakdown: remote });
  await waitFor(() => expect(shownText(context())).toContain('75 of 200 tokens'));
  expect(remote).toHaveBeenCalledTimes(1);
  expect(local).not.toHaveBeenCalled();
});

test('the largest messages are read as their fold opens, again when a turn ends and after Compact now, which runs only between turns', async () => {
  const command = vi.spyOn(api, 'command').mockResolvedValue({ request_id: 'r', status: 'accepted', time: '' });
  vi.spyOn(api, 'contextBreakdown').mockImplementation(async () => ({
    attribution: { ...attribution, total_tokens: command.mock.calls.length ? 30 : 75 },
  }));
  const heaviest = vi
    .spyOn(api, 'contextHeaviest')
    .mockResolvedValue({ total_tokens: 75, messages: [{ id: 'm1', role: 'tool', label: 'tool: bash', tokens: 40 }] });
  const view = draw({ ...session, state: 'working' } as SessionDetail);
  await userEvent.click(await screen.findByRole('button', { name: /^Context in detail/ }));
  expect(heaviest).not.toHaveBeenCalled();
  await press(/^Largest messages/);
  expect((await screen.findByText('tool: bash')).closest('dt')?.parentElement?.textContent).toBe('tool: bash40 tokens');
  expect(heaviest).toHaveBeenCalledTimes(1);
  const compact = screen.getByRole('button', { name: 'Compact now' });
  expect(off(compact)).toBe(true);
  expect(screen.getByText('Compact now waits for the end of the turn.')).toBeTruthy();
  // New counts while the turn runs do not read the list; the end of the turn does.
  view.select({ ...session, state: 'working', context: { used: 45, limit: 200, prompt: 55 } } as SessionDetail);
  expect(heaviest).toHaveBeenCalledTimes(1);
  view.select({ ...session, state: 'completed', context: { used: 50, limit: 200, prompt: 61 } } as SessionDetail);
  await waitFor(() => expect(heaviest).toHaveBeenCalledTimes(2));
  await press('Compact now');
  expect(command.mock.calls[0].slice(0, 3)).toEqual(['task-1', 'compact', '']);
  expect(await screen.findByText('Compacted: 75 → 30 tokens in context.')).toBeTruthy();
  await waitFor(() => expect(heaviest).toHaveBeenCalledTimes(3));
  command.mockResolvedValue({ request_id: 'r', status: 'rejected', error: 'compaction failed', time: '' });
  await press('Compact now');
  expect(await screen.findByText('compaction failed')).toBeTruthy();
});

test('what each request carries: MCP tools by server and the instruction files, without a half that the runtime cannot report', async () => {
  vi.spyOn(api, 'contextBreakdown').mockResolvedValue({ attribution });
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
  await userEvent.click(await screen.findByRole('button', { name: /^Context in detail/ }));
  await press(/^MCP tools and instruction files/);
  const cost = within(await screen.findByRole('region', { name: 'MCP tool cost' }));
  expect(
    cost.getAllByRole('button', { name: /tokens$/ }).map((b) => shownText(b).replaceAll(/\s+/g, ' ').trim()),
  ).toEqual(['docs (2) 1,200 tokens', 'tiny (1) 30 tokens']);
  await userEvent.click(cost.getByRole('button', { name: /^docs/ }));
  const items = (list: HTMLElement) =>
    within(list)
      .getAllByRole('term')
      .map((term) => term.parentElement?.textContent);
  expect(items(cost.getByLabelText('docs tools'))).toEqual(['search1,200 tokens', 'fetchOn demand']);
  expect(items(screen.getByRole('region', { name: 'Instruction files' }))).toEqual([
    'AGENTS.mdRepository2,400 chars',
    '.github/instructions/go.instructions.mdfuture-place, only for matching files80 chars',
  ]);
  // One read for each opening: new counts do not read it again.
  view.select({ ...session, context: { used: 60, limit: 200 } } as SessionDetail);
  expect(prefix).toHaveBeenCalledTimes(1);

  // An older CLI reports one half only: the other part is absent, and an empty half says so.
  const again = async (next: Awaited<ReturnType<typeof api.contextPrefix>>) => {
    prefix.mockResolvedValue(next);
    await press(/^MCP tools and instruction files/);
    await press(/^MCP tools and instruction files/);
  };
  await again({ mcp_servers: null, instructions: [] });
  expect(await screen.findByText('No instruction files loaded.')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'MCP tool cost' })).toBeNull();
  await again({ mcp_servers: [], instructions: null });
  expect(await screen.findByText("No MCP tools in this thread's tool set.")).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Instruction files' })).toBeNull();
});
