// What Changes attributes to a Thread, and a turn's own changes (docs/guide/git-and-gitlab.md, "Changes").
import fs from 'node:fs';
import path from 'node:path';
import { conversation, expect, send, startThread, test, threadState } from './harness';
import {
  allowEach,
  bash,
  capturedTurn,
  chain,
  changeRow,
  changedFile,
  changesPanel,
  commit,
  git,
  startYoloThread,
} from './workspace-helpers';

test("a turn's changes stay as that turn left them after a later turn", async ({ page, project, model, workdir }) => {
  const one = path.join(workdir, 'one.txt');
  model.toolRound(
    'first turn writes',
    [{ id: 'call_one', name: 'create', arguments: { path: one, file_text: '1\n' } }],
    'First turn wrote.',
  );
  model.toolRound(
    'second turn writes',
    [
      { id: 'call_two', name: 'create', arguments: { path: path.join(workdir, 'two.txt'), file_text: '2\n' } },
      { id: 'call_uno', name: 'edit', arguments: { path: one, old_str: '1', new_str: 'uno' } },
    ],
    'Second turn wrote.',
  );
  await startThread(page, project, 'first turn writes');
  const conv = conversation(page);
  await allowEach(page, 1);
  await expect(conv.getByText('First turn wrote.')).toBeVisible();
  await capturedTurn(page, 0);
  await send(page, 'second turn writes');
  await allowEach(page, 2);
  await expect(conv.getByText('Second turn wrote.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  await capturedTurn(page, 1);
  await expect(conv.getByRole('button', { name: /^2 files\b/ })).toBeVisible();
  const first = conv.getByRole('button', { name: /^1 file\b/ });
  await expect(first).toHaveAccessibleName(/^1 file\b.*\b1 added/);
  await first.click();
  const reader = page.getByRole('dialog', { name: 'This turn’s changes', exact: true });
  await expect(reader.getByRole('listitem')).toHaveCount(1);
  await expect(reader.getByRole('listitem')).toContainText('one.txt');
  // Relative to the Thread folder; the full path is the row's title (a temp folder can be under a link).
  await expect(reader.getByTitle(fs.realpathSync(one))).toHaveText('one.txt');
  await reader.getByRole('button', { name: 'Open current changes' }).click();
  await expect(reader).toBeHidden();
  const files = page
    .getByRole('complementary', { name: 'Changes' })
    .getByRole('navigation', { name: 'Changed files' })
    .getByRole('button');
  await expect(files).toHaveCount(2);
  await expect(files.nth(0)).toHaveAccessibleName(/^one\.txt /);
  await expect(files.nth(1)).toHaveAccessibleName(/^two\.txt /);
  expect(fs.readFileSync(one, 'utf8')).toBe('uno\n');

  await conv.getByRole('button', { name: 'Turn actions' }).first().click();
  await expect(page.getByRole('menuitem', { name: "This turn's changes", exact: true })).toBeVisible();
});

test("a file the agent names through a link to the folder counts among the turn's changes", async ({
  page,
  project,
  model,
  workdir,
}) => {
  const link = `${workdir}-link`;
  fs.symlinkSync(workdir, link);
  model.toolRound(
    'write through the link',
    [{ id: 'call_link', name: 'create', arguments: { path: path.join(link, 'linked.txt'), file_text: '1\n2\n' } }],
    'Written through the link.',
  );
  await startYoloThread(page, project, 'write through the link');
  const conv = conversation(page);
  await expect(conv.getByText('Written through the link.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await capturedTurn(page, 0);
  await conv.getByRole('button', { name: /^1 file\b.*\b2 added/ }).click();
  const reader = page.getByRole('dialog', { name: 'This turn’s changes', exact: true });
  await expect(reader.getByRole('listitem')).toHaveCount(1);
  await expect(reader.getByTitle(path.join(fs.realpathSync(workdir), 'linked.txt'))).toHaveText('linked.txt');
});

test('a shell-written file reads Session tracking and cannot be reverted; outside changes sit apart', async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.writeFileSync(path.join(workdir, 'outside.txt'), 'kept\n');
  git(workdir, 'add', 'outside.txt');
  git(workdir, 'commit', '-q', '-m', 'add outside');
  chain(
    model,
    'write by shell and edit',
    [
      [bash('call_shell', 'echo shell > shell.txt')],
      [
        {
          id: 'call_edit',
          name: 'edit',
          arguments: { path: path.join(workdir, 'README.md'), old_str: '# Fixture', new_str: '# Edited' },
        },
      ],
    ],
    'Shell and edit done.',
  );
  await startThread(page, project, 'write by shell and edit');
  await allowEach(page, 1);
  await allowEach(page, 1);
  await expect(conversation(page).getByText('Shell and edit done.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(fs.readFileSync(path.join(workdir, 'shell.txt'), 'utf8')).toBe('shell\n');
  // Changed outside the Thread, after its turn.
  fs.appendFileSync(path.join(workdir, 'outside.txt'), 'x\n');

  await page.getByRole('button', { name: /^Changes .*2 files ?\. Show them$/ }).click();
  const panel = await changesPanel(page);
  await panel.getByRole('button', { name: 'Refresh' }).click();
  await expect(changeRow(panel, 'shell.txt')).toContainText('Session tracking');
  await expect(changeRow(panel, 'README.md')).not.toContainText('Session tracking');
  const shell = await changedFile(panel, 'shell.txt');
  await expect(shell.getByText('Session tracking', { exact: true })).toBeVisible();
  await shell.getByRole('button', { name: 'Actions for shell.txt' }).click();
  await expect(page.getByRole('menuitem', { name: 'Revert file…' })).toBeDisabled();
  await page.keyboard.press('Escape');
  // The next menu must not open while this one closes, or it closes with it.
  await expect(page.getByRole('menu')).toBeHidden();

  const readme = await changedFile(panel, 'README.md');
  await expect(readme.getByText('Session tracking', { exact: true })).toHaveCount(0);
  await readme.getByRole('button', { name: 'Actions for README.md' }).click();
  await expect(page.getByRole('menuitem', { name: 'Revert file…' })).toBeEnabled();
  await page.keyboard.press('Escape');

  // The folder's other changed files wait behind one line of the list, and none of them opens.
  const other = panel.getByRole('region', { name: 'Also changed in this folder' });
  await expect(other.getByRole('listitem')).toHaveCount(0);
  await other.getByRole('button', { name: '1 other changed file in this folder, not by this thread' }).click();
  await expect(other.getByRole('listitem')).toHaveCount(1);
  await expect(other.getByRole('listitem')).toContainText('outside.txt');
  await expect(other.getByRole('checkbox')).toHaveCount(0);
  await expect(other.getByRole('button')).toHaveCount(1);
  await expect(
    panel.getByRole('navigation', { name: 'Changed files' }).getByRole('button', { name: /^outside\.txt / }),
  ).toHaveCount(0);
});

test('a file the Thread committed stays in Changes, and the filters split committed from not committed', async ({
  page,
  project,
  model,
  workdir,
}) => {
  chain(
    model,
    'commit one keep one',
    [
      [{ id: 'call_c1', name: 'create', arguments: { path: path.join(workdir, 'c1.txt'), file_text: '1\n' } }],
      [bash('call_commit', commit('feat: add c1', 'c1.txt'))],
      [{ id: 'call_c2', name: 'create', arguments: { path: path.join(workdir, 'c2.txt'), file_text: '2\n' } }],
    ],
    'Committed one, kept one.',
  );
  await startThread(page, project, 'commit one keep one');
  // One request per round, in turn: create, the commit, create.
  for (let i = 0; i < 3; i++) await allowEach(page, 1);
  await expect(conversation(page).getByText('Committed one, kept one.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  expect(git(workdir, 'log', '-1', '--format=%s')).toBe('feat: add c1');
  expect(git(workdir, 'status', '--porcelain')).toBe('?? c2.txt');

  await page.getByRole('button', { name: /^Changes .*2 files ?\. Show them$/ }).click();
  const panel = await changesPanel(page);
  const files = panel.getByRole('navigation', { name: 'Changed files' }).getByRole('button');
  const show = panel.getByRole('radiogroup', { name: 'Show files' });
  await expect(files).toHaveCount(2);
  await expect(panel.getByText('feat: add c1')).toBeVisible();

  await show.getByRole('radio', { name: /^Committed/ }).click();
  await expect(changeRow(panel, 'c1.txt')).toBeVisible();
  await expect(changeRow(panel, 'c2.txt')).toHaveCount(0);
  await expect(panel.getByText('feat: add c1')).toBeVisible();

  await show.getByRole('radio', { name: /^Not committed/ }).click();
  await expect(changeRow(panel, 'c2.txt')).toBeVisible();
  await expect(changeRow(panel, 'c1.txt')).toHaveCount(0);

  await show.getByRole('radio', { name: /^All/ }).click();
  await expect(changeRow(panel, 'c1.txt')).toBeVisible();
  await expect(changeRow(panel, 'c2.txt')).toBeVisible();
});

test("in a low window Changes opens expanded, and the owner's own choice there wins", async ({
  page,
  project,
  model,
  workdir,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  const text = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n');
  model.toolRound(
    'write a long file',
    [{ id: 'call_long', name: 'create', arguments: { path: path.join(workdir, 'long.txt'), file_text: `${text}\n` } }],
    'Long file written.',
  );
  await startThread(page, project, 'write a long file');
  await allowEach(page, 1);
  await expect(conversation(page).getByText('Long file written.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const panel = page.getByRole('complementary', { name: 'Changes' });
  const openChanges = async () => {
    await page
      .getByRole('complementary', { name: 'Work' })
      .getByRole('button', { name: /^Changes .*Show them$/ })
      .click();
    await expect(panel.getByRole('region', { name: 'long.txt' })).toContainText('line 60');
  };
  const diffHeight = () =>
    panel
      .getByRole('region', { name: 'long.txt' })
      .evaluate((el) =>
        Math.round(Math.min(el.getBoundingClientRect().bottom, innerHeight) - el.getBoundingClientRect().top),
      );

  await openChanges();
  await expect(panel.getByRole('button', { name: 'Show beside the thread' })).toBeVisible();
  expect(await diffHeight()).toBeGreaterThan(450);
  await panel.getByRole('button', { name: 'Close changes' }).click();
  await expect(panel).toHaveCount(0);

  // Closing it is no choice; Show beside the thread is one, and holds the next time.
  await openChanges();
  await panel.getByRole('button', { name: 'Show beside the thread' }).click();
  await expect(panel.getByRole('button', { name: 'Expand changes' })).toBeVisible();
  await expect(conversation(page).getByText('Long file written.')).toBeVisible();
  await panel.getByRole('button', { name: 'Close changes' }).click();
  await expect(panel).toHaveCount(0);
  await openChanges();
  await expect(panel.getByRole('button', { name: 'Expand changes' })).toBeVisible();
  await panel.getByRole('button', { name: 'Close changes' }).click();

  // A window with the height for both opens it beside the conversation, as before.
  await page.setViewportSize({ width: 1280, height: 900 });
  await openChanges();
  await expect(panel.getByRole('button', { name: 'Expand changes' })).toBeVisible();
});
