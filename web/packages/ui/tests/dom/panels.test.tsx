import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import * as mockData from '../../src/mock/data';
import { headerRoom } from '../../src/components/Task';
import { composer, openMenu, openSubagentIndex, openTask, renderApp, sidebar, type User } from './render';

describe('changes', () => {
  type Sheet = ReturnType<typeof within>;
  const row = (sheet: Sheet, path: string) =>
    sheet.findByRole('button', { name: new RegExp(`^Go to ${path.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)},`) });
  /** Opens one changed file from the list. */
  const openFile = async (user: User, sheet: Sheet, path: string) => {
    await user.click(await row(sheet, path));
    return within(await sheet.findByRole('region', { name: path }));
  };

  test("the header count opens the Thread's changes as a list of files, and a file opens with its diff", async () => {
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: /^Open changes, 3 files$/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    expect(await sheet.findByText(/^3 files by this thread/)).toBeTruthy();
    // Only this Thread's changes: no scopes to pick, no commit form; the one choice narrows them by commit state.
    expect(sheet.getAllByRole('radio').map((r) => r.textContent)).toEqual(['All 3', 'Not committed 2', 'Committed 1']);
    expect(sheet.queryByRole('region', { name: 'Commit' })).toBeNull();
    expect(sheet.getByRole('navigation', { name: 'Changed files' })).toBeTruthy();
    await user.click(sheet.getByRole('radio', { name: /^Committed/ }));
    await waitFor(() =>
      expect(sheet.queryByRole('button', { name: /^Go to \.github\/workflows\/ci\.yml,/ })).toBeNull(),
    );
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

  test("the header count is read again when a turn's captured changes arrive after the turn ended", async () => {
    const { mock } = await openTask('t1');
    await screen.findByRole('button', { name: /^Open changes, 3 files$/ });
    const fetch = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    const reads = () =>
      fetch.mock.calls.filter(([input]) => String(input).includes('/api/sessions/t1/changes?scope=task')).length;
    // A shell command changed the files, so no file tool completed: the capture is the only sign the count is stale.
    const at = new Date().toISOString();
    mock.broadcast('turn_timing', {
      session_id: 't1',
      turn_timing: {
        id: 'late-capture',
        started_at: at,
        ended_at: at,
        state: 'completed',
        changes: { status: 'available', event_id: 'capture-1', files: 2, additions: 2, deletions: 0 },
      },
    });
    await waitFor(() => expect(reads()).toBe(1), { timeout: 3000 });
  });

  test('Set up git here reads Changes again at once, without waiting for a poll', async () => {
    const { user } = await openTask('t6');
    // The mock refuses while p2's Threads work; the service's answer is not what this checks.
    const init = vi.spyOn(api, 'gitInit').mockResolvedValue({} as Awaited<ReturnType<typeof api.gitInit>>);
    onTestFinished(() => init.mockRestore());
    const fetch = vi.spyOn(window, 'fetch');
    onTestFinished(() => fetch.mockRestore());
    const reads = () =>
      fetch.mock.calls.filter(([input]) => String(input).includes('/api/sessions/t6/changes?scope=task')).length;
    await user.click(await screen.findByRole('button', { name: 'Not a Git repository' }));
    await user.click(await screen.findByRole('button', { name: 'Set up git here' }));
    expect(init).toHaveBeenCalledWith('t6');
    await waitFor(() => expect(reads()).toBe(1));
  });

  test("Previous and Next step through the files in the list's order, and going back puts focus on the file's row", async () => {
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: /^Open changes, 3 files$/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    const paths = within(await sheet.findByRole('navigation', { name: 'Changed files' }))
      .getAllByRole('button')
      .map((b) => /^Go to (.*?), /.exec(b.getAttribute('aria-label') ?? '')?.[1] ?? '');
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
      scope: 'task',
      label: '',
      supported: true,
      counts: { task: 2, turn: 1, workspace: 3 },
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

  test('the open file shows its path as a reference, its row carries the whole path, and the header count wraps rather than clips', async () => {
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    // A row shows the name under its folder's head, with the whole path in the tip; the count wraps (css.test.ts).
    expect((await row(sheet, 'internal/vterm/redraw_test.go')).getAttribute('title')).toBe(
      'internal/vterm/redraw_test.go',
    );
    expect(sheet.getAllByText('internal/vterm/').length).toBeGreaterThan(0);
    expect(sheet.getByText(/^\d+ of \d+ viewed$/)).toBeTruthy();
    // Open, the path is whole: a file reference (css.test.ts).
    const card = await openFile(user, sheet, 'internal/vterm/redraw_test.go');
    expect(card.getByText('redraw_test.go').parentElement!.textContent).toBe('internal/vterm/redraw_test.go');
  });

  test("the open file's menu copies its path and reverts the whole file only once confirmed; the list comes back once it is gone", async () => {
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
      expect(
        ask.getByText(
          /^assets\/theme\.css goes back to how it was before this thread .*it\. Any other changes made to it are lost too\.$/,
        ),
      ).toBeTruthy();
      expect(revert).not.toHaveBeenCalled();
      await user.click(ask.getByRole('button', { name: 'Cancel' }));
      expect(revert).not.toHaveBeenCalled();
      menu = await openMenu(user, 'Actions for assets/theme.css');
      await user.click(menu.getByRole('menuitem', { name: 'Revert file…' }));
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Revert file' }));
      // The listed file's digest goes with it, so the service can refuse a file that changed since.
      await waitFor(() =>
        expect(revert).toHaveBeenCalledWith('t8', 'assets/theme.css', undefined, expect.stringMatching(/^\d+$/)),
      );
      await waitFor(() => expect(sheet.queryByRole('region', { name: 'assets/theme.css' })).toBeNull());
      // The list is back, and focus is on a row of it, not lost with the file.
      const list = await sheet.findByRole('navigation', { name: 'Changed files' });
      await waitFor(() => expect(list.contains(document.activeElement)).toBe(true));
    } finally {
      revert.mockRestore();
    }
  });

  test("a hunk's Revert puts back that change alone", async () => {
    const revert = vi.spyOn(api, 'revertChange');
    try {
      const { user } = await openTask('t8');
      await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
      const card = await openFile(
        user,
        within(await screen.findByRole('dialog', { name: 'Changes' })),
        'templates/post.html',
      );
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
    const patch =
      '--- a/templates/post.html\n+++ b/templates/post.html\n@@ -1,2 +1,2 @@\n-a\n+b\n c\n@@ -4,2 +4,2 @@\n-d\n+e\n f';
    const read = vi
      .spyOn(api, 'changeFile')
      .mockImplementation((id, scope, path, signal) =>
        path === 'templates/post.html'
          ? Promise.resolve({ path, additions: 2, deletions: 2, patch })
          : real(id, scope, path, signal),
      );
    try {
      const { user } = await openTask('t8');
      await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
      const card = await openFile(
        user,
        within(await screen.findByRole('dialog', { name: 'Changes' })),
        'templates/post.html',
      );
      expect(await card.findByText('Lines 1–2')).toBeTruthy();
      expect(card.getByText('1 unchanged line')).toBeTruthy();
    } finally {
      read.mockRestore();
    }
  });

  test("a deleted file's hunk bar names the lines it removed", async () => {
    const real = api.changeFile.bind(api);
    const patch = '--- a/templates/post.html\n+++ /dev/null\n@@ -1,3 +0,0 @@\n-a\n-b\n-c';
    const read = vi
      .spyOn(api, 'changeFile')
      .mockImplementation((id, scope, path, signal) =>
        path === 'templates/post.html'
          ? Promise.resolve({ path, additions: 0, deletions: 3, patch })
          : real(id, scope, path, signal),
      );
    try {
      const { user } = await openTask('t8');
      await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
      const card = await openFile(
        user,
        within(await screen.findByRole('dialog', { name: 'Changes' })),
        'templates/post.html',
      );
      expect(await card.findByText('Lines 1–3')).toBeTruthy();
    } finally {
      read.mockRestore();
    }
  });

  test("a turn's files part opens the same sheet on that turn's file, and focus comes back to it", async () => {
    // An ended turn without a captured change (the running turn has no end line): its edit of one file opens Changes.
    const state = mockData.seed();
    const t20 = state.tasks.find((t) => t.id === 't20')!;
    delete t20.turn_timings![0].changes;
    t20.items = t20.items.filter((item) => !item.tool?.path?.endsWith('redraw_test.go'));
    vi.spyOn(mockData, 'seed').mockReturnValue(state);
    onTestFinished(() => vi.restoreAllMocks());
    const { user } = await openTask('t20');
    // The files part of a turn's end line: "Changed 1 file", with "+52 −3" when its counts are known.
    const latest = screen.getAllByRole('button', { name: /^Changed \d+ files?(?: \+\d+ −\d+)?$/ }).at(-1)!;
    await user.click(latest);
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    // That file is open in the list's place.
    expect(await sheet.findByRole('region', { name: 'internal/vterm/redraw.go' })).toBeTruthy();
    expect(sheet.queryByRole('navigation', { name: 'Changed files' })).toBeNull();
    await user.click(sheet.getByRole('button', { name: 'Close changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Changes' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(latest));
  });

  test.each([1024, 1440])(
    'at %ipx, expanding Changes keeps the diff, draft and viewed marks through Escape',
    async (width) => {
      const before = window.innerWidth;
      onTestFinished(() => {
        window.innerWidth = before;
      });
      window.innerWidth = width;
      const { user } = await openTask('t1');
      const opener = await screen.findByRole('button', { name: /^Open changes/ });
      const conversation = screen.getByRole('region', { name: 'Conversation' });
      conversation.scrollTop = 91;
      await user.click(opener);
      const panel = await screen.findByRole(width === 1440 ? 'complementary' : 'dialog', { name: 'Changes' });
      const sheet = within(panel);
      const path = 'internal/vterm/redraw_test.go';
      const file = await openFile(user, sheet, path);
      await user.click(file.getByRole('checkbox', { name: 'Viewed ' + path }));
      await user.click((await file.findAllByRole('button', { name: /^Comment on line/ }))[0]);
      const draft = file.getByRole('textbox') as HTMLTextAreaElement;
      await user.type(draft, 'Keep this draft');
      const diff = draft.closest<HTMLElement>('.overflow-y-auto')!;
      diff.scrollTop = 57;
      await user.click(sheet.getByRole('button', { name: 'Expand changes' }));
      expect((await row(sheet, path)).getAttribute('aria-current')).toBe('true');
      expect(sheet.getByText('1 of 3 viewed')).toBeTruthy();
      if (width === 1440) {
        expect(conversation.closest('[inert]')).toBeTruthy();
        expect(document.querySelector('aside.rail-edge[inert]')).toBeTruthy();
      }
      await user.keyboard('{Escape}');
      expect(await sheet.findByRole('button', { name: 'Expand changes' })).toBeTruthy();
      expect(sheet.queryByRole('navigation', { name: 'Changed files' })).toBeNull();
      expect(file.getByRole('textbox')).toBe(draft);
      expect(draft.value).toBe('Keep this draft');
      expect(diff.scrollTop).toBe(57);
      expect(conversation.scrollTop).toBe(91);
      expect(conversation.closest('[inert]')).toBeNull();
      await user.click(file.getByRole('button', { name: 'Add comment' }));
      await user.click(sheet.getByRole('button', { name: 'Expand changes' }));
      await user.click(sheet.getByRole('button', { name: 'Previous file' }));
      expect((await row(sheet, path)).hasAttribute('aria-current')).toBe(false);
      await user.click(sheet.getByRole('button', { name: 'Next file' }));
      expect(await sheet.findByRole('region', { name: path })).toBeTruthy();
      await user.click(sheet.getByRole('button', { name: 'Back to thread' }));
      expect(sheet.getByRole('button', { name: 'Send 1 comment to the thread' })).toBeTruthy();
      await user.keyboard('{Escape}');
      await waitFor(() => expect(panel.isConnected).toBe(false));
      await waitFor(() => expect(document.activeElement).toBe(opener));
    },
  );

  test('the narrow Changes sheet has no expansion control', async () => {
    const before = window.innerWidth;
    onTestFinished(() => {
      window.innerWidth = before;
    });
    window.innerWidth = 390;
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    expect(sheet.queryByRole('button', { name: 'Expand changes' })).toBeNull();
    const viewed = await sheet.findByRole('checkbox', { name: 'Viewed internal/vterm/redraw_test.go' });
    await user.click(viewed);
    expect(document.activeElement).toBe(viewed);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Changes' })).toBeNull());
  });

  test("inline, Changes stays open for presses on the composer and the conversation's controls; a press on empty canvas closes it", async () => {
    const width = window.innerWidth;
    onTestFinished(() => {
      window.innerWidth = width;
    });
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
    localStorage.setItem(
      'uam.review.t1',
      JSON.stringify({
        viewed: {},
        comments: [{ id: 'c1', path: '.github/workflows/ci.yml', line: 1, side: 'new', code: 'x', body: 'Please fix' }],
      }),
    );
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
    const stored = JSON.parse(localStorage.getItem('uam.review.t1') ?? 'null') as {
      viewed: Record<string, string>;
      comments: unknown[];
    } | null;
    expect(Object.keys(stored?.viewed ?? {})).toHaveLength(1);
    expect(stored?.comments).toEqual([]);
  });

  test('review retries keep unsent comments and reuse the request ID only for the same message', async () => {
    const path = '.github/workflows/ci.yml';
    const comments = [
      { id: 'c1', path, line: 1, side: 'new', code: 'x', body: 'Please fix' },
      { id: 'c2', path, line: 2, side: 'new', code: 'y', body: 'Add a test' },
    ];
    const saved = JSON.stringify({ viewed: {}, comments });
    localStorage.setItem('uam.review.t1', saved);
    const prompt = vi
      .spyOn(api, 'prompt')
      .mockRejectedValueOnce(new Error('Connection lost'))
      .mockResolvedValueOnce({ request_id: 'r', status: 'rejected', time: '' })
      .mockResolvedValueOnce({ request_id: 's', status: 'queued', time: '' });
    onTestFinished(() => prompt.mockRestore());
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    const send = await sheet.findByRole('button', { name: 'Send 2 comments to the thread' });
    await user.click(send);
    await sheet.findByText(/Could not send the comments: Connection lost/);
    expect(localStorage.getItem('uam.review.t1')).toBe(saved);
    await user.click(send);
    await sheet.findByText('The thread did not take the comments.');
    expect(localStorage.getItem('uam.review.t1')).toBe(saved);
    const [first, retry] = prompt.mock.calls;
    expect(first[2]).toBeTruthy();
    expect(retry).toEqual(first);

    await user.click(sheet.getByRole('button', { name: `Remove comment on ${path} line 1` }));
    await user.click(sheet.getByRole('button', { name: 'Send 1 comment to the thread' }));
    await sheet.findByText(/Comments queued/);
    expect(prompt).toHaveBeenCalledTimes(3);
    const [thread, text, id, mode] = prompt.mock.calls[2];
    expect([thread, mode]).toEqual(['t1', 'queue']);
    expect(text).toContain('Add a test');
    expect(text).not.toContain('Please fix');
    expect(id).not.toBe(first[2]);
    expect(localStorage.getItem('uam.review.t1')).toBeNull();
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
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Open changes/ })).toBeNull());
    // Only the Project's own state shows the No Git warning, which a No Project folder never has.
    expect(screen.queryByRole('button', { name: 'Not a Git repository' })).toBeNull();
    // A finished turn's evidence still opens in Changes.
    await openTask('t20');
    expect(await screen.findByRole('button', { name: /^Open changes.+evidence available/ })).toBeTruthy();
  });

  test('a Thread whose worktree was removed still opens Changes, which says so', async () => {
    const reason =
      "This Thread's worktree was removed. It worked on branch uam/thread-ab12. Reopen the Thread and send a message to restore the worktree.";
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
    await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    expect(await sheet.findByText(reason)).toBeTruthy();
  });

  test('a file the service will not revert offers no revert and says why; a new file it reverts is deleted', async () => {
    const changes = vi.spyOn(api, 'changes').mockResolvedValue({
      scope: 'task',
      label: '',
      supported: true,
      counts: { task: 2, turn: 0, workspace: 2 },
      files: [
        { path: 'notes.txt', status: 'untracked', additions: 1, deletions: 0, digest: 'n1', no_revert: true },
        { path: 'src/new.ts', status: 'untracked', additions: 1, deletions: 0, digest: 'a1' },
      ],
    });
    const read = vi.spyOn(api, 'changeFile').mockImplementation((_id, _scope, path) =>
      Promise.resolve({
        path,
        status: 'added',
        additions: 1,
        deletions: 0,
        patch: `--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+x`,
      }),
    );
    onTestFinished(() => {
      changes.mockRestore();
      read.mockRestore();
    });
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    const card = await openFile(user, sheet, 'notes.txt');
    await card.findByText('x');
    expect(card.queryByRole('button', { name: 'Revert' })).toBeNull();
    const menu = await openMenu(user, 'Actions for notes.txt');
    expect(menu.getByRole('menuitem', { name: /Revert file/ }).getAttribute('aria-disabled')).toBe('true');
    expect(
      menu.getByText('In no commit and not created by this thread; reverting would remove content it did not write'),
    ).toBeTruthy();
    await user.keyboard('{Escape}');
    await user.click(sheet.getByRole('button', { name: 'All changed files' }));
    await openFile(user, sheet, 'src/new.ts');
    await user.click((await openMenu(user, 'Actions for src/new.ts')).getByRole('menuitem', { name: 'Revert file…' }));
    expect(within(await screen.findByRole('alertdialog')).getByText(/: the new file is deleted\./)).toBeTruthy();
  });

  test('the file viewer offers no Revert for a file the service will not revert', async () => {
    const path = 'internal/vterm/redraw_test.go';
    const real = api.changes.bind(api);
    const changes = vi.spyOn(api, 'changes').mockImplementation(async (...args: Parameters<typeof api.changes>) => {
      const out = await real(...args);
      return { ...out, files: out.files.map((f) => (f.path === path ? { ...f, no_revert: true } : f)) };
    });
    onTestFinished(() => changes.mockRestore());
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    const card = await openFile(user, sheet, path);
    await card.findByText(/func TestRedrawReplaysFocusEvents/);
    expect(card.queryByRole('button', { name: 'Revert' })).toBeNull();
    await user.click(card.getByRole('button', { name: `Open ${path}` }));
    const viewer = within(await screen.findByRole('dialog', { name: 'Preview redraw_test.go' }));
    expect(await viewer.findByText(/^Change 1 of \d+$/, {}, { timeout: 8000 })).toBeTruthy();
    expect(viewer.queryByRole('button', { name: 'Revert', exact: true })).toBeNull();
  });

  test("a refused revert's message names the file once", async () => {
    const changes = vi.spyOn(api, 'changes').mockResolvedValue({
      scope: 'task',
      label: '',
      supported: true,
      counts: { task: 1, turn: 0, workspace: 1 },
      files: [{ path: 'src/app.ts', status: 'modified', additions: 1, deletions: 0, digest: 'd1' }],
    });
    const refused = 'cannot revert src/app.ts: another thread in this folder also edited it';
    const revert = vi
      .spyOn(api, 'revertChange')
      .mockRejectedValueOnce(new Error(refused))
      .mockRejectedValueOnce(new Error('the file changed since this diff was read; refresh and try again'));
    onTestFinished(() => {
      changes.mockRestore();
      revert.mockRestore();
    });
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    await openFile(user, sheet, 'src/app.ts');
    const confirm = async () => {
      await user.click(
        (await openMenu(user, 'Actions for src/app.ts')).getByRole('menuitem', { name: 'Revert file…' }),
      );
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Revert file' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    };
    await confirm();
    expect(await sheet.findByText(refused)).toBeTruthy();
    expect(sheet.queryByText(/^Could not revert/)).toBeNull();
    // A message that does not name the file gets its name.
    await confirm();
    expect(
      await sheet.findByText(
        'Could not revert src/app.ts: the file changed since this diff was read; refresh and try again',
      ),
    ).toBeTruthy();
  });

  test("a committed rename's revert brings the old path back and deletes the new one", async () => {
    const changes = vi.spyOn(api, 'changes').mockResolvedValue({
      scope: 'task',
      label: '',
      supported: true,
      counts: { task: 1, turn: 0, workspace: 1 },
      files: [
        {
          path: 'docs/new.md',
          old_path: 'docs/old.md',
          status: 'renamed',
          committed: 'committed',
          additions: 0,
          deletions: 0,
          digest: 'r1',
        },
      ],
    });
    const revert = vi.spyOn(api, 'revertChange').mockResolvedValue(undefined);
    onTestFinished(() => {
      changes.mockRestore();
      revert.mockRestore();
    });
    const { user } = await openTask('t1');
    await user.click(await screen.findByRole('button', { name: /^Open changes/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    await openFile(user, sheet, 'docs/new.md');
    await user.click((await openMenu(user, 'Actions for docs/new.md')).getByRole('menuitem', { name: 'Revert file…' }));
    const ask = within(await screen.findByRole('alertdialog'));
    expect(
      ask.getByText(
        'docs/old.md comes back as it was before this thread committed or changed it, and docs/new.md is deleted. Any other changes made to them are lost too.',
      ),
    ).toBeTruthy();
    await user.click(ask.getByRole('button', { name: 'Revert file' }));
    await waitFor(() => expect(revert).toHaveBeenCalledWith('t1', 'docs/new.md', undefined, 'r1', 'docs/old.md'));
  });

  test('a project without Git offers no changes, and says why', async () => {
    const { user } = await openTask('t6');
    expect(screen.queryByRole('button', { name: /^Open changes/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Not a Git repository' }));
    expect(await screen.findByText(/is not in a Git repository/)).toBeTruthy();
  });

  test('inline, a panel replaced by another leaves at once; a plain close still slides it out first', async () => {
    const original = window.matchMedia.bind(window);
    const wide = vi
      .spyOn(window, 'matchMedia')
      .mockImplementation((query) =>
        query === '(min-width: 1280px)'
          ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
          : original(query),
      );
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
    const wide = vi
      .spyOn(window, 'matchMedia')
      .mockImplementation((query) =>
        query === '(min-width: 1280px)'
          ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
          : original(query),
      );
    const aside = (label: string) => document.querySelector(`aside[aria-label="${label}"]`);
    const overSettings = async (user: User, label: string) => {
      await user.click((await sidebar()).getByRole('button', { name: 'Settings' }));
      await screen.findByRole('heading', { level: 1, name: 'Settings' });
      await user.click(screen.getByRole('searchbox', { name: 'Find a setting' }));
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

describe('one working ring per place', () => {
  const rings = (root: ParentNode) => [...root.querySelectorAll('[data-spinner]')];
  // A subagent opens from the strip's sheet (the live rows left the transcript for the work column).
  const openSubagent = async (user: User, name: RegExp) => {
    const index = await openSubagentIndex(user);
    const all = index.queryByRole('button', { name: /^All \d/ });
    if (all && all.getAttribute('aria-pressed') !== 'true') await user.click(all);
    await user.click(index.getByRole('button', { name }));
    await user.click(await screen.findByRole('button', { name: 'Open as conversation' }));
  };

  test("while subagents run, only the live line's mark moves: the header, the strip's subagent blocks and the Changes dot are still", async () => {
    await openTask('t8');
    const pane = document.querySelector('main')!;
    const header = pane.querySelector('header')!;
    // The header: Working as a still label; the strip says how many run in a still block.
    expect(rings(header)).toHaveLength(0);
    expect(
      within(within(header).getByRole('group', { name: 'State: Working' }))
        .getByText('Working')
        .getAttribute('data-rung'),
    ).toBe('live');
    const strip = screen.getByRole('button', { name: /Subagents: 5, 1 failed, 3 running, 1 done/ });
    expect(strip.querySelector<HTMLElement>('[title="3 running"]')!.dataset.tone).toBe('accent');
    expect(rings(strip)).toHaveLength(0);
    // Their `task` calls are no step at the foot in Compact (the live set shows them), so the conversation does not turn.
    expect(rings(screen.getByRole('region', { name: 'Conversation' }))).toHaveLength(0);
    // Changed files keep a steady amber dot (once the changes load), and the status line's dot is still: nothing in the pane pulses.
    await waitFor(() =>
      expect(document.getElementById('changes-link')!.querySelector('[data-tone="warning"]')).not.toBeNull(),
    );
    // t8 waits on the model: the live line breathes (or, once the wait passes its threshold, holds a still clock), and nothing in the pane turns.
    expect(rings(pane)).toHaveLength(0);
    expect(screen.getByText(/^Waiting for the model, /, { selector: '.sr-only' })).toBeTruthy();
    expect(pane.querySelectorAll('[data-breathing-dot]').length).toBeLessThanOrEqual(1);
  });

  test('a running subagent\'s step turns no ring: its running call carries the step dots, its thought streams unlabelled; its bar says "Running"', async () => {
    const { user } = await openTask('t8');
    await openSubagent(user, /^Survey templates for missing alt text and labels, running/);
    const transcript = await screen.findByRole('region', {
      name: 'Transcript of Survey templates for missing alt text and labels',
    });
    const bar = screen.getByRole('group', { name: /^State: / });
    expect(bar.getAttribute('aria-label')).toBe('State: Running');
    expect(within(bar).getByText('Running')).toBeTruthy();
    // First its bash call is the step: the step dots, never a ring (the strip's live line has the one ring).
    expect(rings(transcript)).toHaveLength(0);
    expect(rings(bar)).toHaveLength(0);
    expect(transcript.querySelectorAll('[data-step-mark]').length).toBeLessThanOrEqual(1);
    // Its live line ("Working") is the one mark at its foot, through its calls and the thought the mock streams: no
    // "Thinking…" label, no second mark.
    await waitFor(() => expect(transcript.querySelector('[data-live-line] [data-step-mark]')).not.toBeNull());
    expect(transcript.querySelectorAll('[data-step-mark]')).toHaveLength(1);
    expect(within(transcript).queryByText('Thinking…')).toBeNull();
  });
  test("between steps a subagent's foot is its live line: Working, no filler verb, no ring", async () => {
    const { user } = await openTask('t8');
    await openSubagent(user, /^Verify store callers, running/);
    const transcript = await screen.findByRole('region', { name: /^Transcript of / });
    await waitFor(() => expect(transcript.querySelector('[data-live-line]')?.textContent).toMatch(/^Working/));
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
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
      this: HTMLElement,
    ) {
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
