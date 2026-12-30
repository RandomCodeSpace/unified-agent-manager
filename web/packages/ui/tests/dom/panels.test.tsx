import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import * as mockData from '../../src/mock/data';
import {
  composer,
  openChanges,
  openMenu,
  openSubagentIndex,
  openSubmenu,
  openTask,
  openWork,
  sidebar,
  wide,
  type User,
  checked,
  wordsOf,
} from './render';
import { joinedWords } from './look';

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
  type Sheet = ReturnType<typeof within>;
  const row = (path: string) =>
    waitFor(() => {
      const found = document.querySelector<HTMLElement>(`button[data-change-file="${CSS.escape(path)}"]`);
      expect(found).not.toBeNull();
      return found!;
    });
  /** Opens one changed file from the list. */
  const openFile = async (user: User, sheet: Sheet, path: string) => {
    await user.click(await row(path));
    return within(await sheet.findByRole('region', { name: path }));
  };

  test("the header count opens the Thread's changes as a list of files, and a file opens with its diff", async () => {
    const { user } = await openTask('t1');
    await openChanges(user, /^Changes .*3 files\. Show them$/);
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    expect(await sheet.findByText(/^3 files/)).toBeTruthy();
    // Only this Thread's changes: no scopes to pick, no commit form; the one choice narrows them by commit state.
    expect(sheet.getAllByRole('radio').map(wordsOf)).toEqual(['All 3', 'Not committed 2', 'Committed 1']);
    expect(sheet.getByRole('radiogroup', { name: 'Show files' }).hasAttribute('data-wide')).toBe(true);
    expect(sheet.queryByRole('region', { name: 'Commit' })).toBeNull();
    expect(sheet.getByRole('navigation', { name: 'Changed files' })).toBeTruthy();
    await user.click(sheet.getByRole('radio', { name: /^Committed/ }));
    await waitFor(() =>
      expect(sheet.queryByRole('button', { name: /^ci\.yml .*in \.github\/workflows\/$/ })).toBeNull(),
    );
    expect(await row('internal/vterm/redraw_test.go')).toBeTruthy();
    expect(sheet.getByText('test(vterm): replay focus events on redraw')).toBeTruthy();
    await user.click(sheet.getByRole('radio', { name: /^All/ }));
    expect(sheet.getAllByText('CI workflow').length).toBeGreaterThan(0);
    // A change is always open under the list: the first file's, until another is chosen.
    expect(await sheet.findByRole('region', { name: '.github/workflows/ci.yml' })).toBeTruthy();
    expect(sheet.queryByText(/func TestRedrawReplaysFocusEvents/)).toBeNull();
    const file = await openFile(user, sheet, 'internal/vterm/redraw_test.go');
    expect((await row('internal/vterm/redraw_test.go')).closest('.nd-row')?.getAttribute('data-chosen')).toBe('quiet');
    expect(await file.findByText(/func TestRedrawReplaysFocusEvents/)).toBeTruthy();
    expect(sheet.getByRole('navigation', { name: 'Changed files' })).toBeTruthy();
    await user.click(await sheet.findByRole('button', { name: 'Refresh' }));
    expect(await row('internal/vterm/redraw_test.go')).toBeTruthy();
    await user.click(sheet.getByRole('button', { name: 'Close changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Changes' })).toBeNull());
  });

  test("the header count is read again when a turn's captured changes arrive after the turn ended", async () => {
    const { mock } = await openTask('t1');
    await screen.findByRole('button', { name: /^Changes, .*3 files/ });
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

  test("Previous and Next step through the files in the list's order, and going back puts focus on the file's row", async () => {
    const { user } = await openTask('t1');
    await openChanges(user, /^Changes .*3 files\. Show them$/);
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    const paths = within(await sheet.findByRole('navigation', { name: 'Changed files' }))
      .getAllByRole('button')
      .map((b) => b.dataset.changeFile!);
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
    // The list above follows: the open file's row is the current one.
    expect((await row(paths[2])).getAttribute('aria-current')).toBe('true');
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
    await openChanges(user, /^Changes .*Show them$/);
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    expect(await sheet.findByText(/^2 files/)).toBeTruthy();
    expect(within(await row('data/regions.json')).getByText('Session tracking')).toBeTruthy();
    expect(within(await row('src/app.ts')).queryByText('Session tracking')).toBeNull();
    // The folder's other files wait behind one line, and none of them opens.
    const others = within(sheet.getByRole('region', { name: 'Also changed in this folder' }));
    expect(others.queryByText('notes.txt')).toBeNull();
    await user.click(others.getByRole('button', { name: '1 other changed file in this folder, not by this thread' }));
    expect(others.getByText('notes.txt')).toBeTruthy();
    expect(others.getAllByRole('button')).toHaveLength(1);
    expect(sheet.queryByRole('button', { name: /^notes\.txt/ })).toBeNull();
    await openFile(user, sheet, 'data/regions.json');
    const menu = await openMenu(user, 'Actions for data/regions.json');
    expect(menu.getByRole('menuitem', { name: /Revert file/ }).getAttribute('aria-disabled')).toBe('true');
    expect(menu.getByText('Recorded by session tracking; revert is only offered for edit-tool changes')).toBeTruthy();
  });

  test('the open file shows its whole path, its row carries it too, and the head counts the viewed files once there is one', async () => {
    const { user } = await openTask('t1');
    await openChanges(user, /^Changes .*Show them$/);
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    // A row shows the name under its folder's head, with the whole path in the tip; the count stays on one line (css.test.ts).
    expect((await row('internal/vterm/redraw_test.go')).getAttribute('title')).toBe('internal/vterm/redraw_test.go');
    expect(sheet.getAllByText('internal/vterm/').length).toBeGreaterThan(0);
    expect(sheet.queryByText(/viewed$/)).toBeNull();
    await user.click(sheet.getByRole('checkbox', { name: 'Viewed internal/vterm/redraw_test.go' }));
    expect(sheet.getByText(/^1 of \d+ viewed$/)).toBeTruthy();
    // Open, the path is whole (css.test.ts).
    await openFile(user, sheet, 'internal/vterm/redraw_test.go');
    const open = sheet.getByRole('region', { name: 'internal/vterm/redraw_test.go' });
    // The head has the path in full, as one piece that no translation touches: a narrow one cuts only what the eye sees.
    const path = within(open).getByText('internal/vterm/redraw_test.go').closest('[translate="no"]');
    expect(path?.getAttribute('title')).toBe('internal/vterm/redraw_test.go');
  });

  test("the open file's menu copies its path and reverts the whole file only once confirmed; the list comes back once it is gone", async () => {
    const revert = vi.spyOn(api, 'revertChange');
    try {
      const { user } = await openTask('t8');
      await openChanges(user, /^Changes .*2 files\. Show them$/);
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
      // The list stays, and the first file left opens in its place.
      expect(await sheet.findByRole('navigation', { name: 'Changed files' })).toBeTruthy();
      expect(await sheet.findByRole('region', { name: 'templates/post.html' })).toBeTruthy();
    } finally {
      revert.mockRestore();
    }
  });

  test("a hunk's Revert puts back that change alone", async () => {
    const revert = vi.spyOn(api, 'revertChange');
    try {
      const { user } = await openTask('t8');
      await openChanges(user, /^Changes .*Show them$/);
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
      await openChanges(user, /^Changes .*Show them$/);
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
      await openChanges(user, /^Changes .*Show them$/);
      const card = await openFile(
        user,
        within(await screen.findByRole('dialog', { name: 'Changes' })),
        'templates/post.html',
      );
      expect(await card.findByText('Removed lines 1–3')).toBeTruthy();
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
    // The files part of a turn's end line: "1 file", with "52 added, 3 removed" when its counts are known.
    const latest = screen.getAllByRole('button', { name: /^\d+ files?(?: \d+ added(?:, \d+ removed)?)?$/ }).at(-1)!;
    await user.click(latest);
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    // That file is open under the list.
    expect(await sheet.findByRole('region', { name: 'internal/vterm/redraw.go' })).toBeTruthy();
    expect(sheet.getByRole('navigation', { name: 'Changed files' })).toBeTruthy();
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
      // Wide, the work column's head opens Changes; at 1024px the count line's Changes opens the column's sheet first.
      const conversation = screen.getByRole('region', { name: 'Conversation' });
      conversation.scrollTop = 91;
      await openChanges(user);
      const opener =
        width === 1440
          ? screen.getByRole('button', { name: /^Changes .*Show them$/, hidden: true })
          : document.getElementById('changes-link')!;
      const panel = await screen.findByRole(width === 1440 ? 'complementary' : 'dialog', { name: 'Changes' });
      const sheet = within(panel);
      const path = 'internal/vterm/redraw_test.go';
      const file = await openFile(user, sheet, path);
      await user.click(file.getByRole('checkbox', { name: 'Viewed ' + path }));
      await user.click((await file.findAllByRole('button', { name: /^Comment on line/ }))[0]);
      const draft = file.getByRole('textbox') as HTMLTextAreaElement;
      // Unsent text, also without the focus: an update does not load the page anew over it.
      // The mark an update waits for (lib/useMeta): the empty one.
      expect(document.querySelector('[data-draft=""]')).toBeNull();
      await user.type(draft, 'Keep this draft');
      expect(document.querySelector('[data-draft=""]')?.contains(draft)).toBe(true);
      const diff = draft.closest<HTMLElement>('.nd-diff-view')!;
      diff.scrollTop = 57;
      await user.click(sheet.getByRole('button', { name: 'Expand changes' }));
      expect((await row(path)).getAttribute('aria-current')).toBe('true');
      expect(sheet.getByText('1 of 3 viewed')).toBeTruthy();
      // Esc is named by the control that does the same: beside the thread first, then Close.
      expect(sheet.getByRole('button', { name: 'Show beside the thread, Esc' }).textContent?.trim()).toBe(
        'Show beside the thread Esc',
      );
      expect(sheet.getByRole('button', { name: 'Close changes' }).title).toBe('Close changes');
      // The sidebar's list of threads, which the expanded panel covers too.
      const threads = () => document.querySelector('nav[aria-label="Threads"]')!.closest('[inert]');
      if (width === 1440) {
        expect(conversation.closest('[inert]')).toBeTruthy();
        expect(threads()).toBeTruthy();
      }
      await user.keyboard('{Escape}');
      expect(await sheet.findByRole('button', { name: 'Expand changes' })).toBeTruthy();
      expect(sheet.getByRole('button', { name: 'Close changes' }).title).toBe('Close changes (Esc)');
      // Back from expanded, the list is above the change again.
      expect(sheet.getByRole('navigation', { name: 'Changed files' })).toBeTruthy();
      expect(file.getByRole('textbox')).toBe(draft);
      expect(draft.value).toBe('Keep this draft');
      expect(diff.scrollTop).toBe(57);
      expect(conversation.scrollTop).toBe(91);
      // Beside the thread again; in the narrow window the panel stays over the page, which takes no input.
      expect(conversation.closest('[inert]') !== null).toBe(width === 1024);
      if (width === 1440) expect(threads()).toBeNull();
      await user.click(
        within(draft.closest<HTMLElement>('.nd-diff-comment')!).getByRole('button', { name: 'Add comment' }),
      );
      await user.click(sheet.getByRole('button', { name: 'Expand changes' }));
      await user.click(sheet.getByRole('button', { name: 'Previous file' }));
      expect((await row(path)).hasAttribute('aria-current')).toBe(false);
      await user.click(sheet.getByRole('button', { name: 'Next file' }));
      expect(await sheet.findByRole('region', { name: path })).toBeTruthy();
      await user.click(sheet.getByRole('button', { name: 'Show beside the thread, Esc' }));
      expect(sheet.getByRole('button', { name: 'Send 1 comment to the thread' })).toBeTruthy();
      await user.keyboard('{Escape}');
      await waitFor(() =>
        expect(screen.queryByRole(width === 1440 ? 'complementary' : 'dialog', { name: 'Changes' })).toBeNull(),
      );
      await waitFor(() => expect(document.activeElement).toBe(opener));
    },
  );

  test("in a low window Changes opens expanded; the owner's own choice there holds, closing is none", async () => {
    wide();
    const original = window.matchMedia.bind(window);
    const media = vi
      .spyOn(window, 'matchMedia')
      .mockImplementation((query) =>
        query === '(height < 700px)'
          ? ({ matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList)
          : original(query),
      );
    onTestFinished(() => media.mockRestore());
    const { user } = await openTask('t1');
    const open = async () => {
      await openChanges(user);
      return within(await screen.findByRole('complementary', { name: 'Changes' }));
    };
    const close = async (sheet: Awaited<ReturnType<typeof open>>) => {
      await user.click(sheet.getByRole('button', { name: 'Close changes' }));
      await waitFor(() => expect(screen.queryByRole('complementary', { name: 'Changes' })).toBeNull());
    };
    let sheet = await open();
    expect(sheet.getByRole('button', { name: 'Show beside the thread, Esc' })).toBeTruthy();
    await close(sheet);
    sheet = await open();
    await user.click(sheet.getByRole('button', { name: 'Show beside the thread, Esc' }));
    expect(sheet.getByRole('button', { name: 'Expand changes' })).toBeTruthy();
    await close(sheet);
    sheet = await open();
    expect(sheet.getByRole('button', { name: 'Expand changes' })).toBeTruthy();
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
    await openChanges(user, /^Changes .*Show them$/);
    const panel = () => document.querySelector('aside[aria-label="Changes"]:not([inert]) > :not([inert])');
    await waitFor(() => expect(panel()).not.toBeNull());
    await user.click(composer());
    const conversation = screen.getByRole('region', { name: 'Conversation' });
    await user.click(conversation.querySelector('button[aria-expanded="false"]')!);
    expect(panel()).not.toBeNull();
    // A press on the rail of the owner's messages (Nodaic's `MessageRail`, a slider in the conversation) is for it.
    const rail = document.createElement('div');
    rail.setAttribute('role', 'slider');
    conversation.append(rail);
    await user.click(rail);
    expect(panel()).not.toBeNull();
    rail.remove();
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
    await openChanges(user, /^Changes .*Show them$/);
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    const send = await sheet.findByRole('button', { name: 'Send 1 comment to the thread' });
    const commented = sheet.getByRole('button', { name: /^ci\.yml .* 1 comment / });
    expect(joinedWords(commented)).toEqual([]);
    const box = (await sheet.findAllByRole('checkbox', { name: /^Viewed / }))[0];
    fireEvent.click(send);
    fireEvent.click(box); // while the send is in flight
    expect(checked(box)).toBe('true');
    await sheet.findByText(/Comments (sent|queued)/);
    expect(checked(box)).toBe('true');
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
    await openChanges(user, /^Changes .*Show them$/);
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
    const work = await openWork(user, /^Links\b/);
    await user.click(await work.findByRole('button', { name: /^Checks: result unknown .*Show the evidence$/ }));
    expect(await screen.findByRole('dialog', { name: 'Changes' })).toBeTruthy();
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
    await openChanges(user, /^Changes .*Show them$/);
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
    await openChanges(user, /^Changes .*Show them$/);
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
    await openChanges(user, /^Changes .*Show them$/);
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
    await openChanges(user, /^Changes .*Show them$/);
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
    expect(screen.queryByRole('button', { name: /^Changes .*Show them$/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Not a Git repository' }));
    expect(await screen.findByText(/is not in a Git repository/)).toBeTruthy();
  });

  test('inline, a panel replaced by another leaves at once; with the work column closed a plain close still slides it out first', async () => {
    wide();
    localStorage.setItem('uam.workColumn', 'false');
    // With less motion (UAM's default) a panel goes at once.
    localStorage.setItem('uam.motion', 'on');
    // One behind another is still there, not drawn.
    const aside = (label: string) =>
      document.querySelector(`aside[aria-label="${label}"]:not([style*="display: none"])`);
    const { user } = await openTask('t3');
    const menuItem = async (name: RegExp | string) =>
      user.click((await openMenu(user, 'Thread actions')).getByRole('menuitem', { name }));
    // A lazy panel's first opening lets the outgoing one slide out while it loads: Changes has opened once first.
    await menuItem('Changes');
    await waitFor(() => expect(aside('Changes')).toBeTruthy());
    await user.click(screen.getByRole('button', { name: 'Close changes' }));
    await waitFor(() => expect(aside('Changes')).toBeNull());
    await user.click(composer());
    await user.type(composer(), '/context');
    await within(await screen.findByRole('listbox', { name: 'Commands' })).findByRole('option', { name: /^\/context/ });
    await user.keyboard('{Enter}{Enter}');
    await waitFor(() => expect(aside('Command output')).toBeTruthy());
    await menuItem('Changes');
    expect(aside('Command output')).toBeNull();
    await waitFor(() => expect(aside('Changes')).toBeTruthy());
    await user.click(screen.getByRole('button', { name: 'Close all tabs' }));
    expect(aside('Changes')).toBeTruthy();
    await waitFor(() => expect(aside('Changes')).toBeNull());
  });

  test('inline, a panel takes the focus that its opener loses, and gives it back as it closes', async () => {
    wide();
    const { user } = await openTask('t-chart');
    // From the menu, whose item is gone by then.
    await user.click((await openMenu(user, 'Thread actions')).getByRole('menuitem', { name: 'Changes' }));
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Close changes'));
    // The panel's title is a heading, as the ones of its files are under it.
    expect(
      within(document.querySelector<HTMLElement>('aside[aria-label="Changes"]')!).getByRole('heading', { level: 2 })
        .textContent,
    ).toBe('Changes');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Thread actions'));
  });

  test('inline, a panel opened from the work column, which it hides, has the focus while it is open', async () => {
    wide();
    withPages('t3');
    const { user } = await openTask('t3');
    (await screen.findByRole('button', { name: 'Published pages 2' })).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Close published pages'));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.querySelector('aside[aria-label="Published pages"]')).toBeNull());
    await waitFor(() =>
      expect(
        document.activeElement?.getAttribute('aria-label') ??
          document.activeElement?.textContent.replaceAll(/\s+/g, ' ').trim(),
      ).toMatch(/^(Published pages 2|Thread actions)$/),
    );
  });

  test('inline, a side panel stands back from Esc while Settings covers the Thread; the next Esc closes it', async () => {
    wide();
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
    withPages('t-chart');
    const { user } = await openTask('t-chart');
    await user.click(await screen.findByRole('button', { name: 'Published pages 2' }));
    await waitFor(() => expect(aside('Published pages')).toBeTruthy());
    await overSettings(user, 'Published pages');
    await user.click((await openMenu(user, 'Thread actions')).getByRole('menuitem', { name: /^Changes/ }));
    await waitFor(() => expect(aside('Changes')).toBeTruthy());
    await overSettings(user, 'Changes');
  });
});

describe('one working ring per place', () => {
  const rings = (root: ParentNode) => [...root.querySelectorAll('.nd-spinner:not([data-kind="dots"])')];
  /** The step dots: UAM's mark, and the dots of a Nodaic line. */
  const DOTS = '[data-step-mark], .nd-spinner[data-kind="dots"]';
  // A subagent opens from the strip's sheet (the live rows left the transcript for the work column).
  const openSubagent = async (user: User, name: RegExp) => {
    const index = await openSubagentIndex(user);
    const all = index.queryByRole('button', { name: /^All \d/ });
    if (all && all.getAttribute('aria-pressed') !== 'true') await user.click(all);
    await user.click(index.getByRole('button', { name }));
    await user.click(await screen.findByRole('button', { name: 'Open as conversation' }));
  };

  test("while subagents run, only the live line's mark moves: the header, their rows and the count line are still", async () => {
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
    // The count line says how many run in plain words.
    const count = screen.getByRole('button', { name: /^Agents, 3 running\. Show them$/ });
    expect(rings(count)).toHaveLength(0);
    // Their `task` calls are no step at the foot in Compact (the live set shows them), so the conversation does not turn.
    expect(rings(screen.getByRole('region', { name: 'Conversation' }))).toHaveLength(0);
    // Nothing in the pane turns.
    expect(rings(pane)).toHaveLength(0);
    expect(pane.querySelectorAll('[data-breathing-dot]').length).toBeLessThanOrEqual(1);
  });

  test('a running subagent\'s step turns no ring: its running call carries the step dots, its thought streams unlabelled; its bar says "Running"', async () => {
    const { user } = await openTask('t8');
    await openSubagent(user, /^Survey templates for missing alt text and labels .*, running/);
    const transcript = await screen.findByRole('region', {
      name: 'Transcript of Survey templates for missing alt text and labels',
    });
    const bar = screen.getByRole('group', { name: /^State: / });
    expect(bar.getAttribute('aria-label')).toBe('State: Running');
    expect(within(bar).getByText('Running')).toBeTruthy();
    // First its bash call is the step: the step dots, never a ring (the strip's live line has the one ring).
    expect(rings(transcript)).toHaveLength(0);
    expect(rings(bar)).toHaveLength(0);
    expect(transcript.querySelectorAll(DOTS).length).toBeLessThanOrEqual(1);
    // Its live line ("Working") is the one mark at its foot, through its calls and the thought the mock streams: no
    // "Thinking…" label, no second mark.
    await waitFor(() => expect(transcript.querySelector('[data-live-line] .nd-spinner')).not.toBeNull());
    expect(transcript.querySelectorAll(DOTS)).toHaveLength(1);
    expect(within(transcript).queryByText('Thinking…')).toBeNull();
  });
  test("a subagent's foot is its live line, its step in the words of its row in Agents: no filler verb, no ring", async () => {
    const { user } = await openTask('t8');
    await openSubagent(user, /^Verify store callers .*, running/);
    const transcript = await screen.findByRole('region', { name: /^Transcript of / });
    await waitFor(() =>
      expect(transcript.querySelector('[data-live-line]')?.textContent).toMatch(/^Reading Read file \d of 3/),
    );
    expect(within(transcript).queryByText(/…$/, { ignore: '.sr-only, textarea, input' })).toBeNull();
    expect(rings(transcript)).toHaveLength(0);
  });
  test("a running background command's row has its time and its Stop, with no chip, dot or ring", async () => {
    wide();
    await openTask('t1');
    const row = (
      await screen.findByRole('button', { name: /^Repeat the redraw tests .*background command, running/ })
    ).closest('li')!;
    expect(row.querySelector('[data-tone]:not(button)')).toBeNull();
    expect(rings(row)).toHaveLength(0);
    expect(within(row).getByRole('button', { name: 'Stop background command: Repeat the redraw tests' })).toBeTruthy();
  });
});

describe('the Task header', () => {
  test('the menu opens the newest open merge request on the web; the published pages are in the work column, and in the menu only where that has no place', async () => {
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
    await screen.findByRole('link', { name: 'Merge request !6 Open' });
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
    expect(menu.queryByRole('menuitem', { name: /^Published pages/ })).toBeNull();
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Work column' }));
    await user.click(await screen.findByRole('button', { name: 'Published pages 2' }));
    expect(await screen.findByRole('complementary', { name: 'Published pages' })).toBeTruthy();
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
    expect((await within(header).findByRole('button', { name: 'Work column' })).getAttribute('aria-expanded')).toBe(
      'true',
    );
    const menu = await openMenu(user, 'Thread actions');
    expect(menu.getByRole('menuitem', { name: /^Changes/ })).toBeTruthy();
    expect(
      (await openSubmenu(user, 'Open on the web')).getByRole('menuitem', { name: /^Branch feat\/\S+$/ }),
    ).toBeTruthy();
    await user.keyboard('{Escape}{Escape}');
  });

  test('the branch alone opens no work column', async () => {
    wide();
    await openTask('t17');
    expect(screen.queryByRole('button', { name: 'Work column' })).toBeNull();
    expect(document.querySelector('[data-work-column]')).toBeNull();
  });

  test('the column button closes and opens the work column, and the choice is kept for this browser', async () => {
    wide();
    const { user } = await openTask('t1');
    const toggle = await screen.findByRole('button', { name: 'Work column' });
    expect(columnShown()).toBe(true);
    // Open, the column holds the counts: the count line does not repeat them.
    expect(screen.queryByRole('button', { name: /^Changes, .*Show them$/ })).toBeNull();
    await user.click(toggle);
    expect(document.querySelector('[data-work-column]')).toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(localStorage.getItem('uam.workColumn')).toBe('false');
    // Closed, the count line opens it again at a section.
    await user.click(await screen.findByRole('button', { name: /^Changes, .*Show them$/ }));
    await waitFor(() => expect(columnShown()).toBe(true));
    expect(localStorage.getItem('uam.workColumn')).toBe('true');
    expect(screen.queryByRole('button', { name: /^Changes, .*Show them$/ })).toBeNull();
  });

  test("a panel takes the work column's place at about half of the pane; closing it brings the column back", async () => {
    wide();
    const { user } = await openTask('t1');
    await openChanges(user, /^Changes .*Show them$/);
    const panel = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('aside[aria-label="Changes"]');
      expect(el).not.toBeNull();
      return el!;
    });
    expect(columnShown()).toBe(false);
    // While the panel covers the column, the count line keeps the counts.
    expect(screen.getByRole('button', { name: /^Changes, .*Show them$/ })).toBeTruthy();
    // Beside the conversation, at the width of the style sheet: 52% of the pane.
    expect(panel.parentElement!.getAttribute('data-place')).toBe('beside');
    expect(panel.parentElement!.style.getPropertyValue('--nd-size')).toBe('');
    await user.click(screen.getByRole('button', { name: 'Close changes' }));
    // The column comes back at once, the panel takes no input as it leaves, and the head that opened it has the focus.
    expect(panel.closest('[inert]')).not.toBeNull();
    expect(columnShown()).toBe(true);
    await waitFor(() => expect(panel.parentElement!.hidden).toBe(true));
    await waitFor(() => expect(document.activeElement?.textContent.trim()).toMatch(/^Changes .*Show them$/));
  });
});
