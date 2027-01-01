// How Changes shows each kind of file, and the review aids on an open file (docs/guide/git-and-gitlab.md, "Changes").
import fs from 'node:fs';
import path from 'node:path';
import type { Locator } from '@playwright/test';
import { conversation, expect, test, threadState, toggleDetails, turnDetails } from './harness';
import {
  bash,
  chain,
  changedFile,
  changeList,
  changeRow,
  changesPanel,
  commitFixtures,
  diffLine,
  openChanges,
  startYoloThread,
} from './workspace-helpers';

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

  await page.getByRole('button', { name: /^Changes 11 files\b.*Show them$/ }).click();
  const panel = await changesPanel(page);
  const card = (name: string) => changedFile(panel, name);

  // The list: files by folder, the ones at the root first, each with its numbers.
  const list = await changeList(panel);
  const files = list.getByRole('button', { name: /[+−]\d|binary/i });
  await expect(files).toHaveCount(11);
  const order = await files.evaluateAll((bs) => bs.map((b) => b.getAttribute('title') ?? ''));
  expect(order.slice(-3)).toEqual(['.github/workflows/ci.yml', 'auth/token.go', 'db/migrations/001_init.sql']);
  expect(order.slice(0, 8).every((name) => !name.includes('/'))).toBe(true);
  await expect(changeRow(panel, 'bin.dat')).toHaveAccessibleName(/^bin\.dat (?!.*binary.*binary).*binary/i);
  await expect(changeRow(panel, 'gone.txt')).toHaveAccessibleName(/^gone\.txt.*−2/);

  // A file that deserves a closer look says why at its head.
  const risky = {
    '.github/workflows/ci.yml': 'CI workflow',
    Dockerfile: 'Docker',
    'package-lock.json': 'Lockfile',
    'db/migrations/001_init.sql': 'Migration',
    'auth/token.go': 'Auth/security',
  };
  for (const [name, label] of Object.entries(risky))
    await expect((await card(name)).getByText(label, { exact: true })).toBeVisible();
  for (const name of ['new.txt', 'fA.txt', 'f[AB].txt'])
    await expect(
      (await card(name)).getByText(/^(CI workflow|Docker|Lockfile|Migration|Deploy|Auth\/security)$/),
    ).toHaveCount(0);

  // A rename in the index names where it came from and shows only the changed line.
  const renamed = await card('new.txt');
  await expect(renamed).toContainText(/^old\.txt.*new\.txt/);
  await expect(renamed.getByText('Renamed', { exact: true })).toBeVisible();
  await expect(renamed.getByRole('img', { name: '1 added' })).toBeVisible();
  await expect(diffLine(renamed, 'added', /^extra$/)).toBeVisible();
  await expect(renamed).toContainText('17 unchanged lines');
  await expect(diffLine(renamed, 'added', /^line \d+$/)).toHaveCount(0);

  // A diff over the size limit.
  const big = await card('big.txt');
  await expect(big.getByText('The diff exceeded its size limit and is unavailable.')).toBeVisible();
  await expect(big.getByText(/Could not parse diff/)).toHaveCount(0);

  // A deleted file: its removed lines, named in its hunk bar, and nothing to open.
  const gone = await card('gone.txt');
  await expect(gone.getByText('Removed lines 1–2', { exact: true })).toBeVisible();
  await expect(diffLine(gone, 'removed', /^bye 1$/)).toBeVisible();
  await expect(diffLine(gone, 'removed', /^bye 2$/)).toBeVisible();
  await gone.getByRole('button', { name: 'Actions for gone.txt' }).click();
  await expect(page.getByRole('menuitem', { name: /^Open file/ })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();

  // A tracked file named like a glob diffs itself alone.
  const glob = await card('f[AB].txt');
  await expect(diffLine(glob, 'added', /^more$/)).toBeVisible();
  await expect(glob).not.toContainText('more-a');
  await expect(diffLine(await card('fA.txt'), 'added', /^more-a$/)).toBeVisible();

  // An untracked binary file.
  await expect(
    (await card('bin.dat')).getByText('Binary file: no textual diff is available.', { exact: true }),
  ).toBeVisible();
});

