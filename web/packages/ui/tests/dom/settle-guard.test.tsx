import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, ApiError } from '../../src/api';
import { useUnsavedGuard, type UnsavedTarget } from '../../src/lib/useUnsavedGuard';
import * as data from '../../src/mock/data';
import { openMenu, renderApp, rowAction, sidebar, taskRow, wide, type User } from './render';
import { onScreen } from './look';

afterEach(() => vi.restoreAllMocks());

/**
 * happy-dom lays nothing out. The window gets a size, `control` a place of its own in it, and each other element the
 * whole window, so that no list around the control cuts it away.
 */
function place(control: Element, box: DOMRect) {
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1024);
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(768);
  return vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this === control ? box : new DOMRect(0, 0, 1024, 768);
  });
}

/** The confirmation hangs below the row that asked, never in the middle of the window. */
function expectAnchoredTo(dialog: HTMLElement, id: string) {
  const row = document.querySelector(`nav [data-key="${id}"]`)!.parentElement!;
  // Only the row has this place, so only a question that hangs from it can stand below it.
  const measured = place(row, new DOMRect(0, 100, 200, 40));
  fireEvent(window, new Event('resize'));
  expect(dialog.getAttribute('data-beside')).toBe('question');
  expect(dialog.style.getPropertyValue('--nd-top')).toBe('146px');
  measured.mockRestore();
}

/** Whether the Thread is in the list of the ones that are not settled. */
const listed = (id: string) => !!taskRow(id, onScreen('ul[aria-label="Unsettled threads"]')[0]!);

