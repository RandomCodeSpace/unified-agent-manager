// The file links in a reply: when they come, that they stay, and that nothing moves when they do.
import fs from 'node:fs';
import path from 'node:path';
import { conversation, expect, send, startThread, test, threadState } from './harness';
import { yolo } from './transcript-helpers';
import { git, startWorktreeThread, worktrees } from './workspace-helpers';

test('an exact path links while the search of a name still runs; the name links in its place, also after a scroll', async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.mkdirSync(path.join(workdir, 'src', 'deep'), { recursive: true });
  fs.writeFileSync(path.join(workdir, 'src', 'app.go'), 'package app\n');
  fs.writeFileSync(path.join(workdir, 'src', 'deep', 'needle.go'), 'package deep\n');
  const more = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1} of the report.`).join('\n\n');
  model.reply('name files', `Read \`src/app.go\` first, then \`needle.go\` last of all.\n\n${more}`);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const searches: string[] = [];
  await page.route('**/files/resolve', async (route) => {
    const body = route.request().postData() ?? '';
    if (body.includes('"search":true')) {
      searches.push(body);
      await held;
    }
    await route.continue();
  });
  await startThread(page, project, 'name files');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const conv = conversation(page);
  const line = conv.locator('p', { hasText: 'last of all' });
  await line.scrollIntoViewIfNeeded();
  await expect(line.getByRole('link', { name: 'Open src/app.go' })).toBeVisible();
  await expect.poll(() => searches.length).toBe(1);
  await expect(line.getByRole('link')).toHaveCount(1);

  // Where each word of the line stands, by its own box.
  const places = () =>
    line.evaluate((el) => {
      const range = document.createRange();
      const boxes: number[] = [el.getBoundingClientRect().height];
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode(); node; node = walk.nextNode()) {
        range.selectNodeContents(node);
        const box = range.getBoundingClientRect();
        boxes.push(Math.round((box.left - el.getBoundingClientRect().left) * 10) / 10, Math.round(box.width * 10) / 10);
      }
      return boxes;
    });
  const before = await places();
  await conv.getByText('Paragraph 60 of the report.').scrollIntoViewIfNeeded();
  await expect(line).not.toBeInViewport();
  release();
  await expect(line.getByRole('link', { name: 'Open src/deep/needle.go' })).toHaveText('needle.go');
  await line.scrollIntoViewIfNeeded();
  expect(await places()).toEqual(before);
  expect(searches).toHaveLength(1);
});

test('a link stays a link after its file is gone, and the panel says so', async ({
  page,
  project,
  model,
  uam,
  workdir,
}) => {
  const notes = path.join(workdir, 'docs', 'notes.txt');
  fs.mkdirSync(path.dirname(notes));
  model.toolRound(
    'write notes',
    [{ id: 'call_notes', name: 'create', arguments: { path: notes, file_text: 'one\n' } }],
    'Wrote `docs/notes.txt`.',
  );
  model.toolRound(
    'edit notes',
    [{ id: 'call_edit', name: 'edit', arguments: { path: notes, old_str: 'one', new_str: 'two' } }],
    'Edited the notes.',
  );
  await page.clock.install();
  await startThread(page, project, 'write notes');
  await yolo(page, uam.api);
  await expect(threadState(page, 'Finished')).toBeVisible();
  const conv = conversation(page);
  const link = conv.getByRole('link', { name: 'Open docs/notes.txt' });
  await expect(link).toBeVisible();
  // Each time the mention stops being a link counts, however short.
  await conv.evaluate((el) => {
    const count = () => el.querySelectorAll('a[aria-label="Open docs/notes.txt"]').length;
    const seen = window as never as { fewestLinks: number };
    seen.fewestLinks = count();
    new MutationObserver(() => (seen.fewestLinks = Math.min(seen.fewestLinks, count()))).observe(el, {
      childList: true,
      subtree: true,
      attributes: true,
    });
  });
  await send(page, 'edit notes');
  await expect(conv.getByText('Edited the notes.')).toBeVisible();
  await expect(threadState(page, 'Finished')).toBeVisible();
  fs.rmSync(notes);
  // Past the time for which the page takes an answer as fresh, it asks again.
  await page.clock.fastForward('00:31');
  const asked = page.waitForResponse('**/files/resolve');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  expect(((await (await asked).json()) as { files: { exists: boolean }[] }).files.map((f) => f.exists)).toEqual([
    false,
  ]);
  expect(await page.evaluate(() => (window as never as { fewestLinks: number }).fewestLinks)).toBe(1);
  await link.click();
  const panel = page.getByRole('complementary', { name: 'Preview notes.txt' });
  await expect(panel.getByText('This file is no longer available.')).toBeVisible();
  await expect(panel.getByRole('link')).toHaveCount(0);
});

