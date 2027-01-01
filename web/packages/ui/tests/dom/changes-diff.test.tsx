// The lines of Changes: each file with its parts, the comments on its lines, and Revert with Undo at its place.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { ApiError, type ChangeFile, type FileDiff, type SessionSummary } from '../../src/api';
import { DiffReader } from '../../src/components/changes/diffReader';
import {
  bar,
  changed,
  changedFile,
  codeOf,
  diffOf,
  filesShown,
  linesOf,
  listing,
  renderChanges,
  revertedAt,
} from './changesSheet';
import { openMenu } from './render';

afterEach(() => localStorage.clear());

const TWO = '@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n@@ -20,3 +20,3 @@\n twenty\n-old\n+new\n end';
const diffs = { 'a.txt': diffOf('a.txt', TWO) };
const undoable = (path: string, more: Partial<ChangeFile> = {}) => changed(path, { undoable: true, ...more });
const thread = (id: string, more = {}) => ({ session: { id, state: 'idle', ...more } as SessionSummary });

test('each file stands under the one before it: not committed first, then by folder and name', async () => {
  renderChanges(
    [
      changed('web/b.ts'),
      changed('done.md', { committed: 'committed' }),
      changed('README.md'),
      changed('web/a.ts', { committed: 'partly' }),
    ],
    {},
  );
  await waitFor(() => expect(filesShown()).toEqual(['README.md', 'web/a.ts', 'web/b.ts', 'done.md']));
  expect((await changedFile('web/a.ts')).getByText('Partly committed')).toBeTruthy();
  expect(screen.getByText('3 files not committed')).toBeTruthy();
});

test('a diff is read one time, and again only as its file changes; its last lines stay until then, and when the read fails', async () => {
  const { client, again } = renderChanges([changed('a.txt')], diffs);
  await waitFor(() => expect(linesOf()).toContain('+TWO'));
  again({ changes: listing([changed('a.txt')]) });
  again({ changes: listing([changed('a.txt')]) });
  expect(client.changeFile.mock.calls.map(([id, scope, path]) => [id, scope, path])).toEqual([
    ['own', 'task', 'a.txt'],
  ]);
  let come: (file: FileDiff) => void = () => {};
  client.changeFile.mockImplementationOnce(() => new Promise((resolve) => (come = resolve)));
  again({ changes: listing([changed('a.txt', { digest: '2' })]) });
  await waitFor(() => expect(client.changeFile).toHaveBeenCalledTimes(2));
  expect(linesOf()).toContain('+TWO');
  await act(async () => come(diffOf('a.txt', '@@ -1 +1 @@\n-two\n+THREE')));
  await waitFor(() => expect(linesOf()).toEqual(['-two', '+THREE']));
  client.changeFile.mockRejectedValueOnce(new Error('git did not finish in time'));
  again({ changes: listing([changed('a.txt', { digest: '3' })]) });
  expect(await screen.findByText(/git did not finish in time/)).toBeTruthy();
  expect(linesOf()).toEqual(['-two', '+THREE']);
});

test('opened again, the lines are there at once; only what changed or failed is read again', async () => {
  const files = ['a.txt', 'b.txt', 'c.txt'].map((path) => changed(path, { digest: '1' }));
  const { client, again, reopen } = renderChanges(files, {});
  const asked = () => client.changeFile.mock.calls.map(([, , path]) => path);
  client.changeFile.mockClear();
  await waitFor(() => expect(linesOf()).toEqual(['-a', '+b', '-a', '+b', '-a', '+b']));
  client.changeFile.mockRejectedValueOnce(new Error('git did not finish in time'));
  const now = { changes: listing([files[0], changed('b.txt', { digest: '2' }), files[2]]) };
  // As a thread comes back, its list is read first.
  reopen({ changes: null });
  again(now);
  expect(linesOf()).toEqual(['-a', '+b', '-a', '+b', '-a', '+b']);
  expect(await screen.findByText(/git did not finish in time/)).toBeTruthy();
  expect(asked()).toEqual(['b.txt']);
  reopen(now);
  await waitFor(() => expect(linesOf()).toEqual(['-a', '+b', '-a', '+b', '-a', '+b']));
  expect(screen.queryByText(/git did not finish in time/)).toBeNull();
  expect(asked()).toEqual(['b.txt', 'b.txt']);
});

