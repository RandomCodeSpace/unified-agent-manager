// The file links in a reply: when they come, that they stay, and that nothing moves when they do.
import fs from 'node:fs';
import path from 'node:path';
import {
  closePanel,
  conversation,
  expect,
  panel as panelOf,
  panelShows,
  send,
  startThread,
  test,
  threadState,
  toggleDetails,
  turnDetails,
  homeButton,
} from './harness';
import { PNG } from './composer-helpers';
import { yolo } from './transcript-helpers';
import { git, startWorktreeThread, worktrees } from './workspace-helpers';

for (const width of [1440, 390]) {
  test(`a picture fits, zooms, and gives Back and focus to the thread at ${width}px`, async ({
    page,
    project,
    model,
    workdir,
  }) => {
    fs.writeFileSync(path.join(workdir, 'shot.png'), PNG);
    model.reply('show the shot', '![the shot](shot.png)');
    await startThread(page, project, 'show the shot');
    await expect(threadState(page, 'Finished')).toBeVisible();
    await page.setViewportSize({ width, height: 844 });
    const open = conversation(page).getByRole('button', { name: 'Open the shot' });
    const here = page.url();
    await open.click();
    const viewer = page.getByRole('dialog', { name: 'the shot' });
    const picture = viewer.locator('img');
    const size = async () => {
      const box = await picture.boundingBox();
      // The square stays square at every scale.
      return box && box.height === box.width ? box.width : 0;
    };
    await expect.poll(size).toBe(4);
    await viewer.getByRole('button', { name: 'Zoom in' }).click();
    await expect.poll(size).toBeGreaterThan(4);
    await viewer.getByTitle('Actual size').click();
    await expect.poll(size).toBe(2);
    await viewer.getByRole('button', { name: 'Fit' }).click();
    await expect.poll(size).toBe(4);
    await expect(viewer.getByRole('link', { name: 'Download' })).toHaveAttribute('download', 'the shot');
    await page.goBack();
    await expect(viewer).toHaveCount(0);
    await expect(page).toHaveURL(here);
    await expect(open).toBeFocused();
  });
}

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
  const panel = panelShows(page, 'Files', 'notes.txt');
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
  fs.writeFileSync(path.join(workdir, 'site', 'shot.png'), PNG);
  git(workdir, 'add', '-A');
  git(workdir, 'commit', '-qm', 'site');
  const tree = path.join(workdir, '.worktrees', 'uam-name-files');
  model.reply(
    'name files',
    `See \`site/style.css\`, \`${tree}/README.md:1\`, \`index.html\` and \`docs/none.md\`.\n\n![the shot](site/shot.png)`,
  );
  expect((await startWorktreeThread(page, project, 'name files')).path).toBe(tree);
  await expect(threadState(page, 'Finished')).toBeVisible();
  const conv = conversation(page);
  // What it is called once the worktree is gone, too.
  let place = '';
  const file = (name: string) => conv.getByRole('link', { name: `Open ${name}${place}`, exact: true });
  await file('site/style.css').click();
  const panel = panelOf(page, 'Files');
  await expect(panel).toContainText('color: rgb');
  await expect(panel).not.toContainText("From the project's folder");

  await page.getByRole('button', { name: 'Thread actions' }).click();
  await page.getByRole('menuitem', { name: /^Settle/ }).click();
  await expect.poll(() => worktrees(workdir)).toEqual([]);
  await page.reload();
  place = ", from the project's folder";
  const from = "From the project's folder. The thread's worktree was removed.";
  await file('site/style.css').click();
  await expect(panel).toContainText('color: rgb');
  await expect(panel.getByText(from).filter({ visible: true })).toBeVisible();
  // A path into the worktree itself, and a name without its folder.
  await file('README.md at line 1').click();
  await expect(panel).toContainText('Fixture');
  await expect(panel.getByText(from).filter({ visible: true })).toBeVisible();
  await file('site/index.html').click();
  await expect(panel.getByText(from).filter({ visible: true })).toBeVisible();
  // The page asked for the style sheet beside it, and did not get it: its link opens that one file.
  const title = panel.locator('iframe').contentFrame().getByRole('heading', { name: 'Site title' });
  await expect(title).toBeVisible();
  await expect(title).toHaveCSS('color', 'rgb(0, 0, 0)');
  await expect(panel.getByText('Only this file is open. The page does not have the files beside it.')).toBeVisible();
  await panel.getByRole('button', { name: 'File actions' }).click();
  const download = await page.getByRole('menuitem', { name: 'Download' }).getAttribute('href');
  await page.keyboard.press('Escape');
  expect(await page.evaluate((url) => fetch(url!).then((r) => r.text()), download)).toContain('Site title');
  await expect(conv.locator('code', { hasText: 'docs/none.md' })).toBeVisible();
  // An image of the reply comes from there, too, and says so when it is opened.
  const shot = conv.getByRole('img', { name: 'the shot' });
  await expect.poll(() => shot.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const open = conv.getByRole('button', { name: 'Open the shot' });
  const here = page.url();
  await open.click();
  const viewer = page.getByRole('dialog', { name: 'the shot' });
  await expect(viewer.getByText(from)).toBeVisible();
  await page.goBack();
  await expect(viewer).toHaveCount(0);
  await expect(page).toHaveURL(here);
  await expect(open).toBeFocused();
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
  const panel = panelShows(page, 'Files', 'index.ts');
  await expect(panel).toHaveCount(0);
  await menu.getByRole('menuitem', { name: 'beta/index.ts' }).click();
  await expect(panel).toContainText("export const place = 'beta'");
  // Closing gives the focus back to the name.
  await expect(page.getByRole('tab', { name: 'Files' })).toBeFocused();
  await closePanel(page);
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
  const panel = panelShows(page, 'Files', 'page.html');
  await expect(panel.getByText(other.name, { exact: true })).toBeVisible();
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
  // The other gen.py in the reply is no file, but the names are told apart all the same.
  await expect(line).toHaveText('I changed tools/lib/gen.py:1, not lib/gen.py or docs/later.md.');
  await expect(line.getByRole('link')).toHaveCount(1);
  await line.getByRole('link', { name: 'Open tools/lib/gen.py at line 1' }).click();
  await expect(panelShows(page, 'Files', 'gen.py')).toContainText('print(1)');
});

