import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import * as mockData from '../../src/mock/data';
import { headerRoom } from '../../src/components/Task';
import { composer, log, openMenu, openSubagentIndex, openTask, renderApp, sidebar, type User } from './render';

describe('changes', () => {
  type Sheet = ReturnType<typeof within>;
  const row = (sheet: Sheet, path: string) => sheet.findByRole('button', { name: new RegExp(`^Go to ${path.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)},`) });
  /** Opens one changed file from the list. */
  const openFile = async (user: User, sheet: Sheet, path: string) => {
    await user.click(await row(sheet, path));
    return within(await sheet.findByRole('region', { name: path }));
  };

  test('the header count opens the Thread\'s changes as a list of files, and a file opens with its diff', async () => {
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: /^Open changes, 3 files$/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    expect(await sheet.findByText(/^3 files by this thread/)).toBeTruthy();
    // Only this Thread's changes: no scopes to pick, no commit form; the one choice narrows them by commit state.
    expect(sheet.getAllByRole('radio').map((r) => r.textContent)).toEqual(['All 3', 'Not committed 2', 'Committed 1']);
    expect(sheet.queryByRole('region', { name: 'Commit' })).toBeNull();
    expect(sheet.getByRole('navigation', { name: 'Changed files' })).toBeTruthy();
    await user.click(sheet.getByRole('radio', { name: /^Committed/ }));
    await waitFor(() => expect(sheet.queryByRole('button', { name: /^Go to \.github\/workflows\/ci\.yml,/ })).toBeNull());
    expect(await row(sheet, 'internal/vterm/redraw_test.go')).toBeTruthy();
    expect(sheet.getByText('test(vterm): replay focus events on redraw')).toBeTruthy();
    await user.click(sheet.getByRole('radio', { name: /^All/ }));
    expect(sheet.getByText('CI workflow')).toBeTruthy();
    // The list draws no diff; a file opens in its place with its own.
    expect(sheet.queryByText(/func TestRedrawReplaysFocusEvents/)).toBeNull();
    const file = await openFile(user, sheet, 'internal/vterm/redraw_test.go');
    expect(await file.findByText(/func TestRedrawReplaysFocusEvents/)).toBeTruthy();
    expect(sheet.queryByRole('navigation', { name: 'Changed files' })).toBeNull();
    await user.click(sheet.getByRole('button', { name: 'All changed files' }));
    await user.click(await sheet.findByRole('button', { name: 'Refresh' }));
    expect(await row(sheet, 'internal/vterm/redraw_test.go')).toBeTruthy();
    await user.click(sheet.getByRole('button', { name: 'Close changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Changes' })).toBeNull());
    await waitFor(() => expect(document.activeElement?.id).toBe('changes-link'));
  });

  test('the header count is read again when a turn\'s captured changes arrive after the turn ended', async () => {
    const { mock } = await openTask('t1');
    await screen.findByRole('button', { name: /^Open changes, 3 files$/ });
    const fetch = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    const reads = () => fetch.mock.calls.filter(([input]) => String(input).includes('/api/sessions/t1/changes?scope=task')).length;
    // A shell command changed the files, so no file tool completed: the capture is the only sign the count is stale.
    const at = new Date().toISOString();
    mock.broadcast('turn_timing', { session_id: 't1', turn_timing: { id: 'late-capture', started_at: at, ended_at: at, state: 'completed', changes: { status: 'available', event_id: 'capture-1', files: 2, additions: 2, deletions: 0 } } });
    await waitFor(() => expect(reads()).toBe(1), { timeout: 3000 });
  });

  test('Previous and Next step through the files in the list\'s order, and going back puts focus on the file\'s row', async () => {
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: /^Open changes, 3 files$/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    const paths = within(await sheet.findByRole('navigation', { name: 'Changed files' })).getAllByRole('button').map((b) => /^Go to (.*?), /.exec(b.getAttribute('aria-label') ?? '')?.[1] ?? '');
    expect(paths).toHaveLength(3);
    await openFile(user, sheet, paths[0]);
    expect(sheet.getByText('1 of 3')).toBeTruthy();
    expect(sheet.getByRole('button', { name: 'Previous file' }).getAttribute('aria-disabled')).toBe('true');
    await user.click(sheet.getByRole('button', { name: 'Next file' }));
    expect(await sheet.findByRole('region', { name: paths[1] })).toBeTruthy();
    expect(sheet.getByText('2 of 3')).toBeTruthy();
    await user.click(sheet.getByRole('button', { name: 'Next file' }));
    expect(await sheet.findByRole('region', { name: paths[2] })).toBeTruthy();
    // At the end Next reads disabled, keeps focus, and a press does nothing.
    expect(sheet.getByRole('button', { name: 'Next file' }).getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(sheet.getByRole('button', { name: 'Next file' }));
    await user.click(sheet.getByRole('button', { name: 'Next file' }));
    expect(sheet.getByText('3 of 3')).toBeTruthy();
    await user.click(sheet.getByRole('button', { name: 'All changed files' }));
    await waitFor(async () => expect(document.activeElement).toBe(await row(sheet, paths[2])));
  });

  test('a shell write the session tracking lists is labelled, and other changes in the folder sit apart, read-only', async () => {
    const changes = vi.spyOn(api, 'changes').mockResolvedValue({
      scope: 'task', label: '', supported: true, counts: { task: 2, turn: 1, workspace: 3 },
      files: [
        { path: 'src/app.ts', status: 'modified', additions: 1, deletions: 0 },
        { path: 'data/regions.json', status: 'modified', additions: 2, deletions: 2, session_tracked: true },
      ],
      others: [{ path: 'notes.txt', status: 'untracked', additions: 3, deletions: 0 }],
    });
    onTestFinished(() => changes.mockRestore());
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    expect(await sheet.findByText(/^2 files by this thread/)).toBeTruthy();
    expect(within(await row(sheet, 'data/regions.json')).getByText('Session tracking')).toBeTruthy();
    expect(within(await row(sheet, 'src/app.ts')).queryByText('Session tracking')).toBeNull();
    // The folder's other files wait behind one line, and none of them opens.
    const others = within(sheet.getByRole('region', { name: 'Also changed in this folder' }));
    expect(others.queryByText('notes.txt')).toBeNull();
    await user.click(others.getByRole('button', { name: '1 other changed file in this folder, not by this thread' }));
    expect(others.getByText('notes.txt')).toBeTruthy();
    expect(others.getAllByRole('button')).toHaveLength(1);
    expect(sheet.queryByRole('button', { name: /^Go to notes\.txt,/ })).toBeNull();
    await openFile(user, sheet, 'data/regions.json');
    const menu = await openMenu(user, 'Actions for data/regions.json');
    expect(menu.getByRole('menuitem', { name: /Revert file/ }).getAttribute('aria-disabled')).toBe('true');
    expect(menu.getByText('Recorded by session tracking; revert is only offered for edit-tool changes')).toBeTruthy();
  });

  test('the open file names its file in ink after its muted folder, its row carries the whole path, and the header count wraps rather than clips', async () => {
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    // A row shows the name under its folder's head, with the whole path in the tip; the count wraps (css.test.mjs).
    expect((await row(sheet, 'internal/vterm/redraw_test.go')).getAttribute('title')).toBe('internal/vterm/redraw_test.go');
    expect(sheet.getAllByText('internal/vterm/').length).toBeGreaterThan(0);
    expect(sheet.getByText(/^\d+ of \d+ viewed$/)).toBeTruthy();
    // Open, the path is whole: ink after a muted folder (css.test.mjs).
    const card = await openFile(user, sheet, 'internal/vterm/redraw_test.go');
    expect(card.getByText('redraw_test.go').parentElement!.textContent).toBe('internal/vterm/redraw_test.go');
  });

  test('the open file\'s menu copies its path and reverts the whole file only once confirmed; the list comes back once it is gone', async () => {
    const revert = vi.spyOn(api, 'revertChange');
    try {
      const { user } = await openTask('t8');
      await user.click(await screen.findByRole('button', { name: /^Open changes, 2 files$/ }));
      const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
      await openFile(user, sheet, 'assets/theme.css');
      let menu = await openMenu(user, 'Actions for assets/theme.css');
      expect(menu.getByRole('menuitem', { name: 'Copy path' })).toBeTruthy();
      await user.click(menu.getByRole('menuitem', { name: 'Revert file…' }));
      const ask = within(await screen.findByRole('alertdialog'));
      expect(ask.getByText('Revert this file?')).toBeTruthy();
      expect(revert).not.toHaveBeenCalled();
      await user.click(ask.getByRole('button', { name: 'Cancel' }));
      expect(revert).not.toHaveBeenCalled();
      menu = await openMenu(user, 'Actions for assets/theme.css');
      await user.click(menu.getByRole('menuitem', { name: 'Revert file…' }));
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Revert file' }));
      // The listed file's digest goes with it, so the service can refuse a file that changed since.
      await waitFor(() => expect(revert).toHaveBeenCalledWith('t8', 'assets/theme.css', undefined, expect.stringMatching(/^\d+$/)));
      await waitFor(() => expect(sheet.queryByRole('region', { name: 'assets/theme.css' })).toBeNull());
      // The list is back, and focus is on a row of it, not lost with the file.
      const list = await sheet.findByRole('navigation', { name: 'Changed files' });
      await waitFor(() => expect(list.contains(document.activeElement)).toBe(true));
    } finally {
      revert.mockRestore();
    }
  });

  test('a hunk\'s Revert puts back that change alone', async () => {
    const revert = vi.spyOn(api, 'revertChange');
    try {
      const { user } = await openTask('t8');
      await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
      const card = await openFile(user, within(await screen.findByRole('dialog', { name: 'Changes' })), 'templates/post.html');
      await user.click(await card.findByRole('button', { name: 'Revert' }));
      await waitFor(() => expect(revert).toHaveBeenCalledTimes(1));
      const [id, path, hunk] = revert.mock.calls[0];
      expect([id, path]).toEqual(['t8', 'templates/post.html']);
      expect(hunk).toMatch(/^@@ -\d+,\d+ \+\d+,\d+ @@\n/);
    } finally {
      revert.mockRestore();
    }
  });

  test('a hunk bar names the one line skipped before it, or the lines it covers when none are', async () => {
    const real = api.changeFile.bind(api);
    const patch = '--- a/templates/post.html\n+++ b/templates/post.html\n@@ -1,2 +1,2 @@\n-a\n+b\n c\n@@ -4,2 +4,2 @@\n-d\n+e\n f';
    const read = vi.spyOn(api, 'changeFile').mockImplementation((id, scope, path, signal) =>
      path === 'templates/post.html' ? Promise.resolve({ path, additions: 2, deletions: 2, patch }) : real(id, scope, path, signal));
    try {
      const { user } = await openTask('t8');
      await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
      const card = await openFile(user, within(await screen.findByRole('dialog', { name: 'Changes' })), 'templates/post.html');
      expect(await card.findByText('Lines 1–2')).toBeTruthy();
      expect(card.getByText('1 unchanged line')).toBeTruthy();
    } finally {
      read.mockRestore();
    }
  });

  test('a turn\'s Changed chip opens the same sheet on that turn\'s file, and focus comes back to it', async () => {
    const { user } = await openTask('t1');
    const latest = screen.getAllByRole('button', { name: /^Changed \d+ files?$/ }).at(-1)!;
    await user.click(latest);
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    // That file is open in the list's place.
    expect(await sheet.findByRole('region', { name: 'internal/vterm/redraw.go' })).toBeTruthy();
    expect(sheet.queryByRole('navigation', { name: 'Changed files' })).toBeNull();
    await user.click(sheet.getByRole('button', { name: 'Close changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Changes' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(latest));
  });

  test('inline, Changes stays open for presses on the composer and the conversation\'s controls; a press on empty canvas closes it', async () => {
    const width = window.innerWidth;
    onTestFinished(() => { window.innerWidth = width; });
    window.innerWidth = 1440;
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
    const panel = () => document.querySelector('aside[aria-label="Changes"]:not([inert]) > :not([inert])');
    await waitFor(() => expect(panel()).not.toBeNull());
    await user.click(composer());
    const conversation = screen.getByRole('region', { name: 'Conversation' });
    await user.click(conversation.querySelector('button[aria-expanded="false"]')!);
    expect(panel()).not.toBeNull();
    await user.click(conversation);
    await waitFor(() => expect(panel()).toBeNull());
  });

  test('a Viewed mark made while comments send survives the send', async () => {
    localStorage.setItem('uam.review.t1', JSON.stringify({ viewed: {}, comments: [{ id: 'c1', path: '.github/workflows/ci.yml', line: 1, side: 'new', code: 'x', body: 'Please fix' }] }));
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    const send = await sheet.findByRole('button', { name: 'Send 1 comment to the thread' });
    const box = (await sheet.findAllByRole('checkbox', { name: /^Viewed / }))[0];
    fireEvent.click(send);
    fireEvent.click(box); // while the send is in flight
    expect(box.getAttribute('aria-checked')).toBe('true');
    await sheet.findByText(/Comments (sent|queued)/);
    expect(box.getAttribute('aria-checked')).toBe('true');
    const stored = JSON.parse(localStorage.getItem('uam.review.t1') ?? 'null') as { viewed: Record<string, string>; comments: unknown[] } | null;
    expect(Object.keys(stored?.viewed ?? {})).toHaveLength(1);
    expect(stored?.comments).toEqual([]);
  });

  test('comments the Thread refuses keep a note saying so', async () => {
    localStorage.setItem('uam.review.t1', JSON.stringify({ viewed: {}, comments: [{ id: 'c1', path: '.github/workflows/ci.yml', line: 1, side: 'new', code: 'x', body: 'Please fix' }] }));
    const prompt = vi.spyOn(api, 'prompt').mockResolvedValueOnce({ status: 'rejected' } as never);
    try {
      const { user } = await openTask('t1');
      await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
      const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
      await user.click(await sheet.findByRole('button', { name: 'Send 1 comment to the thread' }));
      expect(await sheet.findByText('The thread did not take the comments.')).toBeTruthy();
    } finally {
      prompt.mockRestore();
    }
  });

  test('a project without Git offers no changes, and says why', async () => {
    const { user } = await openTask('t6');
    expect(screen.queryByRole('button', { name: /^Open changes/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Not a Git repository' }));
    expect(await screen.findByText(/is not in a Git repository/)).toBeTruthy();
  });

  test('inline, a panel replaced by another leaves at once; a plain close still slides it out first', async () => {
    const original = window.matchMedia.bind(window);
    const wide = vi.spyOn(window, 'matchMedia').mockImplementation((query) => (query === '(min-width: 1280px)' ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList) : original(query)));
    const aside = (label: string) => document.querySelector(`aside[aria-label="${label}"]`);
    try {
      const { user } = await openTask('t-chart');
      // A lazy panel's first opening lets the outgoing one slide out while it loads: Changes has opened once first.
      await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
      await waitFor(() => expect(aside('Changes')).toBeTruthy());
      await user.click(screen.getByRole('button', { name: 'Close changes' }));
      await waitFor(() => expect(aside('Changes')).toBeNull());
      await user.click(screen.getByRole('button', { name: 'Pinned charts, 2' }));
      await waitFor(() => expect(aside('Pinned charts')).toBeTruthy());
      await user.click(screen.getByRole('button', { name: /^Open changes/ }));
      expect(aside('Pinned charts')).toBeNull();
      await waitFor(() => expect(aside('Changes')).toBeTruthy());
      await user.click(screen.getByRole('button', { name: 'Close changes' }));
      expect(aside('Changes')).toBeTruthy();
      await waitFor(() => expect(aside('Changes')).toBeNull());
    } finally {
      wide.mockRestore();
    }
  });

  test('inline, a side panel stands back from Esc while Settings covers the Thread; the next Esc closes it', async () => {
    const original = window.matchMedia.bind(window);
    const wide = vi.spyOn(window, 'matchMedia').mockImplementation((query) => (query === '(min-width: 1280px)' ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList) : original(query)));
    const aside = (label: string) => document.querySelector(`aside[aria-label="${label}"]`);
    const overSettings = async (user: User, label: string) => {
      await user.click((await sidebar()).getByRole('button', { name: 'Settings' }));
      await screen.findByRole('heading', { level: 1, name: 'Settings' });
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: 'Settings' })).toBeNull());
      expect(aside(label)).toBeTruthy();
      // Focus came back to the sidebar's Settings; a panel takes Esc from the page, not from another region.
      (document.activeElement as HTMLElement).blur();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(aside(label)).toBeNull());
    };
    try {
      const { user } = await openTask('t-chart');
      await user.click(await screen.findByRole('button', { name: 'Pinned charts, 2' }));
      await waitFor(() => expect(aside('Pinned charts')).toBeTruthy());
      await overSettings(user, 'Pinned charts');
      await user.click(screen.getByRole('button', { name: /^Open changes/ }));
      await waitFor(() => expect(aside('Changes')).toBeTruthy());
      await overSettings(user, 'Changes');
    } finally {
      wide.mockRestore();
    }
  });
});

