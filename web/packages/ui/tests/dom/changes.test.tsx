// Changes in the page: from the work column to the lines of a Thread, and back.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { api } from '../../src/api';
import * as mockData from '../../src/mock/data';
import { changedFile, filesShown, linesOf, revertedAt } from './changesSheet';
import { isBehind } from './look';
import { checked, openChanges, openTask, openWhole } from './render';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

async function changes(id: string, name = /^Changes .*Show them$/) {
  const app = await openTask(id);
  await openChanges(app.user, name);
  return { ...app, sheet: within(await screen.findByRole('dialog', { name: 'Changes' })) };
}

test('the header count opens every file of the Thread in one scroll, and its list a press away', async () => {
  const { user, sheet } = await changes('t1', /^Changes 3 files\b.*Show them$/);
  const total = await sheet.findByRole('button', { name: '3 files' });
  expect(total.getAttribute('aria-expanded')).toBe('false');
  await waitFor(() =>
    expect(filesShown()).toEqual([
      '.github/workflows/ci.yml',
      'internal/vterm/redraw.go',
      'internal/vterm/redraw_test.go',
    ]),
  );
  const last = await changedFile('internal/vterm/redraw_test.go');
  expect(await last.findByText(/func TestRedrawReplaysFocusEvents/)).toBeTruthy();
  expect((await changedFile('.github/workflows/ci.yml')).getByText('CI workflow')).toBeTruthy();
  // Only this Thread's changes: no scopes to pick, no commit form.
  expect(sheet.queryByRole('region', { name: 'Commit' })).toBeNull();
  // What is committed stands below the rest, under its commits.
  const committed = within(sheet.getByRole('list', { name: 'Commits' }));
  expect(sheet.getByText('1 file, 2 commits')).toBeTruthy();
  expect(committed.getByText('test(vterm): replay focus events on redraw')).toBeTruthy();
  await user.click(total);
  expect(total.getAttribute('aria-expanded')).toBe('true');
  const list = within(sheet.getByRole('list', { name: 'Changed files' }));
  expect(list.getAllByRole('button', { name: /^redraw|^ci/ })).toHaveLength(3);
  expect(sheet.getByText('Not committed')).toBeTruthy();
  expect(sheet.getAllByText('Committed')).toHaveLength(2);
  // Esc leaves the list, not the panel.
  await user.keyboard('{Escape}');
  expect(sheet.queryByRole('list', { name: 'Changed files' })).toBeNull();
  expect(document.activeElement).toBe(total);
  await user.click(total);
  await user.type(sheet.getByRole('searchbox', { name: 'Filter by path' }), 'test');
  await user.click(sheet.getByRole('button', { name: /^redraw_test\.go/ }));
  expect(sheet.queryByRole('list', { name: 'Changed files' })).toBeNull();
  expect(filesShown()).toContain('internal/vterm/redraw_test.go');
  await user.click(sheet.getByRole('button', { name: 'Close changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Changes' })).toBeNull());
});

test('one press shows only the files of the last turn, and the next one shows all again', async () => {
  const { user, sheet } = await changes('t1');
  await sheet.findByRole('button', { name: '3 files' });
  const only = sheet.getByRole('button', { name: '2 in the last turn' });
  await user.click(only);
  await waitFor(() => expect(filesShown()).toEqual(['.github/workflows/ci.yml', 'internal/vterm/redraw_test.go']));
  expect(sheet.getByRole('button', { name: '2 files' })).toBeTruthy();
  // What is said of all the files stays: the last turn is a view of them.
  expect(sheet.getByText('2 files not committed')).toBeTruthy();
  await user.click(only);
  await waitFor(() => expect(filesShown()).toHaveLength(3));
});

test('the old lines stand beside the new ones unless the reader turns that off, and this browser keeps it', async () => {
  const { user, sheet } = await changes('t1');
  const row = async () => {
    await user.click(sheet.getByRole('button', { name: 'More for Changes' }));
    return screen.findByRole('menuitemcheckbox', { name: /^Old and new side by side/ });
  };
  expect(checked(await row())).toBe('true');
  await user.click(await screen.findByRole('menuitemcheckbox', { name: /^Old and new side by side/ }));
  expect(localStorage.getItem('uam.changes.sideBySide')).toBe('false');
});

test('all files fold and open in one press', async () => {
  const { user, sheet } = await changes('t1');
  await changedFile('internal/vterm/redraw.go');
  const press = async (name: string) => {
    await user.click(sheet.getByRole('button', { name: 'More for Changes' }));
    await user.click(await screen.findByRole('menuitem', { name }));
  };
  await waitFor(() => expect(linesOf('internal/vterm/redraw.go').length).toBeGreaterThan(0));
  await press('Fold all files');
  await waitFor(() => expect(linesOf('internal/vterm/redraw.go')).toHaveLength(0));
  await press('Open all files');
  await waitFor(() => expect(linesOf('internal/vterm/redraw.go').length).toBeGreaterThan(0));
});

