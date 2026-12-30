import fs from 'node:fs';
import path from 'node:path';
import { conversation, expect, startThread, test, threadState } from './harness';
import { changesPanel } from './workspace-helpers';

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

  const open = page.getByRole('button', { name: /^Changes .*2 files ?\. Show them$/ });
  await open.click();
  const panel = await changesPanel(page);
  const files = panel.getByRole('navigation', { name: 'Changed files' }).getByRole('button');
  await expect(files).toHaveCount(2);
  await expect(files.nth(0)).toHaveAccessibleName(/^README\.md 1 added, 1 removed ?, modified$/);
  await expect(files.nth(1)).toHaveAccessibleName(/^notes\.txt 2 added ?, untracked$/);

  await expect(files.nth(0)).toContainText(/\+1\s*−1/);
  await expect(files.nth(1)).toContainText('+2');
  const readme = panel.getByRole('region', { name: 'README.md' });
  await files.nth(0).click();
  await expect(readme.getByRole('row', { name: /− removed # Fixture$/ })).toBeVisible();
  await expect(readme.getByRole('row', { name: /\+ added # Edited fixture$/ })).toBeVisible();
  // One file at a time: Next opens the one after it.
  await expect(panel.getByText('1 of 2')).toBeVisible();
  await panel.getByRole('button', { name: 'Next file' }).click();
  const notes = panel.getByRole('region', { name: 'notes.txt' });
  await expect(readme).toHaveCount(0);
  // At the last file Next reads disabled and keeps focus.
  await expect(panel.getByRole('button', { name: 'Next file' })).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'Next file' })).toBeFocused();
  await expect(notes.getByRole('row', { name: /\+ added second line$/ })).toBeVisible();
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

    await page.getByRole('button', { name: /^Changes .*1 file ?\. Show them$/ }).click();
    const panel = await changesPanel(page);
    const readme = panel.getByRole('region', { name: 'README.md' });
    await expect(readme.getByRole('row', { name: /\+ added # Edited fixture$/ })).toBeVisible();
  } finally {
    fs.unlinkSync(link);
  }
});