test('three diffs are read at one time, those of files that left the list no more', async () => {
  const asked: { path: string; signal: AbortSignal; come: () => void }[] = [];
  const reader = new DiffReader(
    (path, signal) =>
      new Promise((resolve) => asked.push({ path, signal, come: () => resolve(diffOf(path, '@@ -1 +1 @@\n-a\n+b')) })),
  );
  const paths = () => asked.map(({ path }) => path);
  const files = ['a', 'b', 'c', 'd', 'e'].map((path) => changed(path));
  reader.list(files);
  reader.need(['a', 'b', 'c', 'd', 'e', 'unknown']);
  expect(paths()).toEqual(['a', 'b', 'c']);
  asked[1].come();
  await vi.waitFor(() => expect(paths()).toEqual(['a', 'b', 'c', 'd']));
  reader.list(files.slice(1));
  expect(asked.map(({ signal }) => signal.aborted)).toEqual([true, false, false, false, false]);
  expect(paths()).toEqual(['a', 'b', 'c', 'd', 'e']);
  expect([...reader.read.keys()]).toEqual(['b']);
  reader.stop();
  expect(asked.filter(({ signal }) => signal.aborted).map(({ path }) => path)).toEqual(['a', 'c', 'd', 'e']);
});

test('a file with no lines to show says why, and claims no zero counts', async () => {
  const none = { patch: '', additions: 0, deletions: 0 };
  renderChanges(
    [
      changed('a.bin', { binary: true, counts_unknown: true, ...none }),
      changed('b.log', { counts_unknown: true, ...none }),
      changed('docs/new.md', { old_path: 'docs/old.md', status: 'renamed', ...none }),
      changed('mode.sh', none),
    ],
    {
      'a.bin': diffOf('a.bin', '', { ...none, binary: true, counts_unknown: true }),
      'b.log': diffOf('b.log', '', { ...none, truncated: true, counts_unknown: true }),
      'docs/new.md': diffOf('docs/new.md', '', { ...none, old_path: 'docs/old.md' }),
      'mode.sh': diffOf('mode.sh', '', none),
    },
  );
  expect(await screen.findByText(/^Binary file: no textual diff is available\./)).toBeTruthy();
  expect(await screen.findByText('The diff exceeded its size limit and is unavailable.')).toBeTruthy();
  expect(await screen.findByText('Renamed from docs/old.md: no textual changes.')).toBeTruthy();
  expect(await screen.findByText('No textual changes in mode.sh.')).toBeTruthy();
  for (const path of ['a.bin', 'b.log'])
    expect((await changedFile(path)).queryByRole('img', { name: /added|removed/ })).toBeNull();
  const renamed = document.querySelector('[data-nd-file$="docs/new.md"] .nd-listing-name')!;
  expect(renamed.textContent).toMatch(/old\.md.*new\.md/);
});

test('an added comment goes to its line, with the text of that line, and out as one message', async () => {
  const { user, client } = renderChanges([changed('a.txt')], diffs, thread('add'));
  await user.click(await screen.findByRole('button', { name: 'Comment on removed line 2' }));
  const box = screen.getByRole('textbox', { name: 'Comment on removed line 2' });
  await waitFor(() => expect(document.activeElement).toBe(box));
  await user.type(box, ' Keep this line. ');
  await user.click(screen.getByRole('button', { name: 'Add to the comments' }));
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.getByText('Keep this line.')).toBeTruthy();
  expect(screen.getByText('Not sent yet')).toBeTruthy();
  expect(JSON.parse(localStorage.getItem('uam.review.add')!).comments).toMatchObject([
    { path: 'a.txt', side: 'old', line: 2, code: 'two', body: 'Keep this line.' },
  ]);
  // Its words can change until it goes.
  await user.click(screen.getByRole('button', { name: 'Edit the comment' }));
  const again = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Comment on removed line 2' });
  expect(again.value).toBe('Keep this line.');
  await user.type(again, ' Please.');
  await user.click(screen.getByRole('button', { name: 'Add to the comments' }));
  await user.click(screen.getByRole('button', { name: 'Send 1 comment' }));
  expect(await screen.findByText('Comment queued: it goes out after this turn.')).toBeTruthy();
  const [[id, text, , mode]] = client.prompt.mock.calls;
  expect([id, mode]).toEqual(['add', 'queue']);
  expect(text).toMatch(/a\.txt, removed line 2:[\s\S]*> two[\s\S]*Keep this line\. Please\./);
  expect(screen.queryByText('Not sent yet')).toBeNull();
  expect(localStorage.getItem('uam.review.add')).toBeNull();
});