describe('subagents', () => {
  // An open dimming layer: a dialog's backdrop, not a popover's anchored positioner.
  const BACKDROP = '[role="presentation"][data-open]:not([data-side])';
  // The strip's sheet: one box for the subagents.
  const sheet = async () => within(await screen.findByRole('dialog', { name: 'Agents and commands' }));
  const live = () => within(screen.getByRole('region', { name: 'Subagents at work' }));
  const flashed = () => document.querySelector<HTMLElement>('.animate-flash');
  // A subagent opens in the Conversation pane: its transcript, under the header's bar.
  const view = async (name: string) => screen.findByRole('region', { name: `Transcript of ${name}` });
  const bar = () => screen.getByRole('group', { name: /^State: / });
  // A row in the sheet opens its reader; the reader's "Open as conversation" shows it in the pane.
  const asConversation = async (user: User) => user.click(await screen.findByRole('button', { name: 'Open as conversation' }));

  // The strip's Subagents tab: subagents by the message that started their reply, filters, and a pick that opens its reader beside the list.
  test('the strip\'s subagent list groups subagents by their message; a pick reads it beside the list, and Open as conversation shows it in the Conversation pane', async () => {
    const { user } = await openTask('t8');
    // The header has no Subagents button any more: the strip counts them.
    expect(document.querySelector('header')!.textContent).not.toContain('Subagents');
    const index = await openSubagentIndex(user);
    const group = within(index.getByRole('region', { name: /^“Audit templates\/post\.html for accessibility problems/ }));
    expect(group.getByRole('button', { name: /^Jump to the subagents of/ })).toBeTruthy();
    // Its turn number stands before the message, for the reference rows' "from turn N": the todo reader's number for the same turn.
    expect(group.getByText('Turn 4')).toBeTruthy();
    // Chips only for the states some subagent is in: none stopped here.
    expect(index.getAllByRole('button', { pressed: false }).map((b) => b.textContent)).toEqual(['Running 3', 'Failed 1', 'Done 1']);
    await user.click(index.getByRole('button', { name: 'Failed 1' }));
    expect(index.queryByRole('button', { name: /^Check the heading order/ })).toBeNull();
    await user.click(index.getByRole('button', { name: /^Run the accessibility linter/ }));
    // Its reader (in the list's place: no room beside the sheet here), the sheet still open, its error whole; the conversation stays.
    const peek = within(await screen.findByRole('region', { name: 'Run the accessibility linter' }));
    expect(peek.getByText('axe-core is not installed in this project.')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Agents and commands' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: /^Transcript of / })).toBeNull();
    await user.click(peek.getByRole('button', { name: 'Open as conversation' }));
    // The pane: its transcript in the Thread's place, the sheet gone, the bar red, the URL its own.
    const transcript = await view('Run the accessibility linter');
    await waitFor(() => expect(document.activeElement).toBe(transcript));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(bar().getAttribute('aria-label')).toBe('State: Failed');
    expect(within(bar()).getByText('Failed')).toBeTruthy();
    expect(window.location.hash).toBe('#task=t8&agent=a3');
    // The error is said once, at the end under Error, as what went back to the Thread; not again as a result.
    const error = within(transcript).getByRole('region', { name: 'Error' });
    expect(error.textContent).toContain('axe-core is not installed in this project.');
    expect(error.textContent).toContain('to Accessibility pass on the post template');
    expect(within(transcript).queryByRole('region', { name: 'Result' })).toBeNull();
    // The strip keeps its subagents, as in the Thread; no switcher of its own.
    expect(screen.getByRole('button', { name: /^Subagents: .*Show the subagents$/ })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Subagents' })).toBeNull();
  });
  // The sheet's box at a wide desktop: 900px of room left of it, so a row's reader opens beside it.
  const roomBeside = () => {
    const rect = HTMLElement.prototype.getBoundingClientRect;
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.matches('[data-popup]') ? DOMRect.fromRect({ x: 900, y: 100, width: 560, height: 500 }) : rect.call(this);
    });
    onTestFinished(() => spy.mockRestore());
  };
  test('the sheet opens on its first row: the arrows move at once, a row\'s reader beside it adds no dim and closes back to that row, and the sheet back to its button', async () => {
    roomBeside();
    const { user } = await openTask('t8');
    const button = screen.getByRole('button', { name: /^Subagents: .*Show the subagents$/ });
    const index = await openSubagentIndex(user);
    const rows = index.getAllByRole('button', { name: /, (running|failed|completed|idle|stopped)/ });
    await waitFor(() => expect(document.activeElement).toBe(rows[0]));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(rows[1]);
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(rows[0]);
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(index.getByRole('searchbox', { name: 'Search agents and commands' }));
    // Enter on a row: its reader beside the sheet, the row marked open, one dim (the sheet's).
    rows[1].focus();
    await user.keyboard('{Enter}');
    const name = rows[1].getAttribute('aria-label')!.split(',')[0];
    const peek = await screen.findByRole('dialog', { name });
    expect(within(peek).getByRole('button', { name: 'Open as conversation' })).toBeTruthy();
    expect(rows[1].getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelectorAll(BACKDROP)).toHaveLength(1);
    // A press inside the reader is not a press away from the sheet.
    await user.click(within(peek).getByRole('heading', { name }));
    expect(screen.getByRole('dialog', { name: 'Agents and commands', hidden: true })).toBeTruthy();
    expect(screen.getByRole('dialog', { name })).toBeTruthy();
    // Esc closes the reader alone and focus goes back to the row; Esc again closes the sheet.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name })).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Agents and commands' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(rows[1]));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });
  test('with no room beside the sheet, a row\'s reader takes the list\'s place; Back and Esc return to the row', async () => {
    const { user } = await openTask('t8');
    const index = await openSubagentIndex(user);
    const rows = index.getAllByRole('button', { name: /, (running|failed|completed|idle|stopped)/ });
    await waitFor(() => expect(document.activeElement).toBe(rows[0]));
    await user.keyboard('{ArrowDown}{Enter}');
    const name = rows[1].getAttribute('aria-label')!.split(',')[0];
    const peek = await index.findByRole('region', { name });
    // In the sheet, focus on its heading; the list and its search are out of the way; no second dialog or dim.
    await waitFor(() => expect(document.activeElement).toBe(within(peek).getByRole('heading', { name })));
    expect(index.queryByRole('searchbox', { name: 'Search agents and commands' })).toBeNull();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(document.querySelectorAll(BACKDROP)).toHaveLength(1);
    await user.click(within(peek).getByRole('button', { name: 'Back to the list' }));
    expect(index.queryByRole('region', { name })).toBeNull();
    expect(document.activeElement).toBe(rows[1]);
    // Esc inside it is Back too: the sheet stays.
    await user.keyboard('{Enter}');
    await index.findByRole('region', { name });
    await user.keyboard('{Escape}');
    expect(index.queryByRole('region', { name })).toBeNull();
    expect(document.activeElement).toBe(rows[1]);
    expect(screen.getByRole('dialog', { name: 'Agents and commands' })).toBeTruthy();
  });
  test('a subagent waiting on the owner says what it needs', async () => {
    const state = mockData.seed();
    const t8 = state.tasks.find((t) => t.id === 't8')!;
    const now = new Date().toISOString();
    t8.interactions = [
      ...t8.interactions,
      { id: 'perm-a1', kind: 'permission', title: 'Run shell command', detail: 'npx html-validate templates/', state: 'pending', time: now, agent_id: 'a1', options: [{ id: 'once', label: 'Allow once' }] },
      { id: 'ask-a2', kind: 'question', title: 'Which contrast level?', state: 'pending', time: now, agent_id: 'a2' },
    ];
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    const { user } = await openTask('t8');
    const index = await openSubagentIndex(user);
    expect(index.getByRole('button', { name: 'Survey templates for missing alt text and labels, running: Needs permission: Run shell command' })).toBeTruthy();
    expect(index.getByRole('button', { name: 'Check contrast of the theme tokens, running, 2 runs: Needs answer' })).toBeTruthy();
    vi.restoreAllMocks();
  });
  test('a Utility name leads the row with the agent\'s own after it; the footer says where names come from', async () => {
    const state = mockData.seed();
    const t8 = state.tasks.find((t) => t.id === 't8')!;
    t8.subagents = t8.subagents.map((x) => (x.id === 'a3' ? { ...x, label: 'Accessibility lint' } : x));
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    const { user } = await openTask('t8');
    const index = await openSubagentIndex(user);
    const row = index.getByRole('button', { name: /^Accessibility lint \(Run the accessibility linter\), / });
    expect(row.textContent).toContain('Accessibility lintRun the accessibility linter');
    // Without a label the row keeps the agent's own name alone.
    expect(index.getByRole('button', { name: /^Check contrast of the theme tokens, / })).toBeTruthy();
    expect(index.getByText('Names from each prompt, Utility model')).toBeTruthy();
    const search = index.getByRole('searchbox', { name: 'Search agents and commands' });
    await user.type(search, 'accessibility lint');
    expect(index.getAllByRole('button', { name: /\), |, (running|completed|failed|stopped|idle)/ })).toEqual([row]);
    vi.restoreAllMocks();
  });
  test('one subagent reads "1 subagent"', async () => {
    const state = mockData.seed();
    const t8 = state.tasks.find((t) => t.id === 't8')!;
    t8.subagents = t8.subagents.filter((x) => x.id === 'a3');
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    const { user } = await openTask('t8');
    const index = await openSubagentIndex(user);
    expect(index.getByRole('searchbox', { name: 'Search agents and commands' }).getAttribute('placeholder')).toBe('Search 1 subagent');
    vi.restoreAllMocks();
  });
  test('a row opens the subagent in the pane; the strip and the reply\'s chip open the same sheet, on the list and on the reply\'s list', async () => {
    const { user } = await openTask('t8');
    const opened = async () => {
      const dialog = await screen.findByRole('dialog', { name: 'Agents and commands' });
      // The strip's own sheet: its subagents button controls it.
      expect(screen.getByRole('button', { name: /^Subagents: .*Show the subagents$/, hidden: true }).getAttribute('aria-controls')).toBe(dialog.id);
      expect(within(dialog).getByRole('heading', { name: 'Agents and commands' })).toBeTruthy();
      return dialog;
    };
    const closed = async () => {
      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    };
    // A row: the subagent in the Conversation pane, no sheet; Esc goes back to the Thread, as Back does.
    await user.click(live().getByRole('button', { name: /^Check contrast of the theme tokens, running/ }));
    const transcript = await view('Check contrast of the theme tokens');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('region', { name: 'Conversation' }).hasAttribute('inert')).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(transcript));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Transcript of Check contrast of the theme tokens' })).toBeNull());
    expect(screen.getByRole('region', { name: 'Conversation' }).hasAttribute('inert')).toBe(false);
    expect(window.location.hash).toBe('#task=t8');
    // The strip: the sheet on the whole list.
    await user.click(screen.getByRole('button', { name: /^Subagents: .*Show the subagents$/ }));
    const fromStrip = await opened();
    expect(within(fromStrip).getByRole('searchbox', { name: 'Search agents and commands' }).getAttribute('placeholder')).toBe('Search 5 subagents');
    expect(within(fromStrip).queryByRole('button', { name: /^From / })).toBeNull();
    await closed();
    // The chip: the same sheet on the list filtered to its reply, until "From … ×" lifts it.
    await user.click(live().getByRole('button', { name: /^5 subagents · [\d.]+M tokens · 1 done · 1 failed · 3 running/ }));
    const fromChip = await opened();
    expect(fromChip.id).toBe(fromStrip.id);
    const filter = within(fromChip).getByRole('button', { name: /^From .*show every message's subagents$/ });
    expect(within(fromChip).getAllByRole('button', { name: /, (running|failed|completed)/ })).toHaveLength(5);
    await user.click(filter);
    expect(within(fromChip).queryByRole('button', { name: /^From / })).toBeNull();
  });
  test('the strip is three sections, the list, the progress line and the subagents, whose button opens the sheet without a Todo tab', async () => {
    const { user } = await openTask('t8');
    // The todo list and the subagents are buttons of their own; the progress line between them waits on the model, plain words.
    const strip = screen.getByRole('button', { name: /Show the list$/ });
    const subagents = screen.getByRole('button', { name: 'Subagents: 5, 1 failed, 3 running, 1 done. Show the subagents' });
    const progress = screen.getByText(/^Waiting for the model, /, { selector: '.sr-only' }).parentElement!;
    expect(progress.tagName).toBe('SPAN');
    expect(strip.compareDocumentPosition(progress) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(progress.compareDocumentPosition(subagents) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(strip).getByText('3 of 8')).toBeTruthy();
    // ✗ failed, ● running, ✓ done: each its number behind its glyph, in its tone; none stopped, so no block for it.
    // The wide screen's blocks, then the phone's (css.test.mjs).
    const [wide, phone] = [...new Set([...subagents.querySelectorAll('[title]')].map((b) => b.parentElement!))];
    const cells = (blocks: Element) => [...blocks.querySelectorAll('[title]')].map((b) => [b.getAttribute('title'), (b as HTMLElement).dataset.tone, !!b.querySelector('svg')]);
    expect(cells(wide)).toEqual([
      ['1 failed', 'error', true],
      ['3 running', 'accent', true],
      ['1 done', 'success', true],
    ]);
    // A phone keeps the failed cell and "3/5", running of all, so the progress line keeps its room.
    expect(cells(phone)).toEqual([['1 failed', 'error', true]]);
    expect(within(subagents).getByText('3/5')).toBeTruthy();
    // The subagents open the sheet: no tabs, the list under its head; ← and → do nothing there.
    await user.click(subagents);
    const reader = await screen.findByRole('dialog', { name: 'Agents and commands' });
    expect(within(reader).queryByRole('tab')).toBeNull();
    expect(within(reader).queryByText('Todo')).toBeNull();
    const search = await within(reader).findByRole('searchbox', { name: 'Search agents and commands' });
    within(reader).getByRole('button', { name: 'Close' }).focus();
    await user.keyboard('{ArrowRight}');
    await user.keyboard('{ArrowLeft}');
    expect(search.isConnected).toBe(true);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(subagents);
    // The list opens its own reader: the rows by the turn that added them, the rails beside the open ones, "now" at the row
    // the work is at (the contrast ⇄ tokens loop is met: tokens is done).
    await user.click(strip);
    const todo = await screen.findByRole('dialog', { name: 'Todo' });
    await waitFor(() => expect(within(todo).getAllByRole('region').map((r) => r.getAttribute('aria-label')!.replace(/ · .*/, ''))).toEqual(['Turn 4', 'Turn 2', 'Turn 1']));
    expect(within(todo).getAllByRole('listitem')).toHaveLength(8);
    expect(within(todo).queryByText(/loop/)).toBeNull();
    expect(within(todo).getByText('now').parentElement!.textContent).toContain('Check contrast of the theme tokens');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(strip);
  });

  test('opening the subagents leaves the line alone: only the button pressed is expanded and lifted', async () => {
    const { user } = await openTask('t8');
    const line = screen.getByRole('button', { name: /Show the list$/ });
    const subagents = screen.getByRole('button', { name: /^Subagents: .*Show the subagents$/ });
    expect(line.contains(subagents)).toBe(false);
    await user.click(subagents);
    await screen.findByRole('dialog', { name: 'Agents and commands' });
    expect(subagents.getAttribute('aria-expanded')).toBe('true');
    expect(line.getAttribute('aria-expanded')).toBe('false');
  });

  test('a reply\'s chip waits while the live rows show all its subagents under their own', async () => {
    await openTask('t8');
    const chips = log().getAllByRole('button', { name: /^5 subagents/ });
    expect(chips).toHaveLength(1);
    expect(chips[0].closest('[aria-label="Subagents at work"]')).toBeTruthy();
  });

  test('subagents at work are plain one-line rows in one column: glyph, name and caption, a failed one\'s error as its caption', async () => {
    await openTask('t8');
    const list = screen.getByRole('region', { name: 'Subagents at work' }).querySelector('ul')!;
    // One column (css.test.mjs).
    expect(list.children.length).toBeGreaterThan(0);
    // No card: no head line of its own, no progress bar, no description beside the name.
    const row = live().getByRole('button', { name: 'Run the accessibility linter, failed: axe-core is not installed in this project.' });
    expect(row.textContent).toContain('axe-core is not installed in this project.');
    expect(row.textContent).not.toContain('Run axe on the rendered post page');
    expect(within(row).getByText('axe-core is not installed in this project.')).toBeTruthy();
  });

  test('an earlier reply\'s chip opens the sheet on its list; a row opens the subagent, whose Thread crumb leads to where it was spawned', async () => {
    const { user } = await openTask('t22');
    const chip = log().getByRole('button', { name: /^12 subagents · [\d.]+M tokens · 11 done · 1 running/ });
    expect(chip.getAttribute('aria-expanded')).toBeNull();
    await user.click(chip);
    const list = await sheet();
    // That reply's rows alone, all of them: the running one first.
    const rows = list.getAllByRole('button', { name: /^Audit package / });
    expect(rows).toHaveLength(12);
    expect(rows[0].getAttribute('aria-label')).toMatch(/^Audit package internal\/store, running/);
    await user.click(list.getByRole('button', { name: /^Audit package internal\/web, completed/ }));
    await asConversation(user);
    const transcript = within(await view('Audit package internal/web'));
    // Read as a conversation: what it was asked first, its work, and what went back to the Thread at the end, green.
    expect(within(bar()).getByText('Done')).toBeTruthy();
    const result = await transcript.findByRole('region', { name: 'Result' });
    expect(result.textContent).toContain('returned to');
    const said = result.querySelector('p')!.textContent!;
    expect(said.length).toBeGreaterThan(10);
    // Its last message is that result: drawn once.
    await waitFor(() => expect(transcript.queryByText(/Loading/)).toBeNull());
    expect(transcript.getAllByText(said)).toHaveLength(1);
    expect(transcript.queryByRole('textbox')).toBeNull();
    await user.click(within(bar()).getByRole('button', { name: /^Back to / }));
    await waitFor(() => expect(screen.queryByRole('region', { name: /^Transcript of / })).toBeNull());
    // Its reply has no rows of its own on the page: it lands on the chip that holds its call.
    await waitFor(() => expect(flashed()).toBe(chip));
  });
  test('Stop on the bar is confirmed; a failed stop says so, an accepted one waits for the run to end', async () => {
    const { user } = await openTask('t8');
    await user.click(live().getByRole('button', { name: /^Check contrast of the theme tokens, running/ }));
    const transcript = within(await view('Check contrast of the theme tokens'));
    expect(await transcript.findByText(/is 2\.85:1, below AA/)).toBeTruthy();
    const refused = vi.spyOn(api, 'cancelSubagent').mockRejectedValueOnce(new Error('the provider did not answer'));
    await user.click(within(bar()).getByRole('button', { name: 'Stop subagent Check contrast of the theme tokens' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Stop subagent “Check contrast of the theme tokens”?' });
    await user.click(within(confirm).getByRole('button', { name: 'Stop subagent' }));
    await waitFor(() => expect(document.querySelector('[data-subagent-row] [role="alert"]')?.textContent).toBe('Could not stop it: the provider did not answer'));
    refused.mockRestore();
    await user.click(within(bar()).getByRole('button', { name: 'Stop subagent Check contrast of the theme tokens' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Stop subagent' }));
    // Stopped, it stays open where it was read and says why; the bar has nothing left to stop.
    expect(await transcript.findByText('Stopped by you.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Check contrast of the theme tokens, stopped, 2 runs: Stopped by you.' })).toBeTruthy();
    expect(within(bar()).queryByRole('button', { name: /^Stop subagent/ })).toBeNull();
  });

  test('a subagent with several runs counts them in its read-only Tools, scoped to it, and lists them under Agent', async () => {
    const { user } = await openTask('t22');
    await user.click((await openSubagentIndex(user)).getByRole('button', { name: /^Audit package internal\/store, running/ }));
    await asConversation(user);
    await view('Audit package internal/store');
    await user.click(screen.getByRole('button', { name: 'Tools for this subagent, read only' }));
    const tools = within(await screen.findByRole('dialog', { name: 'Tools' }));
    expect(tools.getByText(/^Read only · Audit package internal\/store/)).toBeTruthy();
    expect(tools.getAllByRole('tab').map((t) => t.textContent)).toEqual(['Usage', 'Agent']);
    expect(tools.getByText('Runs').nextElementSibling?.textContent).toBe('3');
    await user.click(tools.getByRole('tab', { name: 'Agent' }));
    expect(tools.getByText('Name').nextElementSibling?.textContent).toBe('Audit package internal/store');
    expect(tools.getAllByRole('button', { name: /^Run \d · / }).map((b) => b.textContent)).toEqual(['Run 1 · ✓ 2m 0s', 'Run 2 · ✓ 2m 0s', 'Run 3 · running']);
    // A run closes Tools and finds its start in the transcript.
    await user.click(tools.getByRole('button', { name: /^Run 2/ }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tools' })).toBeNull());
    expect(screen.queryByText('That run is not in the retained transcript.')).toBeNull();
  });

  test('picking a run never calls it gone while the transcript can still show it: the first run is the start, a fresh running run the end', async () => {
    const { user } = await openTask('t8');
    await user.click(live().getByRole('button', { name: /^Check contrast of the theme tokens, running/ }));
    const transcript = await view('Check contrast of the theme tokens');
    await within(transcript).findByText(/is 2\.85:1, below AA/);
    const pick = async (run: RegExp) => {
      await user.click(screen.getByRole('button', { name: 'Tools for this subagent, read only' }));
      const tools = within(await screen.findByRole('dialog', { name: 'Tools' }));
      await user.click(tools.getByRole('tab', { name: 'Agent' }));
      await user.click(tools.getByRole('button', { name: run }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Tools' })).toBeNull());
    };
    await pick(/^Run 2 · /);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText('That run is not in the retained transcript.')).toBeNull();
    transcript.scrollTop = 40;
    await pick(/^Run 1 · /);
    await waitFor(() => expect(transcript.scrollTop).toBe(0));
    expect(screen.queryByText('That run is not in the retained transcript.')).toBeNull();
  });
  test('a subagent another spawned sits under it; its trail leads back up a level', async () => {
    const { user } = await openTask('t8');
    const names = live().getAllByRole('button', { name: /, (failed|running|completed)/ }).map((b) => b.getAttribute('aria-label')?.split(',')[0]);
    expect(names.indexOf('Verify store callers')).toBe(names.indexOf('Check contrast of the theme tokens') + 1);
    await user.click(live().getByRole('button', { name: /^Verify store callers, running/ }));
    await view('Verify store callers');
    // The trail: the Thread, the subagent that spawned it, then this one, current; its type beside the time.
    const trail = within(screen.getByRole('navigation', { name: 'Trail' }));
    expect(trail.getByRole('button', { name: 'Accessibility pass on the post template' })).toBeTruthy();
    expect(trail.getByText('Verify store callers').closest('[aria-current="page"]')).toBeTruthy();
    expect(bar().textContent).toContain('task');
    await user.click(trail.getByRole('button', { name: 'Check contrast of the theme tokens' }));
    expect(await view('Check contrast of the theme tokens')).toBeTruthy();
  });
  // A background launch's call is never read, so its transcript must not wait for that body.
  test('a background subagent\'s transcript does not wait for a call body it never reads', async () => {
    const original = mockData.seed;
    const seed = vi.spyOn(mockData, 'seed').mockImplementation(() => {
      const state = original();
      const task = state.tasks.find((t) => t.id === 't15')!;
      task.subagents = (task.subagents ?? []).map((s) => (s.id === 'a5' ? { ...s, background: true } : s));
      return state;
    });
    try {
      const { user } = await openTask('t15');
      const index = await openSubagentIndex(user);
      await user.click(index.getByRole('button', { name: /^Audit the remaining packages/ }));
      await asConversation(user);
      const transcript = within(await view('Audit the remaining packages'));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(transcript.queryByText('Details load as you scroll here…')).toBeNull();
    } finally {
      seed.mockRestore();
    }
  });

  test('older subagents load from the record on request and open in the pane; where they were spawned is gone, and it says so', async () => {
    const { user } = await openTask('t15');
    const index = await openSubagentIndex(user);
    await user.click(index.getByRole('button', { name: 'Show older subagents' }));
    // Their calls are not in the history held here: they wait under "Earlier in the conversation".
    const earlier = within(await index.findByRole('region', { name: 'Earlier in the conversation' }));
    await user.click(earlier.getByRole('button', { name: /^Audit package batch 2/ }));
    await asConversation(user);
    expect(await view('Audit package batch 2')).toBeTruthy();
    await user.click(within(bar()).getByRole('button', { name: /^Back to / }));
    // Locating pages through the record first; under coverage instrumentation that outlasts the default wait.
    const said = await screen.findAllByText(/^Where this subagent was spawned is not in the retained history/, {}, { timeout: 15000 });
    const alert = said.map((node) => node.closest<HTMLElement>('div[role="alert"]')).find(Boolean);
    await waitFor(() => expect(document.activeElement).toBe(alert));
  });
  test('the live rows list every subagent at work, running then failed first, with their tokens', async () => {
    await openTask('t22');
    expect(live().getByRole('button', { name: /^7 subagents · [\d.]+M tokens/ })).toBeTruthy();
    const rows = live().getAllByRole('button', { name: /^Audit package .*, (failed|running|completed|stopped)/ }).map((b) => b.getAttribute('aria-label') ?? '');
    expect(rows).toHaveLength(7);
    expect(rows.slice(0, 3).every((name) => /, running/.test(name))).toBe(true);
    expect(rows[3]).toMatch(/^Audit package cmd\/tool15, failed/);
  });

  test('a subagent run again in the latest reply is a reference row there, running on its own clock; a press lands on the reply that spawned it', async () => {
    const { user } = await openTask('t22');
    const ref = live().getByRole('button', { name: 'Follow-up to Audit package internal/store, from turn 1, running: show where it started' });
    expect(ref.textContent).toMatch(/^↪Follow-up toAudit package internal\/store· from turn 1\d+m \d+s$/);
    // Not a moved row: turn 1 keeps its chip, which holds it.
    const chip = log().getByRole('button', { name: /^12 subagents · [\d.]+M tokens · 11 done · 1 running/ });
    await user.click(ref);
    await waitFor(() => expect(flashed()).toBe(chip));
  });

  test('the sheet lists a reused subagent once, in its first turn, with its runs; each later turn points back to it', async () => {
    const { user } = await openTask('t22');
    const index = await openSubagentIndex(user);
    const first = within(index.getByRole('region', { name: /^“Audit every Go and TS package/ }));
    const original = first.getByRole('button', { name: /^Audit package internal\/store, running, 3 runs/ });
    expect(original.textContent).toContain('3 runs');
    // A count is a neutral block (ui/blocks), not a filled pill.
    expect(original.querySelector<HTMLElement>('[title="3 runs"]')!.dataset.tone).toBe('none');
    expect(index.getAllByRole('button', { name: /^Audit package internal\/store, / })).toHaveLength(1);
    // Run 2 came during turn 2, run 3 runs in turn 3: a reference row in each, never the row itself.
    for (const turn of [/^“Yes, run the rest/, /^“Retry the failed ones/]) {
      expect(within(index.getByRole('region', { name: turn })).getByRole('button', { name: /^Follow-up to Audit package internal\/store, from turn 1, / })).toBeTruthy();
    }
    const latest = within(index.getByRole('region', { name: /^“Retry the failed ones/ }));
    await user.click(latest.getByRole('button', { name: /^Follow-up to Audit package internal\/store/ }));
    // The sheet stays: the original row flashes and takes the focus.
    expect(flashed()).toBe(original.closest('[data-subagent-row]'));
    expect(document.activeElement).toBe(original);
    expect(screen.getByRole('dialog', { name: 'Agents and commands' })).toBeTruthy();
  });

  test('a running subagent\'s row says what it is doing now, not what it was asked', async () => {
    await openTask('t22');
    const row = live().getByRole('button', { name: /^Audit package web\/src\/lib, running: Reading transcript\.ts · step 4/ });
    expect(row.textContent).toContain('Reading transcript.ts · step 4');
    expect(row.textContent).not.toContain('List the exported symbols');
  });

  test('a long reply\'s list takes a search by name or result; no subagent takes a follow-up', async () => {
    const { user } = await openTask('t22');
    await user.click(log().getByRole('button', { name: /^22 subagents · [\d.]+M tokens · 20 done · 2 failed/ }));
    const list = await sheet();
    await user.type(list.getByRole('searchbox', { name: 'Search agents and commands' }), 'TOOL9');
    const idle = await list.findByRole('button', { name: /^Audit package cmd\/tool9, idle/ });
    expect(list.getAllByRole('button', { name: /^Audit package / })).toHaveLength(1);
    await user.click(idle);
    await asConversation(user);
    expect(within(await view('Audit package cmd/tool9')).queryByRole('textbox')).toBeNull();
    // The composer stays, read-only: no message, its settings locked, a way back to the Thread to write.
    expect(screen.getByText('Subagents take no messages.', { exact: false })).toBeTruthy();
    expect((document.getElementById('composer-text') as HTMLTextAreaElement).disabled).toBe(true);
  });

  test('an older message shows three rows, then "N more · Show all"; the newest shows all of its own', async () => {
    const { user } = await openTask('t22');
    const index = await openSubagentIndex(user);
    const newest = within(index.getByRole('region', { name: /^“Retry the failed ones/ }));
    expect(newest.queryByRole('button', { name: /more · Show all/ })).toBeNull();
    const older = within(index.getByRole('region', { name: /^“Yes, run the rest/ }));
    expect(older.getAllByRole('button', { name: /^Audit package / })).toHaveLength(3);
    await user.click(older.getByRole('button', { name: '19 more · Show all 22' }));
    expect(older.getAllByRole('button', { name: /^Audit package / })).toHaveLength(22);
  });

  test('with a subagent open, the strip\'s list switches to another one', async () => {
    const { user } = await openTask('t8');
    await user.click(live().getByRole('button', { name: /^Run the accessibility linter, failed/ }));
    await view('Run the accessibility linter');
    const index = await openSubagentIndex(user);
    await user.click(index.getByRole('button', { name: /^Survey templates for missing alt text and labels/ }));
    await asConversation(user);
    expect(await view('Survey templates for missing alt text and labels')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
  test('a reply\'s list offers no older subagents (they would join no reply); the whole list does', async () => {
    const { user } = await openTask('t15');
    await user.click(await screen.findByRole('button', { name: /^1 subagent · [\d.]+M tokens · 1 done/ }));
    const list = await sheet();
    expect(await list.findByRole('button', { name: /^From .*show every message's subagents$/ })).toBeTruthy();
    expect(list.queryByRole('button', { name: 'Show older subagents' })).toBeNull();
    await user.click(list.getByRole('button', { name: /^From / }));
    expect(list.getByRole('button', { name: 'Show older subagents' })).toBeTruthy();
  });

  test('with a search and a status filter the first message still shown shows all its rows', async () => {
    const { user } = await openTask('t22');
    const index = await openSubagentIndex(user);
    // Done ones named cmd/tool…: none in the newest message, so the one before it leads, uncapped.
    await user.click(index.getByRole('button', { name: 'Done 33' }));
    await user.type(index.getByRole('searchbox', { name: 'Search agents and commands' }), 'cmd/tool');
    expect(index.queryByRole('region', { name: /^“Retry the failed ones/ })).toBeNull();
    const first = within(index.getByRole('region', { name: /^“Yes, run the rest/ }));
    expect(first.getAllByRole('button', { name: /^Audit package cmd\/tool/ }).length).toBeGreaterThan(4);
    expect(first.queryByRole('button', { name: /more · Show all/ })).toBeNull();
  });

  test('hovering a row opens nothing: no peek, the sheet opens only on a press', async () => {
    const { user } = await openTask('t8');
    await user.hover(live().getByRole('button', { name: /^Run the accessibility linter, failed/ }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

// One mark moves in the pane: the strip's live line (r13 A). The header's state, the running step and everything else are still, in words and colour.
describe('one working ring per place', () => {
  const rings = (root: ParentNode) => [...root.querySelectorAll('[data-spinner]')];

  test('while subagents run, only the live line\'s mark moves: the header, their rows, the strip\'s subagent blocks and the Changes dot are still', async () => {
    await openTask('t8');
    const pane = document.querySelector('main')!;
    const header = pane.querySelector('header')!;
    // The header: Working as a still label; the strip says how many run in a still block.
    expect(rings(header)).toHaveLength(0);
    expect(within(within(header).getByRole('group', { name: 'State: Working' })).getByText('Working').getAttribute('data-rung')).toBe('live');
    const strip = screen.getByRole('button', { name: /Subagents: 5, 1 failed, 3 running, 1 done/ });
    expect(strip.querySelector<HTMLElement>('[title="3 running"]')!.dataset.tone).toBe('accent');
    expect(rings(strip)).toHaveLength(0);
    // The live rows of the running ones: the step dots (no ring), "running" in their names.
    const live = screen.getByRole('region', { name: 'Subagents at work' });
    expect(rings(live)).toHaveLength(0);
    const running = within(live).getAllByRole('button', { name: /, running/ });
    expect(running.length).toBeGreaterThanOrEqual(2);
    expect(running.every((row) => row.querySelector('[data-step-mark]'))).toBe(true);
    // Their `task` calls are no step at the foot in Compact (the live set shows them), so the conversation does not turn.
    expect(rings(screen.getByRole('region', { name: 'Conversation' }))).toHaveLength(0);
    // Changed files keep a steady amber dot (once the changes load), and the status line's dot is still: nothing in the pane pulses.
    await waitFor(() => expect(document.getElementById('changes-link')!.querySelector('[data-tone="warning"]')).not.toBeNull());
    // t8 waits on the model: the live line breathes (or, once the wait passes its threshold, holds a still clock), and nothing in the pane turns.
    expect(rings(pane)).toHaveLength(0);
    expect(screen.getByText(/^Waiting for the model, /, { selector: '.sr-only' })).toBeTruthy();
    expect(pane.querySelectorAll('[data-breathing-dot]').length).toBeLessThanOrEqual(1);
  });

  test('a running subagent\'s step turns no ring: its running call carries the step dots, its thought streams unlabelled; its bar says "Running"', async () => {
    const { user } = await openTask('t8');
    const live = within(screen.getByRole('region', { name: 'Subagents at work' }));
    await user.click(live.getByRole('button', { name: /^Survey templates for missing alt text and labels, running/ }));
    const transcript = await screen.findByRole('region', { name: 'Transcript of Survey templates for missing alt text and labels' });
    const bar = screen.getByRole('group', { name: /^State: / });
    expect(bar.getAttribute('aria-label')).toBe('State: Running');
    expect(within(bar).getByText('Running')).toBeTruthy();
    // First its bash call is the step: the step dots, never a ring (the strip's live line has the one ring).
    expect(rings(transcript)).toHaveLength(0);
    expect(rings(bar)).toHaveLength(0);
    expect(transcript.querySelectorAll('[data-step-mark]').length).toBeLessThanOrEqual(1);
    // Then a thought streams (the mock's): the foot has no "Thinking…" label and no step mark.
    await waitFor(() => expect(transcript.querySelector('[data-step-mark]')).toBeNull(), { timeout: 3000 });
    expect(within(transcript).queryByText('Thinking…')).toBeNull();
  });
  test('between steps a subagent\'s foot is blank: no filler verb, no mark', async () => {
    const { user } = await openTask('t8');
    const live = within(screen.getByRole('region', { name: 'Subagents at work' }));
    await user.click(live.getByRole('button', { name: /^Verify store callers, running/ }));
    const transcript = await screen.findByRole('region', { name: /^Transcript of / });
    expect(within(transcript).queryByText(/…$/, { ignore: '.sr-only, textarea, input' })).toBeNull();
    expect(rings(transcript)).toHaveLength(0);
  });
  test('a running background shell reads "Running" in plain words, with no chip or dot', async () => {
    const { user } = await openTask('t1');
    await user.click(screen.getByRole('button', { name: 'Background tasks: 1 running' }));
    const dialog = await screen.findByRole('dialog', { name: 'Background tasks' });
    expect(dialog.querySelector('[data-tone]')).toBeNull();
    expect(rings(dialog)).toHaveLength(0);
  });
});

describe('the Task header', () => {
  test('narrow, it drops the button labels, then folds Charts and Terminal into the menu; the title keeps its room', async () => {
    expect(headerRoom(0)).toBe('wide');
    expect(headerRoom(1100)).toBe('wide');
    expect(headerRoom(720)).toBe('snug');
    expect(headerRoom(520)).toBe('tight');
    // The title's own width comes before the button labels: a side panel at 1440 used to cut "Fix re-attach redraw regression" to "Fix …".
    expect(headerRoom(1056, 314)).toBe('wide');
    expect(headerRoom(1000, 400)).toBe('snug');
    expect(headerRoom(616, 238)).toBe('tight');
    // A very long title counts only up to its cap.
    expect(headerRoom(1200, 2000)).toBe('wide');
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.tagName === 'HEADER' ? 520 : 0;
    });
    try {
      const { user } = renderApp('#task=t21');
      await screen.findByRole('region', { name: 'Conversation' });
      const header = screen.getByRole('heading', { level: 1 }).closest('header')!;
      expect(within(header).queryByRole('button', { name: 'Files' })).toBeNull();
      expect(within(header).getByRole('button', { name: /^Open changes/ }).textContent).not.toContain('Changes');
      // Go to file lives under the composer, so the header neither shows nor folds it.
      const menu = await openMenu(user, 'Thread actions');
      expect(menu.queryByRole('menuitem', { name: /Go to file/ })).toBeNull();
    } finally {
      width.mockRestore();
    }
  });
});
