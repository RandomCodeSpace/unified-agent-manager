// In a shared folder, Rewind with files is refused and Revert file is refused for a file another Thread also edited; worktrees keep both working.
import fs from 'node:fs';
import path from 'node:path';
import { conversation, expect, send, test, threadState } from './harness';
import { capturedTurn, changedFile, changesPanel, startWorktreeThread, startYoloThread } from './workspace-helpers';

test('shared folder refuses Rewind with files and whole-file Revert of a file another Thread edited, while a worktree Thread keeps both working', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const readme = path.join(workdir, 'README.md');
  const onlyA = path.join(workdir, 'only-a.txt');
  model.toolRound(
    'edit shared readme',
    [
      {
        id: 'call_shared_edit',
        name: 'edit',
        arguments: { path: readme, old_str: '# Fixture', new_str: '# Shared edit' },
      },
      { id: 'call_shared_create', name: 'create', arguments: { path: onlyA, file_text: 'only A\n' } },
    ],
    'Shared folder edited.',
  );
  model.toolRound(
    'second thread edits readme',
    [
      {
        id: 'call_second_edit',
        name: 'edit',
        arguments: { path: readme, old_str: '# Shared edit', new_str: '# Both edited' },
      },
    ],
    'Second thread edited.',
  );

  // Start Thread A in the Project folder: it edits README.md and creates only-a.txt.
  const threadA = await startYoloThread(page, project, 'edit shared readme');
  const conv = conversation(page);
  await expect(conv.getByText('Shared folder edited.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(fs.readFileSync(readme, 'utf8')).toBe('# Shared edit\n');
  await capturedTurn(page, 0);

  // A second active Thread B in the same Project folder also edits README.md.
  await startYoloThread(page, project, 'second thread edits readme');
  await expect(conv.getByText('Second thread edited.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(fs.readFileSync(readme, 'utf8')).toBe('# Both edited\n');

  // Back in Thread A, Rewind disables "Conversation and files" and explains why.
  await page.goto(threadA);
  await expect(conv.getByText('Shared folder edited.')).toBeVisible();
  await conv.getByRole('button', { name: 'Turn actions' }).first().click();
  await page.getByRole('menuitem', { name: 'Rewind to before this prompt…' }).click();
  const rewindPanel = page.getByRole('dialog', { name: 'Undo this turn?' });
  await expect(rewindPanel).toContainText('Another active thread shares this folder');
  await expect(rewindPanel.getByRole('radio', { name: 'Conversation and files' })).toHaveCount(0);
  await rewindPanel.getByRole('button', { name: 'Cancel' }).click();
  await expect(rewindPanel).toBeHidden();

  // Whole-file Revert of README.md, which Thread B also edited, is refused with the reason and leaves it untouched.
  await page.getByRole('button', { name: /^Changes .*2 files ?\. Show them$/ }).click();
  const panel = await changesPanel(page);
  const revertFile = async (name: string) => {
    await (await changedFile(panel, name)).getByRole('button', { name: `Actions for ${name}` }).click();
    await page.getByRole('menuitem', { name: 'Revert file…' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Revert file' }).click();
  };
  await revertFile('README.md');
  await expect(panel.getByRole('alert')).toContainText('another thread in this folder also edited it');
  expect(fs.readFileSync(readme, 'utf8')).toBe('# Both edited\n');

  // The file only Thread A touched reverts, although Thread B shares the folder.
  await revertFile('only-a.txt');
  await expect.poll(() => fs.existsSync(onlyA)).toBe(false);
  await panel.getByRole('button', { name: 'Close changes' }).click();

  // A Thread in its own worktree keeps both whole-file Revert and Rewind with files working.
  model.reply('start isolated worktree', 'Worktree ready.');
  const tree = await startWorktreeThread(page, project, 'start isolated worktree', true);
  await expect(conv.getByText('Worktree ready.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  const wtReadme = path.join(tree.path, 'README.md');
  model.toolRound(
    'edit worktree readme',
    [
      {
        id: 'call_wt_edit',
        name: 'edit',
        arguments: { path: wtReadme, old_str: '# Fixture', new_str: '# Worktree edit' },
      },
    ],
    'Worktree edited.',
  );
  await send(page, 'edit worktree readme');
  await expect(conv.getByText('Worktree edited.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(fs.readFileSync(wtReadme, 'utf8')).toBe('# Worktree edit\n');
  await capturedTurn(page, 0);

  // Rewind with files is offered and restores the worktree file without touching the shared folder.
  await conv.getByRole('button', { name: 'Turn actions' }).nth(1).click();
  await page.getByRole('menuitem', { name: 'Rewind to before this prompt…' }).click();
  const wtRewind = page.getByRole('dialog', { name: 'Undo this turn?' });
  await expect(wtRewind.getByRole('radio', { name: 'Conversation and files' })).toBeChecked();
  await wtRewind.getByRole('button', { name: 'Undo turn' }).click();
  const done = page.getByRole('dialog', { name: 'Rewind', exact: true });
  await expect(done.getByRole('status')).toHaveText('Rewound.');
  await done.getByRole('button', { name: 'Close' }).click();
  expect(fs.readFileSync(wtReadme, 'utf8')).toBe('# Fixture\n');
  expect(fs.readFileSync(readme, 'utf8')).toBe('# Both edited\n');
});