test('Send now sends the one that is being written, and what comes in while it goes stays in its field', async () => {
  const { user, client } = renderChanges([changed('a.txt')], diffs, thread('now'));
  let took: (sub: Awaited<ReturnType<typeof client.prompt>>) => void = () => {};
  client.prompt.mockImplementationOnce(() => new Promise((resolve) => (took = resolve)));
  await user.click(await screen.findByRole('button', { name: 'Comment on line 1' }));
  await user.type(screen.getByRole('textbox'), 'First');
  await user.click(screen.getByRole('button', { name: 'Add to the comments' }));
  await user.click(screen.getByRole('button', { name: 'Comment on line 3' }));
  const now = () => screen.getByRole('button', { name: 'Send now' });
  expect(now()).toHaveProperty('disabled', true);
  const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Comment on line 3' });
  await user.type(box, 'Second');
  await user.click(now());
  expect(client.prompt.mock.calls[0][1]).toContain('Second');
  expect(client.prompt.mock.calls[0][1]).not.toContain('First');
  // A second press while it goes sends nothing.
  await user.click(now());
  await user.type(box, ' and more');
  await act(async () => took({ request_id: 'r', status: 'accepted', time: '' }));
  expect(client.prompt).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Comment sent to the thread.')).toBeTruthy();
  expect(box.value).toBe('Second and more');
  await user.click(now());
  await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
  // The one that was only added still waits.
  expect(screen.getByRole('button', { name: 'Send 1 comment' })).toBeTruthy();
});

test('Discard throws the words away, Escape keeps them; a field with none only closes', async () => {
  const { user } = renderChanges([changed('a.txt')], diffs, thread('discard'));
  const open = async () => user.click(await screen.findByRole('button', { name: 'Comment on line 1' }));
  await open();
  await user.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('textbox')).toBeNull();
  await open();
  await user.type(screen.getByRole('textbox'), 'Not this');
  await user.keyboard('{Escape}');
  if (!screen.queryByRole('textbox')) await open();
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Not this');
  await user.click(screen.getByRole('button', { name: 'Discard' }));
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(localStorage.getItem('uam.review.discard')).toBeNull();
});

test('Comment on a part opens at its first changed line', async () => {
  const { user } = renderChanges([changed('a.txt')], diffs, thread('part'));
  await user.click((await bar(/unchanged lines/)).getByRole('button', { name: 'Comment' }));
  expect(screen.getByRole('textbox', { name: 'Comment on removed line 21' })).toBeTruthy();
});

test('a line asked for opens its comment one time; what is written there stays as another line is asked for', async () => {
  const ask = (at: number, line: number) => ({ files: ['/repo/a.txt'], latest: true, at, line });
  const { user, again } = renderChanges([changed('a.txt')], diffs, { ...thread('ask'), turn: ask(1, 1) });
  const box = (line: number) => screen.findByRole<HTMLTextAreaElement>('textbox', { name: `Comment on line ${line}` });
  await user.type(await box(1), 'For line 1');
  again({ turn: ask(2, 3) });
  expect((await box(3)).value).toBe('');
  expect((await box(1)).value).toBe('For line 1');
  await user.click(await box(3));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Comment on line 3' })).toBeNull());
  again({ turn: ask(2, 3), changes: listing([changed('a.txt', { digest: '2' })]) });
  await waitFor(() => expect(linesOf()).toContain('+TWO'));
  expect(screen.queryByRole('textbox', { name: 'Comment on line 3' })).toBeNull();
});

