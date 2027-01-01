// Ship: one click takes a Thread's work to a merged request. It is asked about once, from the header's menu or the foot
// of Changes; the request's row in the work column says how far it is, and Stop shipping ends it.
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { ApiContext } from '../../src/ApiContext';
import {
  api,
  type GitLabPipelineState,
  type SessionSummary,
  type Ship,
  type TurnTiming,
  type Uncommitted,
} from '../../src/api';
import { GitLabItemsContext } from '../../src/components/GitLabStrip';
import { ShipDialog } from '../../src/components/ShipDialog';
import { TaskActionsContext } from '../../src/components/taskActions';
import { LinksSection } from '../../src/components/workColumn/links';
import * as data from '../../src/mock/data';
import { contentOf, openDetails, openerOf, stepsIn, titleOf } from './details';
import { checked, openMenu, openTask, sidebar, type User, wide } from './render';
import { Talk } from './talk';

afterEach(() => vi.restoreAllMocks());

const TASK = 't-chart';
function seed(extra: object) {
  const state = data.seed();
  const task = state.tasks.find((t) => t.id === TASK)!;
  Object.assign(task, { branch: 'uam/chart', ...extra });
  vi.spyOn(data, 'seed').mockReturnValue(state);
  return task;
}
const confirmation = () => screen.findByRole('alertdialog', { name: 'Ship this thread?' });
/** What it does, line by line. */
const lines = (ask: HTMLElement) =>
  within(ask)
    .getAllByRole('term')
    .map((term) => `${term.textContent}: ${term.nextElementSibling!.textContent}`);
const noMerge = (user: User, ask: HTMLElement) =>
  user.click(within(ask).getByRole('checkbox', { name: 'Merge when the checks pass' }));
const stopItem = { name: 'Stop shipping' };

test('the menu ships a Thread after one question, and stops it', async () => {
  seed({ ship_base: 'main' });
  const ship = vi.spyOn(api, 'ship');
  const { user } = await openTask(TASK);
  await user.click((await openMenu(user, 'Thread actions')).getByRole('menuitem', { name: 'Ship…' }));
  const ask = await confirmation();
  expect(lines(ask)).toEqual(['Commit: 4 files, on top of 1 commit', 'Push: uam/chart', 'Request: into main']);
  expect(ask.textContent).toContain('Ship is your permission for the push and the merge, in every permission mode.');
  expect(ask.textContent).not.toContain('Ship accepts');
  await user.click(within(ask).getByRole('button', { name: 'Ship' }));
  await waitFor(() => expect(ship).toHaveBeenCalledWith(TASK, true, undefined));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  await user.click((await openMenu(user, 'Thread actions')).getByRole('menuitem', stopItem));
  expect((await openMenu(user, 'Thread actions')).getByRole('menuitem', { name: 'Ship…' })).toBeTruthy();
});

describe('files that Git could not read', () => {
  const ask = async (...answers: (Uncommitted | Error)[]) => {
    seed({ ship_base: 'main' });
    const read = vi.spyOn(api, 'uncommitted');
    for (const answer of answers)
      if (answer instanceof Error) read.mockRejectedValueOnce(answer);
      else read.mockResolvedValueOnce(answer);
    const { user } = await openTask(TASK);
    await user.click((await openMenu(user, 'Thread actions')).getByRole('menuitem', { name: 'Ship…' }));
    return { user, read, question: await confirmation() };
  };
  const all = { total: 4, files: [] };
  const again = (question: HTMLElement) => within(question).findByRole('button', { name: 'Try again' });

  test.each<[string, Uncommitted | Error, string]>([
    [
      'none',
      { total: 0, files: [], incomplete: true },
      'UAM could not read what is not committed here. 1 commit to push.',
    ],
    [
      'a part',
      { total: 3, files: [], incomplete: true },
      'At least 3 files, on top of 1 commit. UAM could not read all that is not committed here.',
    ],
    ['a failed request', new Error('offline'), 'UAM could not read what is not committed here. 1 commit to push.'],
  ])('%s: the question says so, and reads them again', async (_, answer, words) => {
    const { user, read, question } = await ask(answer, all);
    const button = await again(question);
    expect(lines(question)[0]).toBe(`Commit: ${words} Try again`);
    await noMerge(user, question);
    await user.click(button);
    await waitFor(() => expect(lines(question)[0]).toBe('Commit: 4 files, on top of 1 commit'));
    expect(read).toHaveBeenCalledTimes(2);
    // What was chosen stays.
    expect(checked(within(question).getByRole('checkbox', { name: 'Merge when the checks pass' }))).toBe('false');
  });
});

test('Changes offers Ship in its foot, and without the check mark it opens the request only', async () => {
  wide();
  seed({ ship_base: 'main' });
  const ship = vi.spyOn(api, 'ship');
  const { user } = await openTask(TASK);
  await user.click((await openMenu(user, 'Thread actions')).getByRole('menuitem', { name: /^Changes/ }));
  const panel = await screen.findByRole('complementary', { name: 'Changes' });
  await user.click(await within(panel).findByRole('button', { name: 'Ship…' }));
  const ask = await within(panel).findByRole('dialog', { name: 'Ship this thread?' });
  await noMerge(user, ask);
  expect(ask.textContent).toContain('Ship is your permission for the push, in every permission mode.');
  await user.click(within(ask).getByRole('button', { name: 'Ship' }));
  await waitFor(() => expect(ship).toHaveBeenCalledWith(TASK, false, undefined));
  await within(panel).findByRole('button', stopItem);
});

