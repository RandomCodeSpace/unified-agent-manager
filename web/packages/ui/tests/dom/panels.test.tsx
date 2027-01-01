import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import * as mockData from '../../src/mock/data';
import {
  COUNT,
  composer,
  openChanges,
  openFromMenu,
  openMenu,
  openPage,
  openSubmenu,
  openTask,
  openWork,
  sidebar,
  wide,
  type User,
  liveLines,
} from './render';

/** The Thread `id` has published two pages. */
function withPages(id: string) {
  const state = mockData.seed();
  state.tasks.find((t) => t.id === id)!.artifacts = 2;
  vi.spyOn(mockData, 'seed').mockReturnValue(state);
  onTestFinished(() => vi.restoreAllMocks());
}

/** Whether the rows of the work column can be seen and used. */
const columnShown = () => {
  const rows = document.querySelector('[data-work-column]');
  return !!rows && !rows.closest('[hidden], [inert]');
};

describe('changes', () => {
  test('the header count is read again when the service says that files changed, with no file tool on the page', async () => {
    const { mock } = await openTask('t1');
    await screen.findByRole('button', { name: COUNT.changes });
    const fetch = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    const reads = () =>
      fetch.mock.calls.filter(([input]) => String(input).includes('/api/sessions/t1/changes?scope=task')).length;
    mock.broadcast('files', { session_id: 't1', files_at: new Date().toISOString() });
    await waitFor(() => expect(reads()).toBe(1), { timeout: 3000 });
  });

  test('a server without git says how to install it', async () => {
    const state = mockData.seed();
    const task = state.tasks.find((t) => t.id === 't6')!;
    state.projects.find((p) => p.id === task.project_id)!.no_git = 'not_installed';
    const seed = vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => seed.mockRestore());
    const { user } = await openTask('t6');
    await user.click(await screen.findByRole('button', { name: 'Git not installed' }));
    expect(
      await screen.findByText(/Install it there, for example with sudo apt install git or sudo dnf install git\.$/),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set up git here' })).toBeNull();
  });

  test('Set up git here reads Changes again at once, without waiting for a poll', async () => {
    const { user } = await openTask('t6');
    // The mock refuses while p2's Threads work, so the service's answer is given here.
    const real = window.fetch;
    const inits: string[] = [];
    const fetch = vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
      if (!String(input).endsWith('/git/init')) return real(input, init);
      inits.push(`${init?.method} ${String(input)}`);
      return new Response(null, { status: 204 });
    });
    onTestFinished(() => fetch.mockRestore());
    const reads = () =>
      fetch.mock.calls.filter(([input]) => String(input).includes('/api/sessions/t6/changes?scope=task')).length;
    await user.click(await screen.findByRole('button', { name: 'Not a Git repository' }));
    await user.click(await screen.findByRole('button', { name: 'Set up git here' }));
    expect(inits).toEqual(['POST /api/sessions/t6/git/init']);
    await waitFor(() => expect(reads()).toBe(1));
  });

  test('the narrow Changes sheet has no expansion control', async () => {
    const before = window.innerWidth;
    onTestFinished(() => {
      window.innerWidth = before;
    });
    window.innerWidth = 390;
    const { user } = await openTask('t1');
    await openChanges(user, /^Changes .*Show them$/);
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    expect(sheet.queryByRole('button', { name: 'Full width' })).toBeNull();
    const viewed = await sheet.findByRole('checkbox', { name: 'Viewed internal/vterm/redraw_test.go' });
    await user.click(viewed);
    expect(document.activeElement).toBe(viewed);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Changes' })).toBeNull());
  });

  test("inline, Changes stays open for presses on the composer, the conversation's controls and its empty canvas", async () => {
    const width = window.innerWidth;
    onTestFinished(() => {
      window.innerWidth = width;
    });
    window.innerWidth = 1440;
    const { user } = await openTask('t1');
    await openChanges(user, /^Changes .*Show them$/);
    const panel = () => document.querySelector('aside[aria-label="Changes"]:not([inert]) > :not([inert])');
    await waitFor(() => expect(panel()).not.toBeNull());
    await user.click(composer());
    const conversation = screen.getByRole('region', { name: 'Conversation' });
    await user.click(conversation.querySelector('button[aria-expanded="false"]')!);
    expect(panel()).not.toBeNull();
    // Nothing brings the closed tabs back, so a press on no control closes none.
    await user.click(conversation);
    expect(panel()).not.toBeNull();
  });

  test('a Thread whose own folder is in no repository offers no changes, unless there is evidence to see', async () => {
    const changes = vi.spyOn(api, 'changes').mockResolvedValue({
      scope: 'task',
      label: '',
      supported: false,
      reason: 'this directory is not in a Git working tree',
      no_git: 'not_repository',
      files: [],
    });
    onTestFinished(() => changes.mockRestore());
    await openTask('t1');
    await waitFor(() => expect(changes).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Changes .*Show them$/ })).toBeNull());
    // Only the Project's own state shows the No Git warning, which a No Project folder never has.
    expect(screen.queryByRole('button', { name: 'Not a Git repository' })).toBeNull();
  });

  test("a Thread with no repository still shows its finished turn's checks, which open Changes with the evidence", async () => {
    const changes = vi.spyOn(api, 'changes').mockResolvedValue({
      scope: 'task',
      label: '',
      supported: false,
      reason: 'this directory is not in a Git working tree',
      no_git: 'not_repository',
      files: [],
    });
    onTestFinished(() => changes.mockRestore());
    const { user } = await openTask('t20');
    const work = await openWork(user, 'links');
    await user.click(await work.findByRole('button', { name: /^Checks: result unknown .*Show the evidence$/ }));
    // Without files it stands in their place.
    const evidence = await within(await screen.findByRole('dialog', { name: 'Changes' })).findByRole('region', {
      name: 'Evidence',
    });
    expect(within(evidence).getByText('Ran the tests')).toBeTruthy();
  });

  test('a Thread whose worktree was removed still opens Changes, which says so', async () => {
    const reason =
      "This thread's worktree was removed. It worked on branch uam/thread-ab12. Reopen the thread and send a message to restore the worktree.";
    const changes = vi.spyOn(api, 'changes').mockResolvedValue({
      scope: 'task',
      label: '',
      supported: false,
      reason,
      files: [],
    });
    onTestFinished(() => changes.mockRestore());
    const { user } = await openTask('t1');
    await waitFor(() => expect(changes).toHaveBeenCalled());
    // With no file to list the work column has no Changes; the Thread's menu still opens it.
    await user.click((await openMenu(user, 'Thread actions')).getByRole('menuitem', { name: 'Changes' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    expect(await sheet.findByText(reason)).toBeTruthy();
  });

  test('a project without Git offers no changes, and says why', async () => {
    const { user } = await openTask('t6');
    expect(screen.queryByRole('button', { name: /^Changes .*Show them$/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Not a Git repository' }));
    expect(await screen.findByText(/is not in a Git repository/)).toBeTruthy();
  });

  test('inline, the panel leaves at once, and another tab takes the place of the one before it at once', async () => {
    wide();
    localStorage.setItem('uam.workColumn', 'false');
    // What is behind another is still there, not drawn.
    const panel = () => screen.queryByRole('tabpanel')?.getAttribute('aria-labelledby')?.split('-').pop() ?? null;
    const { user } = await openTask('t3');
    // The first opening of a tab waits for its code: Changes has opened once before.
    await openFromMenu(user, 'Changes');
    await waitFor(() => expect(panel()).toBe('changes'));
    await user.click(screen.getByRole('button', { name: 'Close the panel' }));
    expect(screen.queryByRole('tab')).toBeNull();
    await user.click(composer());
    await user.type(composer(), '/context');
    await within(await screen.findByRole('listbox', { name: 'Commands' })).findByRole('option', { name: /^\/context/ });
    await user.keyboard('{Enter}{Enter}');
    await waitFor(() => expect(panel()).toBe('terminal'));
    await openFromMenu(user, 'Changes');
    expect(panel()).toBe('changes');
    await user.click(screen.getByRole('button', { name: 'Close the panel' }));
    expect(screen.queryByRole('tab')).toBeNull();
  });

  test('inline, a panel takes the focus that its opener loses, and gives it back as it closes', async () => {
    wide();
    const { user } = await openTask('t-chart');
    // From the menu, whose item is gone by then.
    await openFromMenu(user, 'Changes');
    await waitFor(() => expect(document.activeElement).toBe(screen.queryByRole('tab', { selected: true })));
    expect(document.activeElement!.textContent).toMatch(/^Changes/);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Thread actions'));
  });

  test('inline, a panel opened from the work column, which it hides, has the focus while it is open', async () => {
    wide();
    withPages('t3');
    const { user } = await openTask('t3');
    (await screen.findByRole('button', { name: 'Published pages 2' })).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(document.activeElement).toBe(screen.queryByRole('tab', { name: 'Files' })));
    expect(await screen.findByRole('region', { name: 'Published pages' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('tab')).toBeNull());
    await waitFor(() =>
      expect(
        document.activeElement?.getAttribute('aria-label') ??
          document.activeElement?.textContent.replaceAll(/\s+/g, ' ').trim(),
      ).toMatch(/^(Published pages 2|Thread actions)$/),
    );
  });

  test('inline, a side panel stands back from Esc while Settings covers the Thread; the next Esc closes it', async () => {
    wide();
    const front = () => screen.queryByRole('tab', { selected: true, hidden: true })?.textContent ?? null;
    const overSettings = async (user: User, label: RegExp) => {
      await user.click((await sidebar()).getByRole('button', { name: 'Settings' }));
      await screen.findByRole('navigation', { name: 'Settings pages' });
      await user.click(screen.getByRole('searchbox', { name: 'Find a setting' }));
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Settings pages' })).toBeNull());
      expect(front()).toMatch(label);
      // Focus came back to the sidebar's Settings; a panel takes Esc only from a person who is in it.
      await user.keyboard('{Escape}');
      expect(front()).toMatch(label);
      await user.click(screen.getByRole('tab', { selected: true }));
      await user.keyboard('{Escape}');
      await waitFor(() => expect(document.querySelector('[data-panels]')).toBeNull());
    };
    withPages('t-chart');
    const { user } = await openTask('t-chart');
    await user.click(await screen.findByRole('button', { name: 'Published pages 2' }));
    await waitFor(() => expect(front()).toMatch(/^Files/));
    await overSettings(user, /^Files/);
    await user.click((await openMenu(user, 'Thread actions')).getByRole('menuitem', { name: /^Changes/ }));
    await waitFor(() => expect(front()).toMatch(/^Changes/));
    await overSettings(user, /^Changes/);
  });
});

describe('one working ring per place', () => {
  const DOTS = '.nd-spinner';
  /** The marks that move, without the one of the live line and those of a running step. */
  const rings = (root: ParentNode) =>
    [...root.querySelectorAll(DOTS)].filter(
      (mark) => !mark.closest('[data-live-line], .nd-live, [data-state="running"]'),
    );
  // A subagent opens from the page Agents of the work column.
  const openSubagent = async (user: User, name: RegExp) => {
    const index = await openPage(user, 'Agents');
    for (const fold of index.queryAllByRole('button', { name: /^\d+ finished$/ })) await user.click(fold);
    await user.click(index.getByRole('button', { name }));
    await user.click(index.getByRole('button', { name: 'Open the conversation' }));
  };

  test("while subagents run, only the live line's mark moves: the header, their rows and the count line have none", async () => {
    await openTask('t8');
    const pane = document.querySelector('main')!;
    const header = pane.querySelector('header')!;
    // The header has the state in its name alone.
    expect(rings(header)).toHaveLength(0);
    expect(within(header).getByRole('group', { name: 'State: Working' }).querySelector('.nd-spinner')).toBeNull();
    // The count line says how many run in plain words.
    const count = screen.getByRole('button', { name: /^3 agents run, 1 failed\. Show them$/ });
    expect(rings(count)).toHaveLength(0);
    // Their `task` calls are no step at the foot in Compact (the live set shows them), so the conversation does not turn.
    expect(rings(screen.getByRole('region', { name: 'Conversation' }))).toHaveLength(0);
    // Nothing in the pane turns.
    expect(rings(pane)).toHaveLength(0);
    expect(pane.querySelectorAll('[data-breathing-dot]').length).toBeLessThanOrEqual(1);
  });

  test('a running subagent\'s step has no mark of its own: the live line over the message field has it, its thought streams unlabelled; its bar says "Running" beside the logo of its model', async () => {
    const { user } = await openTask('t8');
    await openSubagent(user, /^Survey templates for missing alt text and labels .*, running/);
    const transcript = await screen.findByRole('region', {
      name: 'Transcript of Survey templates for missing alt text and labels',
    });
    const bar = screen.getByRole('group', { name: /^State: / });
    expect(bar.getAttribute('aria-label')).toBe('State: Running');
    expect(within(bar).getByText('Running')).toBeTruthy();
    // The bar has the logo of its model with a still badge, and nothing that moves.
    expect(rings(bar)).toHaveLength(0);
    expect(bar.querySelector('[data-agent-mark]')!.getAttribute('data-tone')).toBe('work');
    // The live line over the message field is this subagent's now, through its calls and the thought the mock streams: no
    // "Thinking…" label, no second mark.
    await waitFor(() => expect(liveLines()).toHaveLength(1));
    expect(liveLines()[0].querySelector('.nd-spinner')).not.toBeNull();
    expect(transcript.querySelectorAll(DOTS)).toHaveLength(0);
    expect(within(transcript).queryByText('Thinking…')).toBeNull();
  });
  test("a subagent's foot is its live line, its step in the words of its row in Agents: no filler verb, no ring", async () => {
    const { user } = await openTask('t8');
    await openSubagent(user, /^Verify store callers .*, running/);
    const transcript = await screen.findByRole('region', { name: /^Transcript of / });
    await waitFor(() => expect(liveLines()[0]?.textContent).toMatch(/^Reading Read file \d of 3/));
    expect(within(transcript).queryByText(/…$/, { ignore: '.sr-only, textarea, input' })).toBeNull();
    expect(rings(transcript)).toHaveLength(0);
  });
  test("a running background command's row has the still mark of work, its time and its Stop", async () => {
    wide();
    const { user } = await openTask('t1');
    const name = await screen.findByRole('button', { name: /^Repeat the redraw tests .*background command, running/ });
    const row = name.closest('li')!;
    expect(row.querySelectorAll('[data-working]')).toHaveLength(1);
    expect(rings(row)).toHaveLength(0);
    await user.click(name);
    expect(within(row).getByRole('button', { name: 'Stop background command: Repeat the redraw tests' })).toBeTruthy();
  });
});

describe('the Task header', () => {
  test('the menu opens the newest open merge request on the web; the published pages are in the work column and under Files in the menu', async () => {
    wide();
    const state = mockData.seed();
    state.tasks.find((t) => t.id === 't20')!.artifacts = 2;
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    const mr = (iid: number, state: string) => ({
      iid,
      title: `Change ${iid}`,
      state,
      draft: false,
      web_url: `https://gitlab.example.com/g/r/-/merge_requests/${iid}`,
    });
    vi.spyOn(api, 'gitlabPipeline').mockResolvedValue({
      supported: true,
      auto_investigate: false,
      can_investigate: false,
      origin: { host: 'gitlab.example.com', path: 'g/r' },
      merge_requests: [mr(5, 'merged'), mr(6, 'opened'), mr(4, 'opened')],
    });
    onTestFinished(() => vi.restoreAllMocks());
    const { user } = await openTask('t20');
    await screen.findByRole('link', { name: /^Merge request !6 Open ?, Change 6$/ });
    await openMenu(user, 'Thread actions');
    const link = (await openSubmenu(user, 'Open on the web')).getByRole('menuitem', { name: 'Merge request !6' });
    expect([link.tagName, link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]).toEqual([
      'A',
      'https://gitlab.example.com/g/r/-/merge_requests/6',
      '_blank',
      'noopener noreferrer',
    ]);
    await user.keyboard('{Escape}{Escape}');
    // Closed, the column is one press away in the header; so the menu does not repeat what it holds.
    await user.click(screen.getByRole('button', { name: 'Work column' }));
    const menu = await openMenu(user, 'Thread actions');
    expect(menu.getByRole('menuitem', { name: /^Files/ }).textContent).toContain('2 pages');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Work column' }));
    await user.click(await screen.findByRole('button', { name: 'Published pages 2' }));
    expect(await screen.findByRole('region', { name: 'Published pages' })).toBeTruthy();
  });
  test('it holds the title, the state, the work column button, Terminal and the menu; the menu reaches Changes and the branch', async () => {
    wide();
    const { user } = await openTask('t20');
    const header = screen.getByRole('heading', { level: 1 }).closest('header')!;
    const buttons = within(header)
      .getAllByRole('button')
      .map((b) => b.getAttribute('aria-label'));
    expect(buttons.filter((b) => /changes|charts|pages|on the web/i.test(b ?? ''))).toEqual([]);
    expect(within(header).queryByRole('link')).toBeNull();
    expect(await within(header).findByRole('button', { name: 'Work column', expanded: true })).toBeTruthy();
    const menu = await openMenu(user, 'Thread actions');
    expect(menu.getByRole('menuitem', { name: /^Changes/ })).toBeTruthy();
    expect(
      (await openSubmenu(user, 'Open on the web')).getByRole('menuitem', { name: /^Branch \w+\/\S+$/ }),
    ).toBeTruthy();
    await user.keyboard('{Escape}{Escape}');
  });

  test('the branch alone opens no work column; its button leads to Work, which says that there is nothing yet', async () => {
    wide();
    const { user } = await openTask('t17');
    const toggle = screen.getByRole('button', { name: 'Work column' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[data-work-column]')).toBeNull();
    await user.click(toggle);
    expect(await screen.findByText('No todos, agents or commands yet.')).toBeTruthy();
  });

  test('the column button closes and opens the work column, and the choice is kept for this browser', async () => {
    wide();
    const { user } = await openTask('t1');
    const toggle = await screen.findByRole('button', { name: 'Work column' });
    expect(columnShown()).toBe(true);
    // Open, the column holds the counts: the count line does not repeat them.
    expect(screen.queryByRole('button', { name: COUNT.changes })).toBeNull();
    await user.click(toggle);
    expect(document.querySelector('[data-work-column]')).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(localStorage.getItem('uam.workColumn')).toBe('false');
    // Closed, the count line opens it again at a section.
    await user.click(await screen.findByRole('button', { name: COUNT.changes }));
    await waitFor(() => expect(columnShown()).toBe(true));
    expect(localStorage.getItem('uam.workColumn')).toBe('true');
    expect(screen.queryByRole('button', { name: COUNT.changes })).toBeNull();
  });

  test("a panel takes the work column's place at about half of the pane; closing it brings the column back", async () => {
    wide();
    const { user } = await openTask('t1');
    await openChanges(user, /^Changes .*Show them$/);
    const panel = (await screen.findByRole('tabpanel', { name: /^Changes/ })).closest<HTMLElement>('aside')!;
    expect(columnShown()).toBe(false);
    // While the panel covers the column, the count line keeps the counts.
    expect(screen.getByRole('button', { name: COUNT.changes })).toBeTruthy();
    // Beside the conversation, at the width of the style sheet: 52% of the pane.
    expect(panel.parentElement!.getAttribute('data-place')).toBe('beside');
    expect(panel.parentElement!.style.getPropertyValue('--nd-size')).toBe('');
    await user.click(screen.getByRole('button', { name: 'Close the panel' }));
    // The column comes back at once, the panel takes no input as it leaves, and the head that opened it has the focus.
    expect(panel.closest('[inert]')).not.toBeNull();
    expect(columnShown()).toBe(true);
    await waitFor(() => expect(panel.parentElement!.hidden).toBe(true));
    await waitFor(() => expect(document.activeElement?.textContent.trim()).toMatch(/^Changes .*Show them$/));
  });
});