test('a thread that takes no message shows its comments, and offers no Comment, Revert or Send', async () => {
  localStorage.setItem(
    'uam.review.done',
    JSON.stringify({
      viewed: {},
      comments: [{ id: 'c', path: 'a.txt', side: 'old', line: 2, code: 'two', body: 'Keep this line.' }],
    }),
  );
  renderChanges([undoable('a.txt')], diffs, thread('done', { stage: 'archived' }));
  expect(await screen.findByText('Keep this line.')).toBeTruthy();
  for (const name of [/^Comment/, 'Revert', /^Send/, 'Edit the comment'])
    expect(screen.queryByRole('button', { name })).toBeNull();
});

test('Revert takes one part back at once, and Undo at its place brings it back', async () => {
  const { user, client, onRefresh, again } = renderChanges([undoable('a.txt')], diffs, thread('undo'));
  client.revertChange.mockResolvedValueOnce({ ok: true, undo: 'u1' });
  await user.click((await bar(/unchanged lines/)).getByRole('button', { name: 'Revert' }));
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(client.revertChange.mock.calls).toEqual([
    ['undo', 'a.txt', '@@ -20,3 +20,3 @@\n twenty\n-old\n+new\n end\n', undefined, undefined, true],
  ]);
  await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
  client.changeFile.mockResolvedValue(diffOf('a.txt', TWO.split('\n@@ -20')[0]));
  again({ changes: listing([undoable('a.txt', { digest: '2' })]) });
  await waitFor(() => expect(linesOf()).not.toContain('+new'));
  const note = revertedAt('a.txt');
  // After the last line of the part before it.
  let before = note.previousElementSibling!;
  while (!before.querySelector('.nd-listing-line')) before = before.previousElementSibling!;
  expect(codeOf([...before.querySelectorAll('.nd-listing-line')].at(-1)!)).toBe(' three');
  await user.click(within(note).getByRole('button', { name: 'Undo' }));
  expect(client.undoRevert.mock.calls).toEqual([['undo', 'u1']]);
  await waitFor(() => expect(screen.queryByText(/^You reverted/)).toBeNull());
  expect(onRefresh).toHaveBeenCalledTimes(2);
});

test('the same change can be reverted again after Undo, and after the agent made it again', async () => {
  const { user, client, again } = renderChanges([undoable('a.txt')], diffs, thread('again'));
  const press = async (undo: string) => {
    client.revertChange.mockResolvedValueOnce({ ok: true, undo });
    await user.click((await bar(/unchanged lines/)).getByRole('button', { name: 'Revert' }));
  };
  await press('u1');
  // The file had no other change, so it leaves the list.
  await screen.findByText(/^You reverted/);
  again({ changes: listing([undoable('b.txt')]) });
  await user.click(await screen.findByRole('button', { name: 'Undo' }));
  again({ changes: listing([undoable('a.txt')]) });
  await press('u2');
  expect(client.revertChange).toHaveBeenCalledTimes(2);
  await screen.findByText(/^You reverted/);
  again({ changes: listing([undoable('b.txt')]) });
  again({ changes: listing([undoable('a.txt')]) });
  await press('u3');
  expect(client.revertChange).toHaveBeenCalledTimes(3);
});

