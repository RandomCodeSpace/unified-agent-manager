// The popup behind the ring and "…" of the message field: its tabs Agent and MCP servers on their own, and all in the app.
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { api, type SessionDetail } from '../../src/api';
import type { AppContextValue } from '../../src/components/common';
import { TaskActionsContext, type TaskActions } from '../../src/components/taskActions';
import * as data from '../../src/mock/data';
import { about } from './about';
import { drawPage, pageApp, pageTree } from './pages';
import {
  checked,
  composer,
  findNewThread,
  off,
  openStartAgent,
  openTask,
  openDetails,
  projectRow,
  renderApp,
  setBudget,
  wide,
} from './render';

afterEach(() => vi.restoreAllMocks());

const session = {
  id: 'task-1',
  project_id: 'p1',
  conversation_id: 'conv-1',
  provider: 'copilot',
  model: 'auto',
  state: 'completed',
  open: true,
  capabilities: { custom_agents: true },
} as unknown as SessionDetail;
type Capabilities = SessionDetail['capabilities'];
type Agents = Awaited<ReturnType<typeof api.taskAgents>>;
const REVIEWER = { id: 'reviewer', name: 'reviewer', display_name: 'Reviewer', description: 'Reviews a change' };

const agents = (list: object[] = [REVIEWER]) =>
  vi.spyOn(api, 'taskAgents').mockResolvedValue({ agents: list } as unknown as Agents);
const draw = (over: Partial<SessionDetail> = {}, app = pageApp) => drawPage('setup', { ...session, ...over }, api, app);
const parts = () => screen.queryAllByRole('region').map((r) => r.querySelector('h3')?.textContent);

test('a press on an agent changes it at once; one that the service refuses says why', async () => {
  agents();
  const dispatch = vi.fn();
  const settings = vi.spyOn(api, 'settings').mockResolvedValue({ ...session, agent: 'reviewer' });
  draw({}, { ...pageApp, dispatch } as AppContextValue);
  expect(checked(screen.getByRole('radio', { name: 'Default' }))).toBe('true');
  const reviewer = await screen.findByRole('radio', { name: /Reviewer.*Reviews a change/ });
  await userEvent.click(reviewer);
  expect(settings).toHaveBeenCalledWith('task-1', { agent: 'reviewer' });
  await waitFor(() =>
    expect(dispatch).toHaveBeenCalledWith({ type: 'upsert_session', session: { ...session, agent: 'reviewer' } }),
  );
  settings.mockRejectedValue(new Error('The agent is gone.'));
  await userEvent.click(reviewer);
  expect((await screen.findByRole('alert')).textContent).toBe('The agent is gone.');
});

test.each<[string, Partial<SessionDetail>, string]>([
  ['while its turn runs', { state: 'working' }, 'The agent changes between turns.'],
  ['once it is settled', { stage: 'settled' }, 'This thread is read-only.'],
])('the agent of a thread cannot change %s, and the page says why', async (_when, over, reason) => {
  agents();
  draw(over);
  expect(screen.getByText(reason)).toBeTruthy();
  expect(off(screen.getByRole('radio', { name: 'Default' }))).toBe(true);
});

test('a project without agents says so; an agent that is gone stays in sight, so that another one can be chosen', async () => {
  agents([]);
  const view = draw();
  expect(await screen.findByText('This project has no agents of its own.')).toBeTruthy();
  view.unmount();
  draw({ agent: 'gone' });
  expect(await screen.findByText('Not found in this project')).toBeTruthy();
  expect(off(screen.getByRole('radio', { name: 'Default' }))).toBe(false);
});

test.each<[string, Partial<SessionDetail>, string[]]>([
  ['open, with MCP servers', { open: true }, ['Conversation', 'MCP servers']],
  ['closed, with MCP servers', { open: false }, ['MCP servers']],
  ['open, without MCP servers', { open: true, capabilities: {} as never }, ['Conversation']],
  ['settled', { open: true, stage: 'settled' }, []],
])('the page of a thread that is %s has its connection', async (_what, over, want) => {
  const close = vi.fn();
  const read = vi.spyOn(api, 'taskMcp').mockReturnValue(new Promise(() => {}));
  render(
    <TaskActionsContext value={{ busy: {}, close } as unknown as TaskActions}>
      {pageTree({ kind: 'setup', session: { ...session, capabilities: { mcp: true } as Capabilities, ...over } })}
    </TaskActionsContext>,
  );
  expect(parts()).toEqual(want);
  expect(read).toHaveBeenCalledTimes(want.length === 2 ? 1 : 0);
  if (!want.includes('Conversation')) return;
  await userEvent.click(screen.getByRole('button', { name: 'Close conversation…' }));
  expect(close).toHaveBeenCalledWith('task-1');
});

