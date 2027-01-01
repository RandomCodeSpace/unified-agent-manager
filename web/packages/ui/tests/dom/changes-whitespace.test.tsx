// "Hide whitespace changes" in Changes: what stays on screen, and that no revert undoes a change it hides.
import { screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import type { ChangeFile, FileDiff } from '../../src/api';
import { bar, changed, changedFile, codeOf, linesOf, listing, renderChanges } from './changesSheet';
import { openMenu, type User } from './render';

const context = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => ` line ${from + i}`).join('\n');
const MIXED = `@@ -1,4 +1,4 @@\n-  one\n+one\n-two\n+TWO\n${context(3, 4)}`;
const CLEAN = `@@ -20,3 +20,3 @@\n line 20\n-old\n+new\n line 22`;
const diffs: Record<string, FileDiff> = {
  'src/app.ts': {
    path: 'src/app.ts',
    additions: 4,
    deletions: 4,
    patch: `--- a/src/app.ts\n+++ b/src/app.ts\n${MIXED}\n@@ -10 +10 @@\n-\tx\n+  x\n${CLEAN}\n`,
  },
  'src/tabs.ts': {
    path: 'src/tabs.ts',
    additions: 1,
    deletions: 1,
    patch: '--- a/src/tabs.ts\n+++ b/src/tabs.ts\n@@ -1 +1 @@\n-\ta\n+  a\n',
  },
  'src/zed.ts': {
    path: 'src/zed.ts',
    additions: 1,
    deletions: 1,
    patch: '--- a/src/zed.ts\n+++ b/src/zed.ts\n@@ -1 +1 @@\n-a\n+b\n',
  },
};
const files: ChangeFile[] = Object.values(diffs).map(({ path, additions, deletions }) =>
  changed(path, { additions, deletions, undoable: true, ...(path === 'src/tabs.ts' ? { only_whitespace: true } : {}) }),
);
const HIDE = 'uam.changes.hideWhitespace';

afterEach(() => localStorage.clear());

function changes() {
  const page = renderChanges(files, diffs);
  const { client, again } = page;
  return {
    ...page,
    revert: client.revertChange,
    /** The agent changes src/zed.ts, or takes its changes back (no patch). */
    become(digest: string, patch?: string) {
      if (patch) client.changeFile.mockResolvedValue({ ...diffs['src/zed.ts'], patch: `--- a/z\n+++ b/z\n${patch}` });
      const now = files.flatMap((f) => (f.path !== 'src/zed.ts' ? [f] : patch ? [{ ...f, digest }] : []));
      again({ changes: listing(now) });
    },
  };
}
const app = () => linesOf('src/app.ts');
const zed = () => linesOf('src/zed.ts');
async function toggle(user: User) {
  const menu = await openMenu(user, 'More for Changes');
  await user.click(menu.getByRole('menuitemcheckbox', { name: 'Hide whitespace changes' }));
  await user.keyboard('{Escape}');
}
const revertFile = async (user: User, path: string) => {
  const menu = await openMenu(user, `Actions for ${path}`);
  const item = menu.getByRole('menuitem', { name: /Revert file/ });
  const off = item.getAttribute('aria-disabled') === 'true' ? item.closest('[role="menu"]')!.textContent : null;
  await user.keyboard('{Escape}');
  return off;
};
const comment = async (user: User, path: string, line: number) =>
  user.click(await (await changedFile(path)).findByRole('button', { name: `Comment on line ${line}` }));
const box = (line: number) => screen.getByRole<HTMLTextAreaElement>('textbox', { name: `Comment on line ${line}` });

test('hidden, a whitespace change reads as unchanged; the counts stay, and a file with nothing else says so', async () => {
  const { user } = changes();
  await waitFor(() => expect(app()).toContain('-  one'));
  await toggle(user);
  await waitFor(() => expect(app()).not.toContain('-  one'));
  expect(app()).toEqual([' one', '-two', '+TWO', ' line 3', ' line 4', ' line 20', '-old', '+new', ' line 22']);
  await bar(/^15 unchanged lines · whitespace changes hidden/);
  expect((await changedFile('src/app.ts')).getByRole('img', { name: '4 added, 4 removed' })).toBeTruthy();
  expect(await screen.findByText('Only whitespace changed in src/tabs.ts.')).toBeTruthy();
  expect(localStorage.getItem(HIDE)).toBe('true');
});