test('a file that is reverted keeps its place and its Undo, also as the panel opens again', async () => {
  const files = [undoable('a.txt'), undoable('b.txt', { additions: 4, deletions: 2 }), undoable('c.txt')];
  const { user, client, again, reopen } = renderChanges(files, diffs, thread('file'));
  client.revertChange.mockResolvedValueOnce({ ok: true, undo: 'u2' });
  await user.click((await openMenu(user, 'Actions for b.txt')).getByRole('menuitem', { name: /^Revert file \+/ }));
  // The digest of the list goes with it, so the service can refuse a file that changed since.
  expect(client.revertChange.mock.calls).toEqual([['file', 'b.txt', undefined, '1', undefined, true]]);
  const left = [files[0], files[2]];
  again({ changes: listing(left) });
  await waitFor(() => expect(filesShown()).toEqual(['a.txt', 'b.txt', 'c.txt']));
  expect(within(revertedAt('b.txt')).getByRole('img', { name: '4 added, 2 removed' })).toBeTruthy();
  reopen({ changes: listing(left) });
  // Another change of the file came after it: the reason stands at the top, and Undo stays for when that goes away.
  client.undoRevert
    .mockRejectedValueOnce(new ApiError(409, 'b.txt changed after the revert.', { code: 'undo_changed' }))
    .mockRejectedValueOnce(new ApiError(410, 'Too much time went by.', { code: 'undo_gone' }));
  const undo = await screen.findByRole('button', { name: 'Undo' });
  await user.click(undo);
  const says = (why: string) => screen.findByText(`Could not undo the revert in b.txt: ${why}`);
  await says('b.txt changed after the revert.');
  await user.click(undo);
  await says('Too much time went by.');
  expect(screen.queryByText(/^You reverted/)).toBeNull();
  expect(filesShown()).toEqual(['a.txt', 'c.txt']);
});

test('the Undo of a revert goes when the service has started again, and stays while only the connection was lost', async () => {
  const files = [undoable('a.txt'), undoable('b.txt')];
  const { user, client, again, reopen } = renderChanges(files, diffs, { ...thread('started'), started: 'one' });
  const undos = () => screen.queryAllByRole('button', { name: 'Undo' }).length;
  const revert = async (path: string, undo: string) => {
    client.revertChange.mockResolvedValueOnce({ ok: true, undo });
    await user.click((await openMenu(user, `Actions for ${path}`)).getByRole('menuitem', { name: /^Revert file \+/ }));
  };
  await revert('a.txt', 'u1');
  again({ changes: listing([files[1]]), started: 'one' });
  await waitFor(() => expect(undos()).toBe(1));
  // The page does not know the start for a moment.
  again({ changes: listing([files[1]]) });
  expect(undos()).toBe(1);
  again({ changes: listing([files[1]]), started: 'two' });
  await waitFor(() => expect(undos()).toBe(0));
  expect(filesShown()).toEqual(['b.txt']);
  // A revert of now has its Undo, also as the panel opens again.
  await revert('b.txt', 'u2');
  again({ changes: listing([]), started: 'two' });
  await waitFor(() => expect(undos()).toBe(1));
  reopen({ changes: listing([]), started: 'two' });
  await user.click(await screen.findByRole('button', { name: 'Undo' }));
  expect(client.undoRevert.mock.calls).toEqual([['started', 'u2']]);
});

test('a revert that has no Undo asks first', async () => {
  const { user, client } = renderChanges(
    [changed('a.txt'), undoable('b.txt')],
    { ...diffs, 'b.txt': diffOf('b.txt', TWO) },
    thread('no'),
  );
  await user.click((await openMenu(user, 'Actions for a.txt')).getByRole('menuitem', { name: /^Revert file… \+/ }));
  let ask = within(await screen.findByRole('alertdialog', { name: 'Revert this file?' }));
  expect(
    ask.getByText(
      'a.txt goes back to how it was before this thread changed it. Any other changes made to it are lost too. You cannot undo this.',
    ),
  ).toBeTruthy();
  await user.click(ask.getByRole('button', { name: 'Cancel' }));
  expect(client.revertChange).not.toHaveBeenCalled();
  // The service can also say so only as it is asked: nothing was reverted then.
  client.revertChange.mockRejectedValueOnce(new ApiError(409, 'b.txt is too large for Undo.', { code: 'no_undo' }));
  const file = await changedFile('b.txt');
  await user.click(file.getAllByRole('button', { name: 'Revert' }).at(-1)!);
  ask = within(await screen.findByRole('alertdialog', { name: 'Revert this part?' }));
  expect(ask.getByText(/^This part of b\.txt .* You cannot undo this\.$/)).toBeTruthy();
  await user.click(ask.getByRole('button', { name: 'Revert part' }));
  await waitFor(() => expect(client.revertChange).toHaveBeenCalledTimes(2));
  expect(client.revertChange.mock.calls.map((call) => call[5])).toEqual([true, undefined]);
  expect(client.revertChange.mock.calls[1][2]).toBe(client.revertChange.mock.calls[0][2]);
  expect(screen.queryByText(/^You reverted/)).toBeNull();
});