test("the links of a removed worktree open the same files in the project's folder, and the panel says so", async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.mkdirSync(path.join(workdir, 'site'));
  fs.writeFileSync(
    path.join(workdir, 'site', 'index.html'),
    '<!doctype html><link rel="stylesheet" href="style.css"><h1>Site title</h1>\n',
  );
  fs.writeFileSync(path.join(workdir, 'site', 'style.css'), 'h1 { color: rgb(200, 0, 0) }\n');
  git(workdir, 'add', '-A');
  git(workdir, 'commit', '-qm', 'site');
  const tree = path.join(workdir, '.worktrees', 'uam-name-files');
  model.reply('name files', `See \`site/style.css\`, \`${tree}/README.md:1\`, \`index.html\` and \`docs/none.md\`.`);
  expect((await startWorktreeThread(page, project, 'name files')).path).toBe(tree);
  await expect(threadState(page, 'Finished')).toBeVisible();
  const conv = conversation(page);
  const file = (name: string) => conv.getByRole('link', { name: `Open ${name}`, exact: true });
  await file('site/style.css').click();
  const panel = page.getByRole('complementary', { name: /^Preview / });
  await expect(panel).toContainText('color: rgb');
  await expect(panel).not.toContainText("From the project's folder");

  await page.getByRole('button', { name: 'Thread actions' }).click();
  await page.getByRole('menuitem', { name: /^Settle/ }).click();
  await expect.poll(() => worktrees(workdir)).toEqual([]);
  await page.reload();
  const from = "From the project's folder. The thread's worktree was removed.";
  await file('site/style.css').click();
  await expect(panel).toContainText('color: rgb');
  await expect(panel.getByText(from)).toBeVisible();
  // A path into the worktree itself, and a name without its folder.
  await file('README.md at line 1').click();
  await expect(panel).toContainText('Fixture');
  await expect(panel.getByText(from)).toBeVisible();
  await file('site/index.html').click();
  await expect(panel.getByText(from)).toBeVisible();
  // The page's own files come from the same folder, and so does its download.
  await expect(panel.locator('iframe').contentFrame().getByRole('heading', { name: 'Site title' })).toHaveCSS(
    'color',
    'rgb(200, 0, 0)',
  );
  const download = await panel.getByRole('link', { name: 'Download' }).getAttribute('href');
  expect(await page.evaluate((url) => fetch(url!).then((r) => r.text()), download)).toContain('Site title');
  await expect(conv.locator('code', { hasText: 'docs/none.md' })).toBeVisible();
});

test('a name that several files have offers them in a menu, and nothing opens before the choice', async ({
  page,
  project,
  model,
  workdir,
}) => {
  for (const dir of ['alpha', 'beta']) {
    fs.mkdirSync(path.join(workdir, dir));
    fs.writeFileSync(path.join(workdir, dir, 'index.ts'), `export const place = '${dir}';\n`);
  }
  model.reply('name files', 'The entry is `index.ts`.');
  await startThread(page, project, 'name files');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const chip = conversation(page).getByRole('button', { name: 'Open index.ts, one of 2 files' });
  await chip.click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem')).toHaveText(['alpha/index.ts', 'beta/index.ts']);
  const panel = page.getByRole('complementary', { name: 'Preview index.ts' });
  await expect(panel).toHaveCount(0);
  await menu.getByRole('menuitem', { name: 'beta/index.ts' }).click();
  await expect(panel).toContainText("export const place = 'beta'");
  // Closing gives the focus back to the name.
  await panel.getByRole('button', { name: 'Close preview' }).click();
  await expect(chip).toBeFocused();
});

test('a file of another project opens from its absolute path, and only that file', async ({
  page,
  project,
  model,
  uam,
}) => {
  // Not in the temporary folder, whose files open in their own way.
  const outside = fs.mkdtempSync('/var/tmp/uam-e2e-shop-');
  const shop = path.join(outside, path.basename(outside));
  fs.mkdirSync(shop);
  fs.writeFileSync(
    path.join(shop, 'page.html'),
    '<!doctype html><link rel="stylesheet" href="a.css"><h1>Shop page</h1>\n',
  );
  fs.writeFileSync(path.join(shop, 'a.css'), 'h1 { color: rgb(200, 0, 0) }\n');
  const loose = path.join(outside, 'loose.txt');
  fs.writeFileSync(loose, 'in no project\n');
  const other = (await uam.api('POST', '/api/projects', { dir: shop })) as { name: string };
  model.reply('name files', `See \`${shop}/page.html\` and \`${loose}\`.`);
  await startThread(page, project, 'name files');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const conv = conversation(page);
  await conv.getByRole('link', { name: `Open page.html of the project ${other.name}` }).click();
  const panel = page.getByRole('complementary', { name: 'Preview page.html' });
  await expect(panel.getByRole('heading', { name: 'page.html' })).toContainText(other.name);
  const title = panel.locator('iframe').contentFrame().getByRole('heading', { name: 'Shop page' });
  await expect(title).toBeVisible();
  // The page asked for the style sheet beside it, and did not get it.
  await expect(title).toHaveCSS('color', 'rgb(0, 0, 0)');
  await expect(panel.getByText('Only this file is open. The page does not have the files beside it.')).toBeVisible();
  await expect(conv.locator('code', { hasText: loose })).toBeVisible();
  fs.rmSync(outside, { recursive: true, force: true });
});

test('a path in plain text is a link only when exactly that file is there', async ({
  page,
  project,
  model,
  workdir,
}) => {
  fs.mkdirSync(path.join(workdir, 'tools', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(workdir, 'tools', 'lib', 'gen.py'), 'print(1)\n');
  model.reply('name files', 'I changed tools/lib/gen.py:1, not lib/gen.py or docs/later.md.');
  await startThread(page, project, 'name files');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const line = conversation(page).locator('p', { hasText: 'I changed' });
  await expect(line).toHaveText('I changed gen.py:1, not lib/gen.py or docs/later.md.');
  await expect(line.getByRole('link')).toHaveCount(1);
  await line.getByRole('link', { name: 'Open tools/lib/gen.py at line 1' }).click();
  await expect(page.getByRole('complementary', { name: 'Preview gen.py' })).toContainText('print(1)');
});