test('a link to a line far down in a long file shows that line at once', async ({ page, project, model, workdir }) => {
  const lines = Array.from({ length: 4000 }, (_, i) => `entry ${i + 1}`);
  fs.writeFileSync(path.join(workdir, 'long.txt'), `${lines.join('\n')}\n`);
  model.reply('name files', 'It is in `long.txt:3200`, and before that in `long.txt:900`.');
  await startThread(page, project, 'name files');
  await expect(threadState(page, 'Finished')).toBeVisible();
  const file = panelShows(page, 'Files', 'long.txt');
  for (const line of [3200, 900]) {
    await conversation(page)
      .getByRole('link', { name: `Open long.txt at line ${line}` })
      .click();
    const cited = file.locator('[aria-current="location"]');
    await expect(cited).toContainText(`entry ${line}`);
    await expect(cited).toBeInViewport();
  }
});

test('every file link is one chip that keeps the height of its line: in prose, a table, a step row and the work column', async ({
  page,
  project,
  model,
  uam,
  workdir,
}) => {
  const long = 'a-component-with-a-rather-long-name-that-does-not-fit-in-the-column-beside-it.test.tsx';
  for (const name of ['web/index.ts', 'store/index.ts', `src/${long}`]) {
    fs.mkdirSync(path.join(workdir, path.dirname(name)), { recursive: true });
    fs.writeFileSync(path.join(workdir, name), 'export {};\n');
  }
  const store = path.join(workdir, 'store', 'store.go');
  model.toolRound(
    'write the store',
    [{ id: 'call_store', name: 'create', arguments: { path: store, file_text: 'package store\n\nfunc A() {}\n' } }],
    [
      'Plain words on one line.',
      'The code `x := 1` on one line.',
      'The file `store/store.go:3` on one line.',
      'The folder `store/`, the log `/tmp/uam-run.log` and [the guide](README.md) on one line.',
      'Two entries: `web/index.ts` and `store/index.ts`.',
      `The long one is \`src/${long}\`.`,
      '| File | State |\n| --- | --- |\n| `store/store.go` | new |',
    ].join('\n\n'),
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await startThread(page, project, 'write the store');
  await yolo(page, uam.api);
  await expect(threadState(page, 'Finished')).toBeVisible();
  const conv = conversation(page);
  const line = (text: string) => conv.locator('p', { hasText: text });
  const height = (text: string) => line(text).evaluate((el) => el.getBoundingClientRect().height);
  const chip = line('The file').getByRole('link', { name: 'Open store/store.go at line 3' });
  await expect(chip).toHaveText('store.go:3');
  await expect(chip).toHaveAttribute('title', 'store/store.go:3');

  // The name on the quiet fill, which changes under the pointer, and no line is higher than one of words alone.
  const label = chip.locator(':scope > span');
  const box = (await label.boundingBox())!;
  expect(Math.round(box.height)).toBe(21);
  const plain = await height('Plain words');
  for (const text of ['The code', 'The file', 'The folder', 'Two entries'])
    expect(await height(text), text).toBe(plain);
  const code = line('The code').locator('code');
  expect(Math.abs((await code.boundingBox())!.height - box.height)).toBeLessThan(1);
  await expect(label).toHaveCSS('padding-left', await code.evaluate((el) => getComputedStyle(el).paddingLeft));
  const corner = await code.evaluate((el) => getComputedStyle(el).borderTopLeftRadius);
  expect(parseFloat(corner)).toBeGreaterThan(4);
  await expect(label).toHaveCSS('border-top-left-radius', corner);
  await expect(chip).toHaveCSS('text-decoration-line', 'none');
  const fill = () => chip.evaluate((el) => getComputedStyle(el.firstElementChild!).backgroundColor);
  const rest = await fill();
  await chip.hover();
  await expect.poll(fill).not.toBe(rest);
  await expect(chip).toHaveCSS('text-decoration-line', 'none');

  await expect(line('The folder').getByRole('button')).toHaveText(['store/', 'uam-run.log temporary']);
  await expect(line('The folder').getByRole('link', { name: 'the guide, open README.md' })).toHaveText('the guide');
  await expect(line('Two entries').getByRole('link')).toHaveText(['web/index.ts', 'store/index.ts']);
  const inTable = conv.getByRole('table').getByRole('link', { name: 'Open store/store.go' });
  await expect(inTable).toHaveText('store.go');

  // The step that made the file names it with the same chip, in a row of the same height as its neighbours.
  await toggleDetails(turnDetails(page));
  // The file is a link of its own beside the step's button, on the same line.
  const made = conv
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: 'Open store/store.go', exact: true }) });
  const step = made.getByRole('button', { name: /\bCreated Done\b/ });
  expect((await made.boundingBox())!.height).toBe(30);
  await made.getByRole('link', { name: 'Open store/store.go' }).click();
  const panel = panelShows(page, 'Files', 'store.go');
  await expect(panel).toContainText('func A()');
  await expect(step).toHaveAttribute('aria-expanded', 'false');
  await closePanel(page);
  await step.click({ position: { x: 4, y: 15 } });
  await expect(step).toHaveAttribute('aria-expanded', 'true');

  // The work column names it too, and its rows are as high as the one without a file under them.
  const work = page.getByRole('complementary', { name: 'Work' }).getByRole('region', { name: 'Changes' });
  const changed = work.getByRole('button', { name: /^store\.go store\// });
  // The row is the link: no box in the row's own box.
  await expect(changed).toContainText('store.go');
  await expect(changed.getByRole('link')).toHaveCount(0);
  const rows = await work
    .getByRole('listitem')
    .evaluateAll((all) => all.map((li) => li.getBoundingClientRect().height));
  expect(Math.max(...rows)).toBeLessThan(29);

  // On a phone a long name is cut in its middle, and a finger has 44px, with the line as high as before.
  await page.setViewportSize({ width: 390, height: 844 });
  // The sidebar leaves its column a moment after the window is narrow.
  await expect(homeButton(page)).toBeVisible();
  const cut = line('The long one').getByRole('link');
  await expect(cut).toHaveText(long);
  // The end of the name stands whole, its start gives way, and the name stays on one line.
  const parts = cut.locator('[data-end]');
  await expect(parts).toHaveAttribute('data-start', /^\u2060?a-\u2060?component/);
  await expect(parts).toHaveAttribute('data-end', /\.tsx$/);
  const cutOff = await parts.evaluate((el) => {
    const start = getComputedStyle(el, '::before');
    const end = getComputedStyle(el, '::after');
    const context = document.createElement('canvas').getContext('2d')!;
    context.font = getComputedStyle(el).font;
    const tail = context.measureText(el.getAttribute('data-end')!).width;
    return (
      start.textOverflow === 'ellipsis' &&
      end.flexShrink === '0' &&
      tail <= el.clientWidth &&
      context.measureText(el.getAttribute('data-start')!).width + tail > el.clientWidth
    );
  });
  expect(cutOff).toBe(true);
  expect(await parts.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(false);
  expect((await parts.boundingBox())!.height).toBeLessThan(28);
  expect((await cut.boundingBox())!.width).toBeLessThanOrEqual((await line('The long one').boundingBox())!.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  await page.emulateMedia({ forcedColors: 'active' });
  await expect
    .poll(() => chip.evaluate((el) => getComputedStyle(el.firstElementChild!).textDecorationLine))
    .toBe('underline');
});

test('a finger has 44px on a file link, and the line keeps its height', async ({
  browser,
  page: desktop,
  uam,
  project,
  model,
  workdir,
}) => {
  fs.mkdirSync(path.join(workdir, 'store'));
  fs.writeFileSync(path.join(workdir, 'store', 'store.go'), 'package store\n');
  model.reply('name files', 'Plain words on one line.\n\nThe file `store/store.go` on one line.\n\nMore words.');
  await startThread(desktop, project, 'name files');
  await expect(threadState(desktop, 'Finished')).toBeVisible();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  expect((await context.request.post(`${uam.url}/api/login`, { data: { token: uam.token } })).status()).toBe(204);
  const page = await context.newPage();
  await page.goto(desktop.url());
  const line = (text: string) => conversation(page).locator('p', { hasText: text });
  const link = line('The file').getByRole('link');
  await expect(link).toHaveText('store.go');
  expect((await line('The file').boundingBox())!.height).toBe((await line('Plain words').boundingBox())!.height);
  const box = (await link.boundingBox())!;
  // The link itself answers 10px above and below what is drawn.
  for (const y of [box.y - 10, box.y + box.height + 10])
    expect(await link.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), [box.x + 10, y])).toBe(
      true,
    );
  await context.close();
});