test('while one part is reverted, the others of its file wait for their new lines', async () => {
  const { user, client, again } = renderChanges(
    [undoable('a.txt')],
    { 'a.txt': diffOf('a.txt', `${TWO}\n@@ -40 +40 @@\n-x\n+y`) },
    thread('wait'),
  );
  let done = () => {};
  client.revertChange.mockImplementationOnce(() => new Promise((resolve) => (done = () => resolve({ ok: true }))));
  await user.click((await bar(/^17|^16/)).getByRole('button', { name: 'Revert' }));
  await user.click((await bar(/^1[0-9] unchanged(?!.*Undo)/)).getByRole('button', { name: /Revert/ }));
  await user.click(screen.getAllByRole('button', { name: /^Revert/ }).at(-1)!);
  expect(client.revertChange).toHaveBeenCalledTimes(1);
  await act(async () => done());
  client.changeFile.mockResolvedValue(diffOf('a.txt', TWO));
  again({ changes: listing([undoable('a.txt', { digest: '2' })]) });
  await waitFor(() => expect(linesOf()).not.toContain('+y'));
  await user.click(screen.getAllByRole('button', { name: /^Revert/ }).at(-1)!);
  expect(client.revertChange).toHaveBeenCalledTimes(2);
});

test('only files in the folder of the thread open whole', async () => {
  const { user, onOpenFile } = renderChanges(
    [],
    {},
    { changes: listing([changed('sub/a.go'), changed('top.go')], { prefix: 'sub/' }) },
  );
  await user.click((await openMenu(user, 'Actions for sub/a.go')).getByRole('menuitem', { name: 'Open file' }));
  expect(onOpenFile.mock.calls.map(([path]) => path)).toEqual(['a.go']);
  expect((await openMenu(user, 'Actions for top.go')).queryByRole('menuitem', { name: 'Open file' })).toBeNull();
});

test('Viewed folds the file and holds until the file changes', async () => {
  const { user, again } = renderChanges([changed('a.txt'), changed('b.txt')], diffs, thread('seen'));
  await user.click(await screen.findByRole('checkbox', { name: 'Viewed a.txt' }));
  expect(screen.getByText('1 viewed')).toBeTruthy();
  await waitFor(() => expect(linesOf('a.txt')).toEqual([]));
  expect(linesOf('b.txt').length).toBeGreaterThan(0);
  again({ changes: listing([changed('a.txt', { digest: '2' }), changed('b.txt')]) });
  expect(await screen.findByText('Changed since viewed')).toBeTruthy();
  await waitFor(() => expect(linesOf('a.txt').length).toBeGreaterThan(0));
  expect(screen.queryByText('1 viewed')).toBeNull();
});

test('a letter in a comment is kept with the thread, and the field is there again with the panel', async () => {
  const first = renderChanges([changed('a.txt')], diffs, thread('letters'));
  await first.user.click(await screen.findByRole('button', { name: 'Comment on line 1' }));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep' } });
  first.unmount();
  renderChanges([changed('a.txt')], diffs, thread('letters'));
  const box = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Comment on line 1' });
  expect(box.value).toBe('Keep');
  // It does not take the reader to it.
  expect(document.activeElement).not.toBe(box);
});