test('one part reverts alone, Viewed and comments last over a reload, and the panel rereads and resizes', async ({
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

  const open = page.getByRole('button', { name: /^Changes 2 files\b.*Show them$/ });
  await open.click();
  let panel = await changesPanel(page);
  const card = (name: string) => changedFile(panel, name);

  // Revert on one hunk puts back that hunk alone.
  const edited = await card('file.txt');
  const reverts = edited.getByRole('button', { name: 'Revert', exact: true });
  await expect(reverts).toHaveCount(2);
  await reverts.nth(1).click();
  // git removes the file and writes it again, so it is read once the page shows the revert's result.
  await expect(reverts).toHaveCount(1);
  const lines = () => fs.readFileSync(file, 'utf8').split('\n');
  expect([lines()[1], lines()[27]]).toEqual(['LINE 2', 'line 28']);
  await expect(diffLine(edited, 'added', /^LINE 28$/)).toHaveCount(0);
  // Undo puts back the same text; then the part goes for good.
  await edited.getByRole('button', { name: 'Undo' }).click();
  await expect(reverts).toHaveCount(2);
  expect(lines()[27]).toBe('LINE 28');
  await reverts.nth(1).click();
  await expect(reverts).toHaveCount(1);
  const reverted = edited.getByText(/^You reverted this part/);
  await expect(reverted).toBeVisible();

  // Viewed folds the file; a line comment collects at the foot, and the list names its file.
  await edited.getByRole('checkbox', { name: 'Viewed file.txt' }).click();
  await expect(diffLine(edited, 'added', /^LINE 2$/)).toHaveCount(0);
  let noted = await card('notes.txt');
  await noted.getByRole('button', { name: 'Comment on line 1' }).click();
  await noted.getByRole('textbox', { name: 'Comment on line 1' }).fill('Reword this note.');
  await noted.getByRole('button', { name: 'Add to the comments' }).click();
  await expect(panel.getByRole('button', { name: 'Send 1 comment' })).toBeVisible();
  // Its Undo is folded with the lines, and there again when the file is opened.
  await expect(reverted).toHaveCount(0);
  await edited.getByRole('button', { name: 'file.txt', exact: true }).click();
  await expect(reverted).toBeVisible();
  await edited.getByRole('button', { name: 'file.txt', exact: true }).click();
  await expect(reverted).toHaveCount(0);

  await page.reload();
  await expect(threadState(page, 'Finished')).toBeVisible();
  await open.click();
  panel = await changesPanel(page);
  await expect(panel.getByRole('checkbox', { name: 'Viewed file.txt' })).toBeChecked();
  await expect(panel.getByRole('checkbox', { name: 'Viewed notes.txt' })).not.toBeChecked();
  await expect(panel.getByText('1 viewed')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Send 1 comment' })).toBeVisible();
  await changeList(panel);
  await panel.getByRole('button', { name: 'notes.txt', exact: true }).click();
  noted = panel.getByRole('group', { name: 'notes.txt', exact: true });
  await expect(noted.getByText('Reword this note.')).toBeInViewport();

  // Another program changed the file: once the tab is visible again the list is read again by itself, and
  // the diff of the file with it.
  fs.appendFileSync(notes, 'note two\n');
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
  await expect(diffLine(noted, 'added', /^note two$/)).toBeVisible();
  await expect(noted.getByRole('img', { name: '2 added' })).toBeVisible();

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
  await created.getByRole('button', { name: /\bCreated Done 500 added \+500\b/ }).click();
  await created.getByRole('button', { name: 'Edited Done 500 added +500', exact: true }).click();
  const diff = conv.getByRole('group', { name: `Changes of ${file}` });
  const rows = diff.locator('.nd-listing-line');
  await expect(rows).toHaveCount(400);
  await expect(rows.last()).toHaveText('row 400');
  await diff.getByRole('button', { name: /^Show all 500/ }).click();
  await expect(rows).toHaveCount(500);
  await expect(rows.last()).toHaveText('row 500');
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
  const list = await changeList(panel);
  await list.getByRole('button', { name: /^Also changed here, not by this thread 1,?000$/ }).click();
  await panel.getByRole('searchbox', { name: 'Filter by path' }).fill('many/f200');
  await expect(changeRow(panel, 'many/f2000.txt')).toBeVisible();
  await expect(changeRow(panel, 'many/f2001.txt')).toHaveCount(0);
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
    await expect.poll(() => widthOf(chat)).toBe(width - 320);
    await openChanges(page);
    const panel = await changesPanel(page);
    // In a small window the thread list becomes its rail, which gives its room to both.
    const rail = page.getByRole('navigation', { name: 'Sidebar' });
    await expect(rail).toHaveCount(width > 1280 ? 0 : 1);
    const pane = width - (width > 1280 ? 320 : await widthOf(rail));
    // About half of the pane each.
    const own = await widthOf(panel);
    expect(own).toBeGreaterThan(pane * 0.45);
    expect(own).toBeLessThan(pane * 0.6);
    await expect.poll(() => widthOf(chat)).toBe(pane - own);
    const widen = panel.getByRole('button', { name: 'Full width' });
    await widen.press('Enter');
    const restore = panel.getByRole('button', { name: 'Show beside the thread, Esc' });
    await expect(restore).toBeFocused();
    await expect.poll(() => widthOf(panel)).toBeGreaterThan(own);
    // This menu only appears in the final header. The loading header can receive Enter first.
    await expect(panel.getByRole('button', { name: 'More for Changes' })).toBeVisible();
    await expect(restore).toBeFocused();
    expect(await widthOf(chat)).toBeGreaterThanOrEqual(380);
    await restore.press('Enter');
    await expect.poll(() => widthOf(panel)).toBe(own);
    await expect(widen).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect.poll(() => widthOf(chat)).toBe(width - 320);
    await expect(draft).toHaveValue('Keep this draft');
  }
  await page.setViewportSize({ width: 1100, height: 900 });
  await openChanges(page);
  const sheet = page.getByRole('dialog', { name: 'Changes' });
  await expect(sheet).toBeVisible();
  // Over the page it can have the full width, too, until the window has no more room than it takes.
  await sheet.getByRole('button', { name: 'Full width' }).click();
  await expect.poll(() => widthOf(sheet)).toBe(1100);
  await page.setViewportSize({ width: 900, height: 900 });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: /^(Full width|Show beside the thread, Esc)$/ })).toHaveCount(0);
});
