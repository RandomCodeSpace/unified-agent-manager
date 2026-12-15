// A revert only undoes what the Thread wrote, in the file it names (docs/guide/git-and-gitlab.md, "Changes").
import fs from 'node:fs';
import path from 'node:path';
import { conversation, expect, test, threadState } from './harness';
import { changedFile, changesPanel, git, startYoloThread } from './workspace-helpers';

test('the viewer marks and reverts only the file it has open, after asking, and Revert file keeps a file the Thread did not create', async ({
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
  const viewer = page.getByRole('complementary', { name: 'Preview index.ts' });
  await expect(viewer).toContainText('root two');
  expect(await diffRead).toBe(false);
  await expect(viewer.getByText(/^Change \d+ of \d+$/)).toHaveCount(0);
  await expect(viewer.getByRole('button', { name: 'Revert', exact: true })).toHaveCount(0);
  await viewer.getByRole('button', { name: 'Close preview' }).click();

  // The changed one opens from Changes with its change; Revert asks first, and Cancel leaves the file alone.
  await page.getByRole('button', { name: /^Open changes, 2 files/ }).click();
  let panel = await changesPanel(page);
  await (await changedFile(panel, 'a/index.ts')).getByRole('button', { name: 'Open a/index.ts' }).click();
  await expect(viewer.getByText('Change 1 of 1')).toBeVisible();
  await viewer.getByRole('button', { name: 'Revert', exact: true }).click();
  const ask = page.getByRole('alertdialog', { name: 'Revert this change?' });
  await expect(ask).toContainText('a/index.ts');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(ask).toBeHidden();
  expect(fs.readFileSync(inner, 'utf8')).toBe('inner one\nINNER TWO\n');
  await viewer.getByRole('button', { name: 'Revert', exact: true }).click();
  await ask.getByRole('button', { name: 'Revert change' }).click();
  await expect.poll(() => fs.readFileSync(inner, 'utf8')).toBe('inner one\ninner two\n');
  expect(fs.readFileSync(path.join(workdir, 'index.ts'), 'utf8')).toBe('root one\nroot two\n');

  // The owner's file is in no commit and the Thread did not create it: Revert file is refused and nothing is removed.
  await viewer
    .getByRole('button', { name: 'Back to Changes' })
    .or(page.getByRole('button', { name: /^Open changes/ }))
    .first()
    .click();
  panel = await changesPanel(page);
  await (await changedFile(panel, 'notes.txt')).getByRole('button', { name: 'Actions for notes.txt' }).click();
  await page.getByRole('menuitem', { name: 'Revert file…' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('Any other changes made to it are lost too.');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revert file' }).click();
  await expect(panel.getByRole('alert')).toContainText('this thread did not create it');
  expect(fs.readFileSync(notes, 'utf8')).toBe('mine, edited\n');
});