test('a bar says how many lines are left out before a part, or which lines it covers', async () => {
  renderChanges([changed('a.txt'), changed('gone.txt', { status: 'deleted' })], {
    'a.txt': diffOf('a.txt', '@@ -1,2 +1,2 @@\n-a\n+b\n c\n@@ -4,2 +4,2 @@\n-d\n+e\n f'),
    'gone.txt': { ...diffOf('gone.txt', ''), patch: '--- a/gone.txt\n+++ /dev/null\n@@ -1,3 +0,0 @@\n-a\n-b\n-c\n' },
  });
  await bar(/^1 unchanged line(?!s)/);
  await bar(/^Removed lines 1–3/);
});

test('the list says what is shell work, and holds the other files of the folder apart, to read only', async () => {
  const { user } = renderChanges(
    [],
    {},
    {
      changes: listing([changed('src/app.ts'), changed('data/regions.json', { session_tracked: true })], {
        others: [changed('notes.txt', { status: 'untracked' })],
      }),
    },
  );
  expect((await changedFile('data/regions.json')).getByText('Session tracking')).toBeTruthy();
  expect((await changedFile('src/app.ts')).queryByText('Session tracking')).toBeNull();
  expect((await changedFile('data/regions.json')).queryByRole('button', { name: 'Revert' })).toBeNull();
  const menu = await openMenu(user, 'Actions for data/regions.json');
  expect(menu.getByRole('menuitem', { name: /Revert file/ }).getAttribute('aria-disabled')).toBe('true');
  expect(menu.getByText('Recorded by session tracking; revert is only offered for edit-tool changes')).toBeTruthy();
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: '2 files' }));
  // They wait behind one line, and none of them opens.
  expect(screen.queryByText('notes.txt')).toBeNull();
  await user.click(screen.getByRole('button', { name: /^Also changed here, not by this thread/ }));
  await user.click(screen.getByText('notes.txt'));
  expect(screen.getByRole('list', { name: 'Changed files' })).toBeTruthy();
});

test('a thread with no change of its own shows the other changed files of the folder at once', async () => {
  const others = [changed('notes.txt', { status: 'untracked' })];
  const { user, again } = renderChanges([], {}, { changes: listing([], { others }) });
  expect(screen.getByText('This thread changed no files.')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: /^Also changed here, not by this thread/ }));
  expect(screen.getByText('notes.txt')).toBeTruthy();
  // The full width has them as well.
  again({ expanded: true });
  expect(screen.getByText('notes.txt')).toBeTruthy();
  again({ changes: listing([]) });
  expect(screen.getByText('This thread changed no files.')).toBeTruthy();
  expect(screen.queryByRole('list', { name: 'Changed files' })).toBeNull();
});

test('the list goes to a file with a comment, and can leave out what is viewed', async () => {
  localStorage.setItem(
    'uam.review.list',
    JSON.stringify({
      viewed: { 'a.txt': '1' },
      comments: [{ id: 'c', path: 'web/b.txt', side: 'new', line: 1, code: 'b', body: 'Why?' }],
    }),
  );
  const { user } = renderChanges([changed('a.txt'), changed('web/b.txt')], diffs, thread('list'));
  await user.click(await screen.findByRole('button', { name: '2 files' }));
  const rows = () =>
    within(screen.getByRole('list', { name: 'Changed files' })).getAllByRole('button', { name: /^[ab]\.txt/ });
  expect(rows()).toHaveLength(2);
  await user.click(screen.getByRole('button', { name: /not viewed/ }));
  expect(rows()).toHaveLength(1);
  await user.click(screen.getByRole('button', { name: 'b.txt', exact: true }));
  expect(screen.queryByRole('list', { name: 'Changed files' })).toBeNull();
  expect(await screen.findByText('Why?')).toBeTruthy();
});

