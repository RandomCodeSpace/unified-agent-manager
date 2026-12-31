// A revert only undoes what the Thread wrote, in the file it names (docs/guide/git-and-gitlab.md, "Changes").
import fs from 'node:fs';
import path from 'node:path';
import { conversation, expect, test, threadState, closePanel, freshPointer, panelShows } from './harness';
import { changedFile, changesPanel, fileAction, git, openChanges, startYoloThread } from './workspace-helpers';

test('an open file has only its own marks, its Revert takes back only that file and Undo brings it back, and Revert file keeps a file the Thread did not create', async ({
  page,
  project,
  model,
  workdir,
}) => {
  // Two files with the same name, and a file of the owner's that no commit holds.
  fs.mkdirSync(path.join(workdir, 'a'));
  fs.writeFileSync(path.join(workdir, 'index.ts'), 'root one\nroot two\n');
  fs.writeFileSync(path.join(workdir, 'a/index.ts'), 'inner one\ninner two\n');
  git(workdir, 'add', '--', 'index.ts', 'a/index.ts');
  git(workdir, 'commit', '-q', '-m', 'fixtures');
  const inner = path.join(workdir, 'a/index.ts');
  const notes = path.join(workdir, 'notes.txt');
  fs.writeFileSync(notes, 'mine\n');
  model.toolRound(
    'edit the inner index',
    [
      { id: 'call_inner', name: 'edit', arguments: { path: inner, old_str: 'inner two', new_str: 'INNER TWO' } },
      { id: 'call_notes', name: 'edit', arguments: { path: notes, old_str: 'mine', new_str: 'mine, edited' } },
    ],
    'Edited the inner file. The entry point `index.ts` is unchanged.',
  );
  await startYoloThread(page, project, 'edit the inner index');
  const conv = conversation(page);
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(fs.readFileSync(inner, 'utf8')).toBe('inner one\nINNER TWO\n');

  // The unchanged index.ts opens with no change marks: a/index.ts, which ends the same way, is another file. The
  // viewer reads a file's diff once its text is there, so no such read within two seconds means it took none.
  const diffRead = page
    .waitForRequest((r) => r.url().includes('/changes/file'), { timeout: 2000 })
    .then(
      () => true,
      () => false,
    );
  await conv.getByRole('link', { name: 'Open index.ts', exact: true }).click();
  const viewer = panelShows(page, 'Files', 'index.ts');
  await expect(viewer).toContainText('root two');
  expect(await diffRead).toBe(false);
  await expect(viewer.getByText(/^Change \d+ of \d+$/)).toHaveCount(0);
  await expect(viewer.getByRole('button', { name: 'Revert', exact: true })).toHaveCount(0);
  await closePanel(page);

  // The changed one opens from Changes with its change. Revert takes it back at once, and Undo at its place brings it back.
  await page.getByRole('button', { name: /^Changes 2 files\b.*Show them$/ }).click();
  let panel = await changesPanel(page);
  await fileAction(page, await changedFile(panel, 'a/index.ts'), 'a/index.ts', 'Open file');
  await expect(viewer.getByText('Change 1 of 1')).toBeVisible();
  const reverted = viewer.getByText(/^You reverted this part/);
  const revert = async () => {
    await viewer.getByRole('button', { name: 'Revert', exact: true }).click();
    // git removes the file and writes it again; the line comes once the revert is answered.
    await expect(reverted).toBeVisible();
    expect(fs.readFileSync(inner, 'utf8')).toBe('inner one\ninner two\n');
    await expect(viewer).toContainText('inner two');
    await expect(viewer.getByRole('button', { name: 'Revert', exact: true })).toHaveCount(0);
  };
  await revert();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await freshPointer(page);
  await viewer.getByRole('button', { name: 'Undo' }).click();
  await expect(reverted).toHaveCount(0);
  expect(fs.readFileSync(inner, 'utf8')).toBe('inner one\nINNER TWO\n');
  await expect(viewer.getByText('Change 1 of 1')).toBeVisible();
  await freshPointer(page);
  await revert();
  expect(fs.readFileSync(path.join(workdir, 'index.ts'), 'utf8')).toBe('root one\nroot two\n');

  // The owner's file is in no commit and the Thread did not create it: Revert file is not offered, says why, and
  // nothing is removed.
  await openChanges(page);
  panel = await changesPanel(page);
  await (await changedFile(panel, 'notes.txt')).getByRole('button', { name: 'Actions for notes.txt' }).click();
  await expect(page.getByRole('menuitem', { name: /^Revert file/ })).toBeDisabled();
  await expect(page.getByRole('menu')).toContainText('not created by this thread');
  await page.keyboard.press('Escape');
  expect(fs.readFileSync(notes, 'utf8')).toBe('mine, edited\n');
});
