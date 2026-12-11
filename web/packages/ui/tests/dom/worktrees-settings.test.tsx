// Settings → Worktrees (src/mock/worktrees.ts): the disk, the Thread worktrees biggest first, and the removal log.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, type Worktrees } from '../../src/api';
import { ApiContext } from '../../src/ApiContext';
import { TaskList } from '../../src/components/taskActions';
import { WorktreesSettings } from '../../src/components/WorktreesSettings';
import { renderApp } from './render';

afterEach(() => vi.restoreAllMocks());

async function openWorktrees(search = '') {
  const rendered = renderApp(`${search}#settings`);
  await screen.findByRole('heading', { level: 1, name: 'Settings' });
  await rendered.user.click(screen.getByRole('button', { name: 'Projects & worktrees', exact: true }));
  const list = within(await screen.findByRole('list', { name: 'Worktrees' }));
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
    expect(rows).toHaveLength(4);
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

  test('Remove takes a saved worktree at once; only one with changes asks first, and is the only red one', async () => {
    const { user, list } = await openWorktrees();
    const saved = rowOf(list, /Doctor/).getByRole('button', { name: 'Remove worktree uam/doctor-terminal-line' });
    const unsaved = rowOf(list, /Fix re-attach/).getByRole('button', {
      name: 'Remove worktree uam/fix-reattach-redraw',
    });
    expect(unsaved.getAttribute('data-tone')).toBe('error');
    expect(saved.hasAttribute('data-tone')).toBe(false);

    await user.click(saved);
    await waitFor(() => expect(list.queryByText('Doctor: add terminal line')).toBeNull());
    expect(screen.queryByRole('alertdialog')).toBeNull();

    await user.click(unsaved);
    const confirm = within(await screen.findByRole('alertdialog', { name: 'Remove this worktree?' }));
    expect(confirm.getByText('2 files are not committed and will be lost.')).toBeTruthy();
    expect(confirm.getByText(/stays, with 3 commits not pushed/)).toBeTruthy();
    await user.click(confirm.getByRole('button', { name: 'Remove worktree' }));
    await waitFor(() => expect(list.queryByText('Fix re-attach redraw regression')).toBeNull());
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
    const list = within(await screen.findByRole('list', { name: 'Worktrees' }));
    const rows = list.getAllByRole('listitem');
    expect(rows[0].textContent).toContain('4 KB');
    expect(rows[0].textContent).not.toContain('0 MB');
    const tinyBar = rows[0].querySelector<HTMLElement>('.bg-accent')!;
    const tinyScale = Number(/scaleX\(([^)]+)\)/.exec(tinyBar.style.transform)?.[1] ?? 1);
    expect(tinyScale).toBeGreaterThan(0);
    expect(tinyScale).toBeLessThan(0.05);

    expect(rows[1].textContent).toContain('0 B');
    expect(rows[1].textContent).not.toContain('0 MB');
    const emptyBar = rows[1].querySelector<HTMLElement>('.bg-accent')!;
    expect(emptyBar.style.transform).toBe('scaleX(0)');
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