test('comments that could not be sent stay, and the same message goes with the same request', async () => {
  const saved = JSON.stringify({
    viewed: {},
    comments: [
      { id: 'c1', path: 'a.txt', line: 1, side: 'new', code: 'one', body: 'Please fix' },
      { id: 'c2', path: 'a.txt', line: 2, side: 'new', code: 'TWO', body: 'Add a test' },
    ],
  });
  localStorage.setItem('uam.review.retry', saved);
  const { user, client } = renderChanges([changed('a.txt')], diffs, thread('retry'));
  client.prompt
    .mockRejectedValueOnce(new Error('Connection lost'))
    .mockResolvedValueOnce({ request_id: 'r', status: 'rejected', time: '' });
  const send = await screen.findByRole('button', { name: 'Send 2 comments' });
  await user.click(send);
  await screen.findByText(/Could not send the comments: Connection lost/);
  expect(localStorage.getItem('uam.review.retry')).toBe(saved);
  await user.click(send);
  await screen.findByText('The thread did not take the comments.');
  expect(localStorage.getItem('uam.review.retry')).toBe(saved);
  const [first, retry] = client.prompt.mock.calls;
  expect(first[2]).toBeTruthy();
  expect(retry).toEqual(first);
  await user.click(screen.getAllByRole('button', { name: 'Remove the comment' })[0]);
  await user.click(screen.getByRole('button', { name: 'Send 1 comment' }));
  await screen.findByText(/^Comment queued/);
  const [, text, id] = client.prompt.mock.calls[2];
  expect(text).toContain('Add a test');
  expect(text).not.toContain('Please fix');
  expect(id).not.toBe(first[2]);
  expect(localStorage.getItem('uam.review.retry')).toBeNull();
});

test('a file that the service will not revert says why, and the question before a revert says what goes', async () => {
  const { user, client } = renderChanges(
    [
      changed('docs/new.md', { old_path: 'docs/old.md', status: 'renamed', committed: 'committed', digest: 'r1' }),
      changed('notes.txt', { status: 'untracked', no_revert: true }),
      changed('src/new.ts', { status: 'untracked' }),
    ],
    {},
    thread('why'),
  );
  expect((await changedFile('notes.txt')).queryByRole('button', { name: 'Revert' })).toBeNull();
  const menu = await openMenu(user, 'Actions for notes.txt');
  expect(menu.getByRole('menuitem', { name: /Revert file/ }).getAttribute('aria-disabled')).toBe('true');
  expect(
    menu.getByText('In no commit and not created by this thread; reverting would remove content it did not write'),
  ).toBeTruthy();
  await user.keyboard('{Escape}');
  const ask = async (path: string) => {
    await user.click((await openMenu(user, `Actions for ${path}`)).getByRole('menuitem', { name: /^Revert file… \+/ }));
    return within(await screen.findByRole('alertdialog'));
  };
  const added = await ask('src/new.ts');
  expect(added.getByText(/: the new file is deleted\./)).toBeTruthy();
  await user.click(added.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  // A committed rename goes back as a pair.
  const renamed = await ask('docs/new.md');
  expect(
    renamed.getByText(
      'docs/old.md comes back as it was before this thread committed or changed it, and docs/new.md is deleted. Any other changes made to them are lost too. You cannot undo this.',
    ),
  ).toBeTruthy();
  await user.click(renamed.getByRole('button', { name: 'Revert file' }));
  await waitFor(() =>
    expect(client.revertChange.mock.calls).toEqual([['why', 'docs/new.md', undefined, 'r1', 'docs/old.md', undefined]]),
  );
});

test("a refused revert's message names the file one time", async () => {
  const { user, client } = renderChanges([undoable('a.txt')], diffs, thread('refused'));
  const refused = 'cannot revert a.txt: another thread in this folder also edited it';
  client.revertChange
    .mockRejectedValueOnce(new Error(refused))
    .mockRejectedValueOnce(new Error('the file changed since this diff was read; refresh and try again'));
  const revert = async () =>
    user.click((await openMenu(user, 'Actions for a.txt')).getByRole('menuitem', { name: /^Revert file \+/ }));
  await revert();
  expect((await screen.findByRole('alert')).textContent).toBe(refused);
  await revert();
  await waitFor(() =>
    expect(screen.getByRole('alert').textContent).toBe(
      'Could not revert a.txt: the file changed since this diff was read; refresh and try again',
    ),
  );
});
