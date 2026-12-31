// Spec Kit (docs/guide/spec-tools.md): its row on a new thread's composer, the folded part of the message, Build it, the
// block of the work column and the settings, driven through the mock (src/mock/specKit.ts).
import { render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import { BuildRow } from '../../src/components/SpecKit';
import * as data from '../../src/mock/data';
import { PLAN_ONLY } from '../../src/mock/specKit';
import { openDetails } from './details';
import { composer, fill, openFromMenu, renderApp, wide, workColumn, checked } from './render';
import { openPage, setting } from './settings-page';

afterEach(() => vi.restoreAllMocks());

async function open(hash: string, query = 'speckit=1') {
  history.replaceState(null, '', `/?${query}${hash}`);
  onTestFinished(() => history.replaceState(null, '', '/'));
  const rendered = renderApp();
  if (!hash.startsWith('#settings')) await waitFor(() => expect(composer()?.disabled).toBe(false));
  return rendered;
}

const row = () => screen.findByRole('group', { name: 'Spec Kit' }).then((el) => within(el));
const prompts = (mock: ReturnType<typeof renderApp>['mock']) => mock.received.filter((r) => r.route === 'prompt');

describe('a new thread', () => {
  test('Use, the choice and Send: the message says how far to go, and shows the owner’s words', async () => {
    const { user, mock } = await open('#new=p1');
    await user.click((await row()).getByRole('button', { name: 'Use' }));
    expect((await row()).getByText(/then builds them, in one turn\./)).toBeTruthy();
    expect(checked((await row()).getByRole('radio', { name: 'All steps' }))).toBe('true');
    await user.click((await row()).getByRole('radio', { name: 'Stop after the tasks' }));
    expect((await row()).getByText(/read them before the code\./)).toBeTruthy();
    await fill(user, composer(), 'Export the report as CSV.');
    await user.click(screen.getByRole('button', { name: /^Send/ }));
    await waitFor(() => expect(prompts(mock)).toHaveLength(1));
    expect(prompts(mock)[0].body).toMatchObject({ text: 'Export the report as CSV.', spec_kit: 'plan' });
    const note = await screen.findByRole('button', { name: 'Spec Kit: stop after the tasks' });
    expect(note.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(/Then stop and tell me in short what you plan\./)).toBeNull();
    await user.click(note);
    expect(screen.getByText(/Then stop and tell me in short what you plan\./)).toBeTruthy();
    expect(screen.getByText('Export the report as CSV.', { selector: 'p' })).toBeTruthy();
    // The row is for the first message only.
    expect(screen.queryByRole('button', { name: 'Use' })).toBeNull();
  });

  test('the cross leaves it out, and a typed command has no row', async () => {
    const { user, mock } = await open('#new=p1');
    await user.click((await row()).getByRole('button', { name: 'Use' }));
    await user.click((await row()).getByRole('button', { name: 'Leave Spec Kit out' }));
    expect((await row()).getByRole('button', { name: 'Use' })).toBeTruthy();
    await fill(user, composer(), '/plan a CSV export');
    expect(screen.queryByRole('group', { name: 'Spec Kit' })).toBeNull();
    await user.clear(composer());
    await fill(user, composer(), 'Fix the pager.');
    await user.click(screen.getByRole('button', { name: /^Send/ }));
    await waitFor(() => expect(prompts(mock)).toHaveLength(1));
    expect(prompts(mock)[0].body.spec_kit).toBeUndefined();
  });

  test('a first message that failed waits in its thread with the choice, and goes again under its own ID', async () => {
    const { user } = await open('#new=p1');
    const prompt = vi.spyOn(api, 'prompt').mockRejectedValueOnce(new Error('the connection was lost'));
    await user.click((await row()).getByRole('button', { name: 'Use' }));
    await user.click((await row()).getByRole('radio', { name: 'Stop after the tasks' }));
    await fill(user, composer(), 'Export the report as CSV.');
    await user.click(screen.getByRole('button', { name: /^Send/ }));
    expect(await screen.findByText(/its first message was not sent: the connection was lost/)).toBeTruthy();
    await waitFor(() => expect(location.hash).toMatch(/^#task=/));
    await waitFor(() => expect(composer()?.value).toBe('Export the report as CSV.'));
    expect(checked((await row()).getByRole('radio', { name: 'Stop after the tasks' }))).toBe('true');
    await user.click(screen.getByRole('button', { name: /^Send/ }));
    expect(await screen.findByText('Spec Kit: stop after the tasks')).toBeTruthy();
    const [first, second] = prompt.mock.calls;
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(second[2]).toBe(first[2]);
    expect(second[4]).toMatchObject({ spec_kit: 'plan' });
    expect(screen.queryByRole('button', { name: 'Leave Spec Kit out' })).toBeNull();
    // The same words again are another message.
    await fill(user, composer(), 'Export the report as CSV.');
    await user.click(await screen.findByRole('button', { name: /^(Send|After this turn)/ }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(3));
    expect(prompt.mock.calls[2][2]).not.toBe(first[2]);
    expect(prompt.mock.calls[2][4]).not.toHaveProperty('spec_kit');
  });

  test('says how to install the program only when the project needs it', async () => {
    const { user, unmount } = await open('#new=p1', 'speckit=missing');
    await user.click((await row()).getByRole('button', { name: 'Use' }));
    expect(await (await row()).findByText(/^uv tool install specify-cli/)).toBeTruthy();
    unmount();
    const status = vi.spyOn(api, 'specKitStatus');
    const second = await open('#new=p3', 'speckit=missing');
    await second.user.click((await row()).getByRole('button', { name: 'Use' }));
    await waitFor(() => expect(status).toHaveBeenCalled());
    expect((await row()).queryByText(/^uv tool install/)).toBeNull();
  });

  test('is not offered while it is off, or without Git', async () => {
    const { unmount } = await open('#new=p1', '');
    expect(screen.queryByRole('group', { name: 'Spec Kit' })).toBeNull();
    unmount();
    const seed = data.seed();
    seed.projects.find((p) => p.id === 'p1')!.no_git = 'not_repository';
    vi.spyOn(data, 'seed').mockReturnValue(seed);
    await open('#new=p1');
    expect(screen.queryByRole('group', { name: 'Spec Kit' })).toBeNull();
  });
});

test('a waiting message shows and edits the owner’s words; UAM’s own has no Edit, and none joins the turn', async () => {
  const state = data.seed();
  const task = state.tasks.find((t) => t.id === 't1')!;
  const like = task.queue![0];
  const constitution = '/speckit-constitution Read this repository: its README, its build and check files.';
  task.queue = [
    { ...like, request_id: 'q-1', text: constitution },
    { ...like, request_id: 'q-2', text: `Export as CSV.\n\n${PLAN_ONLY}` },
    { ...like, request_id: 'q-3', text: 'Import as CSV.', spec_kit: 'all' },
  ];
  vi.spyOn(data, 'seed').mockReturnValue(state);
  const saved = vi.spyOn(api, 'editQueued').mockResolvedValue(undefined as never);
  const { user } = await open('#task=t1');
  await user.click(await screen.findByRole('button', { name: '3 waiting', expanded: false }));
  expect(await screen.findAllByRole('button', { name: /^Edit waiting message/ })).toHaveLength(2);
  expect(screen.getAllByRole('button', { name: /^Send now: .*It starts a turn of its own/ })).toHaveLength(3);
  await user.click(screen.getByRole('button', { name: 'Edit waiting message: Export as CSV.' }));
  const box = screen.getByRole('textbox', { name: 'Edit waiting message' });
  expect(box).toHaveProperty('value', 'Export as CSV.');
  expect(box.hasAttribute('data-draft')).toBe(false);
  await user.type(box, ' And XLSX.');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(saved).toHaveBeenCalledWith('t1', 'q-2', 'Export as CSV. And XLSX.'));
});

describe('a thread that wrote its tasks', () => {
  test('Build it sends the rest of the steps and leaves the typed text', async () => {
    const { user, mock } = await open('#task=t-spec');
    const build = await row();
    expect(build.getByText('The plan is ready: CSV export of the monthly report.')).toBeTruthy();
    await fill(user, composer(), 'a thought');
    await user.click(build.getByRole('button', { name: 'Build it' }));
    await waitFor(() => expect(prompts(mock)).toHaveLength(1));
    expect(prompts(mock)[0].body.text).toBe(
      'Go on with analyze, implement and converge, one after another in this turn. Do the tasks that converge adds.',
    );
    expect(composer().value).toBe('a thought');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Build it' })).toBeNull());
  });

  test('settled, it has no Build it; a message opens it again with one', async () => {
    const { user, mock } = await open('#task=t-spec');
    await row();
    await openFromMenu(user, 'Settle');
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Spec Kit' })).toBeNull());
    await waitFor(() => expect(composer().placeholder).toBe('Write to reopen this thread'));
    await fill(user, composer(), 'Leave the research out.');
    await user.click(screen.getByRole('button', { name: /^Send/ }));
    await waitFor(() => expect(prompts(mock)).toHaveLength(1));
    expect(prompts(mock)[0].body).toMatchObject({ text: 'Leave the research out.', reopen: true });
    expect((await row()).getByRole('button', { name: 'Build it' })).toBeTruthy();
  });

  test('after a stop in the middle of the work, Build it says that tasks are open', () => {
    const feature = { name: 'CSV export', folder: 'specs/1', files: ['tasks.md'], tasks: { done: 4, total: 9 } };
    render(<BuildRow feature={feature} onBuild={() => {}} onHide={() => {}} />);
    expect(screen.getByText('Some tasks are open: CSV export.')).toBeTruthy();
  });

  test('the cross puts Build it away; the constitution is a note of UAM', async () => {
    const { user } = await open('#task=t-spec');
    await row();
    expect(screen.queryByText(/asked the agent for the constitution first/)).toBeNull();
    openDetails();
    expect(screen.getByText(/asked the agent for the constitution first/)).toBeTruthy();
    await user.click((await row()).getByRole('button', { name: 'Hide' }));
    expect(screen.queryByRole('group', { name: 'Spec Kit' })).toBeNull();
  });

  test('the block lists the documents with the count of the tasks, and opens one', async () => {
    wide();
    const view = vi.spyOn(api, 'viewFileUrl');
    const { user } = await open('#task=t-spec');
    await screen.findByRole('region', { name: 'Spec' });
    const block = within(workColumn().getByRole('region', { name: 'Spec' }));
    expect(block.getByRole('heading', { name: 'Spec 0 of 9 tasks' })).toBeTruthy();
    expect(block.getAllByRole('button').map((b) => b.textContent?.trim())).toEqual([
      'spec.md',
      'plan.md',
      'tasks.md',
      'data-model.md',
      'research.md',
    ]);
    await user.click(block.getByRole('button', { name: 'plan.md' }));
    await waitFor(() => expect(view).toHaveBeenCalledWith('t-spec', 'specs/004-csv-export/plan.md'));
  });

  test('without the column, the count line leads to the block', async () => {
    const { user } = await open('#task=t-spec');
    await user.click(await screen.findByRole('button', { name: '0 of 9 spec tasks. Show them' }));
    expect(await screen.findByRole('region', { name: 'Spec' })).toBeTruthy();
  });
});

test('Settings: the switch, the missing program and the settings of the company', async () => {
  const { user } = await open('#settings/features', '');
  const features = await openPage('Features');
  expect(features.queryByRole('textbox', { name: 'Company constitution' })).toBeNull();
  const save = vi.spyOn(api, 'updateWebSettings');
  await user.click(features.getByRole('switch', { name: 'Spec Kit' }));
  const source = await features.findByRole('textbox', { name: 'Company constitution' });
  expect(features.queryByText(/^uv tool install/)).toBeNull();
  await fill(user, source, 'constitution.md');
  await user.click(within(setting('spec-kit-constitution')).getByRole('button', { name: 'Save' }));
  expect(await screen.findByText(/must be an absolute path or an https address/)).toBeTruthy();
  expect(source).toHaveProperty('value', 'constitution.md');
  await user.clear(source);
  await fill(user, source, 'https://git.corp.example/constitution.md');
  await user.click(within(setting('spec-kit-constitution')).getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(save).toHaveBeenLastCalledWith({ spec_kit_constitution: 'https://git.corp.example/constitution.md' }),
  );
  await fill(user, features.getByRole('textbox', { name: 'Extensions to install' }), 'git\n bug-report \n');
  await user.click(within(setting('spec-kit-extensions')).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({ spec_kit_extensions: ['git', 'bug-report'] }));
});

test('Settings says when the server does not have the program', async () => {
  await open('#settings/features', 'speckit=missing');
  expect(await screen.findByText(/^uv tool install specify-cli/)).toBeTruthy();
});
