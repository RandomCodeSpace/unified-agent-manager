// Home is the list of threads in the full width: what each waits for, what can be done there, and the filters of the list.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { api, ApiError, type SessionSummary } from '../../src/api';
import { ARRIVAL_GUARD_MS } from '../../src/lib/arrivalGuard';
import * as data from '../../src/mock/data';
import { about } from './about';
import { onScreen, rowWeight, weightOf } from './look';
import {
  newThreadIn,
  off,
  openHome,
  openProjects,
  projectRow,
  readIt,
  renderApp,
  seedUnread,
  sidebar,
  taskRow,
  type User,
  wide,
} from './render';
import { pageRow } from './settings-page';

// The words of a row stand beside its name.
beforeEach(() => wide());
afterEach(() => vi.restoreAllMocks());

type Seed = ReturnType<typeof data.seed>;
/** The demo with other threads. */
function seedWith(change: (state: Seed) => void) {
  const state = data.seed();
  change(state);
  vi.spyOn(data, 'seed').mockReturnValue(state);
  return state;
}
const find = (state: Seed, id: string) => state.tasks.find((t) => t.id === id)!;

/** The whole row of a thread: its words, and the buttons beside them. */
const row = (id: string) => taskRow(id)!.closest<HTMLElement>('li')!;
const inRow = (id: string) => within(row(id));
/** What the row says beside the name of its thread. */
const lines = (id: string) =>
  [...row(id).querySelectorAll('.nd-items-line:is([data-at="first"], [data-at="second"], [data-at="only"])')].map(
    (line) => line.textContent,
  );
/** The buttons of the row that everyone sees, without the name of the thread that each has for a screen reader. */
const buttons = (id: string) =>
  [...row(id).querySelectorAll<HTMLElement>('.nd-items-slot button')].map((button) => button.textContent);
const ids = () => onScreen('nav [data-key]').map((el) => el.dataset.key);
const title = () => screen.getByRole('heading', { level: 1 }).textContent;
const only = async (user: User, name: RegExp) =>
  user.click(within(screen.getByRole('group', { name: 'Show only' })).getByRole('button', { name }));

