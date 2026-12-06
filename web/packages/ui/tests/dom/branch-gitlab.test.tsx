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
import { TaskActionsContext, type TaskActions } from '../../src/components/taskActions';
import { openMenu, openTask } from './render';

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
  expect([...tip.querySelectorAll('div')].map((d) => d.textContent).filter((t) => t?.startsWith('!'))).toEqual([
    '!6 · Change 6 · open',
    '!5 · Change 5 · open',
    '!7 · Change 7 · merged',
  ]);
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
  expect(panel.queryByText(/UAM commit/)).toBeNull();
  const unit = panel.getByRole('link', { name: 'unit' });
  expect(unit.getAttribute('href')).toBe(`${P}/jobs/7`);
  expect(unit.getAttribute('rel')).toBe('noopener noreferrer');
  expect(panel.getByText('Tests failed · 2 tests')).toBeTruthy();
  expect(panel.queryByRole('button', { name: 'lint log' })).toBeNull();
  await user.click(panel.getByRole('button', { name: 'unit log' }));
  expect(await panel.findByText('--- FAIL: TestWidget')).toBeTruthy();
  expect(trace).toHaveBeenCalledWith('thread', 7, SHA, 91, expect.any(AbortSignal));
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
  expect(menu.getByRole('menuitem', { name: /on the web|is not pushed/ })).toBeTruthy();
});

test('in the header with no merge request and no pipeline the branch link stays as it is', async () => {
  vi.spyOn(api, 'gitlabPipeline').mockResolvedValue(base({}));
  await openTask('t20');
  const header = screen.getByRole('group', { name: /^State: / });
  await waitFor(() => expect(header.querySelector('#branch-link')).not.toBeNull());
  expect(header.querySelector('#branch-gitlab')).toBeNull();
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