test('Revert acts at once: the part goes, Undo brings it back, and the foot counts again', async () => {
  const revert = vi.spyOn(api, 'revertChange');
  const { user, sheet } = await changes('t8');
  const post = await changedFile('templates/post.html');
  await user.click(await post.findByRole('button', { name: 'Revert' }));
  await waitFor(() => expect(revert).toHaveBeenCalledTimes(1));
  const [id, path, hunk, , , undo] = revert.mock.calls[0];
  expect([id, path, undo]).toEqual(['t8', 'templates/post.html', true]);
  expect(hunk).toMatch(/^@@ -\d+,\d+ \+\d+,\d+ @@\n/);
  expect(await sheet.findByText('1 file not committed')).toBeTruthy();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  await sheet.findByText('You reverted this part');
  await user.click(within(revertedAt('templates/post.html')).getByRole('button', { name: 'Undo' }));
  expect(await sheet.findByText('2 files not committed')).toBeTruthy();
  await waitFor(() => expect(linesOf('templates/post.html').length).toBeGreaterThan(0));
  expect(sheet.queryByText(/^You reverted/)).toBeNull();
});

test('Revert of the last part of an open file leaves its Undo there, also once Changes does not list the file', async () => {
  const { user } = await changes('t8');
  await openWhole(user, 'assets/theme.css');
  const viewer = within(await screen.findByRole('dialog', { name: 'Files' }));
  await user.click(await viewer.findByRole('button', { name: 'Revert' }, { timeout: 8000 }));
  expect(await viewer.findByText('You reverted this part')).toBeTruthy();
  await waitFor(() => expect(viewer.queryByRole('button', { name: 'Revert' })).toBeNull());
  expect(screen.queryByRole('alertdialog')).toBeNull();
  await user.click(viewer.getByRole('button', { name: 'Undo' }));
  await waitFor(() => expect(viewer.queryByText('You reverted this part')).toBeNull());
  expect(await viewer.findByRole('button', { name: 'Revert' }, { timeout: 8000 })).toBeTruthy();
});

test("a turn's files part opens the same sheet at that turn's file, and focus comes back to it", async () => {
  // An ended turn without a captured change (the running turn has no end line): its edit of one file opens Changes.
  const state = mockData.seed();
  const t20 = state.tasks.find((t) => t.id === 't20')!;
  delete t20.turn_timings![0].changes;
  t20.items = t20.items.filter((item) => !item.tool?.path?.endsWith('redraw_test.go'));
  vi.spyOn(mockData, 'seed').mockReturnValue(state);
  const { user } = await openTask('t20');
  // The files part of a turn's end line: "1 file", with "52 added, 3 removed" when its counts are known.
  const latest = screen.getAllByRole('button', { name: /^\d+ files?(?: \d+ added(?:, \d+ removed)?)?$/ }).at(-1)!;
  await user.click(latest);
  const sheet = within(await screen.findByRole('dialog', { name: 'Changes' }));
  expect(await sheet.findByRole('group', { name: 'internal/vterm/redraw.go' })).toBeTruthy();
  await user.click(sheet.getByRole('button', { name: 'Close changes' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Changes' })).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(latest));
});

test.each([1024, 1440])(
  'at %ipx, expanding Changes keeps the lines, the comment and the Viewed marks through Escape',
  async (width) => {
    const before = window.innerWidth;
    onTestFinished(() => {
      window.innerWidth = before;
    });
    window.innerWidth = width;
    const { user } = await openTask('t1');
    // Wide, the work column's head opens Changes; at 1024px the column opens over the page first.
    const conversation = screen.getByRole('region', { name: 'Conversation' });
    conversation.scrollTop = 91;
    await openChanges(user);
    const opener =
      width === 1440
        ? screen.getByRole('button', { name: /^Changes .*Show them$/, hidden: true })
        : screen.getByRole('button', { name: 'Work column', hidden: true });
    const panel = await screen.findByRole(width === 1440 ? 'complementary' : 'dialog', { name: 'Changes' });
    const sheet = within(panel);
    const file = await changedFile('internal/vterm/redraw_test.go');
    await user.click(await sheet.findByRole('checkbox', { name: 'Viewed .github/workflows/ci.yml' }));
    await user.click((await file.findAllByRole('button', { name: /^Comment on line/ }))[0]);
    const draft = file.getByRole('textbox') as HTMLTextAreaElement;
    // Unsent text, also without the focus: an update does not load the page anew over it.
    // The mark an update waits for (lib/useMeta): the empty one.
    expect(document.querySelector('[data-draft=""]')).toBeNull();
    await user.type(draft, 'Keep this draft');
    expect(document.querySelector('[data-draft=""]')?.contains(draft)).toBe(true);
    const lines = draft.closest<HTMLElement>('.nd-listing')!;
    const top = lines.scrollTop;
    await user.click(sheet.getByRole('button', { name: 'Full width' }));
    // The list has its place beside the lines, and needs no button.
    expect(sheet.getByRole('list', { name: 'Changed files' })).toBeTruthy();
    expect(sheet.queryByRole('button', { name: '3 files' })).toBeNull();
    expect(sheet.getByText('1 viewed')).toBeTruthy();
    // Esc is named by the control that does the same: beside the thread first, then Close.
    expect(sheet.getByRole('button', { name: 'Show beside the thread, Esc' }).title).toBe(
      'Show beside the thread (Esc)',
    );
    const close = width === 1440 ? 'Close the panel' : 'Close changes';
    expect(sheet.getByRole('button', { name: close }).title).toBe(close);
    // The sidebar's list of threads stays in use beside it.
    const threads = () => document.querySelector('nav[aria-label="Threads"]')!.closest('[inert]');
    if (width === 1440) {
      expect(conversation.closest('[inert]')).toBeTruthy();
      expect(threads()).toBeNull();
    }
    await user.keyboard('{Escape}');
    expect(await sheet.findByRole('button', { name: 'Full width' })).toBeTruthy();
    expect(sheet.getByRole('button', { name: close }).title).toBe(`${close} (Esc)`);
    // Back from expanded, the list is behind its button again.
    expect(sheet.queryByRole('list', { name: 'Changed files' })).toBeNull();
    expect(file.getByRole('textbox')).toBe(draft);
    expect(draft.value).toBe('Keep this draft');
    expect(lines.isConnected).toBe(true);
    expect(lines.scrollTop).toBe(top);
    expect(conversation.scrollTop).toBe(91);
    // Beside the thread again; in the narrow window the panel stays over the page, which takes no input.
    expect(isBehind(conversation)).toBe(width === 1024);
    if (width === 1440) expect(threads()).toBeNull();
    await user.click(file.getByRole('button', { name: 'Add to the comments' }));
    expect(sheet.getByRole('button', { name: 'Send 1 comment' })).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole(width === 1440 ? 'complementary' : 'dialog', { name: 'Changes' })).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).toBe(opener));
  },
);

