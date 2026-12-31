// "Hide whitespace changes" in Changes: what stays on screen, and that no revert undoes a change it hides.
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { api, type ChangeFile, type FileDiff } from '../../src/api';
import { openChanges, openMenu, openTask, type User } from './render';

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
const files: ChangeFile[] = Object.values(diffs).map(({ path, additions, deletions }) => ({
  path,
  additions,
  deletions,
  status: 'modified',
  digest: '1',
  ...(path === 'src/tabs.ts' ? { only_whitespace: true } : {}),
}));

beforeEach(() => {
  vi.spyOn(api, 'changes').mockResolvedValue({ scope: 'task', label: '', supported: true, files });
  vi.spyOn(api, 'changeFile').mockImplementation((_id, _scope, path) => Promise.resolve(diffs[path]));
});
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

type Sheet = ReturnType<typeof within>;
async function changes() {
  const { user } = await openTask('t1');
  await openChanges(user);
  return { user, sheet: within(await screen.findByRole('dialog', { name: 'Changes' })) };
}
/** A file's row in the list: its name begins with the file's own, and ends with its state and folder. */
const row = (sheet: Sheet, path: string) => {
  const [dir, name] = path.split('/');
  return sheet.findByRole('button', { name: new RegExp(`^${name} .*, modified, in ${dir}`) });
};
const open = async (user: User, sheet: Sheet, path: string) => {
  await user.click(await row(sheet, path));
  const view = within(await sheet.findByRole('group', { name: `Changes of ${path}` }));
  await waitFor(() => expect(view.queryByLabelText('Loading…')).toBeNull());
  return view;
};
async function toggle(user: User, path: string) {
  const menu = await openMenu(user, `Actions for ${path}`);
  await user.click(menu.getByRole('menuitemcheckbox', { name: 'Hide whitespace changes' }));
  await user.keyboard('{Escape}');
}
/** The lines of the diff, each with its sign, which a style draws. */
const SIGN: Record<string, string> = { added: '+', removed: '-', context: ' ' };
const codeOf = (row: Element) =>
  `${SIGN[row.getAttribute('data-nd-kind') ?? 'context']}${row.querySelector('.nd-listing-text')!.textContent}`;
const lines = () => [...document.querySelectorAll('.nd-listing .nd-listing-line')].map(codeOf);

test('hidden, a whitespace change reads as unchanged; the counts stay, and a file with nothing else says so', async () => {
  const { user, sheet } = await changes();
  await open(user, sheet, 'src/app.ts');
  expect(lines()).toContain('-  one');
  expect(within(await row(sheet, 'src/tabs.ts')).queryByText(/Only whitespace/)).toBeNull();
  await toggle(user, 'src/app.ts');
  await waitFor(() => expect(lines()).not.toContain('-  one'));
  expect(lines()).toEqual([' one', '-two', '+TWO', ' line 3', ' line 4', ' line 20', '-old', '+new', ' line 22']);
  expect(sheet.getByText('Whitespace changes hidden')).toBeTruthy();
  expect([...document.querySelectorAll('.nd-listing-bar')].map((bar) => bar.textContent)).toEqual([
    expect.stringMatching(/^Lines 1–4(?!.*hidden)/),
    expect.stringMatching(/^15 unchanged lines · whitespace changes hidden/),
  ]);
  expect((await row(sheet, 'src/app.ts')).textContent).toContain('+4');
  expect((await row(sheet, 'src/tabs.ts')).textContent).toContain('Only whitespace');
  const tabs = await open(user, sheet, 'src/tabs.ts');
  expect(await tabs.findByText('Only whitespace changed in src/tabs.ts.')).toBeTruthy();
  expect(localStorage.getItem('uam.changes.hideWhitespace')).toBe('true');
});