test('hidden, only what shows whole can be reverted, and a comment goes to the real line', async () => {
  localStorage.setItem(HIDE, 'true');
  const { user, revert } = changes();
  await waitFor(() => expect(app()).toContain('+TWO'));
  const [mixed, clean] = (await changedFile('src/app.ts')).getAllByRole('button', { name: /^Revert/ });
  // The part with a hidden change says why it does not revert; a press on it does nothing.
  expect([mixed, clean].map((b) => b.getAttribute('aria-disabled'))).toEqual(['true', null]);
  await user.click(mixed);
  expect(
    (await screen.findAllByText('This part has whitespace changes that are hidden. Show them to revert it.')).length,
  ).toBeGreaterThan(0);
  expect(revert).not.toHaveBeenCalled();
  await user.click(clean);
  expect(revert.mock.calls.map((call) => call[2])).toEqual([`${CLEAN}\n`]);
  // Nor does the whole file, which would take the hidden changes too.
  expect(await revertFile(user, 'src/app.ts')).toContain(
    'Whitespace changes are hidden. Show them to revert the file.',
  );
  expect(await revertFile(user, 'src/tabs.ts')).toContain('Whitespace changes are hidden.');
  // A file that hides nothing reverts as ever.
  expect(await revertFile(user, 'src/zed.ts')).toBeNull();
  await comment(user, 'src/app.ts', 21);
  await user.type(box(21), 'Why?');
  await user.click(screen.getByRole('button', { name: 'Add to the comments' }));
  expect(JSON.parse(localStorage.getItem('uam.review.own')!).comments).toMatchObject([{ line: 21, code: 'new' }]);
});

test('shown again, each part reverts whole, and what is written of a comment stays', async () => {
  localStorage.setItem(HIDE, 'true');
  const { user, revert } = changes();
  await comment(user, 'src/app.ts', 21);
  await user.type(box(21), 'Half a thought');
  await comment(user, 'src/app.ts', 21); // the same line again
  await toggle(user);
  await waitFor(() => expect(app()).toContain('-  one'));
  expect(box(21).value).toBe('Half a thought');
  expect(document.querySelector('[data-draft=""]')!.contains(box(21))).toBe(true); // an update still waits for it
  // The part that was hidden is there, with a Revert of its own.
  await user.click((await bar(/^5 unch/)).getByRole('button', { name: 'Revert' }));
  expect(revert.mock.calls.map((call) => call[2])).toEqual(['@@ -10,1 +10,1 @@\n-\tx\n+  x\n']);
});

test('hidden, a new version of the file that cannot be read keeps Revert file off', async () => {
  localStorage.setItem(HIDE, 'true');
  const { user, client, again } = changes();
  await waitFor(() => expect(zed()).toEqual(['-a', '+b']));
  expect(await revertFile(user, 'src/zed.ts')).toBeNull();
  // The agent changes it again, and the read of its diff fails.
  client.changeFile.mockRejectedValue(new Error('git did not finish in time'));
  again({ changes: listing(files.map((f) => (f.path === 'src/zed.ts' ? { ...f, digest: '2' } : f))) });
  expect(await screen.findByText(/git did not finish in time/)).toBeTruthy();
  expect(zed()).toEqual(['-a', '+b']);
  expect(await revertFile(user, 'src/zed.ts')).toContain('Whitespace changes are hidden.');
});

test('hidden, a diff is parsed once', async () => {
  localStorage.setItem(HIDE, 'true');
  let reads = 0;
  const { patch, ...rest } = diffs['src/zed.ts'];
  const file = {
    ...rest,
    get patch() {
      reads++;
      return patch;
    },
  };
  const { user } = renderChanges(files.slice(2), { 'src/zed.ts': file });
  await waitFor(() => expect(zed()).toEqual(['-a', '+b']));
  await toggle(user);
  await user.click(screen.getByRole('checkbox', { name: 'Viewed src/zed.ts' }));
  // One parse asks whether there is a patch, and takes it.
  expect(reads).toBe(2);
});

test('a comment on a hidden line keeps the whole diff on screen until it is sent or gone', async () => {
  const { user } = changes();
  await comment(user, 'src/app.ts', 10);
  await user.type(box(10), 'Keep the tab');
  await toggle(user);
  await waitFor(() => expect(localStorage.getItem(HIDE)).toBe('true'));
  expect(box(10).value).toBe('Keep the tab');
  expect(app()).toContain('-\tx');
  // All that a revert takes is on screen.
  expect(await revertFile(user, 'src/app.ts')).toBeNull();
  // Written to its end it waits for the others, still under its line.
  await user.click(screen.getByRole('button', { name: 'Add to the comments' }));
  expect(screen.getByText('Keep the tab')).toBeTruthy();
  expect(app()).toContain('-\tx');
  await user.click(screen.getByRole('button', { name: 'Remove the comment' }));
  await waitFor(() => expect(app()).not.toContain('-\tx'));
  await bar(/whitespace changes hidden/);
});