test('Send uses the comments on screen and keeps later comments from another window', async () => {
  const first = { id: 'c1', path: 'internal/vterm/redraw.go', line: 1, side: 'new', code: 'x', body: 'Check this' };
  const later = { ...first, id: 'c2', body: 'Explain that' };
  const key = 'uam.review.t1';
  localStorage.setItem(key, JSON.stringify({ viewed: {}, comments: [first] }));
  const { user, sheet, mock } = await changes('t1');
  const send = await sheet.findByRole('button', { name: 'Send 1 comment' });
  localStorage.setItem(key, JSON.stringify({ viewed: {}, comments: [first, later] }));
  await user.click(send);
  await sheet.findByText(/Comment queued/);
  const messages = mock.received.filter((r) => r.route === 'prompt');
  expect(messages).toHaveLength(1);
  expect(messages[0].body.text).toContain(first.body);
  expect(messages[0].body.text).not.toContain(later.body);
  expect(JSON.parse(localStorage.getItem(key)!).comments).toEqual([later]);
});

test('a Viewed mark made while comments send survives the send', async () => {
  localStorage.setItem(
    'uam.review.t1',
    JSON.stringify({
      viewed: {},
      comments: [{ id: 'c1', path: '.github/workflows/ci.yml', line: 1, side: 'new', code: 'x', body: 'Please fix' }],
    }),
  );
  const { sheet } = await changes('t1');
  const send = await sheet.findByRole('button', { name: 'Send 1 comment' });
  const box = await sheet.findByRole('checkbox', { name: 'Viewed internal/vterm/redraw.go' });
  fireEvent.click(send);
  fireEvent.click(box); // while the send is in flight
  expect(checked(box)).toBe('true');
  await sheet.findByText(/Comment (sent|queued)/);
  expect(checked(box)).toBe('true');
  const stored = JSON.parse(localStorage.getItem('uam.review.t1') ?? 'null') as {
    viewed: Record<string, string>;
    comments: unknown[];
  } | null;
  expect(Object.keys(stored?.viewed ?? {})).toEqual(['internal/vterm/redraw.go']);
  expect(stored?.comments).toEqual([]);
});

test('the file viewer offers no Revert for a file the service will not revert', async () => {
  const path = 'internal/vterm/redraw_test.go';
  const real = api.changes.bind(api);
  vi.spyOn(api, 'changes').mockImplementation(async (...args: Parameters<typeof api.changes>) => {
    const out = await real(...args);
    return { ...out, files: out.files.map((f) => (f.path === path ? { ...f, no_revert: true } : f)) };
  });
  const { user } = await changes('t1');
  await (await changedFile(path)).findByText(/func TestRedrawReplaysFocusEvents/);
  expect((await changedFile(path)).queryByRole('button', { name: 'Revert' })).toBeNull();
  await openWhole(user, path);
  const viewer = within(await screen.findByRole('dialog', { name: 'Files' }));
  expect(await viewer.findByText(/^1 of \d+$/, {}, { timeout: 8000 })).toBeTruthy();
  expect(viewer.queryByRole('button', { name: 'Revert', exact: true })).toBeNull();
});
