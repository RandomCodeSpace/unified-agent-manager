// Settings → Projects and worktrees (src/mock/worktrees.ts): the disk, the Thread worktrees largest first, and the removal log.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, ApiError, type Worktrees } from '../../src/api';
import { ApiContext } from '../../src/ApiContext';
import { AppProvider, type AppContextValue } from '../../src/components/common';
import { TaskList } from '../../src/components/taskActions';
import { WorktreesPage } from '../../src/components/settings/worktrees';
import { seed } from '../../src/mock/data';
import type { User } from './render';
import { openSettings, pageRow, setting, toList, toPage } from './settings-page';

afterEach(() => vi.restoreAllMocks());

async function openWorktrees(query = '') {
  const rendered = await openSettings('Projects and worktrees', query);
  const list = within(await screen.findByRole('list', { name: 'Worktrees' }));
  return { ...rendered, list };
}

/** The list of the other tab. */
async function toBranches(user: User) {
  await toList(user, 'Branches');
  return within(await screen.findByRole('list', { name: 'Branches without a worktree' }));
}

const rowOf = (list: ReturnType<typeof within>, thread: RegExp) =>
  within(list.getAllByRole('listitem').find((li) => thread.test(li.textContent ?? ''))!);

describe('Settings → Projects and worktrees', () => {
  test('shows the disk, the worktrees largest first with what is not saved, and what settling removed', async () => {
    const { user, page, list } = await openWorktrees();
    expect(page.getByText('64 GB of 387 GB free')).toBeTruthy();
    expect(page.getByText('Together 5.4 GB')).toBeTruthy();
    expect(page.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Worktrees4', 'Branches3', 'Removed2']);
    const rows = list.getAllByRole('listitem').map((li) => li.textContent);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatch(
      /Fix re-attach redraw regression.*uam\/fix-reattach-redraw.*2 files not committed.*3 commits not pushed.*1\.9 GB/,
    );
    expect(rows[1]).toMatch(/Doctor: add terminal line.*All saved.*1\.7 GB/);
    expect(rows[2]).toMatch(/Pin GitHub Actions to Node 24.*archived/);
    expect(rows[3]).toMatch(/412 MB/);
    expect((await toBranches(user)).getAllByRole('listitem')).toHaveLength(3);
    await toList(user, 'Removed');
    const removed = within(page.getByRole('list', { name: 'Removed on settling' }));
    expect(removed.getAllByRole('listitem')[0].textContent).toMatch(
      /Drop the vterm build tag from CI.*uam\/drop-vterm-build-tag.*1\.6 GB freed/,
    );
    expect(removed.getAllByRole('listitem')[0].textContent).not.toMatch(/branch removed/);
    // A Thread settled because its branch was merged: the row says the branch went too.
    expect(removed.getAllByRole('listitem')[1].textContent).toMatch(
      /Add an RSS link to the footer.*uam\/rss-footer-link.*merged, branch removed/,
    );
    expect(page.queryByText(/Only .* free/)).toBeNull();
  });

  test('Remove takes a saved worktree at once, and its row says what was freed at its old place', async () => {
    const { user, list } = await openWorktrees();
    await user.click(list.getByRole('button', { name: 'Remove worktree uam/doctor-terminal-line' }));
    const gone = await list.findByText('Removed, 1.7 GB freed. The branch stays.');
    expect(list.getAllByRole('listitem').indexOf(gone.closest('li')!)).toBe(1);
    expect(list.queryByRole('button', { name: 'Remove worktree uam/doctor-terminal-line' })).toBeNull();
  });

  test('a worktree with changes asks in its row, names the files, and Cancel stands where Remove was', async () => {
    const { user, list } = await openWorktrees();
    const row = () => rowOf(list, /Fix re-attach/);
    await user.click(row().getByRole('button', { name: 'Remove worktree uam/fix-reattach-redraw' }));
    expect(await row().findByText('2 files are not committed. They will be lost:')).toBeTruthy();
    // The files by name, and what stays.
    const files = row().getAllByRole('listitem');
    expect(files).toHaveLength(2);
    expect(row().getByText(/^The branch stays, with its 3 commits that are not pushed\./)).toBeTruthy();
    expect(row().queryByRole('button', { name: 'Remove worktree uam/fix-reattach-redraw' })).toBeNull();
    await user.click(row().getByRole('button', { name: /^Cancel/ }));
    expect(row().queryByText(/will be lost/)).toBeNull();

    await user.click(row().getByRole('button', { name: 'Remove worktree uam/fix-reattach-redraw' }));
    await user.click(await row().findByRole('button', { name: 'Remove and lose 2 files' }));
    expect(await list.findByText('Removed, 1.9 GB freed. The branch stays.')).toBeTruthy();
  });

  test('a worktree whose files UAM could not read says so, and goes only after the question says it too', async () => {
    const { user, list } = await openWorktrees('?worktree=unread');
    const remove = vi.spyOn(api, 'removeWorktree');
    const row = () => rowOf(list, /Doctor/);
    expect(row().getByText('Its files could not be read')).toBeTruthy();
    expect(row().queryByText('All saved')).toBeNull();
    await user.click(row().getByRole('button', { name: 'Remove worktree uam/doctor-terminal-line' }));
    expect(
      await row().findByText(/^UAM could not read which files are not committed\. They will be lost\./),
    ).toBeTruthy();
    expect(remove.mock.calls.map(([, force]) => force)).toEqual([false]);
    await user.click(row().getByRole('button', { name: 'Remove' }));
    expect(await list.findByText(/^Removed, .* freed\. The branch stays\.$/)).toBeTruthy();
    expect(remove.mock.calls.map(([, force]) => force)).toEqual([false, true]);
  });

  test('files that the service could not read all are "at least" so many; with none read, the question says that', async () => {
    const remove = vi.spyOn(api, 'removeWorktree');
    const { user, list } = await openWorktrees();
    const row = () => rowOf(list, /Fix re-attach/);
    for (const [uncommitted, title, label] of [
      [
        { total: 3, files: [{ path: 'a.go', status: 'modified' }], incomplete: true },
        'At least 3 files are not committed. They will be lost:',
        'Remove and lose at least 3 files',
      ],
      [{ total: 0, files: [], incomplete: true }, /^UAM could not read which files are not committed\./, 'Remove'],
    ] as const) {
      remove.mockRejectedValueOnce(new ApiError(409, 'not committed', { code: 'worktree_unsaved', uncommitted }));
      await user.click(row().getByRole('button', { name: 'Remove worktree uam/fix-reattach-redraw' }));
      expect(await row().findByText(title)).toBeTruthy();
      expect(row().getByRole('button', { name: label })).toBeTruthy();
      await user.click(row().getByRole('button', { name: /^Cancel/ }));
    }
  });

  test('a removal that fails says why at its row, and Try again does it once more', async () => {
    vi.spyOn(api, 'removeWorktree').mockRejectedValueOnce(new Error('the folder is in use'));
    const { user, list } = await openWorktrees();
    await user.click(list.getByRole('button', { name: 'Remove worktree uam/doctor-terminal-line' }));
    const row = rowOf(list, /Doctor/);
    expect(await row.findByText(/the folder is in use/)).toBeTruthy();
    await user.click(row.getByRole('button', { name: 'Try again' }));
    expect(await list.findByText(/^Removed, 1\.7 GB freed/)).toBeTruthy();
  });

  test('each row of finished work says why it stays; the request it waits for is a link', async () => {
    const { user, list } = await openWorktrees();
    // An active thread's worktree has no reason, and files not committed are said once.
    expect(rowOf(list, /Doctor/).queryByText(/merged/i)).toBeNull();
    expect(rowOf(list, /Pin GitHub Actions/).getAllByText(/not committed/)).toHaveLength(1);
    const branches = await toBranches(user);
    const shorter = rowOf(branches, /Try a shorter status line/);
    expect(shorter.getByText('Not merged')).toBeTruthy();
    expect(shorter.getByText('3 commits only here')).toBeTruthy();
    const open = rowOf(branches, /uam\/post-reading-time/).getByRole('link', { name: /^Pull request #12 is open/ });
    expect(open.getAttribute('href')).toBe('https://github.com/example/notes-site/pull/12');
  });

  test('the name in a row opens its thread; a branch without a thread has nothing to open', async () => {
    const { user } = await openWorktrees();
    const orphan = rowOf(await toBranches(user), /uam\/post-reading-time/).getAllByRole('button');
    expect(orphan.map((b) => b.getAttribute('aria-label'))).toEqual(['Delete branch uam/post-reading-time']);
    await toList(user, 'Worktrees');
    const list = within(screen.getByRole('list', { name: 'Worktrees' }));
    await user.click(rowOf(list, /Doctor/).getByRole('button', { name: 'Doctor: add terminal line' }));
    await waitFor(() => expect(location.hash).toMatch(/^#task=/));
    expect(await screen.findByRole('heading', { level: 1, name: 'Doctor: add terminal line' })).toBeTruthy();
  });

  test('Clean up merged names what goes, takes it, and says what stays', async () => {
    const { user, page } = await openWorktrees();
    // Both lists have it. A Cancel gives the focus back to its button.
    const clean = () => page.getByRole('button', { name: 'Clean up merged…' });
    await user.click(clean());
    await user.click(page.getByRole('button', { name: /^Cancel/ }));
    await waitFor(() => expect(document.activeElement).toBe(clean()));
    const branches = await toBranches(user);
    await user.click(clean());
    expect(page.getByText('1 branch goes, here and on origin:')).toBeTruthy();
    await user.click(page.getByRole('button', { name: 'Delete 1 branch' }));
    expect(await page.findByText('Removed 1 branch. 3 stay. Now deleting 2 branches on origin.')).toBeTruthy();
    // The list is read again after the clean-up.
    await waitFor(() =>
      expect(rowOf(branches, /Speed up the replay test/).getByText('Merged and deleted')).toBeTruthy(),
    );
    expect(branches.getByText('Try a shorter status line')).toBeTruthy();
    vi.spyOn(api, 'cleanMerged').mockRejectedValue(new Error('no connection'));
    await user.click(clean());
    await user.click(page.getByRole('button', { name: 'Look and clean up' }));
    const failed = (await page.findByText(/no connection/)).closest('[role="alert"]')!;
    // Where the result stood, not under a list that can be long.
    const rows = page.getByRole('list', { name: 'Branches without a worktree' });
    expect(failed.compareDocumentPosition(rows) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(page.queryByText(/3 stay/)).toBeNull();
  });

  test('says how many branches went on origin, and why others stay there; with the switch off it names no origin', async () => {
    const { user, page } = await openWorktrees();
    await toList(user, 'Branches');
    expect(page.getByText(/The last clean-up deleted 7 merged branches on origin\.$/)).toBeTruthy();
    await user.click(page.getByText('Stays on origin: 1 branch'));
    expect(page.getByText(/You can only delete protected branches using the web interface\./)).toBeTruthy();
    await user.click(page.getByRole('switch', { name: 'Delete merged branches on the remote too' }));
    await user.click(page.getByRole('button', { name: 'Clean up merged…' }));
    expect(await page.findByText('1 branch goes:')).toBeTruthy();
  });

  test('Delete of a branch asks first and names what is lost', async () => {
    const { user } = await openWorktrees();
    const branches = await toBranches(user);
    await user.click(branches.getByRole('button', { name: 'Delete branch uam/post-reading-time' }));
    let row = rowOf(branches, /uam\/post-reading-time/);
    // What a reset took off the branch is only in its reflog, so nothing says that nothing is lost.
    expect(row.getByText('Older versions of its commits will be lost.')).toBeTruthy();
    expect(row.getByText(/also on another branch or on origin.*The copy on origin stays\.$/)).toBeTruthy();
    await user.click(row.getByRole('button', { name: /^Cancel/ }));

    const spy = vi.spyOn(api, 'removeBranch');
    await user.click(branches.getByRole('button', { name: 'Delete branch uam/shorter-status-line' }));
    row = rowOf(branches, /uam\/shorter-status-line/);
    expect(row.getByText('3 commits are on no other branch. They will be lost.')).toBeTruthy();
    expect(row.getByText('The branch is not on origin.')).toBeTruthy();
    await user.click(row.getByRole('button', { name: 'Delete branch' }));
    expect(await branches.findByText('Deleted.')).toBeTruthy();
    expect(spy.mock.calls[0][0]).toMatchObject({
      project_id: 'p1',
      branch: 'uam/shorter-status-line',
      tip: 'b'.repeat(40),
    });
  });

  test('the folder for new worktrees is shown, with nothing to change it: the setting no longer moves them', async () => {
    await openWorktrees();
    const row = within(setting('worktree-folder'));
    expect(row.getByText('~/.uam/worktrees')).toBeTruthy();
    // Only its explanation.
    expect(row.getAllByRole('button')).toEqual([row.getByRole('button', { name: 'About Worktree folder' })]);
    expect(row.queryAllByRole('textbox')).toEqual([]);
  });

  test('a worktree the service would not remove has no Remove', async () => {
    const real = api.worktrees.bind(api);
    vi.spyOn(api, 'worktrees').mockImplementation(async () => {
      const list = await real();
      return {
        ...list,
        worktrees: list.worktrees.map((w) =>
          w.branch === 'uam/doctor-terminal-line' ? { ...w, unavailable: ['remove' as const] } : w,
        ),
      };
    });
    const { list } = await openWorktrees();
    expect(rowOf(list, /Doctor/).queryByRole('button', { name: /^Remove worktree/ })).toBeNull();
    expect(rowOf(list, /Fix re-attach/).getByRole('button', { name: /^Remove worktree/ })).toBeTruthy();
  });

  test('under 10% free, the page, its row in the list and the Settings gear warn', async () => {
    const { page } = await openWorktrees('?disk=low');
    const low = 'Disk space low: 31 GB free (8%)';
    expect(page.getByText('Only 31 GB of 387 GB free').title).toBe(low);
    expect(within(await pageRow('Projects and worktrees')).getByTitle(low).textContent).toBe('Disk low');
    expect(screen.getByText(low)).toBeTruthy();
  });

  test('0-byte and tiny worktrees never show "0 MB" with a full-width size bar', async () => {
    const { user } = await openSettings();
    const mocked = window.fetch;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input), location.href);
      if (url.pathname !== '/api/worktrees') return mocked(input, init);
      return new Response(
        JSON.stringify({
          root: '/home/user/.uam/worktrees',
          default_root: '/home/user/.uam/worktrees',
          worktrees: [
            {
              path: '/home/user/.uam/worktrees/tiny',
              branch: 'uam/tiny',
              size_bytes: 4096,
              uncommitted: 0,
              unpushed: 0,
            },
            {
              path: '/home/user/.uam/worktrees/empty',
              branch: 'uam/empty',
              size_bytes: 0,
              uncommitted: 0,
              unpushed: 0,
            },
          ],
          removed: [],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };
    await toPage(user, 'Projects and worktrees');
    const list = within(await screen.findByRole('list', { name: 'Worktrees' }));
    const rows = list.getAllByRole('listitem');
    expect(rows[0].textContent).toContain('4 KB');
    expect(rows[0].textContent).not.toContain('0 MB');
    // The bar is a decoration below the size in words, so nothing names it.
    const share = (row: HTMLElement) =>
      Number.parseFloat(row.querySelector('.nd-list-share rect')!.getAttribute('width')!);
    expect(share(rows[0])).toBeGreaterThan(0);
    expect(share(rows[0])).toBeLessThan(5);
    expect(rows[1].textContent).toContain('0 B');
    expect(rows[1].textContent).not.toContain('0 MB');
    expect(share(rows[1])).toBe(0);
  });

  test('measuring worktree sizes keeps polling after a transient read failure until sizes arrive', async () => {
    vi.useFakeTimers();
    const pending: Worktrees = {
      root: '/home/user/.uam/worktrees',
      default_root: '/home/user/.uam/worktrees',
      worktrees: [
        {
          path: '/home/user/.uam/worktrees/measuring',
          branch: 'uam/measuring',
          uncommitted: 0,
          unpushed: 0,
        },
      ],
      removed: [],
    };
    const measured: Worktrees = {
      ...pending,
      worktrees: [{ ...pending.worktrees[0], size_bytes: 8192 }],
    };
    const worktrees = vi
      .fn<() => Promise<Worktrees>>()
      .mockResolvedValueOnce(pending)
      .mockRejectedValueOnce(new Error('transient read error'))
      .mockResolvedValueOnce(measured);
    const client = { ...api, worktrees };
    const app: AppContextValue = {
      meta: null,
      metaError: null,
      loaded: true,
      settings: seed().settings,
      dispatch: () => {},
      narrow: false,
      refreshMeta: () => {},
    };
    try {
      render(
        <AppProvider value={app}>
          <ApiContext.Provider value={client}>
            <TaskList.Provider value={{ sessions: [], projects: [], openTask: () => {} }}>
              <WorktreesPage />
            </TaskList.Provider>
          </ApiContext.Provider>
        </AppProvider>,
      );
      await act(async () => {
        await Promise.resolve();
      });
      expect(screen.getByText('Measuring…')).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(worktrees).toHaveBeenCalledTimes(2);
      expect(screen.getByRole('alert').textContent).toContain('transient read error');
      expect(screen.getByText('Measuring…')).toBeTruthy();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(worktrees).toHaveBeenCalledTimes(3);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.getByText('8 KB')).toBeTruthy();

      // Once measured, polling stops.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000);
      });
      expect(worktrees).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
