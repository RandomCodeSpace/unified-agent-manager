// Settings → Worktrees (src/mock/worktrees.ts): the disk, the Thread worktrees biggest first, and the removal log.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, ApiError, type Worktrees } from '../../src/api';
import { ApiContext } from '../../src/ApiContext';
import { TaskList } from '../../src/components/taskActions';
import { WorktreesSettings } from '../../src/components/settings/worktrees';
import { renderApp } from './render';

afterEach(() => vi.restoreAllMocks());

async function openWorktrees(search = '') {
  const rendered = renderApp(`${search}#settings`);
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  await rendered.user.click(screen.getByRole('button', { name: 'Projects & worktrees', exact: true }));
  const list = within(await screen.findByRole('list', { name: 'Worktrees and branches' }));
  return { ...rendered, list };
}

const rowOf = (list: ReturnType<typeof within>, thread: RegExp) =>
  within(list.getAllByRole('listitem').find((li) => thread.test(li.textContent ?? ''))!);

describe('Settings → Worktrees', () => {
  test('shows the disk, the worktrees biggest first with what is not saved, and what settling removed', async () => {
    const { list } = await openWorktrees();
    expect(screen.getByRole('heading', { name: 'Disk' })).toBeTruthy();
    expect(screen.getByText('64 GB free')).toBeTruthy();
    const rows = list.getAllByRole('listitem').map((li) => li.textContent);
    // Four worktrees, then the three branches that have no folder.
    expect(rows).toHaveLength(7);
    expect(rows[0]).toMatch(
      /1\.9 GB.*Fix re-attach redraw regression.*uam\/fix-reattach-redraw.*2 not committed.*3 not pushed/,
    );
    expect(rows[1]).toMatch(/1\.7 GB.*Doctor: add terminal line.*Saved/);
    expect(rows[2]).toMatch(/Pin GitHub Actions to Node 24.*Archived/);
    expect(rows[3]).toMatch(/412 MB/);
    const removed = within(screen.getByRole('list', { name: 'Removed on settling' }));
    expect(removed.getAllByRole('listitem')[0].textContent).toMatch(
      /Drop the vterm build tag from CI.*uam\/drop-vterm-build-tag.*1\.6 GB freed/,
    );
    expect(removed.getAllByRole('listitem')[0].textContent).not.toMatch(/branch removed/);
    // A Thread settled because its branch was merged: the row says the branch went too.
    expect(removed.getAllByRole('listitem')[1].textContent).toMatch(
      /Add an RSS link to the footer.*uam\/rss-footer-link.*merged, branch removed/,
    );
    expect(screen.queryByText(/below 10%/)).toBeNull();
  });

  test('Remove takes a saved worktree at once; only one with changes asks first', async () => {
    const { user, list } = await openWorktrees();
    const saved = rowOf(list, /Doctor/).getByRole('button', { name: 'Remove worktree uam/doctor-terminal-line' });
    const unsaved = rowOf(list, /Fix re-attach/).getByRole('button', {
      name: 'Remove worktree uam/fix-reattach-redraw',
    });

    await user.click(saved);
    await waitFor(() => expect(list.queryByText('Doctor: add terminal line')).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();

    await user.click(unsaved);
    const confirm = within(await screen.findByRole('alertdialog', { name: 'Remove this worktree?' }));
    // The row that the question is about is marked while it is open.
    const marked = [...document.querySelectorAll('ul[aria-label="Worktrees and branches"] > li.nd-row-ground')].filter(
      (row) => row.querySelector('[aria-haspopup][aria-expanded="true"]'),
    );
    expect(marked.map((row) => row.textContent)).toEqual([expect.stringContaining('Fix re-attach redraw regression')]);
    expect(confirm.getByText('2 files are not committed and will be lost.')).toBeTruthy();
    expect(confirm.getByText(/stays, with 3 commits not pushed/)).toBeTruthy();
    await user.click(confirm.getByRole('button', { name: 'Remove worktree' }));
    await waitFor(() => expect(list.queryByText('Fix re-attach redraw regression')).toBeNull());
  });

  test('a worktree whose files UAM could not read says so, and goes only after the question says it too', async () => {
    const { user, list } = await openWorktrees('?worktree=unread');
    const remove = vi.spyOn(api, 'removeWorktree');
    const row = rowOf(list, /Doctor/);
    expect(row.getByText('Could not be read')).toBeTruthy();
    expect(row.queryByText('Saved')).toBeNull();
    const button = row.getByRole('button', { name: 'Remove worktree uam/doctor-terminal-line' });
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    await user.click(button);
    const confirm = within(await screen.findByRole('alertdialog', { name: 'Remove this worktree?' }));
    const says = 'UAM could not read what is not committed here. All files in this folder will be lost.';
    expect(confirm.getByText(says)).toBeTruthy();
    expect(remove.mock.calls.map(([, force]) => force)).toEqual([false]);
    await user.click(confirm.getByRole('button', { name: 'Remove worktree' }));
    await waitFor(() => expect(list.queryByText('Doctor: add terminal line')).toBeNull());
    expect(remove.mock.calls.map(([, force]) => force)).toEqual([false, true]);
  });

  test('where UAM read only some of the files, the question says at least how many', async () => {
    const { user, list } = await openWorktrees();
    const files = [{ path: 'a.go', status: 'modified' }];
    vi.spyOn(api, 'removeWorktree').mockRejectedValueOnce(
      new ApiError(409, 'no', { code: 'worktree_unsaved', uncommitted: { total: 1, files, incomplete: true } }),
    );
    await user.click(rowOf(list, /Doctor/).getByRole('button', { name: /^Remove worktree/ }));
    const confirm = within(await screen.findByRole('alertdialog', { name: 'Remove this worktree?' }));
    expect(
      confirm.getByText('At least 1 file is not committed and will be lost. UAM could not read all of them.'),
    ).toBeTruthy();
  });

  test('each row of finished work says why it stays; the request it waits for is a link', async () => {
    const { list } = await openWorktrees();
    expect(screen.getByText(/^4 worktrees · .* · 3 other branches$/)).toBeTruthy();
    expect(rowOf(list, /Try a shorter status line/).getByText('Not merged')).toBeTruthy();
    expect(rowOf(list, /Try a shorter status line/).getByText('3 commits only here')).toBeTruthy();
    const open = rowOf(list, /uam\/post-reading-time/).getByRole('link', { name: 'Pull request #12 is open' });
    expect(open.getAttribute('href')).toBe('https://github.com/example/notes-site/pull/12');
    // An active thread's worktree has no reason, and files not committed are said once.
    expect(rowOf(list, /Doctor/).queryByText(/merged/i)).toBeNull();
    expect(rowOf(list, /Pin GitHub Actions/).getAllByText(/not committed/)).toHaveLength(1);
  });

  test('a press on a row opens its thread; a branch without a thread has nothing to open', async () => {
    const { user, list } = await openWorktrees();
    const orphan = rowOf(list, /uam\/post-reading-time/).getAllByRole('button');
    expect(orphan.map((b) => b.getAttribute('aria-label'))).toEqual(['Delete branch uam/post-reading-time']);
    await user.click(rowOf(list, /Doctor/).getByRole('button', { name: /^Doctor: add terminal line/ }));
    await waitFor(() => expect(location.hash).toMatch(/^#task=/));
    expect(await screen.findByRole('heading', { level: 1, name: 'Doctor: add terminal line' })).toBeTruthy();
  });

  test('Clean up merged takes what is merged and says what stays', async () => {
    const { user, list } = await openWorktrees();
    await user.click(screen.getByRole('button', { name: 'Clean up merged, also on origin' }));
    expect(await screen.findByText('Removed 1 branch. 3 stay. Now deleting 2 branches on origin.')).toBeTruthy();
    // It is said once the list shows it.
    expect(list.queryByText('Speed up the replay test')).toBeNull();
    expect(list.getByText('Try a shorter status line')).toBeTruthy();
    vi.spyOn(api, 'cleanMerged').mockRejectedValue(new Error('no connection'));
    await user.click(screen.getByRole('button', { name: 'Clean up merged, also on origin' }));
    const failed = (await screen.findByText('no connection')).closest('[role="alert"]')!;
    // Where the result stood, not under a list that can be long.
    const rows = screen.getByRole('list', { name: 'Worktrees and branches' });
    expect(failed.compareDocumentPosition(rows) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(/3 stay/)).toBeNull();
  });

  test('says how many branches went on origin, and why others stay there; with the switch off it names no origin', async () => {
    const { user } = await openWorktrees();
    expect(screen.getByText('UAM also deleted 7 merged branches on origin.')).toBeTruthy();
    expect(
      screen.getByText(
        /^uam\/release-notes stays on origin: “You can only delete protected branches using the web interface\.”/,
      ),
    ).toBeTruthy();
    await user.click(screen.getByRole('switch', { name: 'Delete merged branches on the remote too' }));
    expect(await screen.findByRole('button', { name: 'Clean up merged' })).toBeTruthy();
  });

  test('Delete of a branch asks first and names what is lost', async () => {
    const { user, list } = await openWorktrees();
    await user.click(list.getByRole('button', { name: 'Delete branch uam/post-reading-time' }));
    let confirm = within(await screen.findByRole('alertdialog', { name: 'Delete this branch?' }));
    // What a reset took off the branch is only in its reflog, so nothing says that nothing is lost.
    expect(
      confirm.getByText(
        'Its commits are also on another branch or on origin. Older versions of them, from before a reset or an amend, are lost.',
      ),
    ).toBeTruthy();
    expect(confirm.getByText(/uam\/post-reading-time/).closest('p')!.textContent).toBe(
      'Branch uam/post-reading-time stays on origin.',
    );
    await user.click(confirm.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    const spy = vi.spyOn(api, 'removeBranch');
    await user.click(list.getByRole('button', { name: 'Delete branch uam/shorter-status-line' }));
    confirm = within(await screen.findByRole('alertdialog', { name: 'Delete this branch?' }));
    expect(confirm.getByText('3 commits are on no other branch and will be lost.')).toBeTruthy();
    expect(confirm.getByText(/uam\/shorter-status-line/).closest('p')!.textContent).toBe(
      'Branch uam/shorter-status-line is not on origin.',
    );
    await user.click(confirm.getByRole('button', { name: 'Delete branch' }));
    await waitFor(() => expect(list.queryByText('Try a shorter status line')).toBeNull());
    expect(spy.mock.calls[0][0]).toMatchObject({
      project_id: 'p1',
      branch: 'uam/shorter-status-line',
      tip: 'b'.repeat(40),
    });
  });

  test('the folder for new worktrees is shown, with nothing to change it: the setting no longer moves them', async () => {
    await openWorktrees();
    const card = within(screen.getByRole('region', { name: 'Folders' }));
    expect(card.getByText('~/.uam/worktrees')).toBeTruthy();
    expect(card.queryByRole('button', { name: 'Change…' })).toBeNull();
    expect(card.queryByRole('button', { name: 'Reset to default' })).toBeNull();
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

  test('under 10% free, the page, its rail row and the Settings gear warn', async () => {
    await openWorktrees('?disk=low');
    expect(screen.getByText(/below 10%/)).toBeTruthy();
    expect(screen.getAllByText('Disk space low: 31 GB free (8%)').length).toBeGreaterThanOrEqual(2);
  });

  test('0-byte and tiny worktrees never show "0 MB" with a full-width size bar', async () => {
    const rendered = renderApp('#settings');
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
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    await rendered.user.click(screen.getByRole('button', { name: 'Projects & worktrees', exact: true }));
    const list = within(await screen.findByRole('list', { name: 'Worktrees and branches' }));
    const rows = list.getAllByRole('listitem');
    expect(rows[0].textContent).toContain('4 KB');
    expect(rows[0].textContent).not.toContain('0 MB');
    // The bar is decoration beside the size in words, so it has no name to find it by.
    const tinyBar = rows[0].querySelector('[role="meter"]')!;
    const tinyScale = Number(tinyBar.getAttribute('aria-valuenow')) / Number(tinyBar.getAttribute('aria-valuemax'));
    expect(tinyScale).toBeGreaterThan(0);
    expect(tinyScale).toBeLessThan(0.05);

    expect(rows[1].textContent).toContain('0 B');
    expect(rows[1].textContent).not.toContain('0 MB');
    const emptyBar = rows[1].querySelector('[role="meter"]')!;
    expect(emptyBar.getAttribute('aria-valuenow')).toBe('0');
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
    try {
      render(
        <ApiContext.Provider value={client}>
          <TaskList.Provider value={{ sessions: [], projects: [], openTask: () => {} }}>
            <WorktreesSettings />
          </TaskList.Provider>
        </ApiContext.Provider>,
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