test('to read the servers opens the conversation, so those of a closed one wait for a press, each time that it closes', async () => {
  const read = vi
    .spyOn(api, 'taskMcp')
    .mockResolvedValue({ servers: [{ name: 'docs', status: 'connected' }] } as never);
  const closed = { ...session, open: false, capabilities: { mcp: true } as Capabilities };
  const view = drawPage('setup', closed);
  expect(await about(userEvent.setup(), 'MCP servers')).toBe('They connect while the conversation is open.');
  expect(read).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: 'Open the conversation and show them' }));
  expect(await screen.findByText('docs')).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(1);
  // The press opened it: the list stays.
  view.select({ ...closed, open: true });
  expect(screen.getByText('docs')).toBeTruthy();
  view.select(closed);
  expect(screen.queryByText('docs')).toBeNull();
  expect(screen.getByRole('button', { name: 'Open the conversation and show them' })).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(1);
});

test('the notice of a folder that is taken away stays while the conversation closes for it', async () => {
  vi.spyOn(api, 'directoryAccess').mockResolvedValue({ directories: ['/granted'] });
  vi.spyOn(api, 'changeDirectory').mockResolvedValue({ directories: [] });
  const folders = { ...session, capabilities: { directory_grants: true } as Capabilities };
  const view = drawPage('setup', folders);
  await userEvent.click(screen.getByRole('button', { name: 'Folders' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Revoke thread access to /granted' }));
  await screen.findByText(/Grant removed/);
  view.select({ ...folders, open: false });
  expect(screen.getByText(/Grant removed/)).toBeTruthy();
});

test('the skills that a thread loaded are in a fold: first loaded first, with how often each loaded', async () => {
  const skills_loaded = [
    { name: 'tdd', description: 'Build the next change test-first', first_at: '2026-10-12T03:28:00Z', count: 1 },
    { name: 'unslop', first_at: '2026-10-12T03:41:00Z', count: 2 },
  ];
  draw({ capabilities: {} as Capabilities, skills_loaded });
  expect(screen.queryByRole('radio')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: /^Skills loaded.*2$/ }));
  const rows = within(screen.getByRole('list', { name: 'Skills loaded' })).getAllByRole('listitem');
  expect(rows.map((r) => r.textContent)).toEqual([expect.stringMatching(/^tdd/), expect.stringMatching(/^unslop/)]);
  expect(within(rows[0]).getByText('Build the next change test-first')).toBeTruthy();
  expect(within(rows[0]).queryByText(/loads$/)).toBeNull();
  expect(within(rows[1]).getByText('2 loads')).toBeTruthy();
});

test('the skills that a thread started with are named, with what each does; a thread that offers every skill has no such list', async () => {
  vi.spyOn(api, 'projectSkills').mockResolvedValue({ skills: [{ name: 'code-review', description: 'Review a diff' }] });
  const view = draw({ skills: ['code-review', 'gone'] });
  await userEvent.click(screen.getByRole('button', { name: /^Skills offered.*2$/ }));
  const list = within(screen.getByRole('list', { name: 'Skills offered' }));
  expect(await list.findByText('Review a diff')).toBeTruthy();
  expect(list.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
    'code-reviewReview a diff',
    'gone (not installed)',
  ]);
  expect(await about(userEvent.setup(), 'what this list has')).toMatch(
    /The list stays as it was when the thread started\./,
  );
  view.unmount();
  draw();
  expect(screen.queryByRole('button', { name: /^Skills offered/ })).toBeNull();
});

test('the style that a thread started with is a fact, not a control', async () => {
  draw({ capabilities: {} as Capabilities, output_style: 'Terse' });
  expect(screen.getByText('Style of the answers').closest('dl')!.textContent).toBe('Style of the answersTerse');
  expect(await about(userEvent.setup(), 'Agent')).toBe('The style stays as it was when the thread started.');
  expect(screen.queryByRole('radio')).toBeNull();
});