test('hidden, only what shows whole can be reverted, and a comment goes to the real line', async () => {
  localStorage.setItem('uam.changes.hideWhitespace', 'true');
  const revert = vi.spyOn(api, 'revertChange').mockResolvedValue({ ok: true } as never);
  const { user, sheet } = await changes();
  const view = await open(user, sheet, 'src/app.ts');
  const buttons = view.getAllByRole('button', { name: /^Revert/ });
  // The part with a hidden change says why it does not revert; a press on it does nothing.
  expect(buttons.map((b) => b.getAttribute('aria-disabled'))).toEqual(['true', null]);
  await user.click(buttons[0]);
  expect(
    (await screen.findAllByText('This part has whitespace changes that are hidden. Show them to revert it.')).length,
  ).toBeGreaterThan(0);
  expect(revert).not.toHaveBeenCalled();
  await user.click(buttons[1]);
  expect(revert.mock.calls).toEqual([['t1', 'src/app.ts', `${CLEAN}\n`]]);
  // Nor does the whole file, which would take the hidden changes too.
  let menu = await openMenu(user, 'Actions for src/app.ts');
  expect(menu.getByRole('menuitem', { name: /Revert file/ }).getAttribute('aria-disabled')).toBe('true');
  expect(menu.getByText('Whitespace changes are hidden. Show them to revert the file.')).toBeTruthy();
  await user.keyboard('{Escape}');
  await user.click(view.getByRole('button', { name: 'Comment on line 21' }));
  await user.type(view.getByRole('textbox', { name: 'Comment on line 21' }), 'Why?');
  await user.click(view.getByRole('button', { name: 'Add comment' }));
  expect(sheet.getByText('app.ts:21')).toBeTruthy();
  // A file that hides nothing reverts as ever.
  await open(user, sheet, 'src/zed.ts');
  menu = await openMenu(user, 'Actions for src/zed.ts');
  expect(menu.getByRole('menuitem', { name: /Revert file/ }).getAttribute('aria-disabled')).not.toBe('true');
});