describe('Home', () => {
  test('stays ready behind a thread, as the list beside it does behind Home: both have one place, and the search starts at its top', async () => {
    const { user } = renderApp('#task=t10');
    await openHome(user);
    const view = () => {
      const [list, ...more] = onScreen(
        'nav[aria-label="Threads"] ul:is([aria-label$="threads"], [aria-label="Results"])',
      );
      expect(more.filter((other) => !list.contains(other))).toEqual([]);
      return list.parentElement!;
    };
    const home = view();
    const scroll = (box: HTMLElement, top: number) => {
      box.scrollTop = top;
      fireEvent.scroll(box);
    };
    scroll(home, 120);
    await user.click(taskRow('t2')!);
    await waitFor(() => expect(home.closest('[data-behind][aria-hidden="true"]')).not.toBeNull());
    const beside = view();
    expect(beside.scrollTop).toBe(120);
    // Further down: here a list has no height, so a way up is for it a list that became short.
    scroll(beside, 180);
    await openHome(user);
    expect(view()).toBe(home);
    expect(home.scrollTop).toBe(180);
    const field = screen.getByRole('searchbox', { name: 'Search threads' });
    await user.type(field, 'dot');
    expect(view().scrollTop).toBe(0);
    // What was typed is for one visit.
    await user.click(taskRow('t6')!);
    await waitFor(() => expect(field.closest('[data-behind]')).not.toBeNull());
    await openHome(user);
    expect(field).toHaveProperty('value', '');
    expect(title()).toBe('All threads 20');
  });

  test('has the threads of the sidebar in the same order, each with its reason and what can be done', async () => {
    const { user } = renderApp('#task=t10');
    const side = await sidebar();
    const beside = [...side.getByRole('list', { name: 'Unsettled threads' }).querySelectorAll('[data-key]')].map((el) =>
      el.getAttribute('data-key'),
    );
    await openHome(user);
    expect(window.location.hash).toBe('');
    expect(title()).toBe('All threads 20');
    expect(ids()).toEqual(beside);
    // What cannot be taken back is not one press away in a list.
    await waitFor(() => expect(buttons('t6')).toEqual(['Review']));
    // Permission: what it does, each risk of it, and the command.
    expect(lines('t6')).toEqual([
      'Run a shell command outside the project, deletes files, changes file permissions',
      'chmod 0644 ~/.config/zsh/aliases.zsh && rm -f ~/.zcompdump*',
    ]);
    // Question: its words and its choices.
    expect(lines('t17')).toEqual([
      'Which package manager should the lockfile and CI use?',
      'pnpm (Recommended), npm, yarn',
    ]);
    expect(buttons('t17')).toEqual(['Answer']);
    // Work: the step and the bar of the todos; the changes at the end.
    expect(lines('t1')[0]).toMatch(/^Running tests go test/);
    expect(row('t1').textContent).toContain('+17 −1');
    expect(inRow('t8').getAllByText('3 of 8')).not.toHaveLength(0);
    // Failed, and interrupted.
    expect(lines('t4')).toEqual(['Provider error Provider process exited (code 1)']);
    expect(buttons('t4')).toEqual(['Try again']);
    expect(buttons('t5')).toEqual(['Continue']);
    // At rest: how it ended, without a button.
    expect(lines('t21')[0]).toMatch(/^The release job signs every archive now/);
    expect(buttons('t21')).toEqual([]);
  });

  test('a plan, a budget and a merge request say so in their rows', async () => {
    seedWith((state) => {
      Object.assign(find(state, 't17'), {
        interactions: [{ ...find(state, 't17').interactions[0], id: 'plan', kind: 'plan_review', title: 'Plan ready' }],
      });
      Object.assign(find(state, 't21'), { outcome: undefined, budget: { credits: 25_000, spent: 12_345 } });
      Object.assign(find(state, 't-chart'), {
        outcome: 'Fixed the replay; 3 files changed; tests fail',
        diff: { files: 4, additions: 42, deletions: 11 },
        merge_request: { iid: 12, state: 'merged' },
      });
      Object.assign(find(state, 't10'), { state: 'completed', budget: { credits: 20, spent: 20.4, reached: true } });
    });
    renderApp();
    await sidebar();
    await waitFor(() => expect(buttons('t17')).toEqual(['Review']));
    expect(lines('t17')[0]).toBe('Plan ready');
    expect(lines('t21').at(-1)).toBe('Budget: 12.3K of 25K AI credits');
    expect(lines('t-chart')).toEqual(['Fixed the replay; tests fail', '!12 merged']);
    expect(row('t-chart').textContent).toContain('+42 −11 4 files');
    expect(lines('t10')[0]).toMatch(/^Budget reached/);
  });

  test('an answer goes to the request, its words stand in the place of the buttons, and the row stays until the pointer leaves', async () => {
    const respond = vi.spyOn(api, 'respond');
    const { user } = renderApp();
    await sidebar();
    await only(user, /need you$/);
    expect(title()).toBe('9 threads need you');
    await user.click(
      await inRow('t14').findByRole('button', { name: 'Allow once: Launch Sky Dodge and capture the page' }),
    );
    await waitFor(() => expect(row('t14').textContent).toContain('Allowed once'));
    expect(respond).toHaveBeenCalledExactlyOnceWith('t14', 'perm-c14', { decision: 'once' });
    expect(buttons('t14')).toEqual([]);
    // It does not need the owner now, and still has its place in the list.
    await waitFor(() => expect(title()).toBe('8 threads need you'));
    expect(taskRow('t14')).not.toBeNull();
    fireEvent.pointerOut(row('t14'), {
      pointerType: 'mouse',
      relatedTarget: screen.getByRole('heading', { level: 1 }),
    });
    await waitFor(() => expect(taskRow('t14')).toBeNull());
    expect(window.location.hash).toBe('');
  });

  test('after the last answer the other threads come back when the pointer leaves', async () => {
    seedWith((state) => {
      state.tasks = state.tasks.filter((t) => ['t1', 't14'].includes(t.id));
    });
    const { user } = renderApp();
    await sidebar();
    await only(user, /needs you$/);
    await user.click(
      await inRow('t14').findByRole('button', { name: 'Allow once: Launch Sky Dodge and capture the page' }),
    );
    await waitFor(() => expect(title()).toBe('Nothing needs you'));
    expect(row('t14').textContent).toContain('Allowed once');
    expect(taskRow('t1')).toBeNull();
    fireEvent.pointerOut(row('t14'), {
      pointerType: 'mouse',
      relatedTarget: screen.getByRole('heading', { level: 1 }),
    });
    await waitFor(() => expect(taskRow('t1')).not.toBeNull());
    expect(title()).toMatch(/^All threads/);
  });

  test('an answer that was given elsewhere says so, and the buttons are gone with the request', async () => {
    vi.spyOn(api, 'respond').mockRejectedValue(new ApiError(409, 'answered'));
    const { user } = renderApp();
    await sidebar();
    await user.click(await inRow('t14').findByRole('button', { name: /^Deny: / }));
    expect(await screen.findByText('This request was already answered elsewhere.')).toBeTruthy();
    expect(buttons('t14')).toEqual(['Deny', 'Allow once']);
  });

  test('a harmless request has a blue Allow once; one that the row cannot show whole has only Review, which opens it', async () => {
    seedWith((state) => {
      const ask = (id: string, detail: string) =>
        Object.assign(
          find(state, id).interactions.find((i) => i.state === 'pending')!,
          { detail },
        );
      ask('t14', 'npm test');
      ask('t6', ['#!/bin/sh', ...Array.from({ length: 21 }, (_, i) => `echo ${i}`), 'rm -f ~/.zcompdump*'].join('\n'));
    });
    const { user } = renderApp();
    await sidebar();
    const allow = await inRow('t14').findByRole('button', { name: /^Allow once: / });
    expect(weightOf(allow)).toBe('primary');
    expect(buttons('t6')).toEqual(['Review']);
    expect(lines('t6')[1]).toBe('rm -f ~/.zcompdump* line 23 of 23');
    await user.click(inRow('t6').getByRole('button', { name: /^Review: / }));
    await waitFor(() => expect(window.location.hash).toBe('#task=t6'));
    await waitFor(() => expect(document.querySelector('[data-request]')).not.toBeNull());
  });

  test.each([1440, 390])('a row in a card shows no command, so it has only Review, %i px wide', async (width) => {
    wide(width);
    seedWith((state) => {
      Object.assign(find(state, 't14'), { spawned_by: 't8' });
      Object.assign(
        find(state, 't14').interactions.find((i) => i.state === 'pending')!,
        { detail: 'npm test' },
      );
    });
    const { user } = renderApp();
    await sidebar();
    expect(row('t14').hasAttribute('data-child')).toBe(true);
    await waitFor(() => expect(buttons('t14')).toEqual(['Review']));
    await user.click(inRow('t14').getByRole('button', { name: /^Review: / }));
    await waitFor(() => expect(window.location.hash).toBe('#task=t14'));
  });

  test('a press on its way answers no request that just came', async () => {
    const respond = vi.spyOn(api, 'respond');
    const state = seedWith((state) => {
      find(state, 't14').interactions = [];
      Object.assign(find(state, 't14'), { state: 'working', pending: 0 });
    });
    const { user, mock } = renderApp();
    await sidebar();
    const summary = find(state, 't14') as SessionSummary;
    const ask = { id: 'late', kind: 'permission' as const, title: 'Run shell command', detail: 'npm test' };
    act(() =>
      mock.broadcast('session', {
        session: {
          ...summary,
          state: 'awaiting_permission',
          pending: 1,
          ask: {
            ...ask,
            options: [
              { id: 'once', label: 'Allow once' },
              { id: 'deny', label: 'Deny', reject: true },
            ],
          },
        },
      }),
    );
    const allow = await inRow('t14').findByRole('button', { name: /^Allow once: / });
    await user.click(allow);
    expect(respond).not.toHaveBeenCalled();
    await readIt();
    respond.mockResolvedValue(undefined as never);
    await user.click(inRow('t14').getByRole('button', { name: /^Allow once: / }));
    expect(respond).toHaveBeenCalledExactlyOnceWith('t14', 'late', { decision: 'once' });
    expect(ARRIVAL_GUARD_MS).toBeGreaterThan(0);
  });

  test('Answer opens the thread with the focus in the form of the question', async () => {
    const { user } = renderApp();
    await sidebar();
    await user.click(await inRow('t17').findByRole('button', { name: /^Answer: / }));
    await waitFor(() => expect(window.location.hash).toBe('#task=t17'));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Your answer' })));
  });

  test('Try again and Continue send the thread a message and stay on Home', async () => {
    const prompt = vi.spyOn(api, 'prompt').mockResolvedValue(undefined as never);
    const { user } = renderApp();
    await sidebar();
    await user.click(await inRow('t4').findByRole('button', { name: /^Try again: / }));
    await waitFor(() => expect(row('t4').textContent).toContain('Message sent'));
    expect(prompt.mock.calls[0].slice(0, 2)).toEqual(['t4', 'Continue where you stopped.']);
    prompt.mockRejectedValue(new Error('offline'));
    await user.click(await inRow('t5').findByRole('button', { name: /^Continue: / }));
    expect(await screen.findByText(/Could not continue the thread: offline/)).toBeTruthy();
    expect(buttons('t5')).toEqual(['Continue']);
    expect(window.location.hash).toBe('');
  });

  test('a press on a row opens its conversation and the address says so', async () => {
    const { user } = renderApp();
    await sidebar();
    await user.click(taskRow('t6')!);
    await waitFor(() => expect(title()).toBe('Tidy zsh startup'));
    expect(window.location.hash).toBe('#task=t6');
    expect(await screen.findByRole('region', { name: 'Conversation' })).toBeTruthy();
  });

  test('Home has the focus of the control that opened it, and shows all threads again', async () => {
    const { user } = renderApp('#task=t10');
    await sidebar();
    const side = await openHome(user);
    const home = side.getByRole('button', { name: 'Home' });
    expect(home.getAttribute('aria-current')).toBe('page');
    await waitFor(() => expect(document.activeElement).toBe(home));
    await only(user, /working$/);
    expect(title()).toBe('4 threads work');
    expect(screen.getByText(/^Background AI makes \d+ calls? now\.$/)).toBeTruthy();
    await user.click(side.getByRole('button', { name: 'Home' }));
    expect(title()).toBe('All threads 20');
  });

  test('New thread opens its page without creating a thread', async () => {
    const create = vi.spyOn(api, 'createSession');
    const { user } = renderApp();
    await sidebar();
    // The words stand in the head of the page; the list beside it has the sign alone.
    const button = () => screen.getAllByRole('button', { name: 'New thread' }).find((el) => el.textContent)!;
    await waitFor(() => expect(off(button())).toBe(false));
    await user.click(button());
    await user.click(await projectRow(/notes-site/));
    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeTruthy();
    expect(newThreadIn()).toBe('notes-site');
    expect(create).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('#new=p3');
  });

  test('Esc in an empty new thread draft goes back Home; with text it stays', async () => {
    const { user } = renderApp('#new=p3');
    const box = await screen.findByRole('textbox', { name: 'Message' });
    expect(newThreadIn()).toBe('notes-site');
    await user.type(box, 'keep me');
    await user.keyboard('{Escape}');
    expect(newThreadIn()).toBe('notes-site');
    await user.clear(box);
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('heading', { level: 1, name: /^All threads/ })).toBeTruthy();
    expect(newThreadIn()).toBeNull();
    expect(window.location.hash).toBe('');
  });

  test('a project without tasks offers New thread and opens the page of a new thread in it', async () => {
    const state = seedWith((state) => {
      state.projects = [state.projects[2]];
      state.tasks = [];
    });
    let loadMeta!: (meta: typeof state.meta) => void;
    vi.spyOn(api, 'meta').mockReturnValue(
      new Promise((resolve) => {
        loadMeta = resolve;
      }),
    );
    const create = vi.spyOn(api, 'createSession');
    const { user } = renderApp();
    // Nothing can need you before the first Thread: the page says what to do instead.
    expect(await screen.findByRole('heading', { level: 1, name: 'Start your first thread' })).toBeTruthy();
    // The rows say where an agent can work: no sentence stands above or below them.
    expect(await screen.findByText('Another folder')).toBeTruthy();
    expect(screen.queryByText(/An agent works|Choose a folder/)).toBeNull();
    expect(screen.queryByRole('list', { name: 'Unsettled threads' })).toBeNull();
    const start = screen.getByRole('button', { name: 'New thread in notes-site' });
    expect(off(start)).toBe(true);
    await act(async () => loadMeta(state.meta));
    await waitFor(() => expect(off(start)).toBe(false));
    await user.click(start);
    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeTruthy();
    expect(newThreadIn()).toBe('notes-site');
    expect(create).not.toHaveBeenCalled();
  });

  test('without a project it offers Open a project, which opens the page that adds one', async () => {
    seedWith((state) => {
      state.projects = [];
      state.tasks = [];
    });
    const { user } = renderApp();
    expect(await screen.findByRole('heading', { name: 'Start your first thread' })).toBeTruthy();
    expect(screen.getByText('Work in a project')).toBeTruthy();
    expect(await about(user, 'Work in a project')).toBe('An agent works in a folder on this host.');
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    // Nothing to filter, and nothing that can have a routine.
    expect(screen.queryByRole('button', { name: /^Projects: / })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next routines' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Open a project' }));
    const page = within(await screen.findByRole('region', { name: 'Add a project' }));
    expect(await page.findByRole('textbox', { name: 'Folder path' })).toBeTruthy();
  });

  test('with only the place of threads without a project it offers both', async () => {
    seedWith((state) => {
      state.projects = [
        {
          id: 'scratch',
          name: 'No Project',
          dir: '/home/user/.config/uam/scratch',
          created_at: '2026-10-01T00:00:00Z',
          badge: { text: 'NP', color: 'violet' },
          scratch: true,
        },
      ];
      state.tasks = [];
    });
    const create = vi.spyOn(api, 'createSession');
    const { user } = renderApp();
    expect(await screen.findByRole('heading', { name: 'Start your first thread' })).toBeTruthy();
    expect(screen.getByText('Work in a project')).toBeTruthy();
    expect(screen.getByText('Work without a project')).toBeTruthy();
    expect(await about(user, 'Work without a project')).toBe('UAM makes an empty folder.');
    // Where No Project keeps its folders is UAM's own: no view names it.
    expect(document.body.textContent).not.toContain('/home/user/.config/uam/scratch');
    const start = screen.getByRole('button', { name: 'Start' });
    await waitFor(() => expect(off(start)).toBe(false));
    await user.click(start);
    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeTruthy();
    expect(newThreadIn()).toBe('No Project');
    expect(create).not.toHaveBeenCalled();
  });

  test('the menu of the projects filters the list, with a number for each, and says what needs you in the others', async () => {
    const { user } = renderApp();
    await sidebar();
    const menu = await openProjects(user);
    expect(menu.getByRole('button', { name: /^All projects 9 need you/ }).getAttribute('aria-pressed')).toBe('true');
    expect(menu.getByRole('button', { name: /^dotfiles .*1 needs you/ })).toBeTruthy();
    expect(menu.getByRole('button', { name: 'Routines of notes-site' })).toBeTruthy();
    expect(menu.getByRole('link', { name: 'Open notes-site on the web' })).toBeTruthy();
    expect(menu.getByRole('button', { name: 'Settings of notes-site' })).toBeTruthy();
    await user.click(menu.getByRole('button', { name: /^dotfiles / }));
    await waitFor(() => expect(ids()).toEqual(['t7', 't6']));
    expect(title()).toBe('All threads 2');
    expect(screen.getByRole('button', { name: 'Projects: dotfiles' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: '8 need you in other projects' }));
    expect(title()).toBe('9 threads need you');
    expect(screen.getByRole('button', { name: 'Projects: All projects' })).toBeTruthy();
  });

  test('a thread that ended unseen has a heavy name; Mark as read takes it from all of them', async () => {
    seedUnread();
    const { user } = renderApp();
    await sidebar();
    const heavy = () =>
      ['t3', 't21', 't-chart', 't10', 't20'].filter((id) => rowWeight(taskRow(id)!.parentElement!) === 'strong').length;
    const before = heavy();
    expect(before).toBeGreaterThan(2);
    const button = () => screen.queryByRole('button', { name: /^Mark \d+ as read$/ });
    const refused = vi.spyOn(api, 'markRead').mockRejectedValueOnce(new Error('offline'));
    await user.click(button()!);
    expect(await screen.findByText(/Could not mark as read: offline/)).toBeTruthy();
    expect(heavy()).toBe(before);
    refused.mockRestore();
    await user.click(button()!);
    await waitFor(() => expect(button()).toBeNull());
    expect(heavy()).toBe(0);
    // Failed and interrupted Threads still need the owner.
    expect(rowWeight(taskRow('t5')!.parentElement!)).toBe('strong');
  });

  test('what can settle is a filter with the reason of each and Settle; unsaved work asks in the row', async () => {
    seedWith((state) => {
      Object.assign(find(state, 't10'), { settle_suggestion: 'The change is merged' });
      Object.assign(find(state, 't21'), {
        settle_suggestion: 'Looks finished',
        worktree: { path: '/home/user/worktrees/sign', branch: 'uam/sign' },
        git_pending: { uncommitted: 4, unpushed: 1 },
      });
    });
    const stage = vi.spyOn(api, 'stage');
    const { user } = renderApp();
    const side = await sidebar();
    await user.click(side.getByRole('button', { name: '2 can settle' }));
    expect(title()).toBe('2 can settle');
    expect(ids()).toEqual(['t21', 't10']);
    expect(lines('t10')[0]).toBe('The change is merged');
    await user.click(await inRow('t21').findByRole('button', { name: /^Settle: / }));
    const question = await inRow('t21').findByRole('group', { name: 'Sign the release archives' });
    expect(question.textContent).toContain('4 files are not committed and 1 commit is not pushed.');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(stage).not.toHaveBeenCalled();
    expect(off(inRow('t21').getByRole('button', { name: /^Settle: / }))).toBe(true);
    await user.click(within(question).getByRole('button', { name: 'Keep it' }));
    await waitFor(() => expect(inRow('t21').queryByRole('group')).toBeNull());
    await user.click(inRow('t21').getByRole('button', { name: /^Settle: / }));
    await user.click(await inRow('t21').findByRole('button', { name: 'Settle anyway' }));
    await waitFor(() => expect(taskRow('t21')).toBeNull());
    expect(stage).toHaveBeenCalledExactlyOnceWith('t21', 'settle', { force: true });
    // The last one goes without a question, and all threads come back.
    await user.click(inRow('t10').getByRole('button', { name: /^Settle: / }));
    await waitFor(() => expect(title()).toBe('All threads 18'));
  });

  test('a view that opens takes the question away, and the next one can ask', async () => {
    seedWith((state) => {
      for (const id of ['t21', 't10'])
        Object.assign(find(state, id), {
          settle_suggestion: 'Looks finished',
          worktree: { path: `/home/user/worktrees/${id}`, branch: `uam/${id}` },
          git_pending: { uncommitted: 1, unpushed: 0 },
        });
    });
    const { user } = renderApp();
    const side = await sidebar();
    await user.click(side.getByRole('button', { name: '2 can settle' }));
    await user.click(await inRow('t21').findByRole('button', { name: /^Settle: / }));
    await inRow('t21').findByRole('group');
    await user.click(taskRow('t10')!);
    await waitFor(() => expect(window.location.hash).toBe('#task=t10'));
    // The filter is still there.
    await user.click(screen.getByRole('button', { name: 'Home' }));
    await waitFor(() => expect(title()).toBe('2 can settle'));
    expect(document.querySelector('nav [role="group"][aria-label="Sign the release archives"]')).toBeNull();
    await user.click(await inRow('t10').findByRole('button', { name: /^Settle: / }));
    expect(await inRow('t10').findByRole('group')).toBeTruthy();
  });

  test('with no active thread the settled ones stand in the list', async () => {
    seedWith((state) => {
      for (const t of state.tasks) {
        Object.assign(t, { state: 'closed', stage: 'settled', settled_at: t.updated_at, interactions: [], pending: 0 });
        Object.assign(t, { queued: 0, subagents_running: 0, spawned_by: undefined });
      }
    });
    renderApp();
    await screen.findByRole('list', { name: 'Settled threads' });
    expect(title()).toBe('Nothing needs you');
    expect(taskRow('t21')).not.toBeNull();
    // Once: the shelf under the list is for a list with active threads.
    expect(screen.queryByRole('button', { name: /^Settled/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /need you$/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Home' })).toBeTruthy();
  });

  test('the next routines stand at the foot: a press opens those of the project, and the words before them all', async () => {
    const { user } = renderApp();
    await sidebar();
    const next = within(screen.getByRole('region', { name: 'Next routines' }));
    expect(next.getAllByRole('listitem')).toHaveLength(2);
    await user.click(next.getByRole('button', { name: /^Broken link check/ }));
    await waitFor(() => expect(window.location.hash).toBe('#routines=p3'));
    await openHome(user);
    await user.click(screen.getByRole('button', { name: 'Next routines' }));
    await waitFor(() => expect(window.location.hash).toBe('#routines'));
  });

  test('a disk that is almost full says so beside the title, with the way to its page', async () => {
    const { user, mock } = renderApp();
    await sidebar();
    act(() =>
      mock.broadcast('disk_status', { disk_low: { of: 'worktrees', state: 'look', free_bytes: 2 * 1024 ** 3 } }),
    );
    expect(await screen.findByText(/Disk space low: 2(\.0)? GB free/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Remove old worktrees' }));
    expect((await pageRow('Projects and worktrees')).getAttribute('aria-current')).toBe('page');
  });
});