// In the mock, unified-agent-manager (p1) has 4 files not committed and 1 commit not pushed, and its Thread t15 runs in
// its own worktree with 2 not committed and 3 not pushed; notes-site (p3) is clean. The mock refuses on those counts.
describe('settling or archiving with unsaved git work', () => {
  const files = data.seed().changes.p1.map((c) => c.path);

  test('a thread in its own worktree: the row says Settle…, asks at once beside the row with the counts, and Settle anyway settles', async () => {
    const { user } = renderApp('#task=t17');
    await sidebar();
    const stage = vi.spyOn(api, 'stage');
    // Its name ends with the points: a press asks first.
    await user.click(await rowAction(user, 't15', 'Settle…'));
    // The window's code comes with the first question, which takes its time on a busy machine.
    const dialog = await screen.findByRole('alertdialog', { name: 'Settle with unsaved work?' }, { timeout: 5000 });
    // The worktree's work is all the Thread's own: it asks without a request the service would refuse, beside the row.
    expect(stage).not.toHaveBeenCalled();
    expectAnchoredTo(dialog, 't15');
    const guard = within(dialog);
    expect(
      guard.getByText(
        'Settling moves this thread to Settled (Reopen brings it back); this work is not saved anywhere else.',
      ),
    ).toBeTruthy();
    // Counts are neutral blocks with the tone on the glyph and the word (ui/blocks), never a filled tag.
    expect(guard.getByText('2 not committed').closest<HTMLElement>('[data-tone]')!.dataset.tone).toBe('warning');
    expect(guard.getByText('3 not pushed').closest<HTMLElement>('[data-tone]')!.dataset.tone).toBe('warning');
    expect(guard.getByText('2 files not committed', { selector: '.sr-only' })).toBeTruthy();
    await user.click(guard.getByRole('button', { name: 'Settle anyway' }));
    await waitFor(() => expect(listed('t15')).toBe(false));
    expect(stage.mock.calls).toEqual([['t15', 'settle', { force: true }]]);
  });

  test("a Thread in a shared folder: the folder's counts do not decide, the service's refusal opens the confirmation with its files", async () => {
    const { user } = renderApp('#task=t17');
    await sidebar();
    const stage = vi.spyOn(api, 'stage');
    // The folder's counts are not this Thread's changes: its name has no points.
    await user.click(await rowAction(user, 't3', 'Settle'));
    const dialog = await screen.findByRole('alertdialog', { name: 'Settle with unsaved work?' });
    expect(stage.mock.calls).toEqual([['t3', 'settle']]);
    expectAnchoredTo(dialog, 't3');
    const guard = within(dialog);
    expect(guard.getByText('4 not committed')).toBeTruthy();
    expect(
      within(guard.getByRole('list', { name: 'Not committed' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([...files.slice(0, 3), `and ${files.length - 3} more`]);
    // Nothing moved yet.
    expect(listed('t3')).toBe(true);
    await user.click(guard.getByRole('button', { name: 'Settle anyway' }));
    await waitFor(() => expect(listed('t3')).toBe(false));
    expect(stage.mock.calls).toEqual([
      ['t3', 'settle'],
      ['t3', 'settle', { force: true }],
    ]);
  });

  test('work the summary did not know yet: the refusal opens the confirmation beside the row, and Escape keeps the Thread active', async () => {
    const { user } = renderApp('#task=t17');
    await sidebar();
    const real = api.stage.bind(api);
    const stage = vi
      .spyOn(api, 'stage')
      .mockImplementationOnce(async () => {
        throw new ApiError(409, "This thread's folder has unsaved git work.", {
          code: 'unsaved_work',
          git_pending: { uncommitted: 1, unpushed: 0 },
          refs: ['notes.md'],
        });
      })
      .mockImplementation(real);
    await user.click(await rowAction(user, 't10', 'Settle'));
    const dialog = await screen.findByRole('alertdialog', { name: 'Settle with unsaved work?' });
    expectAnchoredTo(dialog, 't10');
    expect(within(dialog).getByText('notes.md')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(stage).toHaveBeenCalledTimes(1);
    expect(listed('t10')).toBe(true);
  });

  test('Cancel keeps the Thread active; a clean Thread settles with no question', async () => {
    const { user } = renderApp('#task=t17');
    await sidebar();
    await user.click(await rowAction(user, 't3', 'Settle'));
    const guard = within(await screen.findByRole('alertdialog', { name: 'Settle with unsaved work?' }));
    await user.click(guard.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(listed('t3')).toBe(true);

    await user.click(await rowAction(user, 't10', 'Settle'));
    await waitFor(() => expect(listed('t10')).toBe(false));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  test('an older archive check does nothing once a newer one asks: only the action of that question runs', async () => {
    const { result } = renderHook(() => useUnsavedGuard(() => {}));
    const [asks, clean, second] = [vi.fn(async () => {}), vi.fn(async () => {}), vi.fn(async () => {})];
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const target = vi.fn(() => ({ id: 'a' }) as UnsavedTarget);
    await act(async () => {
      result.current.askPutAway(
        'a',
        () => held,
        target,
        asks,
        () => true,
      );
      result.current.askPutAway(
        'a',
        () => held,
        target,
        clean,
        () => false,
      );
      result.current.askPutAway(
        'a',
        async () => {},
        target,
        second,
        () => true,
      );
    });
    expect(result.current.guard.open).toBe(true);
    await act(async () => release());
    await act(async () => result.current.guard.onConfirm());
    expect(asks).not.toHaveBeenCalled();
    expect(clean).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
  });

  test('Settle while the check of Archive waits only settles', async () => {
    const check = Promise.withResolvers<void>();
    vi.spyOn(api, 'archiveCheck').mockReturnValue(check.promise);
    const stage = vi.spyOn(api, 'stage');
    const { user } = renderApp('#task=t10');
    await screen.findByRole('region', { name: 'Conversation' });
    await user.click((await openMenu(user, 'Thread actions')).getByRole('menuitem', { name: /^Archive/ }));
    expect(api.archiveCheck).toHaveBeenCalledWith('t10');
    await user.click(await rowAction(user, 't10', 'Settle'));
    await waitFor(() => expect(stage).toHaveBeenCalledOnce());
    await act(async () => check.resolve());
    await act(async () => {});
    expect(stage.mock.calls.map(([id, kind]) => [id, kind])).toEqual([['t10', 'settle']]);
  });

  test('on Home on a phone the question opens in the row of its thread, with the files, and the next one waits for it', async () => {
    // Where the news stand beside the list, a row has no room for it: it is a window there.
    wide(390);
    const { user } = renderApp();
    await sidebar();
    const stage = vi.spyOn(api, 'stage');
    const question = (id: string) => within(taskRow(id)!.closest('li')!).findByRole('group');
    // The service names the files of a shared folder in its refusal.
    await user.click(await rowAction(user, 't3', 'Settle'));
    const first = await question('t3');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(first.textContent).toContain('4 files are not committed and 1 commit is not pushed.');
    expect(
      within(within(first).getByRole('list', { name: 'Not committed' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent.replace(/, and.*/, '')),
    ).toEqual(files.slice(0, 3));
    await user.click(await rowAction(user, 't15', 'Settle…'));
    expect(within(taskRow('t15')!.closest('li')!).queryByRole('group')).toBeNull();
    await user.click(within(await question('t3')).getByRole('button', { name: 'Keep it' }));
    // It keeps the Thread, and now the other one asks.
    const second = await question('t15');
    expect(listed('t3')).toBe(true);
    expect(second.textContent).toContain('2 files are not committed and 3 commits are not pushed.');
    await user.click(within(second).getByRole('button', { name: 'Settle anyway' }));
    await waitFor(() => expect(listed('t15')).toBe(false));
    expect(stage.mock.calls).toEqual([
      ['t3', 'settle'],
      ['t15', 'settle', { force: true }],
    ]);
  });

  test('Open Changes in the row opens the changes of the thread', async () => {
    wide();
    const { user } = renderApp();
    await sidebar();
    await user.click(await rowAction(user, 't3', 'Settle'));
    await user.click(await screen.findByRole('button', { name: 'Open Changes' }));
    await waitFor(() => expect(window.location.hash).toBe('#task=t3'));
    expect(await screen.findByRole('tab', { name: /^Changes/ })).toBeTruthy();
  });

  test("Archive from the Thread menu asks the same way, and Open Changes shows the Thread's changes", async () => {
    const { user } = renderApp('#task=t15');
    await screen.findByRole('region', { name: 'Conversation' });
    await user.click(await screen.findByRole('button', { name: 'Thread actions' }));
    const menu = within(await screen.findByRole('menu'));
    expect(menu.getByRole('menuitem', { name: /^Settle…/ })).toBeTruthy();
    await user.click(menu.getByRole('menuitem', { name: /^Archive\b/ }));
    const guard = within(await screen.findByRole('alertdialog', { name: 'Archive with unsaved work?' }));
    expect(screen.queryByRole('alertdialog', { name: 'Archive this thread?' })).toBeNull();
    await user.click(guard.getByRole('button', { name: 'Open Changes' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
    expect(await sheet.findByText('This thread changed no files.')).toBeTruthy();
  });

  test("Archive in a shared folder: the dry run opens the unsaved popover directly with the Thread's files, and one click archives", async () => {
    const { user } = renderApp('#task=t3');
    await screen.findByRole('region', { name: 'Conversation' });
    const check = vi.spyOn(api, 'archiveCheck');
    const stage = vi.spyOn(api, 'stage');
    await user.click(await screen.findByRole('button', { name: 'Thread actions' }));
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: /^Archive\b/ }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Archive with unsaved work?' });
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    expect(check.mock.calls).toEqual([['t3']]);
    expect(stage).not.toHaveBeenCalled();
    expect(
      within(within(dialog).getByRole('list', { name: 'Not committed' }))
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual([...files.slice(0, 3), `and ${files.length - 3} more`]);
    await user.click(within(dialog).getByRole('button', { name: 'Archive anyway' }));
    expect(await screen.findByText('This thread is read-only.')).toBeTruthy();
    expect(stage.mock.calls).toEqual([['t3', 'archive', { force: true }]]);
  });

  test('a clean-looking Archive refused over new work asks once, anchored to the control that asked', async () => {
    const { user } = renderApp('#task=t10');
    await screen.findByRole('region', { name: 'Conversation' });
    const real = api.stage.bind(api);
    vi.spyOn(api, 'stage')
      .mockImplementationOnce(async () => {
        throw new ApiError(409, "This thread's folder has unsaved git work.", {
          code: 'unsaved_work',
          git_pending: { uncommitted: 0, unpushed: 2 },
          refs: [],
        });
      })
      .mockImplementation(real);
    const trigger = await screen.findByRole('button', { name: 'Thread actions' });
    await user.click(trigger);
    const archive = within(await screen.findByRole('menu')).getByRole('menuitem', { name: /^Archive\b/ });
    // The question measures the button it hangs from.
    const measured = place(trigger, new DOMRect(0, 100, 40, 30));
    await user.click(archive);
    const dialog = await screen.findByRole('alertdialog', { name: 'Archive with unsaved work?' });
    await waitFor(() => expect(dialog.style.getPropertyValue('--nd-top')).toBe('136px'));
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    expect(within(dialog).getByText('2 not pushed')).toBeTruthy();
    expect(within(dialog).getByText(/Unarchive brings it back/)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'Open Changes' })).toBeNull();
    measured.mockRestore();
    await user.click(within(dialog).getByRole('button', { name: 'Archive anyway' }));
    expect(await screen.findByText('This thread is read-only.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  /** Each dry run answers when the test says so: nothing to lose, or this one file. */
  function heldChecks() {
    const runs = new Map<string, PromiseWithResolvers<void>>();
    vi.spyOn(api, 'archiveCheck').mockImplementation((id) => {
      runs.set(id, Promise.withResolvers<void>());
      return runs.get(id)!.promise;
    });
    return (id: string, file?: string) =>
      act(async () => {
        const refusal = { code: 'unsaved_work', git_pending: { uncommitted: 1, unpushed: 0 }, refs: [file ?? ''] };
        if (file) runs.get(id)!.reject(new ApiError(409, 'unsaved work', refusal));
        else runs.get(id)!.resolve();
      });
  }
  /** Picks Archive on the thread's row in the list. */
  async function archiveRow(user: User, id: string) {
    fireEvent.contextMenu(document.querySelector(`nav [data-key="${id}"]`)!);
    await user.click(within(await screen.findByRole('menu')).getByRole('menuitem', { name: 'Archive' }));
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  }

  test('two threads with work to lose, archived one after the other, each ask', async () => {
    const answer = heldChecks();
    const { user } = renderApp('#task=t17');
    await sidebar();
    const stage = vi.spyOn(api, 'stage');
    for (const id of ['t3', 't10']) await archiveRow(user, id);
    await answer('t3', 'first.md');
    const guard = async (file: string) => {
      const dialog = await screen.findByRole('alertdialog', { name: 'Archive with unsaved work?' });
      return within(
        await within(dialog)
          .findByText(file)
          .then(() => dialog),
      );
    };
    await guard('first.md');
    // The second answer waits for the first question.
    await answer('t10', 'second.md');
    await user.click((await guard('first.md')).getByRole('button', { name: 'Archive anyway' }));
    await waitFor(() => expect(stage.mock.calls).toEqual([['t3', 'archive', { force: true }]]));
    await waitFor(() => expect(screen.queryByText('first.md')).toBeNull());
    await user.click((await guard('second.md')).getByRole('button', { name: 'Archive anyway' }));
    await waitFor(() => expect(stage.mock.calls.at(-1)).toEqual(['t10', 'archive', { force: true }]));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  test('a Ship that starts while the dry run of an Archive runs is asked about', async () => {
    const answer = heldChecks();
    const { user, mock } = renderApp('#task=t17');
    await sidebar();
    const stage = vi.spyOn(api, 'stage');
    await archiveRow(user, 't10');
    const session = data.seed().tasks.find((t) => t.id === 't10')!;
    act(() => mock.broadcast('session', { session: { ...session, ship: { state: 'checks', base: 'main' } } }));
    await answer('t10');
    const ask = await screen.findByRole('alertdialog', { name: 'Archive this thread?' });
    expect(ask.textContent).toContain('This ends its Ship.');
    expect(stage).not.toHaveBeenCalled();
  });

  test.each([
    [0, /^UAM could not read what is not committed here\. Settling moves/, null],
    [3, /^UAM could not read all that is not committed here\. Settling moves/, 'At least 3 not committed'],
  ])('files that UAM could not read are no small number: %i', async (n, says, count) => {
    const { user } = renderApp('#task=t17');
    await sidebar();
    vi.spyOn(api, 'stage').mockRejectedValueOnce(
      new ApiError(409, 'unsaved work', {
        code: 'unsaved_work',
        git_pending: { uncommitted: n, unpushed: 0 },
        refs: n ? ['a.go'] : [],
        uncommitted: { total: n, files: n ? [{ path: 'a.go', status: 'modified' }] : [], incomplete: true },
      }),
    );
    await user.click(await rowAction(user, 't10', 'Settle'));
    const guard = within(await screen.findByRole('alertdialog', { name: 'Settle with unsaved work?' }));
    expect(guard.getByText(says)).toBeTruthy();
    if (count) {
      expect(guard.getByText(count)).toBeTruthy();
      expect(guard.getByText('and at least 2 more')).toBeTruthy();
    } else expect(guard.queryByText(/not committed$/)).toBeNull();
  });

  test('any other refusal is the notice line, not the confirmation', async () => {
    const { user } = renderApp('#task=t17');
    await sidebar();
    vi.spyOn(api, 'stage').mockRejectedValueOnce(new ApiError(409, 'stop the turn first'));
    await user.click(await rowAction(user, 't10', 'Settle'));
    expect(await screen.findByText(/Could not settle the thread: stop the turn first/)).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