test('shown again, each part reverts whole, and what is written of a comment stays', async () => {
  localStorage.setItem('uam.changes.hideWhitespace', 'true');
  const revert = vi.spyOn(api, 'revertChange').mockResolvedValue({ ok: true } as never);
  const { user, sheet } = await changes();
  const view = await open(user, sheet, 'src/app.ts');
  await user.click(view.getByRole('button', { name: 'Comment on line 21' }));
  await user.type(view.getByRole('textbox'), 'Half a thought');
  await user.click(view.getByRole('button', { name: 'Comment on line 21' })); // the same line again
  await toggle(user, 'src/app.ts');
  await waitFor(() => expect(lines()).toContain('-  one'));
  expect(view.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Half a thought');
  expect(document.querySelector('[data-draft=""]')!.contains(view.getByRole('textbox'))).toBe(true); // an update still waits for it
  // The part that was hidden is there, with a Revert of its own.
  const bar = [...document.querySelectorAll<HTMLElement>('.nd-listing-bar')].find((b) => /^5 unch/.test(b.textContent));
  await user.click(within(bar!).getByRole('button', { name: 'Revert' }));
  expect(revert.mock.calls).toEqual([['t1', 'src/app.ts', '@@ -10,1 +10,1 @@\n-\tx\n+  x\n']]);
});

test('hidden, a new version of the file that cannot be read keeps Revert file off', async () => {
  localStorage.setItem('uam.changes.hideWhitespace', 'true');
  const { user, sheet } = await changes();
  await open(user, sheet, 'src/zed.ts');
  const revertFile = async () => {
    const menu = await openMenu(user, 'Actions for src/zed.ts');
    const off = menu.getByRole('menuitem', { name: /Revert file/ }).getAttribute('aria-disabled') === 'true';
    await user.keyboard('{Escape}');
    return off;
  };
  expect(await revertFile()).toBe(false);
  // The agent changes it again, and the read of its diff fails.
  vi.mocked(api.changeFile).mockRejectedValue(new Error('git did not finish in time'));
  vi.mocked(api.changes).mockResolvedValue({
    scope: 'task',
    label: '',
    supported: true,
    files: files.map((f) => (f.path === 'src/zed.ts' ? { ...f, digest: '2' } : f)),
  });
  await user.click(sheet.getByRole('button', { name: /^Refresh/ }));
  expect(await sheet.findByText(/git did not finish in time/)).toBeTruthy();
  expect(await revertFile()).toBe(true);
});

test('hidden, a diff is parsed once', async () => {
  localStorage.setItem('uam.changes.hideWhitespace', 'true');
  const { user, sheet } = await changes();
  const parses = async (path: string) => {
    let reads = 0;
    const { patch, ...rest } = diffs[path];
    vi.mocked(api.changeFile).mockResolvedValue({
      ...rest,
      get patch() {
        reads++;
        return patch;
      },
    });
    await open(user, sheet, path);
    await waitFor(() => expect(lines().length).toBeGreaterThan(0));
    return reads;
  };
  // One parse asks whether there is a patch, and takes it.
  expect(await parses('src/zed.ts')).toBe(2);
});

test('a comment on a hidden line keeps the whole diff on screen until it is sent or gone', async () => {
  const { user, sheet } = await changes();
  const view = await open(user, sheet, 'src/app.ts');
  await user.click(view.getByRole('button', { name: 'Comment on line 10' }));
  const box = () => view.getByRole<HTMLTextAreaElement>('textbox', { name: 'Comment on line 10' });
  await user.type(box(), 'Keep the tab');
  await toggle(user, 'src/app.ts');
  await waitFor(() => expect(localStorage.getItem('uam.changes.hideWhitespace')).toBe('true'));
  expect(box().value).toBe('Keep the tab');
  expect(lines()).toContain('-\tx');
  expect(sheet.queryByText('Whitespace changes hidden')).toBeNull();
  // All that a revert takes is on screen.
  const menu = await openMenu(user, 'Actions for src/app.ts');
  expect(menu.getByRole('menuitem', { name: /Revert file/ }).getAttribute('aria-disabled')).not.toBe('true');
  await user.keyboard('{Escape}');
  // Written to its end it waits for the others, still under its line.
  await user.click(view.getByRole('button', { name: 'Add comment' }));
  expect(view.getByText('Keep the tab')).toBeTruthy();
  expect(lines()).toContain('-\tx');
  await user.click(view.getByRole('button', { name: 'Remove the comment' }));
  await waitFor(() => expect(lines()).not.toContain('-\tx'));
  expect(sheet.getByText('Whitespace changes hidden')).toBeTruthy();
});

/** The agent changes src/zed.ts, or takes its changes back (no patch). */
async function become(digest: string, patch?: string) {
  vi.mocked(api.changeFile).mockImplementation((_id, _scope, path) =>
    Promise.resolve(path === 'src/zed.ts' ? { ...diffs[path], patch: `--- a/z\n+++ b/z\n${patch}` } : diffs[path]),
  );
  const now = files.flatMap((f) => (f.path !== 'src/zed.ts' ? [f] : patch ? [{ ...f, digest }] : []));
  vi.mocked(api.changes).mockResolvedValue({ scope: 'task', label: '', supported: true, files: now });
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
}

test('each line keeps the comment that is written for it, and the list says which files have one', async () => {
  const { user, sheet } = await changes();
  const text = (line: number) => sheet.getByRole<HTMLTextAreaElement>('textbox', { name: `Comment on line ${line}` });
  const unfinished = async (path: string) => (await row(sheet, path)).textContent!.includes('Unfinished comment');
  let view = await open(user, sheet, 'src/zed.ts');
  await user.click(view.getByRole('button', { name: 'Comment on line 1' }));
  expect(await unfinished('src/zed.ts')).toBe(false);
  await user.keyboard('For b');
  expect(await unfinished('src/zed.ts')).toBe(true);
  view = await open(user, sheet, 'src/app.ts');
  await user.click(view.getByRole('button', { name: 'Comment on line 2' }));
  await user.keyboard('For TWO');
  await user.click(view.getByRole('button', { name: 'Comment on line 3' }));
  // Nothing is written there, so the next line takes its place.
  await user.click(view.getByRole('button', { name: 'Comment on line 4' }));
  expect(view.getAllByRole('textbox').map((box) => box.getAttribute('aria-label'))).toEqual([
    'Comment on line 2',
    'Comment on line 4',
  ]);
  expect(document.activeElement).toBe(text(4));
  expect(text(2).value).toBe('For TWO');
  await open(user, sheet, 'src/zed.ts');
  expect(text(1).value).toBe('For b');
  expect(document.activeElement).not.toBe(text(1));
  await user.click(sheet.getByRole('button', { name: 'Add comment' }));
  expect(await unfinished('src/zed.ts')).toBe(false);
  expect(await unfinished('src/app.ts')).toBe(true);
  await open(user, sheet, 'src/app.ts');
  await user.clear(text(2));
  expect(await unfinished('src/app.ts')).toBe(false);
  await user.keyboard('{Escape}');
  expect(sheet.queryByRole('textbox', { name: 'Comment on line 2' })).toBeNull();
});

test('a comment goes with its line as lines come above it, and is saved there', async () => {
  const { user, sheet } = await changes();
  const view = await open(user, sheet, 'src/zed.ts');
  await become('2', '@@ -9,2 +9,3 @@\n first()\n+added()\n last()\n');
  await waitFor(() => expect(lines()).toContain('+added()'));
  await user.click(view.getByRole('button', { name: 'Comment on line 9' }));
  await user.keyboard('The first?');
  await user.click(view.getByRole('button', { name: 'Add comment' }));
  await user.click(view.getByRole('button', { name: 'Comment on line 10' }));
  await user.keyboard('Why');
  await become('3', '@@ -9,2 +9,5 @@\n+one\n+two\n first()\n+added()\n last()\n');
  const box = await view.findByRole<HTMLTextAreaElement>('textbox', { name: 'Comment on line 12' });
  expect(document.activeElement).toBe(box);
  await user.keyboard(' here?');
  expect(box.value).toBe('Why here?');
  const at = (el: Element) => {
    let piece = el.closest('.nd-listing-place')!.previousElementSibling!;
    while (!piece.querySelector('.nd-listing-line')) piece = piece.previousElementSibling!;
    return codeOf([...piece.querySelectorAll('.nd-listing-line')].at(-1)!);
  };
  expect(at(box)).toBe('+added()');
  expect(at(view.getByText('The first?'))).toBe(' first()');
  // The box is there already.
  await user.click(view.getByRole('button', { name: 'Comment on line 12' }));
  expect(view.getAllByRole('textbox')).toEqual([box]);
  await user.click(view.getByRole('button', { name: 'Add comment' }));
  expect(JSON.parse(localStorage.getItem('uam.review.t1')!).comments[1]).toMatchObject({ line: 12, code: 'added()' });
  // Now two lines have that text: nothing says which one it was.
  await user.click(view.getByRole('button', { name: 'Comment on line 13' }));
  await user.keyboard('And this?');
  await become('4', '@@ -9,2 +9,3 @@\n last()\n last()\n+more()\n');
  await waitFor(() => expect(lines()).toContain('+more()'));
  expect(view.getByText(/^Line 13: it changed, or it is not in the changes any more\.$/)).toBeTruthy();
  expect(view.getByRole<HTMLTextAreaElement>('textbox').value).toBe('And this?');
});

test('a comment outlives new versions of its file: the box keeps the reader in it, and stands by itself once its line is gone', async () => {
  const { user, sheet } = await changes();
  const view = await open(user, sheet, 'src/zed.ts');
  await user.click(view.getByRole('button', { name: 'Comment on line 1' }));
  await user.keyboard('Why b');
  await user.keyboard('{ArrowLeft}');
  // The line moves to another row of the diff.
  await become('2', '@@ -1,2 +1,1 @@\n-0\n-a\n+b\n');
  await waitFor(() => expect(lines()).toContain('-0'));
  expect(document.activeElement).toBe(view.getByRole('textbox', { name: 'Comment on line 1' }));
  await user.keyboard('not ');
  expect((document.activeElement as HTMLTextAreaElement).value).toBe('Why not b');

  await become('3', '@@ -7 +7 @@\n-x\n+y\n');
  expect((await view.findByText(/it changed, or it is not in the changes any more\./)).textContent).toMatch(/^Line 1:/);
  expect(document.activeElement).toBe(view.getByRole('textbox'));
  // It stands at the head of its file, before the lines.
  const first = document.querySelector('.nd-listing-line')!;
  expect(view.getByRole('textbox').compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await user.keyboard('{End}?');
  await become('4');
  await sheet.findByText('This file has no changes any more.');
  const left = within(sheet.getByRole('group', { name: 'Changes of src/zed.ts' }));
  expect(left.getByText(/it is not in the changes any more\./).textContent).toMatch(/^Line 1:/);
  expect(left.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Why not b?');
  await user.click(left.getByRole('button', { name: 'Add comment' }));
  expect(sheet.queryByRole('group', { name: 'Changes of src/zed.ts' })).toBeNull();
  expect(sheet.getByText('zed.ts:1')).toBeTruthy();
  expect(sheet.getByTitle('Why not b?')).toBeTruthy();
});
