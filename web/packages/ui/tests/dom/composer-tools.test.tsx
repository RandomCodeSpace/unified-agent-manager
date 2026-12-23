import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { api, type ContextInfo, type SessionDetail, type TaskUsageMetrics } from '../../src/api';
import type { AppContextValue } from '../../src/components/common';
import { TaskActionsContext, type TaskActions } from '../../src/components/taskActions';
import * as data from '../../src/mock/data';
import { composer, renderApp, setBudget } from './render';
import { toolsApp, toolsTree } from './tools';

afterEach(() => vi.restoreAllMocks());

const session = {
  id: 'task-1',
  project_id: 'p1',
  conversation_id: 'conv-1',
  provider: 'copilot',
  model: 'auto',
  open: true,
  usage: { ai_units: 9 },
  context: { used: 50, limit: 200 },
  capabilities: { usage: true, usage_metrics: true, context_breakdown: true, custom_agents: true },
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
  models: [],
  agents: [],
};

function draw(selected: SessionDetail = session, onAgent = vi.fn()) {
  vi.spyOn(api, 'contextBreakdown').mockResolvedValue({ info });
  vi.spyOn(api, 'contextHeaviest').mockResolvedValue(null);
  vi.spyOn(api, 'contextPrefix').mockResolvedValue(undefined);
  vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue(metrics);
  vi.spyOn(api, 'taskAgents').mockResolvedValue({
    agents: [
      {
        id: 'reviewer',
        name: 'reviewer',
        display_name: 'Reviewer',
        description: 'Reviews a change',
        source: 'project',
      },
    ],
  } as Awaited<ReturnType<typeof api.taskAgents>>);
  const view = render(toolsTree({ session: selected, onAgent }));
  return { ...view, onAgent };
}

test('the Tools panel opens on a tab per tool, switched with the arrow keys', async () => {
  const { onAgent } = draw();
  const button = screen.getByRole('button', { name: 'Tools' });
  await userEvent.click(button);
  const panel = within(await screen.findByRole('dialog', { name: 'Tools' }));
  expect(panel.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Context', 'Usage', 'Agent']);
  const context = panel.getByRole('tab', { name: 'Context' });
  expect(context.getAttribute('aria-selected')).toBe('true');
  await waitFor(() => expect(document.activeElement).toBe(context));
  // Context: one section with the breakdown's total, the latest report's lines and the native breakdown; AI credits live on Usage.
  expect(await panel.findByText('75 of 200 tokens')).toBeTruthy();
  expect(panel.queryByText(/not reported yet/)).toBeNull();
  expect(panel.queryByText(/AI credits/)).toBeNull();
  expect(panel.getByText('switch tab')).toBeTruthy();
  // One fixed height for every tab (css.test.ts): the body never takes its content's height.
  const body = panel.getByRole('tabpanel');
  // Usage: the Thread's figures (the recorded AI credits first) and the native metrics.
  await userEvent.keyboard('{ArrowRight}');
  expect(panel.getByRole('tab', { name: 'Usage' }).getAttribute('aria-selected')).toBe('true');
  expect(await panel.findByText('Current model: auto → native-current')).toBeTruthy();
  expect(panel.getByText('AI credits', { selector: 'p' }).parentElement!.textContent).toBe('AI credits9.01 request');
  expect(panel.getByRole('tabpanel')).toBe(body);
  // Agent: the Project's agents as radios; picking one changes the Task's agent.
  await userEvent.keyboard('{ArrowRight}');
  expect(panel.getByRole('tab', { name: 'Agent' }).getAttribute('aria-selected')).toBe('true');
  await userEvent.click(await panel.findByRole('radio', { name: /Reviewer.*Reviews a change/ }));
  expect(onAgent).toHaveBeenCalledWith('reviewer');
  // The arrows wrap; Esc closes and gives focus back to Tools.
  panel.getByRole('tab', { name: 'Agent' }).focus();
  await userEvent.keyboard('{ArrowRight}');
  expect(panel.getByRole('tab', { name: 'Context' }).getAttribute('aria-selected')).toBe('true');
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tools' })).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(button));
});

test('a dialog picked just before the conversation changed does not open at a later Escape', async () => {
  const withMcp = { ...session, capabilities: { ...session.capabilities, mcp: true } } as SessionDetail;
  const { rerender, onAgent } = draw(withMcp);
  const open = async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
    return within(await screen.findByRole('dialog', { name: 'Tools' }));
  };
  await userEvent.click((await open()).getByRole('tab', { name: 'Agent' }));
  act(() => {
    screen.getByRole('button', { name: 'MCP servers…' }).click();
    rerender(toolsTree({ session: { ...withMcp, model: 'other' }, onAgent }));
  });
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tools' })).toBeNull());
  expect(screen.queryByRole('dialog')).toBeNull();
  await open();
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Tools' })));
  await act(async () => void (await vi.dynamicImportSettled()));
  expect(screen.queryByRole('dialog')).toBeNull();
});

