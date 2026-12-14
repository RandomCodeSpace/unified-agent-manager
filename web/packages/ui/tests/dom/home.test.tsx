import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, type SessionSummary } from '../../src/api';
import { Home } from '../../src/components/Home';
import * as data from '../../src/mock/data';
import { renderApp, sidebar } from './render';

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
        hasNews={() => false}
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
    expect(await screen.findByRole('heading', { level: 1, name: 'Needs you' })).toBeTruthy();
    const main = within(screen.getByRole('main'));
    expect(main.getByText('Start your first thread in this project.')).toBeTruthy();
    expect(main.queryByRole('region', { name: 'Needs you' })).toBeNull();
    expect(main.getByRole('button', { name: 'New thread' }).hasAttribute('disabled')).toBe(true);
    await act(async () => loadMeta(state.meta));
    await waitFor(() => expect(main.getByRole('button', { name: 'New thread' }).hasAttribute('disabled')).toBe(false));
    await user.click(main.getByRole('button', { name: 'New thread' }));
    expect(await screen.findByRole('textbox', { name: 'Message' })).toBeTruthy();
    expect(screen.getByText('New thread in notes-site')).toBeTruthy();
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
        hasNews={() => false}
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
        hasNews={() => false}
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