test('a Thread that cannot ship has no Ship', async () => {
  seed({});
  const { user } = await openTask(TASK);
  expect((await openMenu(user, 'Thread actions')).queryByRole('menuitem', { name: /Ship|shipping/ })).toBeNull();
});

test.each(['completed', 'interrupted', 'failed'])(
  'a stuck Ship says Ship stuck on the header and the sidebar row of a Thread that is %s',
  async (state) => {
    seed({ state, ship: { state: 'needs_you', reason: 'failed: unit', base: 'main' } });
    await openTask(TASK);
    const bar = screen.getByRole('group', { name: 'State: Ship stuck' });
    expect(within(bar).getByText('Ship stuck').title).toBe('failed: unit');
    const row = (await sidebar()).getAllByRole('button', { name: /Chart this month's commits/ })[0];
    expect(within(row).getByText('Ship stuck').classList.contains('sr-only')).toBe(false);
  },
);

test('a new click on a stuck Ship accepts the commits of others it names; it can still be stopped', async () => {
  seed({
    ship_base: 'main',
    ship: {
      state: 'needs_you',
      reason: '2 new commits on the request are not from this thread',
      theirs: 2,
      base: 'main',
    },
  });
  const ship = vi.spyOn(api, 'ship');
  const { user } = await openTask(TASK);
  const menu = await openMenu(user, 'Thread actions');
  expect(menu.getByRole('menuitem', stopItem)).toBeTruthy();
  await user.click(menu.getByRole('menuitem', { name: 'Ship…' }));
  const ask = await confirmation();
  expect(ask.textContent).toContain('The request has 2 commits that are not from this thread. Ship accepts them.');
  await user.click(within(ask).getByRole('button', { name: 'Ship' }));
  await waitFor(() => expect(ship).toHaveBeenCalledWith(TASK, true, undefined));
});

describe('a Ship that needs you for the faults of a review', () => {
  const ship: Ship = {
    state: 'needs_you',
    reason: 'the review found: a.go:1: it stops',
    accept_review: 'a1',
    base: 'main',
  };
  const ask = async (user: User) => {
    await user.click((await openMenu(user, 'Thread actions')).getByRole('menuitem', { name: 'Ship…' }));
    return confirmation();
  };

  test('a new click says that it accepts them, and names the commit', async () => {
    seed({ ship_base: 'main', ship });
    const send = vi.spyOn(api, 'ship');
    const { user } = await openTask(TASK);
    const question = await ask(user);
    expect(question.textContent).toContain(
      'found faults in the newest commit; they are in the thread. Ship accepts them.',
    );
    await user.click(within(question).getByRole('button', { name: 'Ship' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith(TASK, true, 'a1'));
  });

  test('a review that was not done is said so, and the click merges without one', async () => {
    seed({ ship_base: 'main', ship: { ...ship, unreviewed: true } });
    const send = vi.spyOn(api, 'ship');
    const { user } = await openTask(TASK);
    const question = await ask(user);
    expect(question.textContent).toContain(
      'The review by a second model was not done for the newest commit. Ship merges it without one.',
    );
    expect(question.textContent).not.toContain('found faults');
    await user.click(within(question).getByRole('button', { name: 'Ship' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith(TASK, true, 'a1'));
  });

  test('to open the request only accepts nothing', async () => {
    seed({ ship_base: 'main', ship });
    const send = vi.spyOn(api, 'ship');
    const { user } = await openTask(TASK);
    const question = await ask(user);
    await noMerge(user, question);
    expect(question.textContent).not.toContain('Ship accepts');
    await user.click(within(question).getByRole('button', { name: 'Ship' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith(TASK, false, undefined));
  });

  test('faults on the way into another branch are not accepted', async () => {
    seed({ ship_base: 'release', ship });
    const send = vi.spyOn(api, 'ship');
    const { user } = await openTask(TASK);
    const question = await ask(user);
    expect(question.textContent).not.toContain('Ship accepts');
    await user.click(within(question).getByRole('button', { name: 'Ship' }));
    await waitFor(() => expect(send).toHaveBeenCalledWith(TASK, true, undefined));
  });

  test('the question says what is true now, and the click accepts only that', () => {
    const task = seed({ ship_base: 'main', ship });
    const shipNow = vi.fn(() => new Promise<void>(() => {}));
    const page = (session: SessionSummary) => (
      <ApiContext.Provider value={{ ...api, uncommitted: () => new Promise(() => {}) }}>
        <TaskActionsContext.Provider value={{ shipNow }}>
          <ShipDialog session={session} anchor={null} open onOpenChange={() => {}} onClosed={() => {}} />
        </TaskActionsContext.Provider>
      </ApiContext.Provider>
    );
    const { rerender } = render(page(task));
    const question = screen.getByRole('alertdialog', { name: 'Ship this thread?' });
    expect(question.textContent).toContain('found faults');
    rerender(page({ ...task, ship: { ...ship, accept_review: undefined, theirs: 1 } }));
    expect(question.textContent).toContain('1 commit that is not from this thread');
    expect(question.textContent).not.toContain('found faults');
    fireEvent.click(within(question).getByRole('button', { name: 'Ship' }));
    expect(shipNow.mock.calls).toEqual([[TASK, true, undefined]]);
  });
});

test('a Ship that did not start says so in its question, which stays', async () => {
  seed({ ship_base: 'main' });
  vi.spyOn(api, 'ship').mockRejectedValueOnce(new Error('the remote does not answer'));
  const { user } = await openTask(TASK);
  await user.click((await openMenu(user, 'Thread actions')).getByRole('menuitem', { name: 'Ship…' }));
  const ask = await confirmation();
  await user.click(within(ask).getByRole('button', { name: 'Ship' }));
  await within(ask).findByText('It did not start.');
  expect(document.body.textContent).toContain('the remote does not answer');
  await user.click(within(ask).getByRole('button', { name: 'Ship' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
});

const url = 'https://gitlab.example.com/group/repo/-/merge_requests/5';
function links(ship: Partial<Ship>, requests: GitLabPipelineState['merge_requests'] = []) {
  const state = { supported: true, auto_investigate: false, can_investigate: false, merge_requests: requests };
  const noop = () => {};
  const view = render(
    <ApiContext.Provider value={api}>
      <GitLabItemsContext.Provider
        value={{ sessionId: 't', origin: { host: 'gitlab.example.com', path: 'group/repo' }, state, update: noop }}
      >
        <LinksSection
          sessionId="t"
          links={{ pages: 0, ship: { state: 'checks', base: 'main', ...ship } }}
          actions={{
            openChanges: noop,
            openEvidence: noop,
            toggleArtifacts: noop,
          }}
        />
      </GitLabItemsContext.Provider>
    </ApiContext.Provider>,
  );
  return view.container;
}

test('the merge request row says the state of its Ship, and why it needs you', () => {
  const box = links(
    { ref: 'merge request !5', state: 'needs_you', reason: 'the conflict with main is still there', url },
    [
      { iid: 5, title: 'Chart', state: 'opened', draft: false, web_url: url },
      { iid: 4, title: 'Older', state: 'merged', draft: false, web_url: `${url}4` },
    ],
  );
  expect(screen.getByRole('link', { name: /^Merge request !5\b.* Needs you$/ }).getAttribute('href')).toBe(url);
  expect(screen.getByRole('link', { name: /^Merge request !4 Merged ?, Older$/ })).toBeTruthy();
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(box.textContent).toMatch(/Needs you\s*the conflict with main is still there/);
});

test('a pull request, and one not open yet, get a row of their own', () => {
  links({ ref: 'pull request #12', url: 'https://github.com/o/r/pull/12', state: 'waiting', reason: 'approval' });
  expect(screen.getByRole('link', { name: 'Pull request #12 Waiting for approval' })).toBeTruthy();
  const box = links({ state: 'opening' });
  expect(within(box).getByRole('listitem').textContent!.replace(/\s+/g, ' ').trim()).toBe('Ship Opening');
});

test('the row says that a second model reviews, and that the agent checks what it found', () => {
  const row = { ref: 'merge request !5', url, reason: 'review' };
  links({ ...row, state: 'checks' });
  expect(screen.getByRole('link', { name: 'Merge request !5 Reviewing' })).toBeTruthy();
  const box = links({ ...row, state: 'fixing', round: 1, of: 2 });
  expect(within(box).getByRole('link', { name: 'Merge request !5 Checking findings (round 1 of 2)' })).toBeTruthy();
});

test("a Ship's round says what keeps the request from merging", () => {
  const time = '2026-12-24T10:00:00Z';
  render(
    <Talk
      sessionId="s"
      workdir="/w"
      items={[
        { id: 'u', kind: 'user', time, text: '[uam] Pull request #12 cannot merge yet.' },
        { id: 'a', kind: 'assistant', time, text: 'I solved the conflict.' },
      ]}
      turnTimings={[
        {
          id: 't',
          user_item_id: 'u',
          started_at: time,
          ended_at: time,
          state: 'completed',
          ci: {
            branch: 'b',
            ref: 'pull request #12',
            url: 'https://x.example/12',
            round: 1,
            of: 2,
            why: 'conflicts with main',
          },
        } as TurnTiming,
      ]}
      interactions={[]}
      subagents={[]}
      live={false}
      working={false}
    />,
  );
  openDetails();
  const [step] = stepsIn();
  expect(titleOf(step)).toContain('pull request #12 conflicts with main');
  expect(titleOf(step)).toMatch(/asked the agent to solve it \(1 of 2\)/);
  // The message the agent got is behind the step.
  expect(screen.queryByText(/cannot merge yet/)).toBeNull();
  fireEvent.click(openerOf(step));
  expect(contentOf(step)!.textContent).toContain('cannot merge yet');
});