test('a tool the Task cannot show has no tab, and a Task with no tools has no row', async () => {
  const view = draw({
    ...session,
    open: false,
    context: undefined,
    capabilities: { usage_metrics: true } as SessionDetail['capabilities'],
  });
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  const panel = within(await screen.findByRole('dialog', { name: 'Tools' }));
  expect(panel.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Usage']);
  expect(panel.queryByRole('radio')).toBeNull();
  // The foot names no arrow keys for a single tab.
  expect(panel.queryByText('switch tab')).toBeNull();
  view.unmount();
  draw({ ...session, open: false, context: undefined, capabilities: {} as SessionDetail['capabilities'] });
  expect(screen.queryByRole('button', { name: /^Tools/ })).toBeNull();
});

test.each<[string, Partial<SessionDetail>, string[]]>([
  ['open, with MCP servers', { open: true }, ['MCP servers…', 'Close conversation…']],
  ['closed, with MCP servers', { open: false }, ['MCP servers…']],
  ['open, without MCP servers', { open: true, capabilities: {} as never }, ['Close conversation…']],
  ['settled', { open: true, stage: 'settled' }, []],
])('the connection of a Thread that is %s is on the Agent tab', async (_what, over, want) => {
  const close = vi.fn();
  const mcp = { mcp: true } as SessionDetail['capabilities'];
  vi.spyOn(api, 'taskMcp').mockReturnValue(new Promise(() => {}));
  render(
    <TaskActionsContext value={{ busy: {}, close } as unknown as TaskActions}>
      {toolsTree({ session: { ...session, context: undefined, capabilities: mcp, ...over } })}
    </TaskActionsContext>,
  );
  if (!want.length) return expect(screen.queryByRole('button', { name: /^Tools/ })).toBeNull();
  const open = async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
    const panel = within(await screen.findByRole('dialog', { name: 'Tools' }));
    return within(panel.getByRole('region', { name: 'Connection' }));
  };
  let rows = await open();
  expect(rows.getAllByRole('button').map((b) => b.textContent)).toEqual(want);
  // Each opens its dialog once the panel is gone and has given the focus back.
  if (want.includes('Close conversation…')) {
    await userEvent.click(rows.getByRole('button', { name: 'Close conversation…' }));
    await waitFor(() => expect(close).toHaveBeenCalledWith('task-1'));
    expect(screen.queryByRole('dialog', { name: 'Tools' })).toBeNull();
    rows = want.length > 1 ? await open() : rows;
  }
  if (want.includes('MCP servers…')) {
    await userEvent.click(rows.getByRole('button', { name: 'MCP servers…' }));
    expect(await screen.findByRole('dialog', { name: 'MCP servers' })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Tools' })).toBeNull();
  }
});

test('Tools stays open while its Thread closes or opens, and each tab follows the open state', async () => {
  const folders = { ...session, capabilities: { ...session.capabilities, directory_grants: true } } as SessionDetail;
  vi.spyOn(api, 'directoryAccess').mockResolvedValue({ directories: ['/granted'] });
  vi.spyOn(api, 'changeDirectory').mockResolvedValue({ directories: [] });
  vi.spyOn(api, 'taskTimeSplit').mockReturnValue(new Promise(() => {}));
  const view = draw(folders);
  const redraw = (s: SessionDetail) => view.rerender(toolsTree({ session: s, onAgent: view.onAgent }));
  const dialog = () => within(screen.getByRole('dialog', { name: 'Tools' }));
  await userEvent.click(screen.getByRole('button', { name: /^Tools/ }));
  await screen.findByRole('dialog', { name: 'Tools' });
  // Usage: figures read while open are not shown once the Thread closes.
  await userEvent.click(dialog().getByRole('tab', { name: 'Usage' }));
  expect(await dialog().findByText('Current model: auto → native-current')).toBeTruthy();
  redraw({ ...folders, open: false });
  expect(
    await dialog().findByText(/Native usage metrics are unavailable for a closed or inactive thread/),
  ).toBeTruthy();
  expect(dialog().queryByText(/Current model/)).toBeNull();
  // Context: the closed line, then a fresh read once the Thread opens again.
  await userEvent.click(dialog().getByRole('tab', { name: 'Context' }));
  expect(await dialog().findByText('Context breakdown is unavailable for a closed thread.')).toBeTruthy();
  redraw(folders);
  expect(await dialog().findByText('75 of 200 tokens')).toBeTruthy();
  // Folders: a revoke that closes the thread's conversation keeps its notice on screen.
  await userEvent.click(dialog().getByRole('tab', { name: 'Folders' }));
  await userEvent.click(await dialog().findByRole('button', { name: 'Revoke thread access to /granted' }));
  await dialog().findByText(/Grant removed/);
  redraw({ ...folders, open: false });
  expect(dialog().getByText(/Grant removed/)).toBeTruthy();
  // Another Thread still closes the panel.
  redraw({ ...folders, id: 'task-2' });
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tools' })).toBeNull());
});

test('the agent cannot change while a reason holds', async () => {
  vi.spyOn(api, 'taskAgents').mockResolvedValue({
    agents: [{ id: 'reviewer', name: 'reviewer', source: 'project' }],
  } as unknown as Awaited<ReturnType<typeof api.taskAgents>>);
  render(
    toolsTree({
      session: {
        ...session,
        capabilities: { custom_agents: true } as SessionDetail['capabilities'],
        context: undefined,
      },
      agentReason: 'The agent changes between turns.',
    }),
  );
  await userEvent.click(await screen.findByRole('button', { name: 'Tools' }));
  const panel = within(await screen.findByRole('dialog', { name: 'Tools' }));
  expect(panel.getByText('The agent changes between turns.')).toBeTruthy();
  expect(panel.getByRole('radio', { name: 'Default' }).getAttribute('aria-disabled')).toBe('true');
});

test('a Project without custom agents has no Agent tab, unless the Task names an agent', async () => {
  const caps = { usage: true, custom_agents: true } as SessionDetail['capabilities'];
  const tree = (selected: SessionDetail) => toolsTree({ session: selected });
  const read = vi
    .spyOn(api, 'taskAgents')
    .mockResolvedValue({ agents: [] } as unknown as Awaited<ReturnType<typeof api.taskAgents>>);
  const view = render(tree({ ...session, open: false, context: undefined, capabilities: caps }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  const panel = within(await screen.findByRole('dialog', { name: 'Tools' }));
  expect(panel.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Usage']);
  view.unmount();
  // A Task whose agent is gone keeps the tab, so the owner can pick again.
  render(tree({ ...session, open: false, context: undefined, capabilities: caps, agent: 'gone' }));
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  const again = within(await screen.findByRole('dialog', { name: 'Tools' }));
  expect(again.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Usage', 'Agent']);
  await userEvent.click(again.getByRole('tab', { name: 'Agent' }));
  expect(await again.findByText('Not found in this project')).toBeTruthy();
});

test('skills the Thread loaded show on the Agent tab, even without custom agents', async () => {
  const skills_loaded = [
    { name: 'tdd', description: 'Build the next change test-first', first_at: '2026-10-12T03:28:00Z', count: 1 },
    { name: 'unslop', first_at: '2026-10-12T03:41:00Z', count: 2 },
  ];
  const tree = (selected: SessionDetail) => toolsTree({ session: selected });
  const read = vi
    .spyOn(api, 'taskAgents')
    .mockResolvedValue({ agents: [] } as unknown as Awaited<ReturnType<typeof api.taskAgents>>);
  const view = render(
    tree({
      ...session,
      context: undefined,
      capabilities: { usage: true, custom_agents: true } as SessionDetail['capabilities'],
      skills_loaded,
    }),
  );
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
  const panel = within(await screen.findByRole('dialog', { name: 'Tools' }));
  expect(panel.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Usage', 'Agent']);
  await userEvent.click(panel.getByRole('tab', { name: 'Agent' }));
  // No custom agents: no agent choices, only the skills, first loaded first, with how often each loaded.
  expect(panel.queryByRole('radio')).toBeNull();
  expect(panel.queryByRole('region', { name: 'Agent' })).toBeNull();
  const section = within(panel.getByRole('region', { name: 'Skills' }));
  expect(section.getByText('2 loaded')).toBeTruthy();
  const rows = within(section.getByRole('list', { name: 'Skills loaded' })).getAllByRole('listitem');
  expect(rows.map((r) => r.textContent)).toEqual([expect.stringMatching(/^tdd/), expect.stringMatching(/^unslop/)]);
  expect(within(rows[0]).getByText('Build the next change test-first')).toBeTruthy();
  expect(within(rows[0]).queryByText(/loads$/)).toBeNull();
  expect(within(rows[1]).getByText('2 loads')).toBeTruthy();
  view.unmount();
  // With custom agents, the agent choices come first under their own label.
  draw({ ...session, skills_loaded });
  await userEvent.click(screen.getByRole('button', { name: /^Tools/ }));
  const both = within(await screen.findByRole('dialog', { name: 'Tools' }));
  await userEvent.click(both.getByRole('tab', { name: 'Agent' }));
  expect(
    await within(both.getByRole('region', { name: 'Agent' })).findByRole('radio', { name: /Reviewer/ }),
  ).toBeTruthy();
  expect(both.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual([
    'Agent',
    'Skills',
    'Connection',
  ]);
});

test('the Agent tab shows the sandbox only when it is on or turned off for the Thread', async () => {
  const tree = (selected: SessionDetail) => toolsTree({ session: selected });
  vi.spyOn(api, 'taskAgents').mockResolvedValue({ agents: [] } as unknown as Awaited<
    ReturnType<typeof api.taskAgents>
  >);
  vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue(metrics);
  const caps = { usage: true, custom_agents: true } as SessionDetail['capabilities'];
  const tabs = async (sandbox: SessionDetail['sandbox']) => {
    const view = render(tree({ ...session, open: false, context: undefined, capabilities: caps, sandbox }));
    await userEvent.click(screen.getByRole('button', { name: 'Tools' }));
    const panel = within(await screen.findByRole('dialog', { name: 'Tools' }));
    return { view, panel, names: panel.getAllByRole('tab').map((t) => t.textContent) };
  };
  // Unknown, never configured or plainly off: no Sandbox row, so no Agent tab here.
  for (const sandbox of [
    undefined,
    { enabled: false, source: 'never_configured' },
    { enabled: false, source: 'user_disabled' },
  ]) {
    const { view, names } = await tabs(sandbox);
    expect(names).toEqual(['Usage']);
    view.unmount();
  }
  for (const [sandbox, line] of [
    [{ enabled: true, source: 'user_enabled' }, 'On · set in your Copilot settings'],
    [{ enabled: true, source: 'repository_policy' }, 'On · set by the repository'],
    [{ enabled: true, source: 'session_flag' }, 'On'],
    [{ enabled: false, off_for_thread: true, source: 'session_disabled' }, 'Off for this thread'],
  ] as const) {
    const { view, panel, names } = await tabs(sandbox);
    expect(names).toEqual(['Usage', 'Agent']);
    await userEvent.click(panel.getByRole('tab', { name: 'Agent' }));
    expect(panel.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['Sandbox']);
    expect(panel.getByRole('region', { name: 'Sandbox' }).textContent).toBe(`Sandbox${line}`);
    view.unmount();
  }
});

test('/context opens Tools on its Context tab', async () => {
  vi.spyOn(api, 'commands').mockResolvedValue([
    { name: 'context', description: 'Show context', kind: 'command', input_hint: '' },
  ]);
  vi.spyOn(api, 'command').mockResolvedValue({
    request_id: 'ctx',
    status: 'accepted',
    time: new Date().toISOString(),
    command_result: { kind: 'action', action: 'context' },
  });
  const { user } = renderApp('#task=t3');
  await screen.findByRole('region', { name: 'Conversation' });
  await waitFor(() => expect(composer()?.disabled).toBe(false));
  await user.type(composer(), '/context');
  await within(await screen.findByRole('listbox', { name: 'Commands' })).findByRole('option', { name: /^\/context/ });
  await user.keyboard('{Enter}{Enter}');
  const panel = within(await screen.findByRole('dialog', { name: 'Tools' }));
  expect(panel.getByRole('tab', { name: 'Context' }).getAttribute('aria-selected')).toBe('true');
});

test("with a style library, the Style tab picks the Thread's output style", async () => {
  vi.spyOn(api, 'contextBreakdown').mockResolvedValue({ info });
  vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue(metrics);
  vi.spyOn(api, 'taskAgents').mockResolvedValue({ agents: [] } as Awaited<ReturnType<typeof api.taskAgents>>);
  const styled = {
    ...toolsApp,
    settings: { output_styles: [{ name: 'Terse', text: 'Be terse.\nNo filler.' }], output_style: 'Terse' },
  } as unknown as AppContextValue;
  const onStyle = vi.fn();
  render(toolsTree({ session, app: styled, onAgent: vi.fn(), onStyle }));
  await userEvent.click(screen.getByRole('button', { name: /^Tools/ }));
  const panel = within(await screen.findByRole('dialog', { name: 'Tools' }));
  await userEvent.click(panel.getByRole('tab', { name: 'Style' }));
  const inherit = panel.getByRole('radio', { name: /Project or default.*\(Terse\)/ });
  expect(inherit.getAttribute('aria-checked')).toBe('true');
  await userEvent.click(panel.getByRole('radio', { name: /Terse.*Be terse\./ }));
  expect(onStyle).toHaveBeenCalledWith('Terse');
  await userEvent.click(panel.getByRole('radio', { name: /Copilot's own/ }));
  expect(onStyle).toHaveBeenCalledWith('Copilot');
});

test('a started Thread shows its pinned style, read only', async () => {
  vi.spyOn(api, 'contextBreakdown').mockResolvedValue({ info });
  vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue(metrics);
  vi.spyOn(api, 'taskAgents').mockResolvedValue({ agents: [] } as Awaited<ReturnType<typeof api.taskAgents>>);
  const styled = {
    ...toolsApp,
    settings: { output_styles: [{ name: 'Terse', text: 'Be terse.' }] },
  } as unknown as AppContextValue;
  render(
    toolsTree({
      session: { ...session, output_style: 'Terse' },
      app: styled,
      onAgent: vi.fn(),
      onStyle: vi.fn(),
      styleReason: 'Fixed when the Thread started.',
    }),
  );
  await userEvent.click(screen.getByRole('button', { name: /^Tools/ }));
  const panel = within(await screen.findByRole('dialog', { name: 'Tools' }));
  await userEvent.click(panel.getByRole('tab', { name: 'Style' }));
  const terse = panel.getByRole('radio', { name: /Terse/ });
  expect(terse.getAttribute('aria-checked')).toBe('true');
  expect(terse.hasAttribute('data-disabled')).toBe(true);
  expect(panel.getByText('Fixed when the Thread started.')).toBeTruthy();
});

test('built-in styles from meta give every new Thread a Style tab', async () => {
  vi.spyOn(api, 'contextBreakdown').mockResolvedValue({ info });
  vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue(metrics);
  vi.spyOn(api, 'taskAgents').mockResolvedValue({ agents: [] } as Awaited<ReturnType<typeof api.taskAgents>>);
  const withBuiltin = {
    ...toolsApp,
    meta: {
      version: 'test',
      providers: [],
      output_styles: [{ name: 'Simplified Technical English', text: 'Write in ASD-STE100.' }],
    },
  } as unknown as AppContextValue;
  const onStyle = vi.fn();
  render(toolsTree({ session, app: withBuiltin, onAgent: vi.fn(), onStyle }));
  await userEvent.click(screen.getByRole('button', { name: /^Tools/ }));
  const panel = within(await screen.findByRole('dialog', { name: 'Tools' }));
  await userEvent.click(panel.getByRole('tab', { name: 'Style' }));
  await userEvent.click(panel.getByRole('radio', { name: /Simplified Technical English/ }));
  expect(onStyle).toHaveBeenCalledWith('Simplified Technical English');
});

function drawSkills(selected: SessionDetail, project?: string[], reason?: string) {
  vi.spyOn(api, 'contextBreakdown').mockResolvedValue({ info });
  vi.spyOn(api, 'contextHeaviest').mockResolvedValue(null);
  vi.spyOn(api, 'contextPrefix').mockResolvedValue(undefined);
  vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue(metrics);
  vi.spyOn(api, 'taskAgents').mockResolvedValue({ agents: [] } as Awaited<ReturnType<typeof api.taskAgents>>);
  const read = vi.spyOn(api, 'projectSkills').mockResolvedValue({
    skills: [{ name: 'code-review', description: 'Review a diff' }, { name: 'tdd' }],
    ...(project && { project_skills: project }),
  });
  const onSkills = vi.fn();
  const draw = (s: SessionDetail) =>
    toolsTree({ session: s, onAgent: vi.fn(), onStyle: vi.fn(), onSkills, styleReason: reason });
  const view = render(draw(selected));
  return { onSkills, read, redraw: (s: SessionDetail) => view.rerender(draw(s)) };
}

async function openSkills() {
  await userEvent.click(screen.getByRole('button', { name: /^Tools/ }));
  const panel = within(await screen.findByRole('dialog', { name: 'Tools' }));
  await userEvent.click(panel.getByRole('tab', { name: 'Skills' }));
  return panel;
}

test("a new Thread starts from its Project's skill list and picks its own in the Skills tab", async () => {
  const { onSkills, read, redraw } = drawSkills(session, ['tdd']);
  const panel = await openSkills();
  expect(read).toHaveBeenCalledWith('p1');
  const tdd = await panel.findByRole('checkbox', { name: 'tdd' });
  expect(tdd.getAttribute('aria-checked')).toBe('true');
  expect(panel.getByRole('checkbox', { name: /code-review/ }).getAttribute('aria-checked')).toBe('false');
  expect(panel.getByRole('switch', { name: 'Every skill' }).getAttribute('aria-checked')).toBe('false');
  await userEvent.click(panel.getByRole('checkbox', { name: /code-review/ }));
  expect(onSkills).toHaveBeenLastCalledWith(['code-review', 'tdd']);
  // Every skill over a Project list names every skill found, since an absent list would inherit the Project's.
  await userEvent.click(panel.getByRole('switch', { name: 'Every skill' }));
  expect(onSkills).toHaveBeenLastCalledWith(['code-review', 'tdd']);
  redraw({ ...session, skills: ['code-review', 'tdd'] } as SessionDetail);
  await waitFor(() =>
    expect(panel.getByRole('switch', { name: 'Every skill' }).getAttribute('aria-checked')).toBe('true'),
  );
  expect(panel.queryByRole('checkbox')).toBeNull();
  // Off again goes back to the Project's list.
  await userEvent.click(panel.getByRole('switch', { name: 'Every skill' }));
  expect(onSkills).toHaveBeenLastCalledWith(undefined);
});

test('without a Project list a new Thread offers every skill until one is unchecked', async () => {
  const { onSkills } = drawSkills(session);
  const panel = await openSkills();
  const every = await panel.findByRole('switch', { name: 'Every skill' });
  await waitFor(() => expect(every.hasAttribute('data-disabled')).toBe(false));
  expect(every.getAttribute('aria-checked')).toBe('true');
  expect(panel.queryByRole('checkbox')).toBeNull();
  await userEvent.click(every);
  expect(onSkills).toHaveBeenLastCalledWith(['code-review', 'tdd']);
});

test('a started Thread shows its pinned skill list, read only; without one it has no Skills tab', async () => {
  drawSkills({ ...session, skills: ['code-review'] } as SessionDetail, undefined, 'Fixed when the Thread started.');
  const panel = await openSkills();
  const review = await panel.findByRole('checkbox', { name: /code-review/ });
  expect(review.getAttribute('aria-checked')).toBe('true');
  expect((review as HTMLButtonElement).disabled).toBe(true);
  expect(panel.queryByRole('checkbox', { name: 'tdd' })).toBeNull();
  expect(panel.getByText(/Fixed when the Thread started\./)).toBeTruthy();
});

test('a started Thread that offers every skill has no Skills tab', async () => {
  drawSkills(session, undefined, 'Fixed when the Thread started.');
  await userEvent.click(screen.getByRole('button', { name: /^Tools/ }));
  const panel = within(await screen.findByRole('dialog', { name: 'Tools' }));
  expect(panel.queryByRole('tab', { name: 'Skills' })).toBeNull();
});

test('Set budget in an open Thread saves the budget only; the text in the composer stays unsent', async () => {
  vi.spyOn(api, 'taskUsageMetrics').mockResolvedValue(metrics);
  const settings = vi.spyOn(api, 'settings');
  const prompt = vi.spyOn(api, 'prompt');
  const { user } = renderApp('#task=t3');
  await screen.findByRole('region', { name: 'Conversation' });
  await waitFor(() => expect(composer()?.disabled).toBe(false));
  await user.type(composer(), 'Not yet');
  await setBudget(user, '40');
  await waitFor(() => expect(settings).toHaveBeenCalledWith('t3', { budget: { credits: 40, quota_percent: 0 } }));
  expect(prompt).not.toHaveBeenCalled();
  expect(composer().value).toBe('Not yet');
});

test("Set budget in a new Thread's draft keeps the first message unsent; Send then starts the Thread with that budget", async () => {
  const state = data.seed();
  const copilot = state.meta.providers.find((p) => p.name === 'copilot')!;
  copilot.capabilities = { ...copilot.capabilities, usage: true };
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const create = vi.spyOn(api, 'createSession');
  localStorage.setItem('uam.sidebar', 'false');
  const { user } = renderApp();
  const nav = within(await screen.findByRole('navigation', { name: 'Sidebar' }));
  await user.click(await nav.findByRole('button', { name: 'New thread' }));
  await user.click(within(await screen.findByRole('dialog')).getByRole('option', { name: /notes-site/ }));
  await screen.findByText('New thread in notes-site');
  await user.type(composer(), 'Hello');
  const budget = await setBudget(user, '40');
  expect(await budget.findByText('stops at 40')).toBeTruthy();
  expect(create).not.toHaveBeenCalled();
  await user.keyboard('{Escape}');
  expect(composer().value).toBe('Hello');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(create.mock.calls[0][0]).toMatchObject({ budget: { credits: 40, quota_percent: 0 } });
});
