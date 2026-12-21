// The Thread header's branch place (DESIGN.md Thread header): the branch's merge request links to GitLab, and its
// pipeline chip opens the jobs, a failed job's log and Investigate.
import { act, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import { api, type GitLabPipelineState } from '../../src/api';
import { GitLabItemsContext, useGitLabOrigin } from '../../src/components/GitLabStrip';
import { BranchGitLab } from '../../src/components/Task';
import { gitLabChipsRoom, headerRoom } from '../../src/components/task/TaskHeader';
import { TaskActionsContext, type TaskActions } from '../../src/components/taskActions';
import { withUam, openMenu, openTask } from './render';

afterEach(() => vi.restoreAllMocks());

const P = 'https://gitlab.example.com/group/repo/-';
const SHA = 'a'.repeat(40);
const origin = { host: 'gitlab.example.com', path: 'group/repo' };
const mr = (iid: number, state = 'opened') => ({
  iid,
  title: `Change ${iid}`,
  state,
  draft: false,
  web_url: `${P}/merge_requests/${iid}`,
});
const base = (extra: Partial<GitLabPipelineState>): GitLabPipelineState => ({
  supported: true,
  auto_investigate: false,
  can_investigate: false,
  origin,
  ...extra,
});
const failedPipeline = (extra: Partial<GitLabPipelineState> = {}) =>
  base({
    commit: {
      sha: SHA,
      branch: 'demo',
      task_id: 'thread',
      task_name: 'Demo',
      created_at: '2026-12-01T10:00:00Z',
      source: 'head',
    },
    pipeline: { id: 91, status: 'failed', sha: SHA, ref: 'demo', web_url: `${P}/pipelines/91` },
    jobs: [
      {
        id: 7,
        name: 'unit',
        stage: 'test',
        status: 'failed',
        allow_failure: false,
        web_url: `${P}/jobs/7`,
        failure_kind: 'Tests failed',
        failure_detail: '2 tests',
      },
      { id: 8, name: 'lint', stage: 'test', status: 'success', allow_failure: false, web_url: `${P}/jobs/8` },
    ],
    ...extra,
  });

function show(state: GitLabPipelineState, compact = false, update = vi.fn(), select = vi.fn()) {
  render(
    <ApiContext.Provider value={api}>
      <TaskActionsContext.Provider value={{ select } as unknown as TaskActions}>
        <GitLabItemsContext.Provider value={{ sessionId: 'thread', origin, state, update }}>
          <BranchGitLab compact={compact} />
        </GitLabItemsContext.Provider>
      </TaskActionsContext.Provider>
    </ApiContext.Provider>,
  );
  return { update, select };
}

const chip = () => document.getElementById('branch-gitlab')!;
async function openPipeline() {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /^Pipeline #91/ }));
  return { user, panel: within(await screen.findByRole('dialog', { name: 'Pipeline #91' })) };
}

test("no merge request and no pipeline: nothing takes the branch link's place", () => {
  show(base({}));
  expect(chip()).toBeNull();
  expect(screen.queryByRole('button', { name: /^Pipeline/ })).toBeNull();
});

test('a merge request is a direct link to GitLab in a new tab, with its state', () => {
  show(base({ merge_requests: [mr(128)] }));
  expect(chip().tagName).toBe('A');
  expect(chip().classList.contains('text-file-link')).toBe(true);
  expect(chip().getAttribute('href')).toBe(`${P}/merge_requests/128`);
  expect(chip().getAttribute('target')).toBe('_blank');
  expect(chip().getAttribute('rel')).toBe('noopener noreferrer');
  expect(chip().getAttribute('aria-label')).toBe('Merge request !128: open');
  expect(chip().textContent).not.toContain('+');
});

test('several merge requests: the newest open one, +N, every one in the tooltip', async () => {
  show(base({ merge_requests: [mr(5), mr(6), mr(7, 'merged')] }));
  expect(chip().getAttribute('aria-label')).toBe('Merge request !6: open. 2 more merge requests');
  expect(chip().textContent).toContain('!6+2');
  await userEvent.setup().hover(chip());
  const tip = await screen.findByRole('tooltip');
  // Each merge request is its number and state, then its title on a line of its own.
  const lines = [...tip.querySelectorAll('div')].map((d) => d.textContent ?? '');
  expect(lines.filter((t) => /^!\d+ · \w+$/.test(t))).toEqual(['!6 · open', '!5 · open', '!7 · merged']);
  expect(lines.filter((t) => t.startsWith('Change'))).toEqual(['Change 6', 'Change 5', 'Change 7']);
});

test('the GitLab chips take their room before the header buttons do', () => {
  const state = failedPipeline({
    merge_requests: [mr(123456)],
    pipeline: { id: 2213456789012, status: 'failed', sha: SHA, ref: 'demo', web_url: `${P}/pipelines/1` },
  });
  expect(gitLabChipsRoom(undefined)).toBe(0);
  expect(gitLabChipsRoom(base({}))).toBe(0);
  // 768px with a 200px title: icons fit without the chips, with them the header folds and the title keeps its room.
  expect(headerRoom(768, 200)).toBe('snug');
  expect(headerRoom(768, 200, gitLabChipsRoom(state))).toBe('tight');
  expect(headerRoom(1500, 400, gitLabChipsRoom(state))).toBe('wide');
});

test('folded (a phone) the merge request keeps the glyph, !iid, +N and one dot', () => {
  show(base({ merge_requests: [mr(5), mr(6)] }), true);
  expect(chip().textContent).toBe('!6+1');
  expect(chip().querySelectorAll('[data-tone]')).toHaveLength(1);
});

test('the pipeline opens its jobs: each links to GitLab, a failed one shows its failure and opens its log', async () => {
  const trace = vi
    .spyOn(api, 'gitlabJobTrace')
    .mockResolvedValue({ text: 'ok line\n--- FAIL: TestWidget\nFAIL\n', truncated: false });
  show(failedPipeline());
  const { user, panel } = await openPipeline();
  const pipelineLink = panel.getByRole('link', { name: 'Pipeline #91' });
  expect(pipelineLink.getAttribute('href')).toBe(`${P}/pipelines/91`);
  expect(pipelineLink.getAttribute('target')).toBe('_blank');
  expect(panel.getByText(/^Latest commit on/)).toBeTruthy();
  expect(panel.queryByText(withUam(/UAM commit/))).toBeNull();
  const unit = panel.getByRole('link', { name: 'unit' });
  expect(unit.getAttribute('href')).toBe(`${P}/jobs/7`);
  expect(unit.getAttribute('rel')).toBe('noopener noreferrer');
  expect(panel.getByText('Tests failed · 2 tests')).toBeTruthy();
  expect(panel.queryByRole('button', { name: 'lint log' })).toBeNull();
  await user.click(panel.getByRole('button', { name: 'unit log' }));
  // Go's "--- FAIL:" reads as the error it is; a passing line does not.
  expect((await panel.findByText('--- FAIL: TestWidget')).className).toContain('text-error');
  expect(panel.getByText('ok line').className).not.toContain('text-error');
  expect(within(panel.getByRole('region', { name: 'unit log' })).getByText('last 3 lines')).toBeTruthy();
  expect(trace).toHaveBeenCalledWith('thread', 7, SHA, 91, expect.any(AbortSignal));
});

test("a runner's timestamp and stream mark leave the log, so its failures read as errors", async () => {
  vi.spyOn(api, 'gitlabJobTrace').mockResolvedValue({
    text:
      '2026-12-15T05:13:32.905535Z 01O ok line\n' +
      '2026-12-15T05:13:32.905536Z 01O --- FAIL: TestGreet (0.00s)\n' +
      '2026-12-15T05:13:32.905537Z 01O+FAIL\n' +
      '2026-12-15 is a date, not a stamp\n',
    truncated: false,
  });
  show(failedPipeline());
  const { user, panel } = await openPipeline();
  await user.click(panel.getByRole('button', { name: 'unit log' }));
  expect((await panel.findByText('--- FAIL: TestGreet (0.00s)')).className).toContain('text-error');
  expect(panel.getByText('FAIL').className).toContain('text-error');
  expect(panel.getByText('ok line').className).not.toContain('text-error');
  expect(panel.getByText('2026-12-15 is a date, not a stamp')).toBeTruthy();
  expect(panel.getByRole('region', { name: 'unit log' }).textContent).not.toContain('05:13:32');
});

test("a job's row is its name, then one line of stage, state and failure", async () => {
  show(failedPipeline());
  const { panel } = await openPipeline();
  const row = panel.getByRole('link', { name: 'unit' }).closest('li')!;
  expect(row.querySelector('p')?.textContent).toBe('test · failed · Tests failed · 2 tests');
  expect(panel.getByRole('link', { name: 'lint' }).closest('li')!.querySelector('p')?.textContent).toBe(
    'test · success',
  );
});

test('failed jobs list first, those that fail the pipeline before allowed failures, each group in GitLab order', async () => {
  const job = (id: number, status: string, allow_failure = false) => ({
    id,
    name: `job ${id}`,
    stage: 'test',
    status,
    allow_failure,
    web_url: `${P}/jobs/${id}`,
  });
  show(
    failedPipeline({
      jobs: [
        job(1, 'success'),
        job(2, 'failed', true),
        job(3, 'success'),
        job(4, 'failed'),
        job(5, 'running'),
        job(6, 'failed'),
      ],
    }),
  );
  const { panel } = await openPipeline();
  const names = panel
    .getAllByRole('link')
    .map((link) => link.textContent)
    .filter((name) => name?.startsWith('job '));
  expect(names).toEqual(['job 4', 'job 6', 'job 2', 'job 1', 'job 3', 'job 5']);
  expect(panel.getByText('6 jobs · 2 failed')).toBeTruthy();
});

test("the service's error and message show in the pipeline", async () => {
  show(failedPipeline({ error: 'GitLab is rate limiting requests. Try again later.', message: 'Stale since 10:00.' }));
  const { panel } = await openPipeline();
  expect(panel.getByRole('alert').textContent).toBe('GitLab is rate limiting requests. Try again later.');
  expect(panel.getByText('Stale since 10:00.')).toBeTruthy();
});

test('a failed pipeline with no Investigate says why: UAM investigates by itself, or no commit is tracked', async () => {
  show(failedPipeline({ can_investigate: true, auto_investigate: true }));
  const { panel } = await openPipeline();
  expect(panel.getByText(withUam(/^UAM investigates this failure by itself/))).toBeTruthy();
  expect(panel.queryByRole('button', { name: 'Investigate' })).toBeNull();
});

test('with no tracked commit the pipeline says its logs and Investigate are unavailable', async () => {
  show(failedPipeline({ can_investigate: true, commit: undefined }));
  const { panel } = await openPipeline();
  expect(panel.getByText(/^No commit is tracked for this pipeline/)).toBeTruthy();
  expect(panel.queryByRole('button', { name: 'unit log' })).toBeNull();
  expect(panel.queryByRole('button', { name: 'Investigate' })).toBeNull();
});

test.each([
  ['running', 'text-activity'],
  ['pending', 'text-warning'],
  ['manual', 'text-attention'],
  ['success', 'text-success'],
  ['failed', 'text-error'],
])('a %s pipeline uses %s in its header and detail', async (status, tone) => {
  show(base({ pipeline: { id: 91, status, sha: SHA, ref: 'demo', web_url: `${P}/pipelines/91` } }));
  expect(document.querySelector('#branch-pipeline svg')?.classList.contains(tone)).toBe(true);
  const { panel } = await openPipeline();
  expect(panel.getByText(new RegExp('^' + status + '$', 'i')).classList.contains(tone)).toBe(true);
});

test('Refresh reads the pipeline again and hands the new state up', async () => {
  const next = failedPipeline({
    pipeline: { id: 91, status: 'running', sha: SHA, ref: 'demo', web_url: `${P}/pipelines/91` },
  });
  const refresh = vi.spyOn(api, 'refreshGitlabPipeline').mockResolvedValue(next);
  const { update } = show(failedPipeline());
  const { user, panel } = await openPipeline();
  await user.click(panel.getByRole('button', { name: 'Refresh pipeline' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith(next));
  expect(refresh).toHaveBeenCalledWith('thread');
});

test('a GitLab read error keeps the last pipeline open for a retry', async () => {
  const next = failedPipeline();
  vi.spyOn(api, 'refreshGitlabPipeline')
    .mockResolvedValueOnce(base({ error: 'GitLab unavailable' }))
    .mockResolvedValueOnce(next);
  const { update } = show(failedPipeline());
  const { user, panel } = await openPipeline();
  const refresh = panel.getByRole('button', { name: 'Refresh pipeline' });
  await user.click(refresh);
  expect((await panel.findByRole('alert')).textContent).toContain('GitLab unavailable');
  expect(update).not.toHaveBeenCalled();
  await user.click(refresh);
  await waitFor(() => expect(update).toHaveBeenCalledWith(next));
  expect(panel.queryByRole('alert')).toBeNull();
});

test('Investigate starts an investigation of the exact commit and pipeline and opens it', async () => {
  const investigate = vi.spyOn(api, 'investigateGitlabPipeline').mockResolvedValue({ task_id: 'inv' });
  const { select } = show(failedPipeline({ can_investigate: true }));
  const { user, panel } = await openPipeline();
  await user.click(panel.getByRole('button', { name: 'Investigate' }));
  await waitFor(() => expect(select).toHaveBeenCalledWith('inv'));
  expect(investigate).toHaveBeenCalledWith('thread', SHA, 91);
});

test('without Investigate the reason shows; an existing investigation opens instead', async () => {
  show(failedPipeline({ reason: 'Set a Utility model to investigate pipelines.' }));
  const { panel } = await openPipeline();
  expect(panel.getByText('Set a Utility model to investigate pipelines.')).toBeTruthy();
  expect(panel.queryByRole('button', { name: 'Investigate' })).toBeNull();
});

test('an investigation already started opens its thread', async () => {
  const { select } = show(failedPipeline({ can_investigate: true, investigation_task_id: 'inv' }));
  const { user, panel } = await openPipeline();
  expect(panel.queryByRole('button', { name: 'Investigate' })).toBeNull();
  await user.click(panel.getByRole('button', { name: 'Open investigation' }));
  expect(select).toHaveBeenCalledWith('inv');
});

test("in the header the merge request chip takes the branch link's place and the branch link moves to the actions menu", async () => {
  vi.spyOn(api, 'gitlabPipeline').mockResolvedValue(base({ merge_requests: [mr(42)] }));
  const { user } = await openTask('t20');
  const header = screen.getByRole('group', { name: /^State: / });
  await waitFor(() =>
    expect(header.querySelector('#branch-gitlab')?.getAttribute('aria-label')).toBe('Merge request !42: open'),
  );
  expect(header.querySelector('#branch-link')).toBeNull();
  const menu = await openMenu(user, 'Thread actions');
  expect(menu.getByRole('menuitem', { name: /^Open (?!project on).+ on the web$|is not pushed/ })).toBeTruthy();
});

test('in the header with no merge request and no pipeline the branch link stays as it is', async () => {
  vi.spyOn(api, 'gitlabPipeline').mockResolvedValue(base({}));
  await openTask('t20');
  const header = screen.getByRole('group', { name: /^State: / });
  await waitFor(() => expect(header.querySelector('#branch-link')).not.toBeNull());
  expect(header.querySelector('#branch-gitlab')).toBeNull();
});

test.each(['Check out a branch to follow its pipelines.', 'The tracked commit is no longer on the current branch.'])(
  'in the header a GitLab Thread with no pipeline says why (%s) and keeps its branch link',
  async (message) => {
    vi.spyOn(api, 'gitlabPipeline').mockResolvedValue(base({ message }));
    const { user } = await openTask('t20');
    const header = screen.getByRole('group', { name: /^State: / });
    const note = await within(header).findByRole('button', { name: 'No pipeline' });
    expect(header.querySelector('#branch-link')).not.toBeNull();
    expect(header.querySelector('#branch-gitlab')).toBeNull();
    await user.click(note);
    expect((await screen.findByRole('dialog', { name: 'No pipeline' })).textContent).toContain(message);
  },
);

test.each([
  ['a new branch', base({ message: 'Pipelines appear after this branch has a commit.' })],
  ['a Thread without GitLab', { ...base({ message: 'This Thread has no GitLab origin.' }), supported: false }],
  [
    'a Thread GitLab cannot see',
    { ...base({ message: 'Check out a branch to follow its pipelines.' }), supported: false, origin: undefined },
  ],
])('in the header %s shows no pipeline note', async (_name, state) => {
  const read = vi.spyOn(api, 'gitlabPipeline').mockResolvedValue(state);
  await openTask('t20');
  const header = screen.getByRole('group', { name: /^State: / });
  await waitFor(() => expect(read).toHaveBeenCalled());
  await waitFor(() => expect(header.querySelector('#branch-link')).not.toBeNull());
  expect(within(header).queryByRole('button', { name: 'No pipeline' })).toBeNull();
});

test('on a phone the pipeline note stays in the header and the branch link is in the actions menu', async () => {
  vi.spyOn(window, 'matchMedia').mockReturnValue({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  } as unknown as MediaQueryList);
  vi.spyOn(api, 'gitlabPipeline').mockResolvedValue(base({ message: 'Check out a branch to follow its pipelines.' }));
  const { user } = await openTask('t20');
  const header = screen.getByRole('group', { name: /^State: / });
  expect(await within(header).findByRole('button', { name: 'No pipeline' })).toBeTruthy();
  expect(header.querySelector('#branch-link')).toBeNull();
  const menu = await openMenu(user, 'Thread actions');
  expect(menu.getByRole('menuitem', { name: /^Open (?!project on).+ on the web$|is not pushed/ })).toBeTruthy();
});

test("the Thread's GitLab project is read once also while a turn runs, again when a turn ends, never when one starts", async () => {
  const read = vi.spyOn(api, 'gitlabPipeline').mockResolvedValue(base({}));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ApiContext.Provider value={api}>{children}</ApiContext.Provider>
  );
  const { result, rerender } = renderHook(({ working }) => useGitLabOrigin('live', working), {
    wrapper,
    initialProps: { working: true },
  });
  // Opened mid-turn: read at once, so the conversation links GitLab before the turn ends.
  await act(async () => {});
  expect(result.current[0]?.origin?.path).toBe('group/repo');
  expect(read).toHaveBeenCalledTimes(1);
  rerender({ working: false });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(2);
  rerender({ working: true });
  rerender({ working: true });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(2);
  // A Refresh's state replaces the one read.
  act(() => result.current[1](base({ reason: 'refreshed' })));
  expect(result.current[0]?.reason).toBe('refreshed');
});

test('a pipeline change the service saw is read again, also while a turn runs', async () => {
  const read = vi.spyOn(api, 'gitlabPipeline').mockResolvedValue(base({}));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ApiContext.Provider value={api}>{children}</ApiContext.Provider>
  );
  const { rerender } = renderHook(({ working, version }) => useGitLabOrigin('live', working, version), {
    wrapper,
    initialProps: { working: true, version: undefined as number | undefined },
  });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(1);
  rerender({ working: true, version: 1 });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(2);
  rerender({ working: true, version: 1 });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(2);
  rerender({ working: false, version: 1 });
  await act(async () => {});
  expect(read).toHaveBeenCalledTimes(3);
});

test("in the header the chips follow the service's gitlab event without a reload", async () => {
  const read = vi.spyOn(api, 'gitlabPipeline').mockResolvedValue(base({}));
  const { mock } = await openTask('t20');
  const header = screen.getByRole('group', { name: /^State: / });
  await waitFor(() => expect(header.querySelector('#branch-link')).not.toBeNull());
  expect(header.querySelector('#branch-gitlab')).toBeNull();
  read.mockResolvedValue(base({ merge_requests: [mr(42)] }));
  mock.broadcast('gitlab', { session_id: 't20' });
  await waitFor(() =>
    expect(header.querySelector('#branch-gitlab')?.getAttribute('aria-label')).toBe('Merge request !42: open'),
  );
});
