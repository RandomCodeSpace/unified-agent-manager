import fs from 'node:fs';
import path from 'node:path';
import { conversation, expect, startThread, test, threadState } from './harness';
import { changeList, changedLines, changesPanel, diffLine } from './workspace-helpers';

test('the files the agent creates and edits are counted and listed in Changes, with their diff', async ({
  page,
  project,
  model,
  workdir,
}) => {
  model.toolRound(
    'make two changes',
    [
      {
        id: 'call_create',
        name: 'create',
        arguments: { path: path.join(workdir, 'notes.txt'), file_text: 'first line\nsecond line\n' },
      },
      {
        id: 'call_edit',
        name: 'edit',
        arguments: { path: path.join(workdir, 'README.md'), old_str: '# Fixture', new_str: '# Edited fixture' },
      },
    ],
    'Both files changed.',
  );
  await startThread(page, project, 'make two changes');
  // Safe mode asks for each write; both requests show at once.
  const allow = conversation(page).getByRole('button', { name: 'Allow once' });
  await expect(allow).toHaveCount(2);
  await allow.first().click();
  await expect(allow).toHaveCount(1);
  await allow.click();
  await expect(conversation(page).getByText('Both files changed.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(fs.readFileSync(path.join(workdir, 'notes.txt'), 'utf8')).toBe('first line\nsecond line\n');
  expect(fs.readFileSync(path.join(workdir, 'README.md'), 'utf8')).toBe('# Edited fixture\n');

  const open = page.getByRole('button', { name: /^Changes 2 files\b.*Show them$/ });
  await open.click();
  const panel = await changesPanel(page);
  // Both files stand under each other, each with its lines.
  const readme = panel.getByRole('group', { name: 'README.md', exact: true });
  const notes = panel.getByRole('group', { name: 'notes.txt', exact: true });
  await expect(diffLine(readme, 'removed', /^# Fixture$/)).toBeVisible();
  await expect(diffLine(readme, 'added', /^# Edited fixture$/)).toBeVisible();
  await expect(diffLine(notes, 'added', /^second line$/)).toBeVisible();
  await expect(readme.getByRole('img', { name: '1 added, 1 removed' })).toBeVisible();
  await expect(notes.getByRole('img', { name: '2 added' })).toBeVisible();
  // Next goes from change to change, over the end of a file, and keeps the focus.
  const next = panel.getByRole('button', { name: 'Next change' });
  const goal = changedLines(panel).locator('[data-nd-goal]').first();
  await next.click();
  await expect(goal).toContainText('# Fixture');
  await next.click();
  await expect(goal).toContainText('first line');
  await expect(next).toBeFocused();
  await panel.getByRole('button', { name: 'Previous change' }).click();
  await expect(goal).toContainText('# Fixture');
  // The list is a press away, and Escape gives the lines back.
  const files = (await changeList(panel)).getByRole('button', { name: /\.(md|txt)/ });
  await expect(files).toHaveCount(2);
  await expect(files.nth(0)).toHaveAccessibleName(/^README\.md.*\+1.*−1/);
  await expect(files.nth(1)).toHaveAccessibleName(/^notes\.txt.*\+2/);
  await page.keyboard.press('Escape');
  await expect(files).toHaveCount(0);
  await expect(panel.getByRole('button', { name: '2 files', exact: true })).toBeFocused();
  await expect(readme).toBeVisible();
});

// The agent can name the Project's folder by a link to it.
test('a file the agent writes through a link is counted and listed in Changes', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const link = path.join(path.dirname(workdir), `${path.basename(workdir)}-link`);
  fs.symlinkSync(workdir, link);
  try {
    model.toolRound(
      'write through the link',
      [
        {
          id: 'call_edit',
          name: 'edit',
          arguments: { path: path.join(link, 'README.md'), old_str: '# Fixture', new_str: '# Edited fixture' },
        },
      ],
      'The file changed.',
    );
    await startThread(page, project, 'write through the link');
    await conversation(page).getByRole('button', { name: 'Allow once' }).click();
    await expect(conversation(page).getByText('The file changed.')).toBeVisible();
    await expect(threadState(page, 'Finished')).toBeVisible();
    expect(fs.readFileSync(path.join(workdir, 'README.md'), 'utf8')).toBe('# Edited fixture\n');

    await page.getByRole('button', { name: /^Changes 1 file\b.*Show them$/ }).click();
    const panel = await changesPanel(page);
    const readme = panel.getByRole('group', { name: 'README.md', exact: true });
    await expect(diffLine(readme, 'added', /^# Edited fixture$/)).toBeVisible();
  } finally {
    fs.unlinkSync(link);
  }
});
