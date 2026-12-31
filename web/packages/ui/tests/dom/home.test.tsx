import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, type SessionSummary } from '../../src/api';
import { relTime } from '../../src/components/common';
import { Home } from '../../src/components/Home';
import * as data from '../../src/mock/data';
import { rowWeight } from './look';
import { openHome, renderApp, seedUnread, sidebar } from './render';

afterEach(() => vi.restoreAllMocks());

describe('Home', () => {
  test('lists only what the sidebar cannot: Threads that need you and Thread budgets, never a recent list', async () => {
    const { projects, tasks } = data.seed();
    const base = {
      ...tasks[0],
      state: 'completed',
      subagents_running: 0,
      pending: 0,
      budget: undefined,
    } satisfies SessionSummary;
    const sessions: SessionSummary[] = [
      { ...base, id: 'quiet', name: 'Quiet thread', updated_at: '2026-10-09T00:00:00Z' },
      {
        ...base,
        id: 'asks',
        name: 'Asks a question',
        state: 'awaiting_answer',
        pending: 1,
        updated_at: '2026-10-08T00:00:00Z',
        ask: { id: 'q', kind: 'question', title: 'Ship **today** or `later`?' },
      },
      {
        ...base,
        id: 'plan',
        name: 'Has a plan',
        state: 'awaiting_answer',
        pending: 1,
        updated_at: '2026-10-07T00:00:00Z',
        ask: { id: 'r', kind: 'plan_review', title: 'Plan ready' },
      },
      {
        ...base,
        id: 'allow',
        name: 'Wants a shell',
        state: 'awaiting_permission',
        pending: 1,
        updated_at: '2026-10-08T12:00:00Z',
        workdir: '/w',
        ask: {
          id: 'p',
          kind: 'permission',
          title: 'Run shell command',
          detail: '/w/scripts/clean.sh --all\nrm -rf tmp',
        },
      },
      { ...base, id: 'settled-asks', name: 'Settled asker', stage: 'settled', state: 'awaiting_answer', pending: 1 },
      { ...base, id: 'spends', name: 'Spends credits', budget: { credits: 25_000, spent: 12_345 } },
      { ...base, id: 'reached', name: 'Out of budget', budget: { credits: 20, spent: 20.4, reached: true } },
    ];
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(
      <Home
        projects={projects}
        sessions={sessions}
        onMarkRead={() => {}}
        onNewTask={() => {}}
        onAddProject={() => {}}
        onSelect={onSelect}
      />,
    );

    expect(screen.queryByRole('region', { name: 'Recent threads' })).toBeNull();
    expect(screen.queryByText('Quiet thread')).toBeNull();
    // No hero: the page opens on the count, with New thread in its header.
    expect(screen.getByRole('heading', { level: 1, name: 'Needs you 3' })).toBeTruthy();
    expect(screen.queryByText('What are you working on?')).toBeNull();
    expect(screen.getByRole('button', { name: 'New thread' })).toBeTruthy();
    const needs = within(screen.getByRole('region', { name: 'Needs you' }));
    expect(needs.getAllByRole('button')).toHaveLength(3);
    expect(needs.queryByText('Settled asker')).toBeNull();
    // Grouped by what you owe: the heading names the kind, each row only the request; a plan review is an answer.
    expect(needs.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Answers 2',
      'Permissions 1',
    ]);
    const answers = within(needs.getByRole('region', { name: 'Answers' })).getAllByRole('button');
    expect(answers.map((row) => /Asks a question|Has a plan/.exec(row.textContent)?.[0])).toEqual([
      'Asks a question',
      'Has a plan',
    ]);
    expect(within(answers[0]).getByText('Ship today or later?')).toBeTruthy();
    // Every row of a group sharing one glyph says nothing the heading does not: the rows lead with their Project.
    expect(needs.getByRole('region', { name: 'Answers' }).querySelector('svg.text-attention')).toBeNull();
    expect(needs.getByRole('region', { name: 'Permissions' }).querySelector('svg.text-attention')).toBeNull();
    // The filter says All projects; the headings do not say it again.
    expect(screen.queryByText('Across all projects')).toBeNull();
    expect(within(answers[1]).getByText('Plan ready')).toBeTruthy();
    expect(
      within(needs.getByRole('region', { name: 'Permissions' })).getByRole('button', { name: /Wants a shell/ })
        .textContent,
    ).toContain('Run a shell command');
    // The permission's command under it, its first line, a path in the Thread's folder relative to it.
    const shell = within(needs.getByRole('region', { name: 'Permissions' })).getByRole('button', {
      name: /Wants a shell/,
    });
    expect(within(shell).getByText('scripts/clean.sh --all')).toBeTruthy();
    expect(needs.queryByText(/Needs answer|Needs permission/)).toBeNull();
    await user.click(needs.getByRole('button', { name: /Asks a question/ }));
    expect(onSelect).toHaveBeenCalledWith('asks');

    const budgets = within(screen.getByRole('region', { name: 'Budgets' }));
    expect(within(budgets.getByRole('button', { name: /Out of budget/ })).getByText('Budget reached')).toBeTruthy();
    // Credits use the one number format: compact from 10K, the exact value in the title.
    const spent = within(budgets.getByRole('button', { name: /Spends credits/ })).getByText('12.3K');
    expect(spent.getAttribute('title')).toBe('12,345');
  });

  test('New task opens the project picker and composer without creating a task', async () => {
    const create = vi.spyOn(api, 'createSession');
    const { user } = renderApp();
    await sidebar();
    const main = within(screen.getByRole('main'));
    await waitFor(() => expect(main.getByRole('button', { name: 'New thread' }).hasAttribute('disabled')).toBe(false));
    await user.click(main.getByRole('button', { name: 'New thread' }));
    const palette = within(await screen.findByRole('dialog'));
    await user.click(palette.getByRole('option', { name: /notes-site/ }));
    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeTruthy();
    expect(screen.getByText('New thread in notes-site')).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('#new=p3');
  });

  test('Esc in an empty new thread draft goes back Home; with text it stays', async () => {
    const { user } = renderApp('#new=p3');
    const box = await screen.findByRole('textbox', { name: 'Message' });
    expect(screen.getByText('New thread in notes-site')).toBeTruthy();
    await user.type(box, 'keep me');
    await user.keyboard('{Escape}');
    expect(screen.getByText('New thread in notes-site')).toBeTruthy();
    await user.clear(box);
    await user.keyboard('{Escape}');
    expect(await screen.findByRole('region', { name: 'Home' })).toBeTruthy();
    expect(screen.queryByText('New thread in notes-site')).toBeNull();
    expect(window.location.hash).toBe('');
  });

  test('a Thread that needs you opens its conversation and updates the URL', async () => {
    const { user } = renderApp();
    const needs = within(await screen.findByRole('region', { name: 'Needs you' }));
    await user.click(needs.getByRole('button', { name: /Tidy zsh startup/ }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Tidy zsh startup'));
    expect(window.location.hash).toMatch(/^#task=/);
    expect(await screen.findByRole('region', { name: 'Conversation' })).toBeTruthy();
  });

  test("a project without tasks offers New task and opens that project's composer", async () => {
    const state = data.seed();
    state.projects = [state.projects[2]];
    state.tasks = [];
    vi.spyOn(data, 'seed').mockReturnValue(state);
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
    const main = within(screen.getByRole('main'));
    expect(main.getByText('An agent works in notes-site.')).toBeTruthy();
    expect(main.queryByRole('region', { name: 'Needs you' })).toBeNull();
    expect(main.getByRole('button', { name: 'New thread' }).hasAttribute('disabled')).toBe(true);
    await act(async () => loadMeta(state.meta));
    await waitFor(() => expect(main.getByRole('button', { name: 'New thread' }).hasAttribute('disabled')).toBe(false));
    await user.click(main.getByRole('button', { name: 'New thread' }));
    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeTruthy();
    // The bar names the place once; the page asks for the next step.
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('New thread in notes-site');
    expect(screen.getAllByText(/New thread in/)).toHaveLength(1);
    expect(screen.getByText('What should the agent do?')).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
  });

  test('clean no-project first run offers Open a project and opens the existing project dialog', async () => {
    const state = data.seed();
    state.projects = [];
    state.tasks = [];
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const { user } = renderApp();
    expect(await screen.findByRole('heading', { name: 'Start your first thread' })).toBeTruthy();
    const main = within(screen.getByRole('main'));
    expect(main.getByText('Work in a project')).toBeTruthy();
    expect(main.queryByRole('button', { name: 'New thread' })).toBeNull();
    expect(main.queryByRole('region', { name: 'Needs you' })).toBeNull();
    expect(main.queryByRole('button', { name: 'Start without a project' })).toBeNull();
    await user.click(main.getByRole('button', { name: 'Open a project' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Choose a project folder' }));
    expect(await dialog.findByRole('textbox', { name: 'Folder path' })).toBeTruthy();
  });

  test('clean first run with built-in scratch project offers both Open a project and Start without a project', async () => {
    const state = data.seed();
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
    vi.spyOn(data, 'seed').mockReturnValue(state);
    const create = vi.spyOn(api, 'createSession');
    const { user } = renderApp();
    expect(await screen.findByRole('heading', { name: 'Start your first thread' })).toBeTruthy();
    const main = within(screen.getByRole('main'));
    expect(main.getByText('Work in a project')).toBeTruthy();
    expect(main.getByText('Use a scratch folder')).toBeTruthy();
    // Where No Project keeps its folders is UAM's own: no view names it.
    expect(document.body.textContent).not.toContain('/home/user/.config/uam/scratch');
    const startScratch = main.getByRole('button', { name: 'Start without a project' });
    await waitFor(() => expect(startScratch.hasAttribute('disabled')).toBe(false));
    await user.click(startScratch);
    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeTruthy();
    expect(screen.getByText('New thread in No Project')).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
  });

  test("Home follows the sidebar's Project scope, has no scope of its own, and says what needs you elsewhere", async () => {
    const { projects, tasks } = data.seed();
    const base = {
      ...tasks[0],
      state: 'completed',
      subagents_running: 0,
      pending: 0,
      budget: undefined,
    } satisfies SessionSummary;
    const sessions: SessionSummary[] = [
      {
        ...base,
        id: 'asks-p1',
        project_id: projects[0].id,
        name: 'Question in UAM',
        state: 'awaiting_answer',
        pending: 1,
        ask: { id: 'q1', kind: 'question', title: 'Format as bullets?' },
      },
      {
        ...base,
        id: 'perm-p2',
        project_id: projects[1].id,
        name: 'Permission in dotfiles',
        state: 'awaiting_permission',
        pending: 1,
        ask: { id: 'p1', kind: 'permission', title: 'Read file' },
      },
    ];
    const user = userEvent.setup();
    const showAll = vi.fn();
    const view = render(
      <Home
        projects={projects}
        sessions={sessions}
        onMarkRead={() => {}}
        filter={projects[1].id}
        onShowAll={showAll}
        onNewTask={() => {}}
        onAddProject={() => {}}
        onSelect={() => {}}
      />,
    );
    expect(screen.queryByRole('combobox', { name: 'Filter by project' })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: 'Needs you 1' })).toBeTruthy();
    expect(screen.queryByText('Question in UAM')).toBeNull();
    expect(screen.getByText('Permission in dotfiles')).toBeTruthy();
    const elsewhere = screen.getByRole('region', { name: 'Needs you in other projects' });
    expect(elsewhere.textContent).toContain(`1 needs you in other projects · ${projects[0].name} 1`);
    await user.click(within(elsewhere).getByRole('button', { name: 'Show all projects' }));
    expect(showAll).toHaveBeenCalledOnce();
    // Every Project in scope: both rows, and nothing said about elsewhere.
    view.rerender(
      <Home
        projects={projects}
        sessions={sessions}
        onMarkRead={() => {}}
        filter={null}
        onShowAll={showAll}
        onNewTask={() => {}}
        onAddProject={() => {}}
        onSelect={() => {}}
      />,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Needs you 2' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Needs you in other projects' })).toBeNull();
  });
});

describe('Ready for you', () => {
  const { projects, tasks } = data.seed();
  const at = (min: number) => new Date(Date.UTC(2026, 9, 8, 12) - min * 60_000).toISOString();
  const row = (id: string, min: number, over: Partial<SessionSummary> = {}): SessionSummary => ({
    ...tasks[0],
    id,
    name: id,
    title: '',
    state: 'completed',
    queued: 0,
    unread: true,
    subagents_running: 0,
    pending: 0,
    ask: undefined,
    diff: undefined,
    outcome: undefined,
    updated_at: at(min),
    ...over,
  });
  const home = (sessions: SessionSummary[], over: Partial<Parameters<typeof Home>[0]> = {}) => (
    <Home
      projects={projects}
      sessions={sessions}
      onMarkRead={() => {}}
      onNewTask={() => {}}
      onAddProject={() => {}}
      onSelect={() => {}}
      {...over}
    />
  );
  const list = () => screen.getByRole('region', { name: 'Ready for you' });
  const rows = () => within(within(list()).getByRole('list')).getAllByRole('button');

  test('lists what ended unseen, newest first, with the outcome, failed tests, files, merge request and time each said once', async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(
      home(
        [
          row('Older', 90, {
            project_id: projects[1].id,
            outcome: '2 files changed; tests pass',
            merge_request: { iid: 9, state: 'opened', draft: true },
          }),
          row('Newer', 5, {
            outcome: 'Fixed the replay; 3 files changed; tests fail; 1 command failed',
            diff: { files: 4, additions: 42, deletions: 11 },
            merge_request: { iid: 12, state: 'merged' },
          }),
          row('Bare', 100),
          row('Limited', 110, { state: 'cancelled', stop_reason: 'time_limit' }),
          row('Seen', 1, { unread: undefined }),
          row('Working', 1, { state: 'working' }),
          row('Failed', 2, { state: 'failed' }),
          row('Settled', 1, { stage: 'settled' }),
        ],
        { onSelect },
      ),
    );
    expect(within(list()).getByRole('heading', { level: 2, name: 'Ready for you 4' })).toBeTruthy();
    const texts = rows().map((el) => el.textContent ?? '');
    expect(texts.map((text) => /^(Older|Newer|Bare|Limited)/.exec(text)?.[1])).toEqual([
      'Newer',
      'Older',
      'Bare',
      'Limited',
    ]);
    // Nodaic's DiffCount says the counts in words to a screen reader, and draws them beside.
    expect(texts[0]).toContain(
      'Fixed the replay; 1 command failed, tests fail, 4 files 42 added, 11 removed+42−11, MR !12 merged',
    );
    expect(texts[0]).not.toContain('3 files changed');
    // Without a known diff the outcome's own count stays.
    expect(texts[1]).toContain('2 files changed; tests pass, MR !9 draft');
    expect(texts[1]).toContain(projects[1].name);
    expect(texts[2]).toContain('Finished');
    expect(texts[3]).toContain('Stopped');
    expect(rows()[0].querySelector('time')?.dateTime).toBe(at(5));
    // The same words for the moment as the thread's row in the sidebar.
    expect(rows()[0].querySelector('time')?.textContent).toBe(`, ${relTime(at(5))}`);
    // The failed one needs the owner: it is above, once.
    expect(within(screen.getByRole('region', { name: 'Needs you' })).getByText('Failed')).toBeTruthy();
    await user.click(rows()[0]);
    expect(onSelect).toHaveBeenCalledWith('Newer');
  });

  test('a Thread that another one reports for has no row; Mark all as read covers it, not what needs you or another Project', async () => {
    const onMarkRead = vi.fn();
    const user = userEvent.setup();
    const sessions = [
      row('Parent', 1),
      row('Reported', 5, { spawned_by: 'Parent' }),
      row('Resting', 60, { unread: undefined }),
      row('On its own', 10, { spawned_by: 'Resting' }),
      row('Failed', 2, { state: 'failed' }),
      row('Elsewhere', 3, { project_id: projects[1].id }),
    ];
    const view = render(home(sessions, { onMarkRead, filter: projects[0].id }));
    expect(within(list()).getByRole('heading', { level: 2, name: 'Ready for you 2' })).toBeTruthy();
    expect(within(list()).getByText(projects[0].name, { selector: 'p' })).toBeTruthy();
    expect(within(list()).queryByText('Reported')).toBeNull();
    expect(within(list()).getByText('On its own')).toBeTruthy();
    await user.click(within(list()).getByRole('button', { name: 'Mark all as read' }));
    expect(onMarkRead).toHaveBeenCalledWith(['Parent', 'Reported', 'On its own']);
    view.rerender(home(sessions.map((s) => ({ ...s, unread: undefined }))));
    expect(screen.queryByRole('region', { name: 'Ready for you' })).toBeNull();
  });

  test('a long list shows what fits, then Show all', async () => {
    const user = userEvent.setup();
    const many = (n: number) => Array.from({ length: n }, (_, i) => row(`Row ${i}`, i));
    const view = render(home(many(9)));
    expect(rows()).toHaveLength(6);
    await user.click(within(list()).getByRole('button', { name: 'Show all (9)' }));
    expect(rows()).toHaveLength(9);
    await user.click(within(list()).getByRole('button', { name: 'Show fewer' }));
    expect(rows()).toHaveLength(6);
    // Hiding one row would save no room.
    view.rerender(home(many(7)));
    expect(rows()).toHaveLength(7);
    expect(within(list()).queryByRole('button', { name: /^Show all/ })).toBeNull();
  });

  test('opening a Thread, or Mark all as read, clears the list and the unread marks in the sidebar', async () => {
    seedUnread();
    const { user } = renderApp();
    await sidebar();
    const unread = () =>
      [...document.querySelectorAll('nav [data-key]')].filter(
        (row) => rowWeight(row.parentElement!) === 'strong' && row.textContent.includes('Finished'),
      ).length;
    const before = unread();
    expect(before).toBeGreaterThan(2);
    const title = 'Replay focus events on re-attach';
    await user.click(within(list()).getByRole('button', { name: new RegExp(title) }));
    await waitFor(() => expect(unread()).toBe(before - 1));
    await openHome(user);
    expect(within(list()).queryByText(title)).toBeNull();

    const refused = vi.spyOn(api, 'markRead').mockRejectedValueOnce(new Error('offline'));
    await user.click(within(list()).getByRole('button', { name: 'Mark all as read' }));
    expect(await screen.findByText(/Could not mark as read: offline/)).toBeTruthy();
    refused.mockRestore();
    await user.click(within(list()).getByRole('button', { name: 'Mark all as read' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Ready for you' })).toBeNull());
    expect(unread()).toBe(0);
    // Failed and interrupted Threads still need the owner.
    expect(screen.getByRole('region', { name: 'Needs you' }).textContent).toContain('Bump GitHub Actions pins');
  });

  test('with nothing to answer it says what goes on, what comes and what ended last, each Thread in one part', async () => {
    const { projects, tasks } = data.seed();
    const ended = { state: 'completed', queued: 0, subagents_running: 0, pending: 0, unread: false } as const;
    const base = { ...tasks[0], ...ended } as SessionSummary;
    const thread = (id: string, more: Partial<SessionSummary> = {}): SessionSummary => ({
      ...base,
      id,
      name: id,
      outcome: `${id} is done`,
      budget: undefined,
      ...more,
    });
    const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
    const onRoutines = vi.fn();
    const onSelect = vi.fn();
    const user = userEvent.setup();
    const show = (sessions: SessionSummary[], nextRuns = runs) => (
      <Home
        projects={projects}
        sessions={sessions}
        nextRuns={nextRuns}
        onRoutines={onRoutines}
        onMarkRead={() => {}}
        onNewTask={() => {}}
        onAddProject={() => {}}
        onSelect={onSelect}
      />
    );
    const runs = [1, 2, 3, 4].map((n) => ({
      routine_id: `r${n}`,
      project_id: projects[0].id,
      name: `run ${n}`,
      at: at(n),
    }));
    const threads = [
      thread('works', { state: 'working', subagents_running: 2 }),
      thread('waits', { waiting: { why: 'limit', limit: 4, active: 4 } as unknown as SessionSummary['waiting'] }),
      thread('unread', { unread: true }),
      ...['a', 'b', 'c', 'd'].map((id) => thread(id)),
      thread('stopped', { state: 'cancelled' }),
      thread('put away', { stage: 'settled' }),
    ];
    const { rerender } = render(show(threads));
    const names = (part: string) =>
      within(screen.getByRole('region', { name: part }))
        .getAllByRole('listitem')
        .map((row) => row.querySelector('span.truncate')!.textContent);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Nothing needs you');
    expect(names('Ready for you')).toEqual(['unread']);
    expect(names('In progress')).toEqual(['works', 'waits']);
    expect(names('Next routines')).toEqual(['run 1', 'run 2', 'run 3']);
    expect(names('Last finished')).toHaveLength(3);
    const going = within(screen.getByRole('region', { name: 'In progress' }));
    expect(going.getByText('Working · 2 subagents')).toBeTruthy();
    expect(going.getByText(/^Waiting to start/)).toBeTruthy();
    // The sidebar has the marks of these states: Home says them in words alone.
    expect(going.queryByRole('img')).toBeNull();
    await user.click(screen.getByRole('button', { name: /run 1/ }));
    expect(onRoutines).toHaveBeenCalledWith(projects[0].id);
    await user.click(going.getByRole('button', { name: /works/ }));
    expect(onSelect).toHaveBeenCalledWith('works');

    // A part with nothing in it is not there, and one request takes the page back.
    rerender(show([thread('a')], []));
    expect(screen.queryByRole('region', { name: 'In progress' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Next routines' })).toBeNull();
    expect(names('Last finished')).toEqual(['a']);
    rerender(show([...threads, thread('asks', { state: 'awaiting_answer', pending: 1 })]));
    expect(screen.queryByRole('region', { name: 'In progress' })).toBeNull();
    expect(screen.getByRole('region', { name: 'Needs you' })).toBeTruthy();
  });
});