test.each([
  // Unknown, never configured or plainly off: no line.
  [undefined, ''],
  [{ enabled: false, source: 'never_configured' }, ''],
  [{ enabled: false, source: 'user_disabled' }, ''],
  [{ enabled: true, source: 'user_enabled' }, 'On · set in your Copilot settings'],
  [{ enabled: true, source: 'repository_policy' }, 'On · set by the repository'],
  [{ enabled: true, source: 'session_flag' }, 'On'],
  [{ enabled: false, off_for_thread: true, source: 'session_disabled' }, 'Off for this thread'],
])('the sandbox %o shows as "%s"', (sandbox, line) => {
  draw({ open: false, capabilities: {} as Capabilities, sandbox } as Partial<SessionDetail>);
  expect(screen.queryByText('Sandbox')?.closest('dl')!.textContent ?? '').toBe(line && `Sandbox${line}`);
});

/** Thread t3 with other facts. */
function seed(over: Partial<SessionDetail>) {
  const state = data.seed();
  Object.assign(
    state.tasks.find((t) => t.id === 't3')!,
    over,
  );
  vi.spyOn(data, 'seed').mockReturnValue(state);
}

test('the ring opens Thread details with a tab for each part, and neither "…" nor Work has it too; Escape closes it and gives the focus back', async () => {
  wide();
  const { user } = await openTask('t3');
  const popup = await openDetails(user, 'Usage');
  expect(popup.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Context', 'Usage', 'Agent', 'MCP servers']);
  expect(popup.getByRole('region', { name: 'This thread' })).toBeTruthy();
  expect(popup.queryByRole('region', { name: 'Context' })).toBeNull();
  // The arrow keys go from tab to tab.
  popup.getByRole('tab', { name: 'Usage' }).focus();
  await user.keyboard('{ArrowRight}');
  expect(await popup.findByRole('radiogroup', { name: 'Agent' })).toBeTruthy();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  await waitFor(() => expect(document.activeElement?.id).toBe('composer-context'));
  expect(document.getElementById('composer-setup')).toBeNull();
  const work = within(screen.getByRole('complementary', { name: 'Work' }));
  expect(work.queryByRole('button', { name: /^(Context|Usage|Agent and|MCP)/ })).toBeNull();
});

test('a thread with nothing on a page has no button for it', async () => {
  seed({
    capabilities: {} as Capabilities,
    context: undefined,
    usage: undefined,
    open: false,
    output_style: undefined,
  });
  await openTask('t3');
  expect(document.getElementById('composer-context')).toBeNull();
  expect(document.getElementById('composer-setup')).toBeNull();
});

test('/context opens "Thread details" at Context', async () => {
  vi.spyOn(api, 'commands').mockResolvedValue([
    { name: 'context', description: 'Show context', kind: 'command', input_hint: '' },
  ]);
  vi.spyOn(api, 'command').mockResolvedValue({
    request_id: 'ctx',
    status: 'accepted',
    time: new Date().toISOString(),
    command_result: { kind: 'action', action: 'context' },
  });
  const { user } = await openTask('t3');
  await waitFor(() => expect(composer()?.disabled).toBe(false));
  await user.type(composer(), '/context');
  await within(await screen.findByRole('listbox', { name: 'Commands' })).findByRole('option', { name: /^\/context/ });
  await user.keyboard('{Enter}{Enter}');
  const page = within(await screen.findByRole('dialog', { name: 'Thread details' }));
  expect(await page.findByRole('region', { name: 'Context' })).toBeTruthy();
});

test('Set budget in an open Thread saves the budget only; the text in the composer stays unsent', async () => {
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
  await user.click(await projectRow(/notes-site/));
  await findNewThread('notes-site');
  await user.type(composer(), 'Hello');
  const budget = await setBudget(user, '40', await openStartAgent(user));
  expect(await budget.findByText('stops at 40')).toBeTruthy();
  expect(create).not.toHaveBeenCalled();
  await user.keyboard('{Escape}');
  expect(composer().value).toBe('Hello');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  expect(create.mock.calls[0][0]).toMatchObject({ budget: { credits: 40, quota_percent: 0 } });
});
