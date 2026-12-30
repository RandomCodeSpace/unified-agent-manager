// How Changes shows each kind of file, and the review aids on an open file (docs/guide/git-and-gitlab.md, "Changes").
import fs from 'node:fs';
import path from 'node:path';
import type { Locator } from '@playwright/test';
import { conversation, expect, test, threadState, toggleDetails, turnDetails } from './harness';
import {
  bash,
  chain,
  changedFile,
  changeRow,
  changesPanel,
  git,
  openChanges,
  startYoloThread,
} from './workspace-helpers';

const commitFixtures = (dir: string, files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
  git(dir, 'add', '--', ...Object.keys(files));
  git(dir, 'commit', '-q', '-m', 'fixtures');
};

test('renamed, binary, oversized, deleted, glob-named and risky files each read as what they are', async ({
  page,
  project,
  model,
  workdir,
}) => {
  commitFixtures(workdir, {
    'old.txt': Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n') + '\n',
    'gone.txt': 'bye 1\nbye 2\n',
    'f[AB].txt': 'glob\n',
    'fA.txt': 'a\n',
  });
  const shell = [
    'git mv old.txt new.txt && echo extra >> new.txt',
    'rm gone.txt',
    "printf '\\000\\001\\002' > bin.dat",
    'echo more-a >> fA.txt',
    // Over 1 MiB of diff.
    "head -c 1200000 /dev/zero | tr '\\0' a | fold -w 100 > big.txt",
    'mkdir -p .github/workflows db/migrations auth',
    "echo 'on: push' > .github/workflows/ci.yml",
    'echo FROM scratch > Dockerfile',
    'echo {} > package-lock.json',
    'echo create > db/migrations/001_init.sql',
    'echo package auth > auth/token.go',
  ].join(' && ');
  model.toolRound(
    'change every kind of file',
    [
      bash('call_mix', shell),
      // f[AB].txt is also a pathspec for fA.txt, which sorts first; its diff must name it alone.
      {
        id: 'call_glob',
        name: 'edit',
        arguments: { path: path.join(workdir, 'f[AB].txt'), old_str: 'glob', new_str: 'glob\nmore' },
      },
    ],
    'Every kind changed.',
  );
  await startYoloThread(page, project, 'change every kind of file');
  await expect(conversation(page).getByText('Every kind changed.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  await page.getByRole('button', { name: /^Changes .*11 files ?\. Show them$/ }).click();
  const panel = await changesPanel(page);
  const files = panel.getByRole('navigation', { name: 'Changed files' }).getByRole('button');
  const row = (name: string) => changeRow(panel, name);
  const card = (name: string) => changedFile(panel, name);

  // The list: files by folder, the ones at the root first; a file that deserves a closer look says why on its row.
  const risky = {
    '.github/workflows/ci.yml': 'CI workflow',
    Dockerfile: 'Docker',
    'package-lock.json': 'Lockfile',
    'db/migrations/001_init.sql': 'Migration',
    'auth/token.go': 'Auth/security',
  };
  await expect(files).toHaveCount(11);
  const order = await files.evaluateAll((bs) => bs.map((b) => b.getAttribute('data-change-file') ?? ''));
  expect(order.slice(-3)).toEqual(['.github/workflows/ci.yml', 'auth/token.go', 'db/migrations/001_init.sql']);
  expect(order.slice(0, 8).every((name) => !name.includes('/'))).toBe(true);
  for (const [name, label] of Object.entries(risky))
    await expect(row(name).getByText(label, { exact: true })).toBeVisible();
  for (const name of ['new.txt', 'fA.txt', 'f[AB].txt'])
    await expect(row(name).getByText(/^(CI workflow|Docker|Lockfile|Migration|Deploy|Auth\/security)$/)).toHaveCount(0);
  // Each row counts its file: a rename only its changed line, a binary file none, a deleted file its removed lines.
  await expect(row('new.txt')).toHaveAccessibleName(/^new\.txt from old\.txt .*1 added ?, renamed$/);
  await expect(row('new.txt')).toContainText('from old.txt');
  await expect(row('bin.dat')).toHaveAccessibleName(/^bin\.dat (?!.*binary.*binary).*binary ?, /);
  await expect(row('gone.txt')).toHaveAccessibleName(/^gone\.txt .*2 removed ?, deleted$/);
  await expect(row('package-lock.json')).toHaveAccessibleName(/^package-lock\.json Lockfile /);
  // The list draws no diff: the open file's is under it.
  await expect(panel.getByRole('navigation', { name: 'Changed files' }).getByRole('row')).toHaveCount(0);

  // A rename in the index names where it came from and shows only the changed line.
  const renamed = await card('new.txt');
  await expect(renamed).toContainText(/^Renamed\s*old\.txt\s*new\.txt/);
  await expect(renamed.getByRole('row', { name: /\+ added extra$/ })).toBeVisible();
  await expect(renamed).toContainText('17 unchanged lines');
  await expect(renamed.getByRole('row', { name: /\+ added line \d+$/ })).toHaveCount(0);
  await expect(renamed.getByRole('button', { name: 'Open new.txt' })).toBeEnabled();

  // A diff over the size limit.
  const big = await card('big.txt');
  await expect(big.getByText('The diff exceeded its size limit and is unavailable.')).toBeVisible();
  await expect(big.getByText(/Could not parse diff/)).toHaveCount(0);

  // A deleted file: its removed lines, named in its hunk bar, and nothing to open.
  const gone = await card('gone.txt');
  await expect(gone.getByRole('button', { name: 'Open gone.txt' })).toBeDisabled();
  await expect(gone.getByText('Removed lines 1–2', { exact: true })).toBeVisible();
  await expect(gone.getByRole('row', { name: /− removed bye 1$/ })).toBeVisible();
  await expect(gone.getByRole('row', { name: /− removed bye 2$/ })).toBeVisible();

  // A tracked file named like a glob diffs itself alone.
  const glob = await card('f[AB].txt');
  await expect(glob.getByRole('row', { name: /\+ added more$/ })).toBeVisible();
  await expect(glob).not.toContainText('more-a');
  await expect((await card('fA.txt')).getByRole('row', { name: /\+ added more-a$/ })).toBeVisible();

  // An untracked binary file.
  const binary = await card('bin.dat');
  await expect(binary.getByText('Binary file: no textual diff is available.', { exact: true })).toBeVisible();
  await expect(binary.getByText('binary', { exact: true })).toHaveCount(0);
});

test('an open file reverts one hunk, Viewed and comments last over a reload, a file reads its diff when it opens, and the panel rereads and resizes', async ({
  page,
  project,
  model,
  workdir,
}) => {
  const file = path.join(workdir, 'file.txt');
  const notes = path.join(workdir, 'notes.txt');
  commitFixtures(workdir, { 'file.txt': Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n') + '\n' });
  chain(
    model,
    'edit two places',
    [
      [
        { id: 'call_top', name: 'edit', arguments: { path: file, old_str: 'line 2\n', new_str: 'LINE 2\n' } },
        { id: 'call_notes', name: 'create', arguments: { path: notes, file_text: 'note one\n' } },
      ],
      [{ id: 'call_bottom', name: 'edit', arguments: { path: file, old_str: 'line 28\n', new_str: 'LINE 28\n' } }],
    ],
    'Edited two places.',
  );
  await startYoloThread(page, project, 'edit two places');
  await expect(conversation(page).getByText('Edited two places.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();

  const open = page.getByRole('button', { name: /^Changes .*2 files ?\. Show them$/ });
  await open.click();
  let panel = await changesPanel(page);
  const card = (name: string) => changedFile(panel, name);

  // Revert on one hunk puts back that hunk alone.
  let edited = await card('file.txt');
  const reverts = edited.getByRole('button', { name: 'Revert', exact: true });
  await expect(reverts).toHaveCount(2);
  await reverts.nth(1).click();
  // git removes the file and writes it again, so it is read once the page shows the revert's result.
  await expect(reverts).toHaveCount(1);
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  expect([lines[1], lines[27]]).toEqual(['LINE 2', 'line 28']);
  await expect(edited.getByRole('row', { name: /\+ added LINE 28$/ })).toHaveCount(0);

  // Viewed is ticked on the open file; a line comment collects at the bottom, and its file's row counts it.
  await edited.getByRole('checkbox', { name: 'Viewed file.txt' }).click();
  let noted = await card('notes.txt');
  await noted.getByRole('button', { name: 'Comment on line 1' }).click();
  await noted.getByRole('textbox', { name: 'Comment on line 1' }).fill('Reword this note.');
  await noted.getByRole('button', { name: 'Add comment' }).click();
  await expect(panel.getByRole('region', { name: 'Review comments' }).getByRole('listitem')).toHaveText(
    'notes.txt:1 Reword this note.',
  );

  await page.reload();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await open.click();
  panel = await changesPanel(page);
  const list = panel.getByRole('navigation', { name: 'Changed files' });
  await expect(list.getByRole('checkbox', { name: 'Viewed file.txt' })).toBeChecked();
  await expect(list.getByRole('checkbox', { name: 'Viewed notes.txt' })).not.toBeChecked();
  await expect(panel.getByRole('region', { name: 'Review comments' }).getByRole('listitem')).toHaveText(
    'notes.txt:1 Reword this note.',
  );
  await expect(panel.getByText('1 of 2 viewed')).toBeVisible();

  // The first file is open under the list; another file reads its diff when it opens.
  edited = panel.getByRole('region', { name: 'file.txt', exact: true });
  await expect(edited.getByRole('row', { name: /\+ added LINE 2$/ })).toBeVisible();
  const diffRead = page.waitForRequest(
    (r) => r.url().includes('/changes/file?') && new URL(r.url()).searchParams.get('path') === 'notes.txt',
  );
  noted = await card('notes.txt');
  await diffRead;
  await expect(noted.getByRole('row').filter({ hasText: 'Reword this note.' })).toBeVisible();

  // Open on the visible Thread, the list is read again without Refresh, and the open file's diff with it.
  fs.appendFileSync(notes, 'note two\n');
  await expect(noted.getByRole('row', { name: /\+ added note two$/ })).toBeVisible();
  await expect(changeRow(panel, 'notes.txt')).toHaveAccessibleName(/^notes\.txt .*1 comment 2 added ?, /);
  // And at once when the tab becomes visible again.
  const reads = await page.evaluate(() => {
    const doc = document as Document & { visibilityState: DocumentVisibilityState };
    const calls: string[] = [];
    Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    const fetch = window.fetch;
    window.fetch = (input, init) => {
      calls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      return fetch(input, init);
    };
    Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.fetch = fetch;
    delete (doc as Partial<typeof doc>).visibilityState;
    return calls;
  });
  expect(reads.filter((u) => u.includes('/changes?scope=task'))).toHaveLength(1);

  // The inner edge resizes the panel by keyboard and by drag, double-click resets, and the width is kept.
  const handle = () => panel.getByRole('separator', { name: 'Changes' });
  const start = Number(await handle().getAttribute('aria-valuenow'));
  const width = () => panel.evaluate((el) => Math.round(el.getBoundingClientRect().width));
  expect(await width()).toBe(start);
  await handle().focus();
  await page.keyboard.press('ArrowLeft');
  await expect(handle()).toHaveAttribute('aria-valuenow', String(start + 16));
  await expect.poll(width).toBe(start + 16);
  const box = (await handle().boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 60, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(handle()).toHaveAttribute('aria-valuenow', String(start + 76));
  await expect.poll(width).toBe(start + 76);
  await page.reload();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await open.click();
  panel = await changesPanel(page);
  await expect(handle()).toHaveAttribute('aria-valuenow', String(start + 76));
  await expect.poll(width).toBe(start + 76);
  await handle().dblclick();
  await expect(handle()).toHaveAttribute('aria-valuenow', String(start));
  await expect.poll(width).toBe(start);
});

test("an edit call's recorded diff in the transcript shows 400 lines until Show all", async ({
  page,
  project,
  model,
  workdir,
}) => {
  const file = path.join(workdir, 'long.txt');
  model.toolRound(
    'create a long file',
    [
      {
        id: 'call_long',
        name: 'create',
        arguments: { path: file, file_text: Array.from({ length: 500 }, (_, i) => `row ${i + 1}`).join('\n') + '\n' },
      },
    ],
    'Long file created.',
  );
  await startYoloThread(page, project, 'create a long file');
  const conv = conversation(page);
  await expect(conv.getByText('Long file created.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await toggleDetails(turnDetails(page));
  const created = conv
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: 'Open long.txt', exact: true }) });
  await created.getByRole('button', { name: /\bCreated Done \+500\b/ }).click();
  await created.getByRole('button', { name: 'Edited Done 500 added +500', exact: true }).click();
  const diff = conv.getByRole('region', { name: `Diff for ${file} +500` });
  // The limit counts added lines, excluding the hunk bar. Offscreen slices hold their lines in one cell.
  const table = diff.getByRole('table');
  const checkLines = async (count: number) => {
    await expect
      .poll(() => table.evaluate((el) => el.textContent.match(/row \d+/g)))
      .toEqual(Array.from({ length: count }, (_, i) => 'row ' + (i + 1)));
    await table.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    await expect(table.getByRole('row', { name: new RegExp('\\+ added row ' + count + '$') })).toBeInViewport();
  };
  await checkLines(400);
  await expect(table.getByRole('row', { name: /\+ added row 399$/ })).toHaveCount(1);
  await expect(table.getByRole('row', { name: /\+ added row 401$/ })).toHaveCount(0);
  await diff.getByRole('button', { name: 'Show all 500 lines', exact: true }).click();
  await checkLines(500);
  await expect(diff.getByRole('button', { name: /^Show all/ })).toHaveCount(0);
});

test('Changes lists at most 1000 changed files and says so', async ({ page, project, model }) => {
  // Copilot's session tracking records none of a shell write this big, so the files read as the folder's other changes.
  model.toolRound(
    'write many files',
    [bash('call_many', 'mkdir many && for i in $(seq 1001 2005); do echo $i > many/f$i.txt; done')],
    'Wrote many files.',
  );
  await startYoloThread(page, project, 'write many files');
  await expect(conversation(page).getByText('Wrote many files.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await openChanges(page);
  const panel = await changesPanel(page);
  await expect(panel.getByText('Showing the first 1000 changed files.')).toBeVisible();
  await panel
    .getByRole('region', { name: 'Also changed in this folder' })
    .getByRole('button', { name: /^1,?000 other changed files/ })
    .click();
  const other = panel.getByRole('region', { name: 'Also changed in this folder' }).getByRole('listitem');
  await expect(other).toHaveCount(1000);
  await expect(other.filter({ hasText: 'many/f2000.txt' })).toHaveCount(1);
  await expect(other.filter({ hasText: 'many/f2001.txt' })).toHaveCount(0);
});

test('Changes opens beside the conversation, widens and narrows again, and closing it gives the conversation its place back', async ({
  page,
  project,
  model,
}) => {
  await page.setViewportSize({ width: 1920, height: 900 });
  model.reply('Check both builds', 'Both builds passed.');
  await startYoloThread(page, project, 'Check both builds');
  const chat = conversation(page);
  await expect(chat.getByText('Both builds passed.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  const draft = page.getByRole('textbox', { name: 'Message', exact: true });
  await draft.fill('Keep this draft');
  // Nothing to show at the right: the conversation has the whole pane.
  await expect(page.getByRole('complementary', { name: 'Work' })).toHaveCount(0);
  const widthOf = async (part: Locator) => Math.round((await part.boundingBox())!.width);
  for (const width of [1920, 1440, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const pane = width - 320;
    await expect.poll(() => widthOf(chat)).toBe(pane);
    await openChanges(page);
    const panel = await changesPanel(page);
    // About half of the pane each.
    const own = await widthOf(panel);
    expect(own).toBeGreaterThan(pane * 0.45);
    expect(own).toBeLessThan(pane * 0.6);
    await expect.poll(() => widthOf(chat)).toBe(pane - own);
    const widen = panel.getByRole('button', { name: 'Widen details' });
    await widen.press('Enter');
    const restore = panel.getByRole('button', { name: 'Restore details width' });
    await expect(restore).toBeFocused();
    await expect.poll(() => widthOf(panel)).toBeGreaterThan(own);
    // Refresh only appears in the final header. The loading header can receive Enter first.
    await expect(panel.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible();
    await expect(restore).toBeFocused();
    expect(await widthOf(chat)).toBeGreaterThanOrEqual(380);
    await restore.press('Enter');
    await expect.poll(() => widthOf(panel)).toBe(own);
    await expect(widen).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect.poll(() => widthOf(chat)).toBe(pane);
    await expect(draft).toHaveValue('Keep this draft');
  }
  await page.setViewportSize({ width: 1100, height: 900 });
  await openChanges(page);
  const sheet = page.getByRole('dialog', { name: 'Changes' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Widen details' })).toHaveCount(0);
});