test('each line keeps the comment that is written for it, and the list says which files have one', async () => {
  const { user } = changes();
  const noted = async () => {
    await user.click(screen.getByRole('button', { name: '3 files' }));
    const names = screen.queryAllByRole('button', { name: /^(app|tabs|zed)\.ts$/ }).map((b) => b.textContent);
    await user.click(screen.getByRole('button', { name: '3 files' }));
    return names;
  };
  await comment(user, 'src/zed.ts', 1);
  await user.keyboard('For b');
  expect(await noted()).toEqual(['zed.ts']);
  await comment(user, 'src/app.ts', 2);
  await user.keyboard('For TWO');
  await comment(user, 'src/app.ts', 3);
  // Nothing is written there, so the next line takes its place.
  await comment(user, 'src/app.ts', 4);
  const boxes = () =>
    screen.getAllByRole<HTMLTextAreaElement>('textbox').map((b) => [b.getAttribute('aria-label'), b.value]);
  expect(boxes()).toEqual([
    ['Comment on line 2', 'For TWO'],
    ['Comment on line 4', ''],
    ['Comment on line 1', 'For b'],
  ]);
  expect(document.activeElement).toBe(box(4));
  await user.click((await changedFile('src/zed.ts')).getByRole('button', { name: 'Add to the comments' }));
  expect(await noted()).toEqual(['zed.ts', 'app.ts']);
  await user.clear(box(2));
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('textbox', { name: 'Comment on line 2' })).toBeNull();
});

test('a comment goes with its line as lines come above it, and is saved there', async () => {
  const { user, become } = changes();
  become('2', '@@ -9,2 +9,3 @@\n first()\n+added()\n last()\n');
  await waitFor(() => expect(zed()).toContain('+added()'));
  await comment(user, 'src/zed.ts', 9);
  await user.keyboard('The first?');
  await user.click(screen.getByRole('button', { name: 'Add to the comments' }));
  await comment(user, 'src/zed.ts', 10);
  await user.keyboard('Why');
  become('3', '@@ -9,2 +9,5 @@\n+one\n+two\n first()\n+added()\n last()\n');
  const moved = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Comment on line 12' });
  expect(document.activeElement).toBe(moved);
  await user.keyboard(' here?');
  expect(moved.value).toBe('Why here?');
  const at = (el: Element) => {
    let piece = el.closest('.nd-listing-place')!.previousElementSibling!;
    while (!piece.querySelector('.nd-listing-line')) piece = piece.previousElementSibling!;
    return codeOf([...piece.querySelectorAll('.nd-listing-line')].at(-1)!);
  };
  expect(at(moved)).toBe('+added()');
  expect(at(screen.getByText('The first?'))).toBe(' first()');
  // The box is there already.
  await comment(user, 'src/zed.ts', 12);
  expect(screen.getAllByRole('textbox')).toEqual([moved]);
  await user.click(screen.getByRole('button', { name: 'Add to the comments' }));
  expect(JSON.parse(localStorage.getItem('uam.review.own')!).comments[1]).toMatchObject({ line: 12, code: 'added()' });
  // Now two lines have that text: nothing says which one it was.
  await comment(user, 'src/zed.ts', 13);
  await user.keyboard('And this?');
  become('4', '@@ -9,2 +9,3 @@\n last()\n last()\n+more()\n');
  await waitFor(() => expect(zed()).toContain('+more()'));
  expect(screen.getByText(/^Line 13: it changed, or it is not in the changes any more\.$/)).toBeTruthy();
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('And this?');
});

test('a comment outlives new versions of its file: the box keeps the reader in it, and stands by itself once its line is gone', async () => {
  const { user, become } = changes();
  await comment(user, 'src/zed.ts', 1);
  await user.keyboard('Why b');
  await user.keyboard('{ArrowLeft}');
  // The line moves to another row of the diff.
  become('2', '@@ -1,2 +1,1 @@\n-0\n-a\n+b\n');
  await waitFor(() => expect(zed()).toContain('-0'));
  expect(document.activeElement).toBe(box(1));
  await user.keyboard('not ');
  expect(box(1).value).toBe('Why not b');

  become('3', '@@ -7 +7 @@\n-x\n+y\n');
  expect((await screen.findByText(/it changed, or it is not in the changes any more\./)).textContent).toMatch(
    /^Line 1:/,
  );
  expect(document.activeElement).toBe(screen.getByRole('textbox'));
  // It stands at the head of its file, before the lines.
  const first = document.querySelector('[data-nd-file$="src/zed.ts"] .nd-listing-line')!;
  expect(screen.getByRole('textbox').compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await user.keyboard('{End}?');
  become('4');
  const left = await changedFile('src/zed.ts');
  expect(await left.findByText('It has no changes any more.')).toBeTruthy();
  expect(left.getByText(/it is not in the changes any more\./).textContent).toMatch(/^Line 1:/);
  expect(left.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Why not b?');
  // It can go out with the others, or away.
  await user.click(left.getByRole('button', { name: 'Add to the comments' }));
  expect(screen.getByText('Why not b?')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Send 1 comment' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Remove the comment' }));
  await waitFor(() => expect(screen.queryByRole('group', { name: 'src/zed.ts' })).toBeNull());
});
